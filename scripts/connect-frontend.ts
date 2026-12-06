// Foreground bridge for a manually operated remote Claude. Does not call a model.
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import {
  defaultServiceDirectory,
  serviceCall,
} from '../packages/connection-service/src/control.ts';
import type { SFTPWrapper } from 'ssh2';
import { Host } from '../packages/p0-host/src/host.ts';
import { Nodes, shellQuote } from '../packages/coordinator/src/nodes.ts';
import { secureDirectory } from './fixture.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { visualOriginSchema } from '../packages/contracts/src/index.ts';
import { requireFrontendService } from './frontend-service.ts';
import { RemoteDeployment, sftpFiles } from './remote-deployment.ts';
import { prepareFreshFrontend, validateFreshFrontend } from './frontend-fresh.ts';
import { FrontendPreview } from '../packages/coordinator/src/frontend-preview.ts';
import {
  frontendHostConfig,
  interactiveClaudeScript,
  trustedFingerprint,
  frontendConnectionBase,
  frontendRemoteOptions,
} from './frontend-connection.ts';
import {
  frontendProjectIdentity,
  readFrontendProject,
  rememberFrontendProject,
  lockFrontendProject,
} from './frontend-project.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const fresh = process.argv.includes('--fresh');
const managed = process.argv.includes('--managed');
const browserPreview = process.argv.includes('--browser')
  ? { desktop_id: 'frontend-desktop-' + randomUUID(), narrow_id: 'frontend-narrow-' + randomUUID() }
  : undefined;
const visualOrigins = process.argv.flatMap((value, index, all) =>
  value === '--visual-origin'
    ? [visualOriginSchema.parse(all[index + 1]?.replace(/\/$/, '') ?? '')]
    : [],
);
if (visualOrigins.length > 8) throw new Error('At most eight visual origins may be granted.');
if (visualOrigins.some((origin) => !origin || origin.startsWith('--')))
  throw new Error('Each --visual-origin requires an explicit public HTTPS origin.');
let workspace = root;
const remoteOptions = frontendRemoteOptions(process.argv);
const hostAddress = remoteOptions.host;
const remoteRoot = remoteOptions.remote_root;
let remoteDirectory = '';
const remoteFiles = [
  'crossnode-mcp.mjs',
  'capability.token',
  'bridge.json',
  'endpoint.json',
  'mcp.json',
  'start-claude.sh',
  'probe-frontend-mcp.mjs',
];
let base = frontendConnectionBase('frontend-' + randomUUID());
let stage = 'local-preflight';

function bounded<T>(operation: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    operation,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), 20000);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function password() {
  if (process.argv.includes('--ipc-auth')) {
    if (!process.send) throw new Error('IPC authentication requires a parent-owned IPC channel.');
    return new Promise<string>((resolve, reject) => {
      process.once('message', (message: unknown) => {
        const input = message as { type?: string; password?: string };
        if (input?.type !== 'ssh-credentials' || !input.password)
          reject(new Error('Missing IPC credentials.'));
        else resolve(input.password);
      });
      process.send!({ phase: 'credentials-required' });
    });
  }
  if (!process.stdin.isTTY)
    throw new Error('Run in a local interactive terminal to enter the SSH password.');
  process.stdout.write('SSH password (hidden; kept only in memory): ');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  return new Promise<string>((resolve, reject) => {
    let value = '';
    const finish = (error?: Error) => {
      process.stdin.off('data', receive);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else if (!value)
        reject(
          new Error(
            'No password was entered. Use right-click or Shift+Insert to paste, then press Enter.',
          ),
        );
      else resolve(value);
      value = '';
    };
    const receive = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\u0003') {
          finish(new Error('Cancelled.'));
          return;
        }
        if (char === '\r' || char === '\n') {
          finish();
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    process.stdin.on('data', receive);
  });
}

