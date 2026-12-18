import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { TaskBrowsers } from '../packages/coordinator/src/task-browsers.ts';
import { TerminalPreviews } from '../packages/coordinator/src/terminal-previews.ts';
import { Services } from '../packages/coordinator/src/services.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import type { Backend } from '../packages/coordinator/src/backend.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { findTerminalPreviewLinks } from '../packages/workbench/src/lib-terminal-links.ts';
import { browserAddress, browserSearchUrl, resolveBrowserAddress } from '../packages/workbench/src/lib-browser-input.ts';

async function createTcpForward(targetPort: number) {
  const sockets = new Set<net.Socket>();
  const proxy = net.createServer((client) => {
    const upstream = net.connect({ host: '127.0.0.1', port: targetPort });
    sockets.add(client);
    sockets.add(upstream);
    client.pipe(upstream);
    upstream.pipe(client);
    const cleanup = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      client.destroy();
      upstream.destroy();
    };
    client.on('error', cleanup);
    upstream.on('error', cleanup);
    client.on('close', cleanup);
    upstream.on('close', cleanup);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const localPort = (proxy.address() as net.AddressInfo).port;
  let closed = false;
  return {
    localPort,
    get closed() {
      return closed;
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const sock of sockets) sock.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    },
  };
}

test('address bar searches plain terms on Bing, including from a local preview', () => {
  const current = 'http://localhost:5173/app';
  const url = 'https://www.bing.com/search?q=github';
  assert.deepEqual(resolveBrowserAddress('  github  ', current), { url, search: true });
  assert.deepEqual(resolveBrowserAddress(url, current), { url, search: false });
  for (const query of [
    'github issues', '中文搜索', 'Node.js 教程', 'C++ & Rust #1', 'C# 教程', 'github issues #1 @types/node',
    'npm install @types/node', 'python @dataclass', 'css @media query', '@types/node', '@github',
    'CI/CD', 'react/vue 对比', 'UI/UX 设计', 'github?', '为什么?', 'C#12', 'C#教程',
    '404', '2026', '5173', '0x80070005', '2130706433',
  ]) {
    const result = new URL(browserAddress(query));
    assert.equal(result.origin + result.pathname, 'https://www.bing.com/search');
    assert.deepEqual([...result.searchParams], [['q', query]]);
  }
  assert.equal(browserSearchUrl('example.com'), 'https://www.bing.com/search?q=example.com');
});

test('address bar keeps URLs, host ports and relative navigation out of search', () => {
  const current = 'https://example.com/docs';
  for (const [value, url] of [
    ['localhost', 'http://localhost/'],
    ['devbox:8080/app', 'https://devbox:8080/app'],
    ['192.168.1.5', 'https://192.168.1.5/'],
    ['127.1', 'https://127.0.0.1/'],
    ['https://2130706433', 'https://127.0.0.1/'],
    ['http://0x7f000001', 'http://127.0.0.1/'],
    ['https://intranet/a', 'https://intranet/a'],
    ['localhost/a', 'http://localhost/a'],
    ['//example.com/a b', 'https://example.com/a%20b'],
    ['example.com/a b', 'https://example.com/a%20b'],
    ['https://intranet', 'https://intranet/'],
    ['/page', 'https://example.com/page'],
    ['?tab=2', 'https://example.com/docs?tab=2'],
    ['#part', 'https://example.com/docs#part'],
  ]) assert.deepEqual(resolveBrowserAddress(value, current), { url, search: false });
});

test('invalid addresses, credentials and unsupported schemes never fall back to search', () => {
  for (const value of [
    '', '/page', 'https://bad host/', 'localhost:99999', 'example.com:bad',
    'user:two words@example.com', 'user@example.com', 'user @example.com', 'user @localhost/path', '//user@example.com', 'https://user@example.com/a b',
    'javascript:alert(1 + 1)', 'java\tscript:alert(1)', 'data:text/plain,hello world', 'file:///C:/local',
  ]) assert.throws(() => browserAddress(value), value);
  assert.throws(() => browserAddress('a'.repeat(2000)));
});

