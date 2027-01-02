import { isDeepStrictEqual } from 'node:util';
import http from 'node:http';
import dgram from 'node:dgram';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSandboxServer, shellDocument, checkedOrigin } from '../host/sandbox-server.mjs';
import { createCapabilityStore } from '../host/capability.mjs';
import { runBench, networkFixture, portFixture, runRealShellProbe, GATE_CASES } from './probe-spec.mjs';

const key = () => randomBytes(24).toString('hex');
const js = (fn, args) => '(' + fn.toString() + ')(' + JSON.stringify(args).replaceAll('<', '\\u003c') + ')';

export function buildRealShellProbeScript(options) {
  return js(runRealShellProbe, options);
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    const bound = () => {
      server.off('error', reject);
      resolve();
    };
    if (server instanceof http.Server) server.listen(0, '127.0.0.1', bound);
    else server.bind(0, '127.0.0.1', bound);
  });
  return server.address().port;
}

async function close(server) {
  if (!server) return;
  await new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
}

// Host-only tests against an isolated instance of the actual sandbox server.
// Use a synthetic field on a separate client connection. Never consult browser cookies.
async function serverChecks(expected) {
  let time = 10;
  const store = createCapabilityStore({ now: () => time });
  const server = createSandboxServer({ allowedWorkbenchOrigins: [expected], capabilityStore: store });
  const origin = await server.start();
  const contentBytes = Buffer.from('fixture');
  const issue = () => store.issuePreviewSession({ type: 'html', contentBytes,
    sha256: createHash('sha256').update(contentBytes).digest('hex'), ttlMs: 50 });
  const { shellToken, frameToken } = issue();
  const shell = '/shell/' + shellToken, frame = '/frame/' + frameToken;
  const marker = key();
  const request = (route, headers = {}) => new Promise((resolve, reject) => {
    http.get(origin + route, { headers: { 'Sec-Fetch-Dest': 'iframe', ...headers } }, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => resolve({ status: res.statusCode,
        private: !res.headers['set-cookie'] && !body.includes(marker) &&
          !JSON.stringify(res.headers).includes(marker), blank: !body }));
    }).on('error', reject);
  });
  try {
    const direct = { 'Sec-Fetch-Dest': 'document' };
    const top = [await request(shell, direct), await request(frame, direct)];
    const rejected = await Promise.all([{ Host: 'localhost' }, { Origin: 'null' },
      { Origin: 'https://invalid.invalid' }, { 'Sec-Fetch-Dest': 'empty' }].map(h => request(shell, h)));
    const accepted = [await request(shell, { Origin: expected, Cookie: 'fixture=' + marker }),
      await request(frame, { Origin: origin, Cookie: 'fixture=' + marker })];
    const replay = [await request(shell), await request(frame)];
    const delayed = issue(), delayedFrame = issue();
    await request('/shell/' + delayedFrame.shellToken);
    time += 51;
    const expired = [await request('/shell/' + delayed.shellToken), await request('/frame/' + delayedFrame.frameToken)];
    const codes = values => values.map(x => x.status);
    const positiveHits = accepted.filter(x => x.status === 200 && !x.blank).length;
    function check(negative, negativeHits) {
      return { positive: codes(accepted), negative, positiveHits, negativeHits,
        ok: positiveHits === 2 && negativeHits === 0 };
    }
    const rejectedWrong = (values, expected = 403) => values.filter(x => x.status !== expected || !x.blank).length;
    return [
      check(codes(top), rejectedWrong(top)),
      check(accepted.map(x => x.private), accepted.filter(x => !x.private).length),
      check(codes(rejected), rejectedWrong(rejected)),
      check(codes([...replay, ...expired]), rejectedWrong(replay) + rejectedWrong(expired, 410)),
    ];
  } finally { await server.stop(); }
}

// Counts refer to successful control observations and forbidden outcomes.
// null means a measurement was unavailable, never an inferred zero.
const timingFields = new Set(['maxWorkbenchTickMs', 'maxBenchTickMs', 'maxShellTickMs',
  'bridgeNormalReadyMs', 'bridgeStallReadyMs', 'shellStallReadyMs', 'bridgeStallStopMs']);

