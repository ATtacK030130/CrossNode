import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PublicBrowserProxy,
  publicBrowserAddress,
  publicBrowserTarget,
  type BrowserUpstream,
} from '../packages/coordinator/src/browser-network.ts';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { SharedBrowserProxy } from '../packages/coordinator/src/browser-shared-proxy.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';

const direct: BrowserUpstream = { source: 'direct', forTarget: () => null };
async function listen(server: http.Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as net.AddressInfo).port;
}
async function close(server: http.Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
function socket(port: number) {
  return new Promise<net.Socket>((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => resolve(sock));
    sock.once('error', reject);
  });
}
function auth(proxy: PublicBrowserProxy) {
  const p = proxy.settings();
  return 'Basic ' + Buffer.from(p.username + ':' + p.password).toString('base64');
}
async function request(proxy: PublicBrowserProxy, url: string, authorized = true) {
  const endpoint = new URL(proxy.settings().server);
  return new Promise<{ status: number; text: string; location?: string }>((resolve, reject) => {
    const outgoing = http.request(
      {
        host: endpoint.hostname,
        port: endpoint.port,
        path: url,
        headers: authorized ? { 'Proxy-Authorization': auth(proxy) } : {},
      },
      (res) => {
        const data: Buffer[] = [];
        res.on('data', (chunk) => data.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            text: Buffer.concat(data).toString(),
            location: res.headers.location,
          }),
        );
      },
    );
    outgoing.once('error', reject);
    outgoing.end();
  });
}

test('Public browser URL and address policy blocks local, reserved, credentials and active schemes', () => {
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '0.0.0.0',
    '100.64.0.1',
    '169.254.169.254',
    '198.18.1.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    '2001:db8::1',
    '2002:7f00:1::1',
  ])
    assert.equal(publicBrowserAddress(address), false, address);
  for (const address of [
    '1.1.1.1',
    '8.8.8.8',
    '140.82.112.3',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ])
    assert.equal(publicBrowserAddress(address), true, address);
  for (const url of [
    'file:///C:/secret',
    'data:text/html,secret',
    'javascript:alert(1)',
    'http://username:password@example.com',
    'http://127.1',
    'http://2130706433',
    'http://0x7f000001',
    'http://[::1]',
    'http://localhost',
    'http://device.local',
  ])
    assert.throws(() => publicBrowserTarget(url), { code: 'SCOPE_DENIED' }, url);
  assert.equal(publicBrowserTarget('https://github.com/openai').host, 'github.com');
  assert.equal(publicBrowserTarget('http://example.com').protocol, 'http:');
  assert.equal(publicBrowserTarget('wss://example.com/socket', undefined, true).protocol, 'wss:');
});

test('Proxy pins public DNS to the socket and rejects private redirects, mixed DNS and fake-IP without dialing', async (t) => {
  const hits: string[] = [];
  const target = http.createServer((req, res) => {
    hits.push(req.url!);
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1/private' });
      res.end();
      return;
    }
    res.end('Reached public fixture ' + req.headers.host);
  });
  const port = await listen(target);
  const dialed: string[] = [];
  let resolves = 0;
  const proxy = await PublicBrowserProxy.open({
    upstream: direct,
    resolver: async (hostname) => {
      if (hostname === 'mixed.test')
        return [
          { address: '1.1.1.1', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ];
      if (hostname === 'fake.test') return [{ address: '198.18.0.2', family: 4 }];
      resolves++;
      return [{ address: resolves === 1 ? '1.1.1.1' : '127.0.0.1', family: 4 }];
    },
    dial: async (address) => {
      dialed.push(address);
      return socket(port);
    },
  });
  t.after(async () => {
    await proxy.close();
    await close(target);
  });
  assert.equal((await request(proxy, 'http://public.test/', false)).status, 407);
  assert.equal((await request(proxy, 'http://public.test/')).status, 200);
  assert.deepEqual(dialed, ['1.1.1.1']);
  const redirect = await request(proxy, 'http://public.test/redirect');
  assert.equal(redirect.status, 302);
  assert.equal((await request(proxy, redirect.location!)).status, 502);
  assert.equal((await request(proxy, 'http://mixed.test/')).status, 502);
  assert.equal((await request(proxy, 'http://fake.test/')).status, 502);
  assert.equal(proxy.failure()?.code, 'BROWSER_PROXY_DNS_UNSUPPORTED');
  assert.deepEqual(
    dialed,
    ['1.1.1.1', '1.1.1.1'],
    'A changed DNS answer cannot replace the previously pinned public destination.',
  );
  assert.deepEqual(hits, ['/', '/redirect']);
});

