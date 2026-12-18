import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, writeFile, readFile, rename, rm, realpath } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MobileRelay, relayUrl } from '../packages/coordinator/src/mobile-relay.ts';
import { mobileRelayScript } from '../packages/coordinator/src/mobile-relay-script.ts';
import type { MobileConfig } from '../packages/coordinator/src/mobile-access.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return addr.port;
}
async function close(server: Server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
async function until(check: () => boolean | Promise<boolean>) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > 6000) assert.fail('Timed out waiting for relay state');
    await delay(20);
  }
}
const config: MobileConfig = {
  enabled: true,
  mode: 'relay_http',
  prefix: 'phone',
  public_host: '127.0.0.1',
  node_id: 'ssh',
  listen_port: 32812,
  tls_cert_path: '',
  tls_key_path: '',
};
async function boot(t: TestContext, mode: MobileConfig['mode']) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'crossnode-mobile-relay-'));
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  await writeFile(path.join(dir, 'relay.cjs'), mobileRelayScript);
  await writeFile(path.join(dir, 'config.json'), JSON.stringify({ ...config, mode, listen_port: port }));
  const relay = spawn(process.execPath, [path.join(dir, 'relay.cjs'), 'test-hash'], {
    cwd: dir,
    windowsHide: true,
    stdio: 'ignore',
  });
  t.after(async () => {
    if (relay.exitCode === null && relay.signalCode === null) {
      const done = once(relay, 'exit');
      relay.kill();
      await done;
    }
    assert.equal(await realpath(dir), path.resolve(dir));
    assert.equal(path.dirname(dir), await realpath(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('crossnode-mobile-relay-'));
    await rm(dir, { recursive: true, force: true });
  });
  await until(
    async () => (await readFile(path.join(dir, 'relay.hash'), 'utf8').catch(() => '')) === 'test-hash',
  );
  assert.equal(Number(await readFile(path.join(dir, 'relay.pid'), 'utf8')), relay.pid);
  const setUpstream = async (port: number) => {
    await writeFile(path.join(dir, 'upstream.tmp'), String(port));
    await rename(path.join(dir, 'upstream.tmp'), path.join(dir, 'upstream'));
  };
  return { setUpstream, url: `http://127.0.0.1:${port}/` };
}

test('standalone HTTP relay rejects wrong prefixes, streams SSE, overwrites spoofed forwarding and follows atomic upstream changes', async (t) => {
  const relay = await boot(t, 'relay_http');
  let hits = 0;
  const target = createServer((req, res) => {
    hits++;
    if (req.url === '/phone/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: changed\ndata: {}\n\n');
      return;
    }
    if (req.url === '/phone/healthz') {
      res.end('ok');
      return;
    }
    res.setHeader('X-Protocol', req.headers['x-forwarded-proto']!);
    res.setHeader('X-Client', req.headers['x-forwarded-for']!);
    res.setHeader('X-Host', req.headers.host!);
    req.pipe(res);
  });
  t.after(() => close(target));
  const redirect = await fetch(relay.url + 'phone?open=1', { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), '/phone/?open=1');
  const unavailable = await fetch(relay.url + 'phone/healthz');
  assert.equal(unavailable.status, 502);
  assert.match(await unavailable.text(), /电脑端 Crossnode 当前未连接/);
  await relay.setUpstream(await listen(target));
  for (const route of ['', 'phone-other/', 'api/v1/rpc']) {
    const r = await fetch(relay.url + route);
    assert.equal(r.status, 404);
    assert.match(await r.text(), /手机访问 扫码打开/);
  }
  assert.equal(hits, 0);
  const echo = await fetch(relay.url + 'phone/api/pair/redeem', {
    method: 'POST',
    body: '{"code":"12345678"}',
    headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': 'fake' },
  });
  assert.equal(echo.headers.get('x-protocol'), 'http');
  assert.equal(echo.headers.get('x-client'), '127.0.0.1');
  assert.equal(echo.headers.get('x-host'), new URL(relay.url).host);
  assert.equal(await echo.text(), '{"code":"12345678"}');
  const stream = await fetch(relay.url + 'phone/api/events', { signal: AbortSignal.timeout(5000) });
  assert.equal(stream.headers.get('x-accel-buffering'), 'no');
  const reader = stream.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: changed/);
  await reader.cancel();
  assert.equal(await (await fetch(relay.url + 'phone/healthz')).text(), 'ok');
  const replacement = createServer((_, res) => {
    res.end('changed');
  });
  t.after(() => close(replacement));
  await relay.setUpstream(await listen(replacement));
  assert.equal(await (await fetch(relay.url + 'phone/healthz')).text(), 'changed');
  await close(replacement);
  assert.equal((await fetch(relay.url + 'phone/healthz')).status, 502);
});

