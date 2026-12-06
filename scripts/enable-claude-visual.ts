// Explicitly replaces one managed frontend grant while keeping its Claude project directory.
// The old connection is stopped only after local checks and hidden SSH input succeed.
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { serviceCall, serviceDirectory } from '../packages/connection-service/src/control.ts';
import { visualOriginSchema } from '../packages/contracts/src/index.ts';
import { trustedFingerprint, frontendRemoteOptions } from './frontend-connection.ts';
import { frontendProjectIdentity, readFrontendProject } from './frontend-project.ts';
import { validateFreshFrontend } from './frontend-fresh.ts';
import { requireFrontendService } from './frontend-service.ts';

function option(name: string) {
  const index = process.argv.indexOf('--' + name);
  return index < 0 ? undefined : process.argv[index + 1];
}
const id = option('id');
if (!id || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))
  throw new Error(
    'Usage: npm run frontend:visual -- --id <managed-id> --origin <public-https-origin> [--plan]',
  );
const requestedOrigins = process.argv.flatMap((value, index, all) =>
  value === '--origin' ? [visualOriginSchema.parse(all[index + 1]?.replace(/\/$/, '') ?? '')] : [],
);
if (!requestedOrigins.length) throw new Error('Pass at least one --origin <public-https-origin>.');
const directory = await serviceDirectory();
const current = await serviceCall(directory, 'connections.get', { id });
const reconnectArgs = [
      '--host', current.profile.node.host,
      '--port', String(current.profile.node.port ?? 22),
      '--user', current.profile.node.username,
      '--execution-user', current.profile.node.execution_user ?? current.profile.node.username,
      '--remote-root', current.profile.node.remote_root,
      '--remote-node', current.profile.node.remote_node,
      '--remote-claude', current.profile.node.remote_claude,
      ...(option('claude-settings') ? ['--claude-settings', option('claude-settings')!] : []),
];
frontendRemoteOptions(reconnectArgs); // Validate before stopping the current connection.
const recover = process.argv.includes('--recover');
if ((!current.available || current.status?.state !== 'ready') && !recover)
  throw new Error('The existing managed connection must be ready before migration.');
if (recover && (current.worker_alive || current.available || current.desired !== 'stopped'))
  throw new Error('Recovery requires the failed connection to be stopped first.');
requireFrontendService(await serviceCall(directory, 'service.status'), requestedOrigins);
const root = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(await fs.readFile(current.profile.host_config_file, 'utf8'));
const visualOrigins = [
  ...new Set<string>([
    ...(config.grants.find((grant: { id: string }) => grant.id === current.profile.grant_id)
      ?.visual_origins ?? []),
    ...requestedOrigins,
  ]),
];
if (visualOrigins.length > 8)
  throw new Error('A visual grant supports at most eight explicit origins.');
const workspace = path.resolve(config.workspace.root);
await validateFreshFrontend(workspace);
const remote = current.profile.remote_directory as string;
const identity = frontendProjectIdentity(
  workspace,
  current.profile.node.host,
  current.profile.node.remote_root,
);
if ((await readFrontendProject(identity)) !== remote)
  throw new Error('Managed connection is not bound to the expected Claude project directory.');
const known = await fs.readFile(path.join(os.homedir(), '.ssh/known_hosts'), 'utf8');
if (trustedFingerprint(known, (current.profile.node.port ?? 22) === 22 ? current.profile.node.host : '[' + current.profile.node.host + ']:' + current.profile.node.port) !== current.profile.node.host_key_sha256)
  throw new Error('Pinned SSH host key differs from the managed connection.');
const bundle = await fs.readFile(path.join(root, 'dist/remote/crossnode-mcp.mjs'));
const manifest = JSON.parse(
  await fs.readFile(path.join(root, 'dist/remote/manifest.json'), 'utf8'),
);
if (
  !manifest.artifacts.some(
    (item: { filename: string; sha256: string }) =>
      item.filename === 'crossnode-mcp.mjs' &&
      item.sha256 === createHash('sha256').update(bundle).digest('hex'),
  )
)
  throw new Error('Remote MCP bundle is stale. Run npm run build:remote first.');
if (process.argv.includes('--plan')) {
  console.log(
    JSON.stringify(
      {
        old_connection: id,
        workspace,
        remote_directory: remote,
        visual_origins: visualOrigins,
        old_grant_revoked: false,
        old_connection_will_stop: true,
        same_claude_project: true,
        model_restarted: false,
        password_required: true,
        recovering_stopped_connection: recover,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}
if (!process.stdin.isTTY)
  throw new Error('Run in a local interactive terminal for hidden SSH input.');
let password = await new Promise<string>((resolve, reject) => {
  process.stdout.write('SSH password (hidden, memory only): ');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  let value = '';
  const receive = (chunk: string) => {
    for (const char of chunk) {
      if (char === '\r' || char === '\n' || char === '\u0003') {
        process.stdin.off('data', receive);
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write('\n');
        if (char === '\u0003' || !value)
          reject(new Error('Cancelled before changing the connection.'));
        else resolve(value);
        value = '';
        return;
      }
      if (char === '\b' || char === '\u007f') value = value.slice(0, -1);
      else if (char >= ' ') value += char;
    }
  };
  process.stdin.on('data', receive);
});
const last = await serviceCall(directory, 'connections.get', { id });
if (
  (!last.available && !recover) ||
  last.revision !== current.revision ||
  (recover && (last.worker_alive || last.desired !== 'stopped'))
)
  throw new Error('Connection changed during preflight; no connection was stopped.');
let stopped = false;
try {
  await serviceCall(directory, 'connections.stop', { id });
  stopped = true;
  const child = fork(
    fileURLToPath(new URL('connect-frontend.ts', import.meta.url)),
    [
      ...reconnectArgs,
      '--fresh',
      '--managed',
      '--workspace',
      workspace,
      ...(config.frontend_preview ? ['--browser'] : []),
      ...visualOrigins.flatMap((origin) => ['--visual-origin', origin]),
      '--ipc-auth',
    ],
    { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
  );
  let stdout = '',
    stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout = (stdout + chunk.toString()).slice(-12000);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4000);
  });
  child.on('message', (message: unknown) => {
    if ((message as { phase?: string })?.phase === 'credentials-required')
      child.send({ type: 'ssh-credentials', password });
  });
  const exit = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Visual connection migration timed out.'));
    }, 300000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  if (exit !== 0) throw new Error('New managed connection failed: ' + stderr.slice(-600));
  const ready = stdout
    .split(/\r?\n/)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .find((item) => item?.status === 'managed-ready');
  if (!ready || ready.workspace !== workspace || !ready.remote_mcp_checked)
    throw new Error('New connection did not confirm its workspace and MCP probe.');
  const oldGrantRevoked = await serviceCall(directory, 'connections.revoke', { id }).then(
    () => true,
    () => false,
  );
  console.log(
    JSON.stringify({
      status: 'visual-ready',
      old_connection: id,
      new_connection: ready.connection_id,
      workspace,
      remote_directory: remote,
      visual_origins: visualOrigins,
      launch_command: ready.launch_command,
      bridge_verified: true,
      old_grant_revoked: oldGrantRevoked,
      model_restarted: false,
      image_model_verified: false,
    }),
  );
} catch (error) {
  if (stopped && !recover) {
    try {
      await serviceCall(directory, 'connections.start', { id, credentials: { password } });
      console.error(
        'Migration failed; attempted to restart the old connection. Check its current status.',
      );
    } catch {
      console.error(
        'Migration failed and the old connection could not be restarted automatically.',
      );
    }
  }
  throw error;
} finally {
  password = '';
}