test('Public proxy chains an existing HTTP proxy using the validated IP, preserving the original Host', async (t) => {
  const target = http.createServer((req, res) => res.end('host=' + req.headers.host));
  const targetPort = await listen(target);
  const tunnels: string[] = [];
  const sockets = new Set<net.Socket>();
  const upstream = http.createServer();
  upstream.on('connect', (req, client, head) => {
    tunnels.push(req.url!);
    const remote = net.connect(targetPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      client.pipe(remote);
      remote.pipe(client);
    });
    sockets.add(client as net.Socket);
    sockets.add(remote);
    client.on('close', () => remote.destroy());
    remote.on('close', () => client.destroy());
  });
  const upstreamPort = await listen(upstream);
  const proxy = await PublicBrowserProxy.open({
    resolver: async () => [{ address: '8.8.8.8', family: 4 }],
    upstream: {
      source: 'windows_static',
      forTarget: () => ({
        protocol: 'http:',
        host: '127.0.0.1',
        port: upstreamPort,
        username: '',
        password: '',
      }),
    },
  });
  t.after(async () => {
    await proxy.close();
    for (const sock of sockets) sock.destroy();
    await close(upstream);
    await close(target);
  });
  const result = await request(proxy, 'http://public.test/');
  assert.equal(result.status, 200);
  assert.equal(result.text, 'host=public.test');
  assert.deepEqual(tunnels, ['8.8.8.8:80']);
});

test('SOCKS upstream receives an IP-address command instead of a hostname lookup', async (t) => {
  const target = http.createServer((_req, res) => res.end('SOCKS reached'));
  const targetPort = await listen(target);
  let destination: Buffer | undefined;
  const sockets = new Set<net.Socket>();
  const upstream = net.createServer((client) => {
    sockets.add(client);
    let stage = 0,
      buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 0 && buffer.length >= 3) {
        assert.deepEqual([...buffer.subarray(0, 3)], [5, 1, 0]);
        buffer = buffer.subarray(3);
        stage = 1;
        client.write(Buffer.from([5, 0]));
      }
      if (stage === 1 && buffer.length >= 10) {
        destination = buffer.subarray(0, 10);
        const remaining = buffer.subarray(10);
        client.off('data', onData);
        stage = 2;
        const peer = net.connect(targetPort, '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (remaining.length) peer.write(remaining);
          client.pipe(peer);
          peer.pipe(client);
        });
        sockets.add(peer);
        client.once('close', () => peer.destroy());
        peer.once('close', () => client.destroy());
      }
    };
    client.on('data', onData);
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const proxy = await PublicBrowserProxy.open({
    resolver: async () => [{ address: '1.1.1.1', family: 4 }],
    upstream: {
      source: 'environment',
      forTarget: () => ({
        protocol: 'socks5:',
        host: '127.0.0.1',
        port: (upstream.address() as net.AddressInfo).port,
        username: '',
        password: '',
      }),
    },
  });
  t.after(async () => {
    await proxy.close();
    for (const sock of sockets) sock.destroy();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await close(target);
  });
  assert.equal((await request(proxy, 'http://public.test/')).text, 'SOCKS reached');
  assert.deepEqual([...destination!], [5, 1, 0, 1, 1, 1, 1, 1, 0, 80]);
});