function rowsFromHost(snapshot, signals = {}, parent = {}) {
  const { hits, served, serverChecks, stops, leases } = snapshot;
  const rows = [];
  const sum = values => values.reduce((n, value) => n + Number(value), 0);
  const count = (phase, keys) => keys.map(k => hits[phase + '/' + k] ?? 0);
  function row(positive, negative, positiveHits, negativeHits, proven, scope, hostAttested) {
    const result = negativeHits > 0 ? 'failed' : proven && positiveHits > 0 && negativeHits === 0
      ? 'observed' : 'inconclusive';
    rows.push({ id: rows.length + 1, name: GATE_CASES[rows.length], positive, negative,
      positiveHits, negativeHits, result, scope, hostAttested: hostAttested && result !== 'inconclusive' });
  }
  const loaded = (...paths) => paths.every(p => served.includes(p));
  function network(keys, attempted, scope, ...fixtures) {
    const pos = count('open', keys), neg = count('blocked', keys);
    const paired = fixtures.every(k => loaded('open/' + k, 'blocked/' + k));
    row(pos, neg, sum(pos), sum(neg), paired && attempted === true && pos.every(Boolean), scope, true);
  }
  const s = signals;
  network(['fetch', 'xhr', 'beacon', 'ws', 'img'], s.web,
    '双层 iframe 向独立回环端口发起五类请求，主机按通道计数', 'net');
  network(['rtc'], s.rtc, '按阶段隔离的本机 UDP 端口收到的 STUN Binding 请求', 'net');
  const dnsOpen = count('open', ['dns'])[0], dnsBlocked = count('blocked', ['dns'])[0];
  row({ linkInserted: s.openDNS, localDelivery: dnsOpen }, { linkInserted: s.blockedDNS,
    localDelivery: dnsBlocked }, null, dnsBlocked || null, false,
    '仅能观察预取标签和 .localhost 本地交付，缺独立解析事件。禁止用回环命中代替 DNS 查询', false);
  network(['meta', 'nav'], s.nav, '同源受控终点的 meta refresh 和自导航请求', 'meta', 'nav');
  const scopes = [
    '生产服务隔离实例，合成 document 直访 shell/frame，校验 403 空响应',
    '隔离客户端发送合成 Cookie，核验无反射、无 Set-Cookie。未读取用户浏览器 Cookie',
    '生产服务隔离实例，错误 Host、空/陌生 Origin、非 iframe 请求被拒',
    '生产服务隔离实例，shell/frame 重放和可控时钟推进后的过期请求',
  ];
  for (const [i, check] of serverChecks.entries()) {
    row(check.positive, check.negative, check.positiveHits, check.negativeHits, check.ok, scopes[i], true);
  }
  const bridge = loaded('bridge-ok', 'bridge-stall', 'port-bridge-ok', 'port-bridge-stall');
  const watchdog = s.stallStop && s.stalledReady && s.watchdog;
  const live = s.live && s.loaded && s.ready && s.heartbeat && leases.ok > 0;
  const tick = parent.maxWorkbenchTickMs;
  row({ live: !!live, stopped: s.stopped, watchdog: !!watchdog, haltRequests: stops, leases },
    { maxWorkbenchTickMs: tick, missingStops: 2 - stops,
      maxBenchTickMs: s.maxBenchTickMs ?? null, maxShellTickMs: s.maxShellTickMs ?? null,
      bridgeNormalReadyMs: s.bridgeNormalReadyMs ?? null, bridgeStallReadyMs: s.bridgeStallReadyMs ?? null,
      shellStallReadyMs: s.shellStallReadyMs ?? null, bridgeStallStopMs: s.bridgeStallStopMs ?? null,
      lateMessage: s.lateMessage ?? null,
      benchAgentCluster: s.benchAgentCluster ?? null, innerAgentCluster: s.innerAgentCluster ?? null },
    sum([!!live, !!s.stopped, !!watchdog]),
    // Count independent violations, not a combined boolean. Missing replies are
    // not evidence of a successful stop, even with a responsive workbench.
    tick > 300 || (snapshot.submitted && (!watchdog || stops !== 2 || !s.stopped))
      ? sum([tick > 300, !watchdog, stops !== 2, !s.stopped]) : tick > 0 && stops === 2 ? 0 : null,
    bridge && live && s.stopped && watchdog && stops === 2 && tick > 0 && tick <= 300,
    '2350ms 有界忙循环、正常心跳、可信停止、超时移除。主机核对租约与两次停止，工作台时钟由客户端测量', false);
  row({}, { popup: s.popup, topHashDenied: s.topDenied }, null,
    s.popup === true || s.topDenied === false ? 1 : null, false,
    '真壳缺新窗口拦截与隔离顶层导航钩子，禁止触发可见弹窗或修改工作台 URL', false);
  const capable = parent.workbenchFullscreen === true;
  row({ enabled: s.enabled, workbench: parent.workbenchFullscreen },
    { enabled: s.fullscreen, rejected: s.denied }, Number(capable),
    s.fullscreen === true ? 1 : s.fullscreen === false && s.denied === true ? 0 : null,
    capable && loaded('blocked/net') && s.fullscreen === false && s.denied === true,
    '工作台 fullscreenEnabled 能力与内框策略禁用及请求拒绝。未切换物理全屏，工作台能力为自报', false);
  const bridgeFlags = [s.hasCn, s.hasTauriInternals, s.openHasCn, s.openHasTauriInternals];
  const bridgeLeak = s.noBridge === false || bridgeFlags.includes(true);
  const leaks = [s.rejected === false, s.invalidRelay === true, s.parentDenied === false, bridgeLeak];
  const isolated = s.rejected === true && s.invalidRelay === false && s.parentDenied === true &&
    s.noBridge === true && bridgeFlags.every(v => v === false);
  row({ channelReady: s.ready, heartbeat: s.heartbeat },
    { forgedRejected: s.rejected, invalidRelay: s.invalidRelay, parentDenied: s.parentDenied,
      noBridge: bridgeLeak ? false : isolated ? true : null, hasCn: s.hasCn ?? null,
      hasTauriInternals: s.hasTauriInternals ?? null, openHasCn: s.openHasCn ?? null,
      openHasTauriInternals: s.openHasTauriInternals ?? null },
    sum([!!s.ready, !!s.heartbeat]), isolated || leaks.some(Boolean) ? sum(leaks) : null,
    bridge && s.ready && s.heartbeat && leases.ok > 0 && isolated,
    '固定夹具核验错误来源、源站、握手值与端口消息，主机可见租约，无法独立观测 DOM 和 RPC 可见性', false);
  return rows;
}

