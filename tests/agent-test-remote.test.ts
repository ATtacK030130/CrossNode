import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import ssh2 from 'ssh2';
import type { Connection, ServerChannel, SFTPWrapper } from 'ssh2';
import { AgentConnectionTests } from '../packages/coordinator/src/agent-connection-tests.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { sshPoolPolicySchema } from '../packages/coordinator/src/ssh-pool.ts';

const terminal = new Set(['succeeded', 'failed', 'unknown', 'cancelled']);
const remoteRoot = '/fixture';
const syntheticCli = path.resolve('tests/fixtures/agent-connection-cli.mjs');
const status = ssh2.utils.sftp.STATUS_CODE;

async function until<T>(read: () => T | Promise<T>, ready: (value: T) => boolean) {
  const deadline = Date.now() + 15000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  throw new Error('Loopback SSH test did not reach the expected state.');
}

/**
 * Real encrypted SSH channels and SFTP file writes, with a small filesystem adapter
 * in place of a Linux server. The uploaded runner is executed unchanged. Only its
 * executable reference is mapped to the local synthetic CLI's Node runtime.
 */
async function loopback(t: TestContext, forceRunnerExitOne = false) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-test-ssh-'));
  const remoteDirectory = path.join(directory, 'remote');
  await fs.mkdir(remoteDirectory);
  const db = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
  const nodes = new Nodes(db);
  const tests = new AgentConnectionTests(db, nodes, path.join(directory, 'agent-tests'));
  const connections = new Set<Connection>();
  const children = new Set<ChildProcessWithoutNullStreams>();
  const failures: unknown[] = [];
  const commands: string[] = [];
  const removed: string[] = [];
  const uploaded = new Map<string, Buffer>();
  const runnerFrames: Record<string, unknown>[] = [];
  const inputNonces: string[] = [];
  let runnerStarts = 0;
  let authenticatedConnections = 0;
  let connectionCloses = 0;
  let sftpStarts = 0;
  let sftpCloses = 0;
  const password = randomBytes(24).toString('hex');
  const keys = ssh2.utils.generateKeyPairSync('ed25519');
  const parsed = ssh2.utils.parseKey(keys.private);
  if (parsed instanceof Error) throw parsed;
  const publicKey = (Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH();
  const fingerprint =
    'SHA256:' + createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '');
  const localPath = (remote: string) => {
    const relative = path.posix.relative(remoteRoot, remote);
    assert.ok(
      remote.startsWith(remoteRoot + '/') && relative && !relative.startsWith('..'),
      'Fixture paths must stay beneath the mapped remote root.',
    );
    const local = path.join(remoteDirectory, ...relative.split('/'));
    assert.ok(!path.relative(remoteDirectory, local).startsWith('..'));
    return local;
  };
  const sftpSession = (sftp: SFTPWrapper) => {
    sftpStarts++;
    let nextHandle = 0;
    const handles = new Map<number, { file: FileHandle; filename: string }>();
    const reply = (request: number, operation: () => Promise<void>) => {
      void operation().catch((error: NodeJS.ErrnoException) => {
        if (!['ENOENT', 'ENOTEMPTY'].includes(error.code ?? '')) failures.push(error);
        sftp.status(request, error.code === 'ENOENT' ? status.NO_SUCH_FILE : status.FAILURE);
      });
    };
    sftp.on('OPEN', (request: number, filename: string, flags: number) => {
      reply(request, async () => {
        assert.equal(ssh2.utils.sftp.flagsToString(flags), 'w');
        const file = await fs.open(localPath(filename), 'w', 0o600);
        const handle = Buffer.alloc(4);
        handle.writeUInt32BE(nextHandle);
        handles.set(nextHandle++, { file, filename });
        sftp.handle(request, handle);
      });
    });
    sftp.on('WRITE', (request: number, handle: Buffer, offset: number, data: Buffer) => {
      reply(request, async () => {
        const entry = handles.get(handle.readUInt32BE());
        assert.ok(entry);
        const written = await entry.file.write(data, 0, data.length, offset);
        assert.equal(written.bytesWritten, data.length);
        sftp.status(request, status.OK);
      });
    });
    sftp.on('CLOSE', (request: number, handle: Buffer) => {
      reply(request, async () => {
        const key = handle.readUInt32BE();
        const entry = handles.get(key);
        assert.ok(entry);
        handles.delete(key);
        await entry.file.close();
        const filename = localPath(entry.filename);
        const bytes = await fs.readFile(filename);
        uploaded.set(entry.filename, bytes);
        if (entry.filename.endsWith('/input.json')) {
          const input = JSON.parse(bytes.toString('utf8'));
          assert.equal(input.profile.executable, '/fixture/claude');
          assert.deepEqual(input.profile.executable_args, [syntheticCli]);
          assert.match(input.nonce, /^[a-f0-9]{48}$/);
          inputNonces.push(input.nonce);
          // The nonce, flags, time budget and profile settings are never fabricated.
          input.profile.executable = process.execPath;
          await fs.writeFile(filename, JSON.stringify(input), { mode: 0o600 });
        }
        sftp.status(request, status.OK);
      });
    });
    sftp.on('REMOVE', (request: number, filename: string) => {
      reply(request, async () => {
        await fs.unlink(localPath(filename));
        removed.push(filename);
        sftp.status(request, status.OK);
      });
    });
    sftp.on('RMDIR', (request: number, filename: string) => {
      reply(request, async () => {
        await fs.rmdir(localPath(filename));
        removed.push(filename);
        sftp.status(request, status.OK);
      });
    });
    sftp.on('error', (error: Error) => failures.push(error));
    sftp.once('close', () => {
      sftpCloses++;
      for (const entry of handles.values()) void entry.file.close();
    });
  };
  const execute = async (stream: ServerChannel, command: string) => {
    commands.push(command);
    const args = [...command.matchAll(/'([^']*)'/g)].map((match) => match[1]);
    if (command.startsWith('mkdir -p -- ')) {
      assert.equal(args[0], remoteRoot);
      assert.equal(args.length, 2);
      await fs.mkdir(localPath(args[1]), { mode: 0o700 });
      stream.exit(0);
      stream.end();
      return;
    }
    if (command === "exec '/fixture/ping'") {
      stream.write('SHARED_SSH_STILL_CONNECTED');
      stream.exit(0);
      stream.end();
      return;
    }
    let localArgs: string[];
    let cwd = remoteDirectory;
    const isRunner = args[0] === '/usr/bin/node';
    if (isRunner) {
      assert.equal(args.length, 3);
      assert.ok(args[1].endsWith('/runner.mjs'));
      assert.ok(args[2].endsWith('/input.json'));
      localArgs = args.slice(1).map(localPath);
      cwd = path.dirname(localArgs[1]);
      runnerStarts++;
      assert.deepEqual(
        await fs.readFile(localArgs[0]),
        await fs.readFile(path.resolve('dist/remote/crossnode-agent-test.mjs')),
        'The SSH exec must run the exact SFTP-uploaded bundle.',
      );
    } else {
      assert.deepEqual(args, ['/fixture/claude', syntheticCli, '--version']);
      localArgs = [syntheticCli, '--version'];
    }
    const child = spawn(process.execPath, localArgs, {
      cwd,
      env: { ...process.env, AGENT_TEST_FIXTURE_MODE: 'success' },
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    children.add(child);
    child.stdin.on('error', () => {});
    child.on('error', (error) => failures.push(error));
    let output = '';
    child.stdout.on('data', (bytes: Buffer) => {
      if (isRunner) output += bytes.toString('utf8');
      stream.write(bytes);
    });
    child.stderr.on('data', (bytes: Buffer) => stream.stderr.write(bytes));
    stream.pipe(child.stdin);
    stream.once('close', () => {
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) child.kill();
    });
    child.once('close', (code) => {
      children.delete(child);
      if (isRunner)
        for (const line of output.trim().split('\n')) runnerFrames.push(JSON.parse(line));
      stream.exit(isRunner && forceRunnerExitOne ? 1 : (code ?? 1));
      stream.end();
    });
  };
  const server = new ssh2.Server({ hostKeys: [keys.private] }, (connection) => {
    connections.add(connection);
    connection.on('error', (error: Error) => failures.push(error));
    connection.on('authentication', (context) => {
      if (
        context.method === 'password' &&
        context.username === 'fixture' &&
        context.password === password
      )
        context.accept();
      else context.reject();
    });
    connection.on('ready', () => {
      authenticatedConnections++;
      connection.on('session', (accept) => {
        const session = accept();
        session.on('sftp', (acceptSftp) => sftpSession(acceptSftp()));
        session.on('exec', (acceptExec, _reject, info) => {
          const stream = acceptExec();
          stream.on('error', (error: Error) => failures.push(error));
          void execute(stream, info.command).catch((error) => {
            failures.push(error);
            stream.exit(1);
            stream.end();
          });
        });
      });
    });
    connection.once('close', () => {
      connections.delete(connection);
      connectionCloses++;
    });
  });
  server.on('error', (error: Error) => failures.push(error));
  t.after(async () => {
    await tests.close();
    nodes.close();
    for (const connection of connections) connection.end();
    for (const child of children) child.kill();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-test-ssh-'));
    await fs.rm(directory, { recursive: true });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  nodes.register({
    id: 'loopback-ssh',
    name: 'Synthetic loopback SSH only',
    host: '127.0.0.1',
    port: address.port,
    username: 'fixture',
    host_key_sha256: fingerprint,
    remote_root: remoteRoot,
    remote_node: '/usr/bin/node',
    remote_claude: '/fixture/claude',
  });
  await nodes.connect('loopback-ssh', { password });
  const input = {
    id: forceRunnerExitOne ? 'runner-bad-exit' : 'remote-nonce-roundtrip',
    profile: {
      provider: 'claude' as const,
      node_id: 'loopback-ssh',
      executable_args: [syntheticCli],
    },
    mode: 'inference' as const,
    confirm_model_call: true,
    timeout_ms: 10000,
  };
  return {
    tests,
    nodes,
    db,
    remoteDirectory,
    commands,
    removed,
    uploaded,
    runnerFrames,
    inputNonces,
    failures,
    input,
    counts: () => ({
      authenticatedConnections,
      connectionCloses,
      sftpStarts,
      sftpCloses,
      runnerStarts,
    }),
  };
}

for (const forceBadExit of [false, true]) {
  test(
    forceBadExit
      ? 'Real loopback SSH rejects a successful runner JSON with a nonzero transport exit'
      : 'Real loopback SSH and SFTP execute the uploaded nonce runner, clean all files and preserve shared SSH',
    { timeout: 30000 },
    async (t) => {
      const f = await loopback(t, forceBadExit);
      const originalClient = f.nodes.client('loopback-ssh');
      await f.tests.start(f.input);
      const result = await until(
        () => f.tests.get(f.input.id),
        (record) => terminal.has(record.state),
      );
      assert.deepEqual(f.failures, []);
      const runnerResult = f.runnerFrames.find((frame) => frame.kind === 'agent_test.result');
      assert.ok(runnerResult);
      assert.equal(runnerResult.status, 'succeeded');
      assert.equal(runnerResult.model_response_verified, true);
      assert.equal(runnerResult.tool_calls, 0);
      assert.equal(f.inputNonces.length, 1);
      assert.equal(
        runnerResult.response_sha256,
        'sha256:' + createHash('sha256').update(f.inputNonces[0]).digest('hex'),
      );
      assert.equal(result.state, forceBadExit ? 'unknown' : 'succeeded');
      assert.equal(result.reason, forceBadExit ? 'TEST_RESULT_UNCONFIRMED' : null);
      assert.equal(result.model_response_verified, !forceBadExit);
      assert.equal(result.model_call_attempted, true);
      assert.equal(result.resolved_executable, '/fixture/claude');
      assert.equal(result.executable_source, 'node');
      assert.equal(result.configuration_saved, false);
      assert.equal(result.project_access, false);
      assert.equal(result.tools_enabled, false);
      assert.equal(result.cleanup_complete, true);
      assert.deepEqual(await fs.readdir(f.remoteDirectory), []);
      assert.equal(f.uploaded.size, 2);
      assert.equal(
        f.removed.length,
        5,
        'Input, runner, MCP config, tool marker and directory removed.',
      );
      assert.doesNotMatch(
        JSON.stringify(result),
        /PRIVATE_TEST_SECRET_MUST_NOT_LEAK|CROSSNODE_CONNECTION_TEST_NONCE|response_sha256/,
      );
      assert.equal((await f.tests.start(f.input)).state, result.state);
      assert.equal(f.counts().runnerStarts, 1, 'An identical request never launches again.');
      await until(f.counts, (counts) => counts.sftpCloses === 1);
      // Nodes may open an additional pooled transport for bulk SFTP.
      const transportCount = f.counts().authenticatedConnections;
      assert.ok(
        transportCount >= 1 && transportCount <= sshPoolPolicySchema.parse({}).max_connections,
      );
      assert.equal(f.counts().connectionCloses, 0);
      assert.equal(f.nodes.client('loopback-ssh'), originalClient);
      const ping = await f.nodes.exec('loopback-ssh', "exec '/fixture/ping'");
      let pingOutput = '';
      ping.on('data', (bytes: Buffer) => (pingOutput += bytes.toString('utf8')));
      const pingExit = await new Promise<number | null>((resolve, reject) => {
        ping.once('error', reject);
        ping.once('close', (code: number | null) => resolve(code));
      });
      assert.equal(pingExit, 0);
      assert.equal(pingOutput, 'SHARED_SSH_STILL_CONNECTED');
      assert.equal(f.counts().authenticatedConnections, transportCount);
      assert.deepEqual(f.failures, []);
      assert.equal(
        f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_sessions'").get(),
        undefined,
      );
    },
  );
}