test('B1 helpers: terminal link recognition supports localhost/127.0.0.1/0.0.0.0/[::1]/[::], strips punctuation, rejects lookalikes, and matches address bar', () => {
  const line =
    'Local: (http://0.0.0.0:5173/app?tab=2#sec), IPv6: http://[::]:5173/home. Also http://localhost:3000?k=1 and http://[::1]:8080/docs_(v1)!';
  const links = findTerminalPreviewLinks(line);
  assert.deepEqual(
    links.map((item) => item.url),
    [
      'http://0.0.0.0:5173/app?tab=2#sec',
      'http://[::]:5173/home',
      'http://localhost:3000?k=1',
      'http://[::1]:8080/docs_(v1)',
    ],
  );

  // Reject lookalike domains, embedded identifiers, and invalid ports.
  const hostile =
    'Bad: http://localhost.evil.com:5173 http://localhost-prod:5173 http://127.0.0.1.nip.io:5173 http://0.0.0.0.xip.io:5173 foohttp://localhost:5173 http://localhost:0/ http://localhost:99999/';
  assert.deepEqual(findTerminalPreviewLinks(hostile), []);

  // Address bar defaults wildcard/loopback hosts to http://
  assert.equal(browserAddress('0.0.0.0:5173/app'), 'http://0.0.0.0:5173/app');
  assert.equal(browserAddress('[::]:5173/home'), 'http://[::]:5173/home');
  assert.equal(browserAddress('localhost:5173'), 'http://localhost:5173/');
  assert.equal(browserAddress('127.0.0.1:5173'), 'http://127.0.0.1:5173/');
  assert.equal(browserAddress('[::1]:5173'), 'http://[::1]:5173/');
  assert.equal(browserAddress('example.com'), 'https://example.com/');
  assert.throws(() => browserAddress('javascript:alert(1)'));
  assert.throws(() => browserAddress('http://user:pass@localhost:5173'));
});

