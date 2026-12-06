import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash, generateKeyPairSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import ssh2 from 'ssh2';
import { Nodes, remoteCommand, windowsFramedNodeStdinCommand } from '../packages/coordinator/src/nodes.ts';
import { NodeTelemetry } from '../packages/coordinator/src/node-telemetry.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';

test('Owner telemetry RPC exposes disconnected state, validates paging and remains unavailable to preview or Agent identities', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-telemetry-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host);
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-telemetry-api-'));
    await fs.rm(directory, { recursive: true });
  });
  server.backend.nodes.register({
    id: 'server',
    name: 'Fixture',
    host: '127.0.0.1',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    remote_root: '/fixture',
    remote_claude: '/fixture/claude',
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const headers = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    origin: launch.endpoint,
    'Content-Type': 'application/json',
    'X-Crossnode-Control': '1',
  };
  const rpc = async (method: string, params: unknown, authenticated = true) =>
    fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: { ...headers, cookie: authenticated ? headers.cookie : '' },
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
  const result = await (await rpc('nodes.telemetry.get', { node_id: 'server' })).json();
  assert.equal(result.ok, true);
  assert.equal(result.data.status, 'disconnected');
  assert.equal(result.data.snapshot, null);
  assert.equal(
    (await (await rpc('nodes.telemetry.history', { node_id: 'server' })).json()).data.items.length,
    0,
  );
  assert.equal(
    (await (await rpc('nodes.telemetry.history', { node_id: 'server', limit: 121 })).json()).error
      .code,
    'INVALID_REQUEST',
  );
  assert.equal((await rpc('nodes.telemetry.get', { node_id: 'server' }, false)).status, 401);
  for (const method of ['nodes.telemetry.get', 'nodes.telemetry.history'])
    assert.throws(
      () => previewRpcGuard(fixture.config.workspace.id, method, { node_id: 'server' }),
      { code: 'SCOPE_DENIED' },
    );
  assert.equal(server.backend.capabilities().features.node_hardware_telemetry, true);
  assert.equal(host.store.operationCount(), 0);
});