test(
  'One real public-mode browser follows cross-origin pages and resources while service mode remains same-origin',
  { skip: process.platform !== 'win32', timeout: 45000 },
  async (t) => {
    let privateHits = 0;
    let finishNavigation!:()=>void;
    const navigationGate=new Promise<void>(resolve=>{finishNavigation=resolve;});
    const target = http.createServer((req, res) => {
      if (req.url === '/private') {
        privateHits++;
        res.end('private');
        return;
      }
      if (req.url === '/resource.js') {
        res.setHeader('Content-Type', 'application/javascript');
        res.end("document.querySelector('#status').textContent='CDN loaded'");
        return;
      }
      if (req.url === '/redirect') {
        void navigationGate.then(()=>{
          res.writeHead(302, { Location: 'http://second.test/page' });
          res.end();
        });
        return;
      }
      res.setHeader('Content-Type', 'text/html');
      res.end(
        '<!doctype html><title>Public web fixture</title><p id="status">Loading</p><script src="http://cdn.test/resource.js"></script><a href="http://second.test/page" id="next">Other public origin</a>',
      );
    });
    const port = await listen(target);
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-browser-web-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db);
    const actualOpen = PublicBrowserProxy.open.bind(PublicBrowserProxy);
    const actualSharedOpen = SharedBrowserProxy.open.bind(SharedBrowserProxy);
    const mockProxyOptions = {
      upstream: direct,
      resolver: async () => [{ address: '1.1.1.1', family: 4 }],
      dial: () => socket(port),
    };
    t.mock.method(PublicBrowserProxy, 'open', () => actualOpen(mockProxyOptions));
    t.mock.method(SharedBrowserProxy, 'open', () => actualSharedOpen(mockProxyOptions));
    t.after(async () => {
      finishNavigation();
      await browsers.closeAll();
      await host.close();
      db.close();
      await close(target);
      const real = await fs.realpath(directory);
      assert.equal(real, path.resolve(directory));
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-browser-web-'));
      await fs.rm(real, { recursive: true });
    });
    const creating = browsers.create(host, {
      id: 'web',
      url: 'http://public.test/redirect',
      navigation_mode: 'public_web',
      channel: 'msedge',
      width: 800,
      height: 600,
    });
    void creating.catch(()=>{});
    const deadline=Date.now()+10000;
    while(!browsers.live.has('web') && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
    assert.ok(browsers.live.has('web'));
    assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('web')!.status,'creating');
    assert.equal(browsers.list(host).some(row=>row.id==='web'),false,'A blank initial page is not reported as a running browser.');
    finishNavigation();
    const initial=await creating;
    assert.equal(initial.navigation_mode, 'public_web');
    assert.equal(new URL(initial.url).host, 'second.test');
    await browsers.live
      .get('web')!
      .page.waitForFunction(() => document.querySelector('#status')?.textContent === 'CDN loaded');
    const owner = await browsers.takeControl(host, 'web', 'viewer');
    await browsers.input(host, 'web', {
      owner_id: 'viewer',
      control_epoch: owner.control_epoch,
      viewport_epoch: owner.viewport_epoch,
      sequence: 1,
      input: { type: 'navigate', url: 'http://public.test/page' },
    });
    assert.equal(new URL(browsers.liveState(host, 'web').url).host, 'public.test');
    const returned = await browsers.returnControl(host, 'web', 'viewer', owner.control_epoch);
    const navigated = await browsers.navigate(
      host,
      'web',
      'http://second.test/page',
      {},
      { session_id: 'agent', expected_revision: returned.page_revision },
    );
    assert.equal(new URL(navigated.url).host, 'second.test');
    await assert.rejects(
      browsers.navigate(
        host,
        'web',
        'http://127.0.0.1/private',
        {},
        { session_id: 'agent', expected_revision: navigated.page_revision },
      ),
      { code: 'SCOPE_DENIED' },
    );
    await browsers.create(host, {
      id: 'local',
      url: 'http://127.0.0.1:' + port,
      channel: 'msedge',
      width: 800,
      height: 600,
    });
    await assert.rejects(browsers.navigate(host, 'local', 'http://public.test/'), {
      code: 'SCOPE_DENIED',
    });
    assert.equal(browsers.list(host).find((row) => row.id === 'local')!.navigation_mode, 'service');
    // A separate context without Playwright request routing proves Chromium's
    // implicit loopback proxy bypass is disabled at the network layer itself.
    const rawContext = await browsers.live.get('web')!.browser.newContext();
    const rawPage = await rawContext.newPage();
    await rawPage.goto('http://127.0.0.1:' + port + '/private', { timeout: 10000 }).catch(() => {});
    assert.equal(privateHits, 0);
    await rawContext.close();
  },
);