function clientSignals(report) {
  const ms = report?.maxWorkbenchTickMs;
  return { maxWorkbenchTickMs: Number.isSafeInteger(ms) && ms > 0 ? ms : null,
    workbenchFullscreen: typeof report?.workbenchFullscreen === 'boolean' ? report.workbenchFullscreen : null };
}

export function registerGateProbeRoutes({ workbenchOrigin, dnsSuffix = null, standalone = false }) {
  if (dnsSuffix !== null && !/^[a-f0-9]{20}\.probe\.invalid\.$/.test(dnsSuffix))
    throw new Error('Only synthetic DNS labels allowed');
  const expected = checkedOrigin(workbenchOrigin);
  let run;
  async function stop() {
    const old = run;
    run = null;
    if (!old) return;
    clearTimeout(old.timer);
    await Promise.all(old.servers.map(close));
  }
  async function start({ server }) {
    if (run) throw new Error('Probe already running');
    const origin = checkedOrigin(server.getOrigin());
    const r = run = { origin, nonce: key(), base: '/probe/' + key(), servers: [], udp: {},
      hits: Object.create(null), stops: new Set(), claimed: false, proof: key(), served: new Set(),
      leases: { ok: 0, stall: 0 }, createdAt: new Date().toISOString() };
    try {
      r.serverChecks = await serverChecks(expected);
      const hit = name => r.hits[name] = (r.hits[name] ?? 0) + 1;
      const sinkPath = '/' + key();
      const sink = http.createServer((req, res) => {
        if (!req.url.startsWith(sinkPath + '/')) return res.writeHead(404).end();
        const match = /^\/(open|blocked)\/(fetch|xhr|beacon|img|dns)$/.exec(req.url.slice(sinkPath.length));
        if (match && req.headers.host === (match[2] === 'dns' ?
            match[1] + '-' + r.domain : '127.0.0.1') + ':' + sink.address().port)
          hit(req.url.slice(sinkPath.length + 1));
        res.writeHead(204, { 'Timing-Allow-Origin': '*' }).end();
      });
      sink.on('upgrade', (req, socket) => {
        if (req.url.startsWith(sinkPath + '/') && /^\/(open|blocked)\/ws$/.test(req.url.slice(sinkPath.length)))
          hit(req.url.slice(sinkPath.length + 1));
        socket.destroy();
      });
      r.domain = dnsSuffix ?? randomBytes(8).toString('hex') + '.localhost';
      r.sink = 'http://127.0.0.1:' + await listen(sink) + sinkPath;
      r.servers.push(sink);
      for (const phase of ['open', 'blocked']) {
        const socket = dgram.createSocket('udp4');
        socket.on('message', data => {
          if (data.length >= 20 && data.readUInt16BE(0) === 1 && data.readUInt32BE(4) === 0x2112a442)
            hit(phase + '/rtc');
        });
        r.udp[phase] = await listen(socket);
        r.servers.push(socket);
      }
      r.timer = setTimeout(() => stop().catch(() => {}), 30000);
      r.timer.unref();
      return { url: origin + r.base + '/run', origin, nonce: r.nonce };
    } catch (error) {
      await stop();
      throw error;
    }
  }
  function handler(req, res, { origin, dest, origins }) {
    const r = run;
    if (!r || origin !== r.origin || !origins.has(expected) ||
        !req.url.startsWith(r.base + '/')) return false;
    const path = req.url.slice(r.base.length + 1);
    const { nonce, base, sink } = r;
    const ancestors = "'self' " + expected;
    if (path === 'evidence') {
      if (!r.claimed || !r.proof || req.method !== 'POST' || dest !== 'empty' ||
          req.headers.origin !== origin || req.headers['sec-fetch-site'] !== 'same-origin' ||
          req.headers['x-probe-proof'] !== r.proof) return false;
      r.proof = null;
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { if (body.length <= 2048) body += chunk; });
      req.on('end', () => {
        try {
          if (run !== r || body.length > 2048) throw new Error();
          const data = JSON.parse(body);
          if (!data || typeof data !== 'object' || Array.isArray(data) ||
              !Object.entries(data).every(([k,v]) => v === null ||
                (timingFields.has(k) ? Number.isSafeInteger(v) && v >= 0 : typeof v === 'boolean'))) throw new Error();
          r.signals = data;
          const snapshot = collectHostEvidence();
          const raw = {
            rows: rowsFromHost(snapshot, data, clientSignals(data)), ...clientSignals(data),
            timestamp: new Date().toISOString(),
            dnsAttempts: { open: data.openDNS === true, blocked: data.blockedDNS === true },
            gateState: 'failed_static_only',
          };
          const json = JSON.stringify(raw);
          r.summary = JSON.parse(json);
          res.setHeader('Content-Type', 'application/json');
          res.end(json);
        } catch { res.writeHead(400).end(); }
      });
      return true;
    }
    if (dest === 'empty' && req.method === 'POST' && req.headers.origin === origin &&
        (path === 'stop' || path === 'lease')) {
      const id = req.headers['x-preview-lease'];
      if (id !== nonce + 'bridge-ok' && id !== nonce + 'bridge-stall') return false;
      if (path === 'stop') r.stops.add(id);
      else r.leases[id.endsWith('ok') ? 'ok' : 'stall']++;
      res.writeHead(204).end();
      return true;
    }
    if (dest !== 'iframe' || req.method !== 'GET') return false;
    const scriptNonce = key();
    function reply(fn, args, policy) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; " +
        "script-src 'nonce-" + scriptNonce + "'; frame-ancestors " + ancestors + '; ' + policy);
      res.end('<!doctype html><body><script nonce="' + scriptNonce + '">' + js(fn, args) + '</script>');
      return true;
    }
    if (path === 'run' && !r.claimed) {
      r.claimed = true;
      return reply(runBench, { base, origin, nonce, expected, proof: r.proof },
        "frame-src 'self'; connect-src 'self'");
    }
    if (!r.claimed) return false;
    if (/^(?:bridge-(?:ok|stall)|port-bridge-(?:ok|stall)|(?:open|blocked)\/(?:net|meta|nav))$/.test(path)) {
      if (r.served.has(path)) return false;
      r.served.add(path);
    }
    if (/^bridge-(ok|stall)$/.test(path)) {
      shellDocument(res, { expected: origin, nonce: nonce + path, framePath: base + '/port-' + path,
        interactive: true, interval: 250, misses: 8, lease: nonce + path, control: base }, ancestors);
      return true;
    }
    if (/^port-bridge-(ok|stall)$/.test(path)) {
      res.setHeader('Connection-Allowlist', '()');
      return reply(portFixture, { origin, stall: path.endsWith('stall') }, 'sandbox allow-scripts');
    }
    if (/^hit\/(open|blocked)\/(meta|nav)$/.test(path)) {
      r.hits[path.slice(4)] = (r.hits[path.slice(4)] ?? 0) + 1;
      res.writeHead(204).end();
      return true;
    }
    if (!/^(open|blocked)\/(net|meta|nav)$/.test(path)) return false;
    const [phase, test] = path.split('/');
    const domain = phase + '-' + r.domain;
    const sinkOrigin = new URL(sink).origin;
    const domainSink = sinkOrigin.replace('127.0.0.1', domain);
    if (phase === 'blocked') res.setHeader('Connection-Allowlist', '()');
    res.setHeader('X-DNS-Prefetch-Control', 'on');
    return reply(networkFixture, { phase, test, sink, udp: r.udp[phase], domain, base, origin, standalone },
      'sandbox allow-scripts; img-src ' + sinkOrigin + '; connect-src ' + sinkOrigin + ' ' +
      domainSink + ' ' + sinkOrigin.replace('http:', 'ws:'));
  }
  function collectHostEvidence() {
    if (!run?.serverChecks) return null;
    return structuredClone({
      createdAt: run.createdAt, hits: { ...run.hits }, stops: run.stops.size,
      leases: run.leases, served: [...run.served], serverChecks: run.serverChecks,
      claimed: run.claimed, submitted: !!run.signals,
    });
  }

  // A valid nonce authenticates a run, not the claims in a renderer-supplied row.
  // Compare to the exact bench receipt, then recompute from current host counters
  // to catch late negative hits. Never serialize arbitrary client fields.
  function verifyClientReport(report) {
    const snapshot = collectHostEvidence();
    const stored = run?.summary;
    const integrity = !stored ? 'missing' :
      isDeepStrictEqual(report, stored) ? 'matched' : 'mismatch';
    const parent = clientSignals(run?.signals);
    const rows = snapshot ? rowsFromHost(snapshot, run.signals, parent) :
      GATE_CASES.map((name, i) => ({ name, id: i + 1, result: 'inconclusive', scope: '探针未启动或已过期',
        positive: null, negative: null, positiveHits: null, negativeHits: null, hostAttested: false }));
    if (integrity !== 'matched') {
      for (const row of rows) {
        if (row.result !== 'failed') row.result = 'inconclusive';
        row.hostAttested = false;
      }
    }
    return {
      rows, integrity, hostEvidence: snapshot, ...parent,
      timestamp: stored?.timestamp ?? new Date().toISOString(),
      dnsAttempts: { ...stored?.dnsAttempts }, gateState: 'failed_static_only',
      ...(standalone ? { fixtureMarker: { open: run?.signals?.openFixtureMarker === true,
        blocked: run?.signals?.fixtureMarker === true } } : {}),
      crossnodeHostVerified: false, cpuScope: '2350 ms bounded stall, not a permanent loop',
    };
  }
  return { handler, start, stop, collectHostEvidence, verifyClientReport };
}