async function main() {
  if (fresh) {
    const at = process.argv.indexOf('--workspace');
    if (at >= 0) {
      if (!process.argv[at + 1]) throw new Error('Missing fresh workspace path.');
      workspace = path.resolve(process.argv[at + 1]);
      await validateFreshFrontend(workspace);
    } else {
      const prepared = await prepareFreshFrontend(root);
      workspace = prepared.project;
    }
  } else if (process.argv.includes('--workspace')) throw new Error('--workspace requires --fresh.');
  if (process.argv.includes('--prepare')) {
    if (!fresh) throw new Error('--prepare requires --fresh.');
    console.log(
      JSON.stringify({
        status: 'fresh-workspace-prepared',
        workspace,
        model_called: false,
        ssh_connected: false,
      }),
    );
    return;
  }
  if (process.argv.includes('--plan')) {
    const identity = frontendProjectIdentity(await fs.realpath(workspace), hostAddress, remoteRoot);
    remoteDirectory = (await readFrontendProject(identity)) ?? identity.defaultDirectory;
    console.log(
      JSON.stringify(
        {
          local_project: workspace,
          independent_redesign: fresh,
          ssh_host: hostAddress,
          ssh_user: remoteOptions.username,
          execution_user: remoteOptions.execution_user,
          remote_root: remoteRoot,
          remote_directory: remoteDirectory,
          expires_in_hours: 4,
          project_access: ['read', 'edit'],
          command_profiles: ['build_frontend', 'check'],
          calls_model: false,
          browser_attached: !!browserPreview,
          visual_origins: visualOrigins,
          local_state: base,
          note: 'One persistent remote directory per workspace. Reconnect does not create a new Claude project. Keep the bridge running for local file access.',
        },
        null,
        2,
      ),
    );
    return;
  }
  let managedDirectory: string | undefined;
  if (managed && !process.argv.includes('--check')) {
    stage = 'local-service-preflight';
    await promisify(execFile)(
      process.execPath,
      [path.join(root, 'scripts/connection-service.ts'), 'start'],
      { windowsHide: true, timeout: 20000 },
    );
    managedDirectory = await fs.realpath(defaultServiceDirectory());
    requireFrontendService(
      await serviceCall(managedDirectory, 'service.status'),
      visualOrigins,
      !!browserPreview,
    );
  }
  if (browserPreview) {
    stage = 'local-browser-build';
    await promisify(execFile)(
      process.execPath,
      [path.join(workspace, 'scripts/build-workbench.ts')],
      { cwd: workspace, windowsHide: true, timeout: 30000 },
    );
  }
  const identity = frontendProjectIdentity(await fs.realpath(workspace), hostAddress, remoteRoot);
  remoteDirectory = (await readFrontendProject(identity)) ?? identity.defaultDirectory;
  const fingerprint = remoteOptions.localOnly ? remoteOptions.host_key_sha256 : trustedFingerprint(
    await fs.readFile(path.join(os.homedir(), '.ssh/known_hosts'), 'utf8'),
    remoteOptions.port === 22 ? hostAddress : '[' + hostAddress + ']:' + remoteOptions.port);
  const bundle = await fs.readFile(path.join(root, 'dist/remote/crossnode-mcp.mjs'));
  const manifest = JSON.parse(
    await fs.readFile(path.join(root, 'dist/remote/manifest.json'), 'utf8'),
  );
  if (
    !manifest.artifacts.some(
      (a: { filename: string; sha256: string }) =>
        a.filename === 'crossnode-mcp.mjs' &&
        a.sha256 === createHash('sha256').update(bundle).digest('hex'),
    )
  )
    throw new Error('Remote bundle does not match manifest. Run npm run build:remote.');
  const legal = await fs
    .readFile(path.join(root, 'dist/remote/crossnode-mcp.mjs.LEGAL.txt'))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
  if (legal) remoteFiles.push('crossnode-mcp.mjs.LEGAL.txt');
  stage = 'local-state-permissions';
  await fs.mkdir(base, { recursive: true });
  await secureDirectory(base);
  // Packaged Windows apps can redirect LocalAppData to a private LocalCache.
  // Bind Host to the actual created directory, without weakening its path checks.
  base = await fs.realpath(base);
  const state = path.join(base, 'state');
  await fs.mkdir(state);
  const token = randomBytes(32).toString('base64url');
  const config = frontendHostConfig(
    workspace,
    state,
    token,
    new Date(Date.now() + 4 * 3600000).toISOString(),
    visualOrigins,
    browserPreview,
  );
  await fs.writeFile(path.join(base, 'host.json'), JSON.stringify(config, null, 2), {
    mode: 0o600,
  });
  stage = 'local-host-start';
  const host = await Host.open(config);
  if (browserPreview) {
    try {
      await new FrontendPreview(host).open();
    } catch (error) {
      await host.close();
      throw error;
    }
  }
  if (process.argv.includes('--check')) {
    try {
      await host.invoke(token, {
        protocol_version: '0.1',
        tool: 'files_read',
        arguments: {
          paths: ['FRONTEND_HANDOFF.md', 'docs/BACKEND_API.md'],
        },
      });
      console.log(
        'Local Host started and read both handoff documents. Bundle manifest verified. No SSH key lookup, connection or model call.',
      );
      console.log('Local state: ' + base);
    } finally {
      await host.close();
    }
    return;
  }
  const nodes = new Nodes(host.store.db);
  const unlockProject = await lockFrontendProject(identity).catch(async (error) => {
    await host.close();
    throw error;
  });
  let sftp: SFTPWrapper | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let finish!: () => void;
  const stopped = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let cleaning: Promise<void> | undefined;
  let stopping = false;
  let handedOff = false;
  let registered = false;
  let deployment: RemoteDeployment | undefined;
  let forwarder: { close: () => Promise<void> } | undefined;
  let retainedPassword = '';
  const active = () => {
    if (stopping) throw new Error('Connection closed.');
  };
  const remoteExec = async (command: string, capture = false) =>
    bounded(
      (async () => {
        active();
        const channel = await nodes.exec('frontend', command);
        let output = '';
        channel.on('data', (chunk: Buffer) => {
          if (capture) output = (output + chunk.toString('utf8')).slice(-16384);
        });
        channel.resume();
        channel.stderr.resume();
        await new Promise<void>((resolve, reject) => {
          channel.once('error', reject);
          channel.once('close', (code: number) =>
            code === 0 ? resolve() : reject(new Error('Remote preparation failed.')),
          );
        });
        return output;
      })(),
      'Remote command timed out.',
    );
  let remoteBrowserChecked = false;
  const checkRemote = async () => {
    const output = await remoteExec(
      [
        ...(remoteOptions.execution_user !== remoteOptions.username ? ['runuser', '-u', remoteOptions.execution_user, '--'] : []),
        remoteOptions.remote_node,
        remoteDirectory + '/probe-frontend-mcp.mjs',
        remoteDirectory + '/crossnode-mcp.mjs',
        remoteDirectory + '/bridge.json',
      ]
        .map(shellQuote)
        .join(' '),
      true,
    );
    const summary = JSON.parse(output.trim().split(/\r?\n/).at(-1)!);
    if (
      summary.status !== 'CROSSNODE_MCP_CHECK_PASSED' ||
      (browserPreview && (summary.browser_count !== 2 || !summary.browser_images_checked))
    )
      throw new Error('Remote preparation failed.');
    remoteBrowserChecked = !!summary.browser_images_checked;
  };
  const stop = () => {
    stopping = true;
    return (cleaning ??= Promise.resolve().then(async () => {
      if (expiry) clearTimeout(expiry);
      if (!handedOff && registered && managedDirectory)
        await serviceCall(managedDirectory, 'connections.revoke', {
          id: path.basename(base),
        }).catch(() => {});
      if (!handedOff && !host.closed) host.store.revoke('frontend');
      if (!handedOff && deployment && sftp && nodes.live.has('frontend')) {
        try {
          await deployment.rollback();
        } catch {
          console.error(
            'Remote rollback incomplete; original files retained in ' + deployment.backup,
          );
        }
      }
      retainedPassword = '';
      nodes.onDisconnect = () => {};
      sftp?.end();
      nodes.close();
      await host.close();
      await unlockProject();
      finish();
    }));
  };
  const onStop = () => {
    void stop();
  };
  process.once('SIGINT', onStop);
  process.once('SIGTERM', onStop);
  try {
    const endpoint = await host.listen();
    nodes.register({
      id: 'frontend',
      name: 'Frontend interactive Claude',
      host: hostAddress,
      username: remoteOptions.username,
      port: remoteOptions.port,
      remote_node: remoteOptions.remote_node,
      execution_user: remoteOptions.execution_user,
      host_key_sha256: fingerprint,
      remote_root: remoteRoot,
      remote_claude: remoteOptions.remote_claude,
    });
    if (managed) {
      stage = 'local-service-register';
      await serviceCall(managedDirectory!, 'connections.register', {
        version: 1,
        id: path.basename(base),
        host_config_file: path.join(base, 'host.json'),
        grant_id: 'frontend',
        node: nodes.config('frontend'),
        remote_directory: remoteDirectory,
        coordination_lock_file: identity.filename + '.lock',
      });
      registered = true;
    }
    stage = 'ssh-password';
    let secret = await password();
    stage = 'ssh-connect';
    try {
      await nodes.connect('frontend', { password: secret });
      if (managed) retainedPassword = secret;
    } finally {
      secret = '';
    }
    if (stopping) {
      nodes.close();
      throw new Error('Connection closed.');
    }
    nodes.onDisconnect = () => {
      console.error('SSH disconnected; revoking local project access.');
      void stop();
    };
    stage = 'ssh-forward';
    await nodes.forward('frontend', Number(new URL(endpoint).port)).then(async (forward) => {
      forwarder = forward;
      stage = 'remote-prepare';
      await remoteExec(
        'mkdir -p -- ' +
          shellQuote(remoteRoot) +
          ' && mkdir -p -m 700 -- ' +
          shellQuote(remoteDirectory),
      );
      sftp = await bounded(nodes.sftp('frontend'), 'SFTP timed out.');
      stage = 'remote-upload';
      active();
      const files: Record<string, string | Buffer> = {
        'crossnode-mcp.mjs': bundle,
        'probe-frontend-mcp.mjs': await fs.readFile(
          path.join(root, 'scripts/probe-frontend-mcp.mjs'),
        ),
        ...(legal ? { 'crossnode-mcp.mjs.LEGAL.txt': legal } : {}),
        'capability.token': token,
        'bridge.json': JSON.stringify({
          endpoint_file: remoteDirectory + '/endpoint.json',
          token_file: remoteDirectory + '/capability.token',
        }),
        'endpoint.json': JSON.stringify({ endpoint: 'http://127.0.0.1:' + forward.remotePort }),
        'mcp.json': JSON.stringify({
          mcpServers: {
            crossnode: {
              command: remoteOptions.remote_node,
              args: [remoteDirectory + '/crossnode-mcp.mjs'],
              env: { CROSSNODE_BRIDGE_CONFIG: remoteDirectory + '/bridge.json' },
            },
          },
        }),
        'start-claude.sh': interactiveClaudeScript(
          remoteDirectory,
          remoteOptions.remote_claude!,
          fresh,
          !!browserPreview,
          { node: remoteOptions.remote_node, settings: remoteOptions.settings },
        ),
      };
      deployment = new RemoteDeployment(sftpFiles(sftp), remoteDirectory);
      // Do not start rollback while a timed-out upload still mutates these files.
      await deployment.install(files);
      if (remoteOptions.execution_user !== remoteOptions.username) await remoteExec(
        'chown ' + shellQuote(remoteOptions.execution_user) + ' -- ' +
          [remoteDirectory, ...remoteFiles.map((name) => remoteDirectory + '/' + name)]
            .map(shellQuote)
            .join(' '),
      );
      stage = 'remote-mcp-check';
      // Test as the same ordinary user that will run Claude, through the real SSH tunnel.
      await checkRemote();
    });
    active();
    await rememberFrontendProject(identity, remoteDirectory);
    if (managed) {
      stage = 'managed-service-start';
      const serviceDirectory = managedDirectory!;
      const connectionId = path.basename(base);
      nodes.onDisconnect = () => {};
      await forwarder!.close();
      await host.close();
      await unlockProject();
      try {
        await serviceCall(serviceDirectory, 'connections.start', {
          id: connectionId,
          credentials: { password: retainedPassword },
        });
      } finally {
        retainedPassword = '';
      }
      const deadline = Date.now() + 45000;
      let status;
      do {
        status = await serviceCall(serviceDirectory, 'connections.get', { id: connectionId });
        if (
          status.available ||
          ['blocked', 'auth_required', 'expired', 'revoked'].includes(status.status?.state)
        )
          break;
        await delay(300);
      } while (Date.now() < deadline);
      if (!status?.available)
        throw new Error(
          'Managed connection did not become healthy. Inspect connection service events.',
        );
      stage = 'remote-mcp-check';
      await checkRemote();
      await deployment!.commit();
      handedOff = true;
      console.log(
        JSON.stringify({
          status: 'managed-ready',
          connection_id: connectionId,
          workspace,
          expires_at: status.expires_at,
          remote_mcp_checked: true,
          launch_command: 'sh ' + shellQuote(remoteDirectory + '/start-claude.sh'),
          terminal_may_close: true,
          model_called: false,
          browser_attached: !!browserPreview,
          remote_browser_images_checked: remoteBrowserChecked,
          browser_ids: config.grants[0].browser_ids ?? [],
          visual_origins: visualOrigins,
        }),
      );
      return;
    }
    await deployment!.commit();
    if (process.send)
      process.send({
        phase: 'connected',
        remote_directory: remoteDirectory,
        local_state: base,
        expires_at: config.grants[0].expires_at,
        remote_mcp_checked: true,
        workspace,
        independent_redesign: fresh,
      });
    console.log(
      '\nConnected local project: ' +
        workspace +
        '\nKeep THIS local terminal open.\nIn Remote Console, exit Claude with /exit, then run:\n\nsh ' +
        shellQuote(remoteDirectory + '/start-claude.sh') +
        '\n\nFirst visit: start a new conversation. Later visits: use --continue or --resume <session-id> for this same project.\nA bridge reconnect keeps this directory and its Claude history. Do not import conversations from unrelated projects.' +
        '\nCtrl+C here revokes access. Expires after 4 hours. No model has been called by this launcher.',
    );
    expiry = setTimeout(onStop, 4 * 3600000);
    await stopped;
  } finally {
    await stop();
    process.off('SIGINT', onStop);
    process.off('SIGTERM', onStop);
  }
}
await main().catch((error: unknown) => {
  console.error('Frontend connection failed at stage: ' + stage + '. No model was called.');
  // Local startup errors contain paths/configuration, not SSH passwords or tool tokens.
  // Never print arbitrary remote/library errors that might contain private payloads.
  if (stage.startsWith('local-') || stage === 'ssh-password')
    console.error(error instanceof Error ? error.message.slice(0, 1000) : 'Unknown local error.');
  else if (stage === 'ssh-connect' && error instanceof CrossnodeError)
    console.error(error.code + ': ' + error.message);
  else if (stage === 'ssh-connect')
    console.error(
      'SSH connection/authentication failed. Check the existing pinned key, credentials and connectivity.',
    );
  else if (stage === 'remote-mcp-check')
    console.error(
      'Remote MCP self-check failed. Claude was not started. Check the tunnel, Node runtime, file permissions and local grant.',
    );
  else
    console.error(
      'SSH tunnel or remote preparation failed. Check the remote runtime and forwarding permissions.',
    );
  const safeMessages = [
    'Remote command timed out.',
    'SFTP timed out.',
    'SFTP upload timed out.',
    'SFTP deployment timed out.',
    'Staged runtime verification failed',
    'Remote runtime file must be an ordinary bounded file',
    'Remote runtime must be a real directory',
    'Remote preparation failed.',
    'Connection closed.',
  ];
  if (error instanceof Error && safeMessages.includes(error.message)) console.error(error.message);
  const errorCode = (error as { code?: unknown })?.code;
  if (
    typeof errorCode === 'number' ||
    (typeof errorCode === 'string' && /^[A-Z_0-9]{1,40}$/.test(errorCode))
  )
    console.error('Failure code: ' + errorCode);
  process.exitCode = 1;
});