test('external reverse proxy mode preserves HTTPS, original host and forwarding chain', async (t) => {
  const relay = await boot(t, 'relay_reverse_proxy');
  const target = createServer((req, res) => res.end(JSON.stringify(req.headers)));
  t.after(() => close(target));
  await relay.setUpstream(await listen(target));
  const r = await fetch(relay.url + 'phone/', {
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.5' },
  });
  const data = await r.json();
  assert.equal(data['x-forwarded-proto'], 'https');
  assert.equal(data['x-forwarded-for'], '192.0.2.5, 127.0.0.1');
  assert.equal(data.host, new URL(relay.url).host);
  assert.equal(
    relayUrl(
      { ...config, mode: 'relay_reverse_proxy', public_host: 'https://phone.example:9443' },
      'ssh.example',
    ),
    'https://phone.example:9443/phone/',
  );
  assert.equal(
    relayUrl({ ...config, mode: 'relay_https', public_host: '' }, 'ssh.example'),
    'https://ssh.example:32812/phone/',
  );
});

function remote(error?: string) {
  let connects = 0,
    closed = 0;
  const scripts: string[] = [];
  const forwards: number[][] = [];
  let lost = () => {};
  const nodes = {
    config: () => ({
      id: 'ssh',
      host: 'example.invalid',
      port: 22,
      username: 'user',
      remote_node: '/opt/cns/node',
    }),
    ensureConnected: async () => {
      connects++;
      if (error) throw Object.assign(Error(error), { code: error });
    },
    client: () => ({
      exec: (command: string, callback: (err: null, stream: EventEmitter) => void) => {
        scripts.push(command);
        const channel = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
        callback(null, channel);
        queueMicrotask(() => {
          const output = command.includes('uname -m')
            ? '/home/user/.crossnode/mobile-relay\nx86_64\n/opt/cns/node'
            : command.includes('setsid nohup')
              ? 'ready'
              : '';
          channel.emit('data', Buffer.from(output));
          channel.emit('close', 0);
        });
      },
    }),
    forward: async (_: string, local: number, remote: number, opts: { on_disconnect: () => void }) => {
      forwards.push([local, remote]);
      lost = opts.on_disconnect;
      return {
        remotePort: 45000 + forwards.length,
        close: async () => {
          closed++;
        },
      };
    },
  } as unknown as Nodes;
  return { nodes, scripts, forwards, lost: () => lost(), connects: () => connects, closed: () => closed };
}

test('deployment reuses SSH selection and dynamic ports; failed Internet check does not stop the tunnel', async (t) => {
  const f = remote();
  const relay = new MobileRelay();
  t.after(() => relay.close());
  const probe = createServer((_, res) => {
    res.writeHead(502);
    res.end();
  });
  const listen_port = await listen(probe);
  t.after(() => close(probe));
  relay.start(f.nodes, { ...config, listen_port }, 34999);
  await until(() => relay.status.check.includes('放行'));
  assert.equal(relay.status.state, 'running');
  assert.deepEqual(f.forwards, [[34999, 0]]);
  assert.ok(f.scripts.some((script) => script.includes('setsid nohup') && script.includes('relay.hash')));
  assert.ok(f.scripts.some((script) => script.includes('45001') && script.includes('mv -f')));
  f.lost();
  await until(() => relay.status.state === 'reconnecting');
  await until(() => relay.status.state === 'running');
  assert.equal(f.connects(), 2);
  assert.deepEqual(f.forwards, [
    [34999, 0],
    [34999, 0],
  ]);
  assert.ok(f.scripts.some((script) => script.includes('45002') && script.includes('mv -f')));
  await relay.close();
  assert.equal(f.closed(), 2);
});

test('reconnect stops for credential rejection, changed or revoked keys, manual stop and forwarding refusal', async () => {
  for (const code of [
    'SSH_AUTH_FAILED',
    'SSH_HOST_KEY_MISMATCH',
    'SSH_HOST_KEY_REVOKED',
    'NODE_STOPPED',
    'forwarding',
  ]) {
    const f = remote(code === 'forwarding' ? undefined : code);
    if (code === 'forwarding')
      f.nodes.forward = async () => {
        throw Error('Unable to bind to 127.0.0.1:0');
      };
    const relay = new MobileRelay();
    try {
      relay.start(f.nodes, config, 30123);
      await until(() => relay.status.state === 'error');
      assert.equal(f.connects(), 1);
      if (code === 'forwarding') assert.match(relay.status.message, /AllowTcpForwarding/);
      assert.match(relay.status.message, /重新启用/);
    } finally {
      await relay.close();
    }
  }
});