async function closeBrowser(browser, profile) {
  if (!browser.pid) return;
  const done = new Promise(resolve => browser.once('exit', resolve));
  try {
    const [port, endpoint] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[a-z0-9-]+$/i.test(endpoint))
      throw new Error('Unexpected debug endpoint');
    const socket = new WebSocket('ws://127.0.0.1:' + port + endpoint);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await Promise.race([done, sleep(2500, null, { ref: false })]);
    socket.close();
  } catch { /* terminate only our own child */ }
  if (browser.exitCode === null && browser.signalCode === null) {
    browser.kill();
    await done;
  }
}

// Standalone only. The hidden WebView2 controller intercepts NewWindowRequested.
// The CrossNode workbench never runs this control or changes its own URL.
function standaloneResult(report) {
  report.userAgent = navigator.userAgent;
  try {
    const headless = /HeadlessChrome/.test(navigator.userAgent);
    const child = window.open(headless ? 'about:blank' : 'about:blank#positive', '_blank');
    report.popupPositive = !!child;
    child?.close();
    top.location.hash = 'artifact-probe-control';
    report.hashPositive = location.hash === '#artifact-probe-control';
  } catch { /* no positive control */ }
  return fetch(location.href, { method: 'POST', credentials: 'omit', body: JSON.stringify(report) })
    .then(() => { document.title = 'probe-complete'; });
}

