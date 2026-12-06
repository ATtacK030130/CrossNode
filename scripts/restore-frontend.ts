// Restore the same capability, operation database and remote loopback endpoint.
// The detached worker never receives credentials through argv or disk.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Nodes, shellQuote } from '../packages/coordinator/src/nodes.ts';
import { Host, readConfig } from '../packages/p0-host/src/host.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { trustedFingerprint } from './frontend-connection.ts';

const base =
  process.env.CROSSNODE_RECOVERY_DIR ??
  path.join(os.tmpdir(), 'crossnode-frontend-recovery');
const remote = '/home/dev/crossnode-backend-20261024/frontend-dd283eb4-ecfc-4ae2-be1f-09909573ed80';
const readyFile = path.join(base, 'recovery-ready.json');

async function hiddenPassword(): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('Interactive terminal required.');
  process.stdout.write('SSH password (hidden, memory only): ');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = '';
    const read = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0003') {
          process.stdin.off('data', read);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write('\n');
          if (char === '\u0003' || !value) reject(new Error('Cancelled.'));
          else resolve(value);
          value = '';
          return;
        }
        if (char === '\b' || char === '\u007f') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    process.stdin.on('data', read);
  });
}

async function worker() {
  const credentials = await new Promise<{ password: string }>((resolve) =>
    process.once('message', resolve),
  );
  const config = await readConfig(path.join(base, 'host.json'));
  const known = await fs.readFile(path.join(os.homedir(), '.ssh/known_hosts'), 'utf8');
  const db = new DatabaseSync(path.join(base, 'recovery-control.sqlite'));
  const nodes = new Nodes(db);
  if (!nodes.list().length)
    nodes.register({
      id: 'recovery',
      name: 'Existing frontend recovery',
      host: '203.0.113.10',
      username: 'root',
      execution_user: 'dev',
      host_key_sha256: trustedFingerprint(known, '203.0.113.10'),
      remote_root: '/home/dev/crossnode-backend-20261024',
      remote_claude: '/home/dev/.local/bin/claude',
    });
  let host: Host | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = async (reason: string) => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    // A dropped tunnel must not silently revoke the capability needed to resume
    // the same session; expiry remains enforced and its endpoint is loopback only.
    await fs.writeFile(
      readyFile,
      JSON.stringify({ status: 'stopped', reason, at: new Date().toISOString(), pid: process.pid }),
    );
    nodes.onDisconnect = () => {};
    nodes.close();
    await host?.close();
    db.close();
  };
  try {
    await nodes.connect('recovery', credentials);
    credentials.password = '';
    const sftp = await nodes.sftp('recovery');
    const readRemote = (name: string) =>
      new Promise<Buffer>((resolve, reject) =>
        sftp.readFile(remote + '/' + name, (error, bytes) =>
          error ? reject(new Error('Remote recovery configuration unavailable.')) : resolve(bytes),
        ),
      );
    const bridge = JSON.parse((await readRemote('bridge.json')).toString());
    const tokenBytes = await readRemote('capability.token');
    const token = tokenBytes.toString().trim();
    tokenBytes.fill(0);
    if (tokenHash(token) !== config.grants.find((g) => g.id === 'frontend')?.token_hash)
      throw new Error('Capability binding mismatch.');
    const endpoint = new URL(bridge.endpoint);
    if (
      endpoint.protocol !== 'http:' ||
      endpoint.hostname !== '127.0.0.1' ||
      !endpoint.port ||
      endpoint.pathname !== '/' ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    )
      throw new Error('Remote endpoint binding invalid.');
    if (Date.parse(config.grants[0].expires_at) <= Date.now())
      throw new Error('Existing grant expired; explicit renewal required.');
    host = await Host.open(config);
    if (host.store.revoked('frontend')) throw new Error('Existing grant revoked.');
    const local = await host.listen();
    await nodes.forward('recovery', Number(new URL(local).port), Number(endpoint.port));
    sftp.end();
    // Execute the existing read-only probe as the same non-root user as Claude.
    const channel = await nodes.exec(
      'recovery',
      [
        'runuser',
        '-u',
        'dev',
        '--',
        '/usr/bin/node',
        remote + '/probe-frontend-mcp.mjs',
        remote + '/crossnode-mcp.mjs',
        remote + '/bridge.json',
      ]
        .map(shellQuote)
        .join(' '),
    );
    let output = '';
    channel.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4000);
    });
    channel.stderr.resume();
    const code = await new Promise<number>((resolve, reject) => {
      channel.once('error', reject);
      channel.once('close', resolve);
    });
    if (code !== 0 || !output.includes('CROSSNODE_MCP_CHECK_PASSED'))
      throw new Error('Remote MCP recovery probe failed.');
    const pending = host.store.db
      .prepare('SELECT id,status FROM operations WHERE grant_id=? AND key=?')
      .all('frontend', 'wb-tasks-v1');
    const tasksExists = await fs
      .access(path.join(config.workspace.root, 'packages/workbench/src/tasks.tsx'))
      .then(
        () => true,
        () => false,
      );
    const ready = {
      status: 'ready',
      pid: process.pid,
      at: new Date().toISOString(),
      expires_at: config.grants[0].expires_at,
      remote_mcp_checked: true,
      existing_session_endpoint_restored: true,
      pending_write: pending,
      tasks_exists: tasksExists,
    };
    await fs.writeFile(readyFile, JSON.stringify(ready, null, 2));
    console.log(JSON.stringify(ready));
    process.send?.(ready);
    nodes.onDisconnect = () => {
      void stop('ssh-disconnected');
    };
    process.once('SIGTERM', () => void stop('terminated'));
    process.once('SIGINT', () => void stop('interrupted'));
    timer = setTimeout(
      () => void stop('expired'),
      Date.parse(config.grants[0].expires_at) - Date.now(),
    );
  } catch {
    credentials.password = '';
    process.send?.({
      status: 'failed',
      message: 'Recovery failed; inspect the local status file. No model was called.',
    });
    await stop('recovery-failed');
    process.exitCode = 1;
  }
}

async function launch() {
  const previous = await fs.readFile(readyFile, 'utf8').then(JSON.parse, () => null);
  if (previous?.status === 'ready') {
    try {
      process.kill(previous.pid, 0);
      throw new Error('Recovery worker already running.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  let password = await hiddenPassword();
  const log = await fs.open(path.join(base, 'recovery.log'), 'a');
  const child = fork(fileURLToPath(import.meta.url), ['--worker'], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log.fd, log.fd, 'ipc'],
  });
  const result = await new Promise<unknown>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('Recovery startup timed out.'));
    }, 45000);
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('Recovery worker exited before ready.'));
    });
    child.once('message', (message) => {
      clearTimeout(timeout);
      resolve(message);
    });
    child.send({ password });
    password = '';
  });
  child.disconnect();
  child.unref();
  await log.close();
  console.log(JSON.stringify(result));
}
await (process.argv.includes('--worker') ? worker() : launch()).catch(() => {
  console.error('Recovery launcher failed. Credentials were not persisted.');
  process.exitCode = 1;
});