test('Exact portable collector runs through encrypted loopback SSH without SFTP or model calls and preserves the shared connection', async (t) => {
  const db = new DatabaseSync(':memory:'),
    nodes = new Nodes(db),
    telemetry = new NodeTelemetry(nodes);
  const keys = ssh2.utils.generateKeyPairSync('ed25519');
  const parsed = ssh2.utils.parseKey(keys.private);
  if (parsed instanceof Error) throw parsed;
  const publicKey = (Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH();
  const connections = new Set<ssh2.Connection>();
  let authenticated = 0,
    sftp = 0,
    execs = 0;
  const script = await fs.readFile('dist/remote/crossnode-node-telemetry.mjs', 'utf8');
  let expected = '';
  const failures: unknown[] = [];
  const server = new ssh2.Server({ hostKeys: [keys.private] }, (connection) => {
    connections.add(connection);
    connection.once('close', () => connections.delete(connection));
    connection.on('error', (e) => failures.push(e));
    connection.on('authentication', (context) =>
      context.method === 'password' && context.password === 'fixture'
        ? context.accept()
        : context.reject(),
    );
    connection.on('ready', () => {
      authenticated++;
      connection.on('session', (accept) => {
        const session = accept();
        session.on('sftp', (_accept, reject) => {
          sftp++;
          reject();
        });
        session.on('exec', (accept, reject, info) => {
          execs++;
          if (info.command !== expected) {
            failures.push(new Error('Unexpected remote command'));
            reject();
            return;
          }
          const stream = accept();
          const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.once('close', (code) => {
            stream.exit(code ?? 1);
            stream.end();
          });
          child.once('error', (e) => {
            failures.push(e);
            stream.exit(1);
            stream.end();
          });
          stream.once('close', () => {
            if (child.exitCode === null) child.kill();
          });
        });
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await telemetry.close();
    nodes.close();
    for (const c of connections) c.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const config = {
    id: 'loopback',
    name: 'Fixture',
    host: '127.0.0.1',
    port: address.port,
    username: 'fixture',
    host_key_sha256:
      'SHA256:' + createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, ''),
    remote_root: '/fixture',
    remote_claude: '/fixture/claude',
  };
  nodes.register(config);
  expected = remoteCommand(nodes.config('loopback'), ['--input-type=module', '--eval', script]);
  await nodes.connect('loopback', { password: 'fixture' });
  const report = await telemetry.get('loopback');
  assert.equal(report.status, 'available');
  assert.ok(report.snapshot!.cpu.logical_processors > 0);
  assert.equal((await telemetry.get('loopback')).sequence, report.sequence);
  assert.equal(nodes.get('loopback').connected, true);
  assert.equal(authenticated, 1);
  assert.equal(execs, 1);
  assert.equal(sftp, 0);
  assert.deepEqual(failures, []);
});

for (const shell of ['cmd', 'powershell'] as const) {
  test(`Windows telemetry passes its exact collector on SSH stdin through real ${shell}`, { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const db = new DatabaseSync(':memory:'), nodes = new Nodes(db), telemetry = new NodeTelemetry(nodes);
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs1' }).toString();
    const parsed = ssh2.utils.parseKey(key);
    if (parsed instanceof Error) throw parsed;
    const publicKey = (Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH();
    const script = await fs.readFile('dist/remote/crossnode-node-telemetry.mjs', 'utf8');
    const connections = new Set<ssh2.Connection>(), failures: Error[] = [], received: Buffer[] = [];
    let command = '', calls = 0, sftp = 0;
    const server = new ssh2.Server({ hostKeys: [key] }, connection => {
      connections.add(connection);
      connection.once('close', () => connections.delete(connection));
      connection.on('error', error => failures.push(error));
      connection.on('authentication', ctx => ctx.method === 'password' && ctx.password === 'fixture' ? ctx.accept() : ctx.reject());
      connection.on('ready', () => connection.on('session', accept => {
        const session = accept();
        session.on('sftp', (_accept, reject) => { sftp++; reject(); });
        session.on('exec', (accept, _reject, info) => {
          calls++; command = info.command;
          const stream = accept();
          const executable = shell === 'cmd' ? process.env.ComSpec! : path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
          const args = shell === 'cmd' ? ['/d', '/s', '/c', command] : ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command];
          const child = spawn(executable, args, { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
          stream.on('data', (chunk: Buffer) => received.push(Buffer.from(chunk)));
          stream.pipe(child.stdin);
          child.stdin.on('error', () => {});
          child.stdout.pipe(stream, { end: false }); child.stderr.pipe(stream.stderr, { end: false });
          child.once('close', code => { stream.exit(code ?? 1); stream.end(); });
          child.once('error', error => { failures.push(error); stream.exit(1); stream.end(); });
          stream.once('close', () => { if (child.exitCode === null) child.kill(); });
        });
      }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      await telemetry.close(); nodes.close();
      for (const connection of connections) connection.end();
      await new Promise<void>(resolve => server.close(() => resolve())); db.close();
    });
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    nodes.register({ id: 'windows-loopback', name: 'Fixture', host: '127.0.0.1', port: address.port,
      username: 'fixture', host_key_sha256: 'SHA256:' + createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, ''),
      remote_platform: 'windows', remote_root: 'C:/Users/fixture/Crossnode', remote_node: process.execPath.replaceAll('\\', '/') });
    await nodes.connect('windows-loopback', { password: 'fixture' });
    const report = await telemetry.get('windows-loopback');
    assert.equal(report.status, 'available', `telemetry status: ${report.reason}`);
    assert.equal(report.snapshot!.system.platform, 'win32');
    assert.ok(report.snapshot!.cpu.logical_processors > 0);
    const framed = windowsFramedNodeStdinCommand(nodes.config('windows-loopback'), ['--input-type=module', '-'], script, 8000);
    assert.deepEqual(Buffer.concat(received), framed.payload, 'framed collector must arrive intact on SSH stdin');
    assert.equal(command, framed.command);
    assert.ok(command.length < 8191, 'Windows default shell accepts the command length');
    assert.equal(calls, 1); assert.equal(sftp, 0); assert.deepEqual(failures, []);
    assert.equal(nodes.get('windows-loopback').connected, true);
  });
}

test('Windows telemetry completes even when Win32-OpenSSH never delivers stdin EOF', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db), telemetry = new NodeTelemetry(nodes);
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs1' }).toString();
  const parsed = ssh2.utils.parseKey(key);
  if (parsed instanceof Error) throw parsed;
  const publicKey = (Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH();
  const connections = new Set<ssh2.Connection>(), failures: Error[] = [];
  const server = new ssh2.Server({ hostKeys: [key] }, connection => {
    connections.add(connection);
    connection.once('close', () => connections.delete(connection));
    connection.on('error', error => failures.push(error));
    connection.on('authentication', ctx => ctx.method === 'password' && ctx.password === 'fixture' ? ctx.accept() : ctx.reject());
    connection.on('ready', () => connection.on('session', accept => {
      const session = accept();
      session.on('exec', (acceptExec, _reject, info) => {
        const stream = acceptExec();
        const child = spawn(process.env.ComSpec!, ['/d', '/s', '/c', info.command], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
        // Deliberately withhold EOF on child.stdin to simulate Win32-OpenSSH dropping channel EOF.
        stream.pipe(child.stdin, { end: false });
        child.stdin.on('error', () => {});
        child.stdout.pipe(stream, { end: false }); child.stderr.pipe(stream.stderr, { end: false });
        child.once('close', code => { stream.exit(code ?? 1); stream.end(); });
        child.once('error', error => { failures.push(error); stream.exit(1); stream.end(); });
        stream.once('close', () => { if (child.exitCode === null) child.kill(); });
      });
    }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await telemetry.close(); nodes.close();
    for (const connection of connections) connection.end();
    await new Promise<void>(resolve => server.close(() => resolve())); db.close();
  });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  nodes.register({ id: 'windows-no-eof', name: 'Fixture', host: '127.0.0.1', port: address.port,
    username: 'fixture', host_key_sha256: 'SHA256:' + createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, ''),
    remote_platform: 'windows', remote_root: 'C:/Users/fixture/Crossnode', remote_node: process.execPath.replaceAll('\\', '/') });
  await nodes.connect('windows-no-eof', { password: 'fixture' });
  const report = await telemetry.get('windows-no-eof');
  assert.equal(report.status, 'available', `telemetry status: ${report.reason}`);
  assert.equal(report.snapshot!.system.platform, 'win32');
  assert.deepEqual(failures, []);
});