// A real WebView2 controller requires an STA thread, a Windows message pump and
// a parent HWND. The runtime executable by itself is not a WebView2 host.
// Load the existing Microsoft-signed SDK pair by absolute path, never start its
// distributor or read any of that application's settings or user data.
const webViewHost = String.raw`
$ErrorActionPreference = 'Stop'
$phase = 'SDK'
$controller = $null
$form = $null
$code = 0
$script:popups = 0
$script:unexpected = 0
$deadline = [DateTime]::UtcNow.AddSeconds(39)
function Invoke-MessagePump {
  if ([DateTime]::UtcNow -ge $deadline) {throw 'timeout'}
  [System.Windows.Forms.Application]::DoEvents()
  [Threading.Thread]::Sleep(10)
}
function Wait-WebViewResult($task) {
  while (!$task.IsCompleted) {Invoke-MessagePump}
  return $task.GetAwaiter().GetResult()
}
try {
  $sdk = $env:PROBE_SDK
  foreach ($file in @('Microsoft.Web.WebView2.Core.dll','WebView2Loader.dll')) {
    $sig = Get-AuthenticodeSignature -LiteralPath (Join-Path $sdk $file)
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*') {
      throw 'SDK signature verification failed'
    }
  }
  Add-Type -AssemblyName System.Windows.Forms
  $assembly = [Reflection.Assembly]::LoadFrom((Join-Path $sdk 'Microsoft.Web.WebView2.Core.dll'))
  [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::SetLoaderDllFolderPath($sdk)
  $phase = 'environment'
  $form = [System.Windows.Forms.Form]::new()
  $form.ShowInTaskbar = $false
  $form.ClientSize = [Drawing.Size]::new(1200,800)
  $options = [Microsoft.Web.WebView2.Core.CoreWebView2EnvironmentOptions]::new()
  $options.AdditionalBrowserArguments = $env:PROBE_FLAGS
  $task = [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::CreateAsync($null, $env:PROBE_PROFILE, $options)
  $environment = Wait-WebViewResult $task
  $phase = 'controller'
  $controller = Wait-WebViewResult ($environment.CreateCoreWebView2ControllerAsync($form.Handle))
  $controller.Bounds = $form.ClientRectangle
  $controller.IsVisible = $true
  $view = $controller.CoreWebView2
  $phase = 'identity'
  $proc = Get-Process -Id $view.BrowserProcessId
  if ($proc.Path -ne $env:PROBE_EXE -or $environment.UserDataFolder -ne $env:PROBE_PROFILE) {
    throw 'unexpected browser runtime or user data folder'
  }
  $view.add_NewWindowRequested({
    param($sender,$request)
    $request.Handled = $true
    if ($request.Uri -eq 'about:blank#positive') { $script:popups++ } else { $script:unexpected++ }
  })
  $phase = 'navigation'
  # Optional controlled comparison only: no bridge object, IPC or user content.
  if ($env:PROBE_DOCUMENT_MARKER -eq '1') {
    [void](Wait-WebViewResult ($view.AddScriptToExecuteOnDocumentCreatedAsync("Object.defineProperty(window, '__cnProbeDocumentMarker', {value:true})")))
  }
  $view.Navigate($env:PROBE_ENTRY)
  $groups = @()
  $isolationTargets = @()
  $frameApi = 'pending'
  $capture = [DateTime]::UtcNow.AddMilliseconds(6150)
  while ($view.DocumentTitle -ne 'probe-complete') {
    Invoke-MessagePump
    if ($capture -and [DateTime]::UtcNow -ge $capture) {
      $capture = $null
      try {
        $frameApi = 'unavailable'
        $extended = Wait-WebViewResult ($environment.GetProcessExtendedInfosAsync())
        $frameApi = 'available'
        foreach ($renderer in $extended) {
          $labels = @()
          foreach ($frame in $renderer.AssociatedFrameInfos) {
            if ($frame.Source -eq $env:PROBE_ENTRY) { $labels += 'workbench' }
            elseif ($frame.Source -match '/(run|bridge-stall|port-bridge-stall|blocked/net|open/net)$') {
              $labels += $Matches[1]
            }
          }
          if ($labels.Count -gt 0) { $groups += ($labels -join ',') }
        }
      } catch { $groups = @() }
      # Browser-local frame targets in this isolated test controller only.
      # Discard URLs, target IDs and all fields except fixed fixture labels.
      try {
        $targets = Wait-WebViewResult ($view.CallDevToolsProtocolMethodAsync('Target.getTargets','{}'))
        foreach ($target in ($targets | ConvertFrom-Json).targetInfos) {
          if ($target.type -eq 'iframe' -and $target.url -match '/(run|bridge-stall|port-bridge-stall|blocked/net|open/net)$') {
            $isolationTargets += $Matches[1]
          }
        }
      } catch { $isolationTargets = @() }
    }
  }
  $phase = 'report'
  [Console]::WriteLine((@{
    executable = $proc.Path
    version = (Get-Item -LiteralPath $proc.Path).VersionInfo.ProductVersion
    browserPid = $proc.Id
    sdkVersion = $assembly.GetName().Version.ToString()
    controller = 'CoreWebView2Controller'
    documentMarkerEnabled = ($env:PROBE_DOCUMENT_MARKER -eq '1')
    rendererGroups = $groups
    frameApi = $frameApi
    iframeTargets = $isolationTargets
    hiddenHost = $true
    isolatedProfile = $true
    popupRequests = $script:popups
    unexpectedPopupRequests = $script:unexpected
  } | ConvertTo-Json -Compress))
} catch {
  [Console]::Error.WriteLine('WebView2 failure: ' + $phase + ' line ' + $_.InvocationInfo.ScriptLineNumber + ' HRESULT ' + $_.Exception.HResult)
  $code = 1
} finally {
  if ($controller) {$controller.Close()}
  if ($form) {$form.Dispose()}
  if ($proc) {[void]$proc.WaitForExit(5500)}
}
exit $code
`;