test(
  'B1 + B2 backend: dual-node provenance, logical display_url mapping, source-aware reopen, lifecycle states, redaction, and cross-task isolation',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t: TestContext) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batch2-'));
    const fixture = await createFixture(path.join(dir, 'fixture'));
    const host = await Host.open(fixture.config);
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, deleted_at TEXT);`);
    db.prepare('INSERT INTO conversations(id,project_id,deleted_at) VALUES(?,?,NULL)').run('chat-1', host.config.workspace.id);
    db.prepare('INSERT INTO conversations(id,project_id,deleted_at) VALUES(?,?,NULL)').run('chat-2', host.config.workspace.id);

    // Server A: local project node
    const localServer = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.url?.startsWith('/launch/')) {
        res.end('<!doctype html><title>Launch Local</title><main>WINDOWS_LAUNCH_MARKER</main>');
        return;
      }
      res.end('<!doctype html><title>Vite App</title><main>WINDOWS_NODE_MARKER</main>');
    });
    // Server B: remote SSH Linux node (reached exclusively through controllable TCP forwards)
    const remoteServer = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.url?.startsWith('/next')) {
        res.end('<!doctype html><title>Linux Next</title><main>LINUX_NEXT_MARKER</main>');
        return;
      }
      res.end('<!doctype html><title>Vite App</title><main>LINUX_NODE_MARKER</main>');
    });
    // Server C: registered development service on its own port
    const serviceServer = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Dev Service</title><main>SERVICE_NODE_MARKER</main>');
    });
    await Promise.all([
      new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => remoteServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => serviceServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const localPort = (localServer.address() as net.AddressInfo).port;
    const remoteRealPort = (remoteServer.address() as net.AddressInfo).port;
    const servicePort = (serviceServer.address() as net.AddressInfo).port;

    const forwards: Array<Awaited<ReturnType<typeof createTcpForward>>> = [];
    let terminalAlive = true;
    let nodeConnected = true;
    let serviceRunning = true;

    const artifacts = new Artifacts(db);
    const browsers = new Browsers(artifacts, db);
    const services = {
      list: () => [
        {
          id: 'svc-web',
          label: 'Web Dev',
          url: `http://127.0.0.1:${servicePort}/`,
          operation: serviceRunning ? { status: 'running' } : undefined,
        },
      ],
      get: (_host: Host, id: string) => {
        if (id !== 'svc-web') throw new Error('no service');
        return {
          id: 'svc-web',
          label: 'Web Dev',
          url: `http://127.0.0.1:${servicePort}/`,
          operation: serviceRunning ? { status: 'running' } : undefined,
        };
      },
    } as unknown as Services;
    const taskBrowsers = new TaskBrowsers(db, browsers, services);
    const target = { kind: 'conversation' as const, id: 'chat-1' };
    const otherTarget = { kind: 'conversation' as const, id: 'chat-2' };

    const mockBackend = {
      terminals: {
        async get(input: { project_id: string; target: typeof target; terminal_id: string }) {
          assert.equal(input.terminal_id, 'term-linux');
          return {
            id: 'term-linux',
            project_id: input.project_id,
            target: input.target,
            node_id: 'node-linux',
            name: 'dev-server',
          };
        },
      },
      nodes: {
        get(nodeId: string) {
          if (nodeId === 'node-linux') return { id: 'node-linux', name: '云端 Linux', connected: nodeConnected };
          return undefined;
        },
        async ensureConnected() {
          if (!nodeConnected) {
            throw Object.assign(new Error('Node disconnected'), { code: 'NODE_UNREACHABLE' });
          }
        },
        async forwardToRemote(_nodeId: string, remotePort: number) {
          assert.equal(remotePort, 5173);
          const fwd = await createTcpForward(remoteRealPort);
          forwards.push(fwd);
          return fwd;
        },
      },
      requireOpen() {
        return host;
      },
      taskBrowsers,
    } as unknown as Backend;

    const terminalPreviews = new TerminalPreviews(mockBackend);
    taskBrowsers.resolvers = {
      terminalStatus: (_scope, terminalId) => {
        if (terminalId !== 'term-linux') return null;
        return {
          alive: terminalAlive,
          name: 'dev-server',
          node_id: 'node-linux',
          node_label: '云端 Linux',
          node_connected: nodeConnected,
        };
      },
      nodeStatus: (nodeId) =>
        nodeId === 'node-linux' ? { name: '云端 Linux', connected: nodeConnected } : null,
      hasActiveForward: (projectId, browserId) =>
        terminalPreviews.hasActiveForward(projectId, browserId),
      retainForwardForChild: (projectId, parentBrowserId, childBrowserId, scope) =>
        terminalPreviews.retainForChildBrowser(projectId, parentBrowserId, childBrowserId, scope),
      releaseBrowserForward: (projectId, browserId) =>
        terminalPreviews.closeBrowser(projectId, browserId),
    };

    t.after(async () => {
      await terminalPreviews.close().catch(() => {});
      for (const fwd of forwards) await fwd.close().catch(() => {});
      await taskBrowsers.closeFilePreviews().catch(() => {});
      await browsers.closeAll().catch(() => {});
      await host.close().catch(() => {});
      db.close();
      localServer.closeAllConnections();
      remoteServer.closeAllConnections();
      serviceServer.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => localServer.close(() => resolve())),
        new Promise<void>((resolve) => remoteServer.close(() => resolve())),
        new Promise<void>((resolve) => serviceServer.close(() => resolve())),
      ]);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    });

    // 1. Open local project tab via address bar with query/hash secret
    const localTab = await taskBrowsers.open(host, target, {
      id: 'win-tab',
      url: `http://127.0.0.1:${localPort}/?secret=win_secret_99#frag`,
    });
    assert.equal(localTab.preview?.kind, 'project_local');
    assert.equal(localTab.preview?.node_id, 'local');
    assert.equal(localTab.preview?.forwarded, false);
    assert.equal(localTab.preview?.original_port, localPort);
    const localSnap = await browsers.snapshot(host, 'win-tab', { max_text_chars: 1000 });
    assert.match(localSnap.text, /WINDOWS_NODE_MARKER/);

    // 2. Open remote Linux terminal preview listening on 0.0.0.0:5173 via controllable TCP forward
    const linuxTab = await terminalPreviews.open({
      project_id: host.config.workspace.id,
      target,
      terminal_id: 'term-linux',
      id: 'linux-tab',
      url: 'http://0.0.0.0:5173/app?tab=2#sec',
    });
    assert.equal(forwards.length, 1);
    const forward1Port = forwards[0]!.localPort;
    assert.notEqual(forward1Port, 5173);

    assert.equal(linuxTab.preview?.kind, 'terminal_remote');
    assert.equal(linuxTab.preview?.node_id, 'node-linux');
    assert.equal(linuxTab.preview?.node_label, '云端 Linux');
    assert.equal(linuxTab.preview?.terminal_id, 'term-linux');
    assert.equal(linuxTab.preview?.terminal_name, 'dev-server');
    assert.equal(linuxTab.preview?.original_port, 5173);
    assert.equal(linuxTab.preview?.original_origin, 'http://127.0.0.1:5173');
    assert.equal(linuxTab.preview?.forwarded, true);
    assert.equal(linuxTab.preview?.forward_status, 'active');
    assert.equal(linuxTab.state?.display_url, 'http://127.0.0.1:5173/app?tab=2#sec');
    assert.equal(linuxTab.url, 'http://127.0.0.1:5173/app?tab=2#sec');
    const linuxSnap = await browsers.snapshot(host, 'linux-tab', { max_text_chars: 1000 });
    assert.match(linuxSnap.text, /LINUX_NODE_MARKER/);

    // 3. Navigate using logical localhost:5173 URL -> maps back onto active forward port
    let ctrl = await browsers.takeControl(host, 'linux-tab', 'viewer-b2', true);
    const navState = await browsers.input(host, 'linux-tab', {
      owner_id: 'viewer-b2',
      control_epoch: ctrl.control_epoch,
      viewport_epoch: ctrl.viewport_epoch,
      sequence: 1,
      input: { type: 'navigate', url: 'http://localhost:5173/next?token=secret_linux_77#top' },
    });
    await browsers.returnControl(host, 'linux-tab', 'viewer-b2', navState.control_epoch);
    assert.equal(navState.display_url, 'http://127.0.0.1:5173/next?token=secret_linux_77#top');
    const linuxNextSnap = await browsers.snapshot(host, 'linux-tab', { max_text_chars: 1000 });
    assert.match(linuxNextSnap.text, /LINUX_NEXT_MARKER/);

    // 4. SQLite persistence must NEVER store ephemeral forward port or query/fragment secrets
    const dbRows = db
      .prepare('SELECT id, last_url FROM browser_instances ORDER BY id')
      .all() as Array<{ id: string; last_url: string }>;
    const linuxDbRow = dbRows.find((r) => r.id === 'linux-tab');
    assert.equal(linuxDbRow?.last_url, 'http://127.0.0.1:5173/next');
    assert.ok(!linuxDbRow!.last_url.includes(String(forward1Port)), 'ephemeral forward port must never be stored in last_url');
    assert.ok(!linuxDbRow!.last_url.includes('secret_linux_77'), 'query secrets must be stripped');
    const winDbRow = dbRows.find((r) => r.id === 'win-tab');
    assert.ok(!winDbRow!.last_url.includes('win_secret_99'), 'local query secrets must be stripped');

    // 5. While active, recent_previews returns focus_active pointing to the live tab
    const activeList = taskBrowsers.list(host, target);
    const activeLinuxRecent = activeList.recent_previews.find((r) => r.browser_id === 'linux-tab');
    assert.equal(activeLinuxRecent?.action, 'focus_active');
    assert.equal(activeLinuxRecent?.active_browser_id, 'linux-tab');
    assert.equal(activeLinuxRecent?.url, 'http://127.0.0.1:5173/next');

    // 6. Close linux-tab -> old forward closes, recent_previews offers reopen_terminal (never hitting old forward port)
    await taskBrowsers.close(host, target, 'linux-tab');
    await terminalPreviews.closeBrowser(host.config.workspace.id, 'linux-tab');
    assert.equal(forwards[0]!.closed, true);

    const afterCloseList = taskBrowsers.list(host, target);
    const closedLinuxRecent = afterCloseList.recent_previews.find((r) => r.browser_id === 'linux-tab');
    assert.equal(closedLinuxRecent?.action, 'reopen_terminal');
    assert.equal(closedLinuxRecent?.active_browser_id, null);
    assert.equal(closedLinuxRecent?.url, 'http://127.0.0.1:5173/next');
    assert.equal(closedLinuxRecent?.preview?.terminal_id, 'term-linux');

    // 7. Reopen via terminals.preview creates a fresh valid forward and lands on /next
    const reopenedTab = await terminalPreviews.open({
      project_id: host.config.workspace.id,
      target,
      terminal_id: closedLinuxRecent!.preview!.terminal_id!,
      id: 'linux-tab-2',
      url: closedLinuxRecent!.url,
    });
    assert.equal(forwards.length, 2);
    assert.notEqual(forwards[1]!.localPort, forward1Port);
    assert.equal(reopenedTab.preview?.forward_status, 'active');
    const reopenedSnap = await browsers.snapshot(host, 'linux-tab-2', { max_text_chars: 1000 });
    assert.match(reopenedSnap.text, /LINUX_NEXT_MARKER/);

    // 8. Closing source terminal disconnects active forward and marks closed recent preview as terminal_closed
    terminalAlive = false;
    await terminalPreviews.closeTerminal('term-linux');
    assert.equal(forwards[1]!.closed, true);
    const disconnectedList = taskBrowsers.list(host, target);
    const disconnectedTab = disconnectedList.tabs.find((item) => item.browser_id === 'linux-tab-2');
    assert.equal(disconnectedTab?.preview?.forward_status, 'disconnected');
    assert.equal(disconnectedTab?.state?.forward_disconnected, true);

    await taskBrowsers.close(host, target, 'linux-tab-2');
    const termClosedRecent = taskBrowsers
      .list(host, target)
      .recent_previews.find((r) => r.preview?.terminal_id === 'term-linux');
    assert.equal(termClosedRecent?.action, 'unavailable');
    assert.equal(termClosedRecent?.unavailable_reason, 'terminal_closed');

    // 9. When terminal is alive but SSH node is disconnected -> node_disconnected
    terminalAlive = true;
    nodeConnected = false;
    const nodeDownRecent = taskBrowsers
      .list(host, target)
      .recent_previews.find((r) => r.preview?.terminal_id === 'term-linux');
    assert.equal(nodeDownRecent?.action, 'unavailable');
    assert.equal(nodeDownRecent?.unavailable_reason, 'node_disconnected');

    // 10. Redacted /launch/[redacted] URL cannot be replayed directly
    ctrl = await browsers.takeControl(host, 'win-tab', 'viewer-b2', true);
    const launchState = await browsers.input(host, 'win-tab', {
      owner_id: 'viewer-b2',
      control_epoch: ctrl.control_epoch,
      viewport_epoch: ctrl.viewport_epoch,
      sequence: 2,
      input: { type: 'navigate', url: `http://127.0.0.1:${localPort}/launch/one-time-secret-xyz` },
    });
    await browsers.returnControl(host, 'win-tab', 'viewer-b2', launchState.control_epoch);
    await taskBrowsers.close(host, target, 'win-tab');
    const redactedRecent = taskBrowsers.list(host, target).recent_previews.find((r) => r.browser_id === 'win-tab');
    assert.equal(redactedRecent?.url, `http://127.0.0.1:${localPort}/launch/[redacted]`);
    assert.equal(redactedRecent?.action, 'unavailable');
    assert.equal(redactedRecent?.unavailable_reason, 'redacted_url');

    // 11. Legacy loopback row without provenance -> missing_source (never guesses machine or port)
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO browser_instances(id,project_id,origin,status,last_url,created_at,updated_at,closed_at,navigation_mode,presentation)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run('legacy-tab', host.config.workspace.id, 'http://127.0.0.1:49999', 'closed', 'http://127.0.0.1:49999/', now, now, now, 'service', 'stream');
    db.prepare(
      `INSERT INTO task_browser_tabs(browser_id,project_id,kind,target_id,service_id,request_hash,created_at,local_origin,local_owner_authorized)
       VALUES(?,?,?,?,?,?,?,?,0)`,
    ).run('legacy-tab', host.config.workspace.id, 'conversation', 'chat-1', '', 'legacy-hash', now, 'http://127.0.0.1:49999');
    const legacyRecent = taskBrowsers.list(host, target).recent_previews.find((r) => r.browser_id === 'legacy-tab');
    assert.equal(legacyRecent?.action, 'unavailable');
    assert.equal(legacyRecent?.unavailable_reason, 'missing_source');

    // 12. Stopped development service -> service_stopped
    const svcTab = await taskBrowsers.open(host, target, { id: 'svc-tab', service_id: 'svc-web' });
    assert.equal(svcTab.preview?.kind, 'service');
    await taskBrowsers.close(host, target, 'svc-tab');
    serviceRunning = false;
    const stoppedSvcRecent = taskBrowsers.list(host, target).recent_previews.find((r) => r.browser_id === 'svc-tab');
    assert.equal(stoppedSvcRecent?.action, 'unavailable');
    assert.equal(stoppedSvcRecent?.unavailable_reason, 'service_stopped');

    // 13. Cross-task isolation: chat-2 sees zero recent_previews from chat-1
    const otherList = taskBrowsers.list(host, otherTarget);
    assert.deepEqual(otherList.recent_previews, []);

    // 14. R3: Remote forwarded child tab shares forward ownership, survives parent close,
    //     keeps Linux provenance & reloads Linux content, releases tunnel when last holder closes,
    //     and marks both parent + child disconnected when Linux node drops (never falling back to Windows).
    nodeConnected = true;
    terminalAlive = true;
    const linuxParent = await terminalPreviews.open({
      project_id: host.config.workspace.id,
      target,
      terminal_id: 'term-linux',
      id: 'linux-parent-r3',
      url: 'http://0.0.0.0:5173/parent',
    });
    const sharedForward = forwards.at(-1)!;
    assert.equal(linuxParent.preview?.forward_status, 'active');

    const childNotice = await taskBrowsers.handleNewWindow('linux-parent-r3', {
      url: `http://127.0.0.1:${sharedForward.localPort}/child-doc`,
      userGesture: true,
      background: false,
      hasOpener: false,
      hasWindowFeatures: false,
      method: 'GET',
    });
    assert.equal(childNotice?.kind, 'opened');
    const childId = childNotice!.browser_id!;
    const childTab = taskBrowsers.tab(host, target, childId);
    assert.equal(childTab.preview?.kind, 'terminal_remote');
    assert.equal(childTab.preview?.node_id, 'node-linux');
    assert.equal(childTab.preview?.node_label, '云端 Linux');
    assert.equal(childTab.preview?.original_port, 5173);
    assert.equal(childTab.preview?.forwarded, true);
    assert.equal(childTab.preview?.forward_status, 'active', 'Child tab must report active forward immediately');
    assert.equal(childTab.url, 'http://127.0.0.1:5173/child-doc');
    assert.equal(terminalPreviews.hasActiveForward(host.config.workspace.id, childId), true);

    // Close parent tab -> tunnel MUST stay alive for child, and child reload MUST still hit Linux server!
    await taskBrowsers.close(host, target, 'linux-parent-r3');
    await terminalPreviews.closeBrowser(host.config.workspace.id, 'linux-parent-r3');
    assert.equal(sharedForward.closed, false, 'Closing parent must NOT close tunnel while child holds it');
    assert.equal(terminalPreviews.hasActiveForward(host.config.workspace.id, childId), true);
    const childAfterParentClose = taskBrowsers.tab(host, target, childId);
    assert.equal(childAfterParentClose.preview?.forward_status, 'active');
    assert.equal(childAfterParentClose.state?.forward_disconnected ?? false, false);

    // Reload child tab and verify response still comes from Linux remote server
    const childSurface = browsers.live.get(childId)!;
    await childSurface.page.reload({ waitUntil: 'domcontentloaded' });
    const reloadedChildSnap = await browsers.snapshot(host, childId, { max_text_chars: 1000 });
    assert.match(reloadedChildSnap.text, /LINUX_NODE_MARKER/);
    assert.doesNotMatch(reloadedChildSnap.text, /WINDOWS_NODE_MARKER/);

    // Close child (last remaining holder) -> tunnel MUST now be released!
    await taskBrowsers.close(host, target, childId);
    await terminalPreviews.closeBrowser(host.config.workspace.id, childId);
    assert.equal(sharedForward.closed, true, 'Closing last holder must release the shared forward');
    assert.equal(terminalPreviews.hasActiveForward(host.config.workspace.id, childId), false);

    // Node disconnect with both parent + child active -> BOTH marked disconnected, never fallback to Windows
    const linuxParent2 = await terminalPreviews.open({
      project_id: host.config.workspace.id,
      target,
      terminal_id: 'term-linux',
      id: 'linux-parent-r3-b',
      url: 'http://0.0.0.0:5173/parent2',
    });
    const sharedForward2 = forwards.at(-1)!;
    assert.equal(linuxParent2.preview?.forward_status, 'active');
    const childNotice2 = await taskBrowsers.handleNewWindow('linux-parent-r3-b', {
      url: `http://127.0.0.1:${sharedForward2.localPort}/child2`,
      userGesture: true,
      background: false,
      hasOpener: false,
      hasWindowFeatures: false,
      method: 'GET',
    });
    assert.equal(childNotice2?.kind, 'opened');
    const childId2 = childNotice2!.browser_id!;

    nodeConnected = false;
    await terminalPreviews.closeNode('node-linux');
    assert.equal(sharedForward2.closed, true);
    const parent2Down = taskBrowsers.tab(host, target, 'linux-parent-r3-b');
    const child2Down = taskBrowsers.tab(host, target, childId2);
    assert.equal(parent2Down.preview?.forward_status, 'disconnected');
    assert.equal(parent2Down.state?.forward_disconnected, true);
    assert.equal(child2Down.preview?.forward_status, 'disconnected');
    assert.equal(child2Down.state?.forward_disconnected, true);
    // Attempting to open another child tab after forward dropped must be blocked cleanly
    const blockedChild = await taskBrowsers.handleNewWindow(childId2, {
      url: `http://127.0.0.1:${sharedForward2.localPort}/child3`,
      userGesture: true,
      background: false,
      hasOpener: false,
      hasWindowFeatures: false,
      method: 'GET',
    });
    assert.equal(blockedChild?.kind, 'blocked');
  },
);