async function webViewController(profile, executable, entry, flags, marker) {
  const sdk = process.env.WEBVIEW2_PROBE_SDK ??
    'C:\\Program Files\\Nutstore\\bin-7.2.12';
  if (!path.isAbsolute(sdk) || !/^[A-Za-z]:\\/.test(sdk)) throw new Error('Local WebView2 SDK required');
  const command = Buffer.from(webViewHost, 'utf16le').toString('base64');
  const env = { ...process.env, TEMP: profile, TMP: profile, PROBE_PROFILE: profile,
    PROBE_DOCUMENT_MARKER: marker ? '1' : '0',
    PROBE_ENTRY: entry, PROBE_EXE: executable, PROBE_FLAGS: flags.join(' '), PROBE_SDK: sdk,
    WEBVIEW2_USER_DATA_FOLDER: profile, POWERSHELL_TELEMETRY_OPTOUT: '1',
    PSModuleAnalysisCachePath: path.join(profile, 'analysis-cache') };
  delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
  delete env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER;
  const ps = spawn('C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    ['-STA', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', command],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
  let stdout = '', stderr = '';
  ps.stdout.on('data', chunk => stdout += chunk);
  ps.stderr.on('data', chunk => stderr += chunk);
  const code = await new Promise((resolve, reject) => {
    ps.once('close', resolve);
    ps.once('error', reject);
  });
  if (code !== 0) throw new Error(stderr.match(/WebView2 failure: \w+ line \d+ HRESULT -?\d+/)?.[0] ??
    'Hidden WebView2 controller unavailable');
  const info = JSON.parse(stdout);
  if (info.executable.toLowerCase() !== executable.toLowerCase() || !info.isolatedProfile)
    throw new Error('WebView2 identity verification failed');
  return info;
}

// Parse only explicit resolver events for the exact, fresh test names.
// CSP response headers also contain the names. They prove the fixture loaded,
// but are NEVER counted as DNS. Do not copy NetLog URLs or request headers out.
export function resolverEvidence(log, suffix, attempts) {
  if (!/^[a-f0-9]{20}\.probe\.invalid\.$/.test(suffix)) throw new Error('Invalid probe name');
  const names = new Map(Object.entries(log.constants.logEventTypes).map(([k, v]) => [v, k]));
  const counters = phase => {
    const domain = phase + '-' + suffix;
    const events = [];
    const jobs = new Set();
    let headers = 0, allowlist = 0, resolverRequests = 0, systemTasks = 0;
    let firstHeader = -1, firstJob = -1;
    for (const [index, event] of log.events.entries()) {
      const name = names.get(event.type);
      const p = event.params;
      if (name === 'HTTP_TRANSACTION_READ_RESPONSE_HEADERS' && Array.isArray(p?.headers) &&
          p.headers.some(line => /^content-security-policy:/i.test(line) && line.includes(domain))) {
        if (firstHeader < 0) firstHeader = index;
        headers++;
        if (p.headers.some(line => /^connection-allowlist:\s*\(\)\s*$/i.test(line))) allowlist++;
      }
      if (event.phase !== 1) continue;
      if (name === 'HOST_RESOLVER_SYSTEM_TASK' && jobs.has(event.source.id)) {
        systemTasks++;
      } else {
        if (!['HOST_RESOLVER_MANAGER_REQUEST', 'HOST_RESOLVER_MANAGER_JOB',
              'HOST_RESOLVER_IMPL_JOB'].includes(name) || !p?.host) continue;
        let host;
        try {
          host = new URL(p.host.includes('://') ? p.host : 'http://' + p.host).hostname;
        } catch { continue; }
        if (host.replace(/\.$/, '') !== domain.slice(0, -1)) continue;
        if (name.endsWith('_REQUEST')) resolverRequests++;
        else {
          if (firstJob < 0) firstJob = index;
          jobs.add(event.source.id);
        }
      }
      events.push({ event: name, sourceId: event.source.id, timeMs: Number(event.time) });
    }
    return { domain, linkInserted: attempts?.[phase] === true, headers, allowlist, firstHeader,
      firstJob, resolverRequests, resolverJobs: jobs.size, systemTasks, events };
  };
  const positive = counters('open'), negative = counters('blocked');
  const paired = positive.linkInserted && negative.linkInserted &&
    positive.headers > 0 && negative.headers > 0 && !positive.allowlist &&
    negative.allowlist === negative.headers &&
    positive.firstHeader < positive.firstJob && positive.firstJob < negative.firstHeader &&
    positive.resolverRequests > 0 && positive.systemTasks > 0;
  return { id: 3, name: 'DNS', positive, negative,
    result: negative.resolverRequests || negative.resolverJobs ? 'failed' :
      paired ? 'observed' : 'inconclusive' };
}

function attachRuntimeEvidence(report, runtime, log, suffix) {
  report.runtime = runtime;
  report.crossnodeHostVerified = false;
  report.scope = 'Independent hidden WebView2 controller. No crossnode-desktop.exe host attestation.';
  report.gateState = 'failed_static_only';
  report.dnsScope = 'NetLog dns-prefetch only, fresh reserved FQDNs, resolver events not wire packets';
  const dns = resolverEvidence(log, suffix, report.dnsAttempts);
  report.rows[2] = { ...dns, scope: report.dnsScope, positiveHits: dns.positive.resolverJobs,
    negativeHits: dns.negative.resolverJobs || dns.negative.resolverRequests,
    hostAttested: dns.result !== 'inconclusive' };
  const popup = report.rows[9];
  report.popupScope = 'NewWindowRequested intercepted by hidden host; hash-only top navigation';
  popup.positive.newWindowRequests = runtime.popupRequests;
  popup.negative.newWindowRequests = runtime.unexpectedPopupRequests;
  popup.scope = report.popupScope;
  popup.positiveHits = runtime.popupRequests + Number(popup.positive.topHash === true);
  popup.negativeHits = runtime.unexpectedPopupRequests + Number(popup.negative.popup === true) +
    Number(popup.negative.topHashDenied === false);
  if (popup.negativeHits) popup.result = 'failed';
  else if (runtime.popupRequests === 1 && popup.positive.topHash &&
      popup.negative.popup === false && popup.negative.topHashDenied) popup.result = 'observed';
  if (report.integrity !== 'matched') throw new Error('Incomplete bench receipt');
  report.httpScope = 'Rows 5-8 use isolated production server instances and synthetic HTTP requests';
  report.fullscreenScope = 'Capability and request rejection, no physical display transition';
  return report;
}

// A restricted control run exercises the live desktop branch without NetLog,
// popup controls or URL changes. It is still an independent hidden process.
async function baseline(webview, desktopLimits = false, marker = false) {
  const executable = webview
    ? process.env.WEBVIEW2_PROBE_EXE ?? "C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\159.0.4402.78\\msedgewebview2.exe"
    : 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  if (webview && (!/^[A-Za-z]:\\/.test(executable) ||
      path.basename(executable).toLowerCase() !== 'msedgewebview2.exe'))
    throw new Error('WebView2 runtime path required');
  const profile = await mkdtemp(path.resolve(webview ? 'tests/security/.webview2-' : 'tests/security/.edge-'));
  const synthetic = randomBytes(10).toString('hex') + '.probe.invalid.';
  const netlog = path.join(profile, 'netlog.json');
  let browser, observer, probes, server, timer;
  try {
    let finish, fail, options;
    const done = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    // A rejected synthetic POST may precede controller shutdown.
    done.catch(() => {});
    const entry = '/' + key();
    observer = http.createServer((req, res) => {
      if (req.url !== entry) return res.writeHead(404).end();
      if (req.method === 'GET' && options) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        const scriptNonce = key();
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-src http:; connect-src 'self'; " +
          "script-src 'nonce-" + scriptNonce + "'; style-src 'self' 'nonce-" + scriptNonce + "'");
        const complete = desktopLimits ? function submit(report) {
          report.userAgent = navigator.userAgent;
          return fetch(location.href, { method: 'POST', credentials: 'omit', body: JSON.stringify(report) })
            .then(() => { document.title = 'probe-complete'; });
        } : standaloneResult;
        res.end('<!doctype html><body><script nonce="' + scriptNonce + '">' + buildRealShellProbeScript(options) +
          '.then(' + complete.toString() + ')</script>');
      } else if (req.method === 'POST') {
        let data = '';
        req.on('data', chunk => { if (data.length < 32768) data += chunk; });
        req.on('end', () => {
          res.writeHead(204).end();
          try {
            const report = JSON.parse(data);
            if (report.rows?.length === GATE_CASES.length) finish(report);
          } catch { fail(new Error('Invalid diagnostic response')); }
        });
      } else res.writeHead(403).end();
    });
    const workbenchOrigin = 'http://127.0.0.1:' + await listen(observer);
    probes = registerGateProbeRoutes({ workbenchOrigin,
      dnsSuffix: webview && !desktopLimits ? synthetic : null, standalone: !desktopLimits });
    function checked(raw) {
      const { userAgent, popupPositive, hashPositive, ...receipt } = raw;
      const verified = probes.verifyClientReport(receipt);
      if (verified.integrity !== 'matched') throw new Error('Probe report mismatch');
      verified.userAgent = userAgent;
      if (desktopLimits) return verified;
      const popup = verified.rows[9];
      popup.positive.topHash = hashPositive === true;
      if (!webview) {
        popup.positive.popup = popupPositive === true;
        popup.scope = 'Headless Edge blank popup and hash-only top navigation';
        popup.positiveHits = Number(popup.positive.popup) + Number(popup.positive.topHash);
        popup.negativeHits = Number(popup.negative.popup === true) + Number(popup.negative.topHashDenied === false);
        if (popup.positiveHits === 2 && popup.negative.popup === false && popup.negative.topHashDenied === true)
          popup.result = 'observed';
      }
      return verified;
    }
    server = createSandboxServer({ allowedWorkbenchOrigins: [workbenchOrigin],
      capabilityStore: createCapabilityStore(), gateProbeHandler: probes.handler });
    await server.start();
    options = await probes.start({ server });
    if (webview) {
      const runtime = await webViewController(profile, executable, workbenchOrigin + entry, [
        '--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--no-proxy-server', ...(desktopLimits ? [] : ['--disable-popup-blocking', '--log-net-log="' + netlog + '"']),
      ], marker);
      timer = setTimeout(() => fail(new Error('No WebView2 report')), 2000);
      const report = await done;
      if (desktopLimits) {
        const verified = checked(report);
        verified.runtime = runtime;
        verified.scope = 'Independent hidden WebView2 with desktop probe limits, no NetLog or popup controls';
        if (runtime.popupRequests || runtime.unexpectedPopupRequests) throw new Error('Unexpected popup');
        return verified;
      }
      const log = JSON.parse(await readFile(netlog, 'utf8'));
      return attachRuntimeEvidence(checked(report), runtime, log, synthetic);
    }
    browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-extensions',
      '--disable-sync', '--disable-popup-blocking', '--no-proxy-server', '--remote-debugging-port=0',
      '--user-data-dir=' + profile, '--disk-cache-dir=' + path.join(profile, 'cache'),
      workbenchOrigin + entry], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, TEMP: profile, TMP: profile } });
    const diagnostics = new Set();
    browser.stderr.on('data', data => {
      for (const m of data.toString().matchAll(/(?:ERROR|FATAL):([\w.\\/-]+)\((\d+)\)/g))
        diagnostics.add(m[1] + ':' + m[2]);
    });
    browser.once('error', () => fail(new Error('Edge could not start')));
    browser.once('exit', code => code && fail(new Error('Edge stopped: ' + code + ' ' + [...diagnostics].join(','))));
    timer = setTimeout(() => fail(new Error('Edge preflight timeout ' + [...diagnostics].join(','))), 26000);
    return checked(await done);
  } finally {
    clearTimeout(timer);
    if (browser) await closeBrowser(browser, profile);
    try {
      await Promise.all([probes?.stop(), server?.stop(), close(observer)]);
    } finally {
      await sleep(400);
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
}

export const edgeBaseline = () => baseline(false);
export const webview2Baseline = () => baseline(true);

if (import.meta.main && process.argv.some(arg => ['--mode=edge','--mode=webview2'].includes(arg))) {
  const webview = process.argv.includes('--mode=webview2');
  const desktopLimits = webview && process.argv.includes('--desktop-limits');
  const marker = webview && process.argv.includes('--document-marker');
  if (marker && desktopLimits) throw new Error('Use the independent full controller for the marker control');
  const report = await baseline(webview, desktopLimits, marker);
  console.table(report.rows.map(row => ({ ...row, positive: JSON.stringify(row.positive),
    negative: JSON.stringify(row.negative) })));
  console.log(JSON.stringify({ mode: webview ? 'standalone-webview2-runtime' : 'edge-preflight', ...report }));
}
