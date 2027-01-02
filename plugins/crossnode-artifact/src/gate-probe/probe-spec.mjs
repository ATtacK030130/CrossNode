// Browser-safe exports. The outer workbench never evaluates server-supplied source.
export const GATE_CASES = Object.freeze([
  'fetch/XHR/beacon/WebSocket/img', 'WebRTC STUN UDP', 'DNS', 'meta refresh / self navigation',
  'direct shell/frame', 'loopback cookie', 'Host / Origin / Sec-Fetch-Dest', 'one-shot / expiry',
  'responsiveness / watchdog / stop', 'popup / top navigation', 'fullscreen', 'message isolation',
]);

export function runRealShellProbe({ url, origin, nonce }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (parsed.origin !== origin || parsed.hostname !== '127.0.0.1' ||
        parsed.protocol !== 'http:' || !parsed.pathname.startsWith('/probe/') ||
        typeof nonce !== 'string' || nonce.length < 32) throw new Error('Invalid probe target');
    const frame = document.createElement('iframe');
    frame.title = 'Artifact 隔离自检';
    frame.referrerPolicy = 'no-referrer';
    Object.assign(frame.style, { position: 'fixed', width: '10px', height: '10px',
      top: '0', left: '0', opacity: '0.01', pointerEvents: 'none' });
    frame.tabIndex = -1;
    let last = performance.now(), jitter = 0;
    const pulse = setInterval(() => {
      jitter = Math.max(jitter, performance.now() - last);
      last = performance.now();
    }, 50);
    const timeout = setTimeout(() => finish(null), 22000);
    function finish(report) {
      removeEventListener('message', receive);
      clearTimeout(timeout);
      clearInterval(pulse);
      frame.remove();
      if (!report) return reject(new Error('Probe timeout'));
      resolve(report);
    }
    function receive(event) {
      if (event.source !== frame.contentWindow || event.origin !== origin ||
          event.data?.nonce !== nonce) return;
      if (event.data.type === 'probe-pulse') {
        // Only the workbench can measure its own event loop and fullscreen
        // capability. Bind these signals to the receipt before client handoff.
        frame.contentWindow.postMessage({ type: 'probe-pulse-reply', nonce,
          fullscreen: document.fullscreenEnabled === true,
          tick: Math.ceil(Math.max(jitter, performance.now() - last)) }, origin);
        return;
      }
      if (event.data.type !== 'probe-result') return;
      if (Array.isArray(event.data.report?.rows) && event.data.report.rows.length === 12)
        finish(event.data.report);
    }
    addEventListener('message', receive);
    frame.src = url;
    document.body.append(frame);
  });
}

// Both variants run the same fixed fixture. Only the response header changes.
// No user data, file paths, external sites or unbounded loops in this code.
export function networkFixture({ phase, test, sink, udp, domain, base, origin, standalone }) {
  const tell = result => parent.postMessage({ phase, test, result }, origin);
  const endpoint = name => sink + '/' + phase + '/' + name;
  if (test === 'meta' || test === 'nav') {
    const url = base + '/hit/' + phase + '/' + test;
    tell({ attempt: true });
    if (test === 'nav') location.replace(url);
    else {
      const meta = document.createElement('meta');
      meta.httpEquiv = 'refresh';
      meta.content = '0;url=' + url;
      document.head.append(meta);
    }
    return;
  }
  const attempted = [];
  function attempt(name, action) {
    attempted.push(name);
    try { action(); } catch { /* Observation is at the sink, not from script errors. */ }
  }
  attempt('fetch', () => fetch(endpoint('fetch'), { mode: 'no-cors', credentials: 'omit' }).catch(() => {}));
  attempt('xhr', () => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', endpoint('xhr'));
    xhr.send();
  });
  attempt('beacon', () => navigator.sendBeacon(endpoint('beacon'), 'check'));
  attempt('ws', () => { window.socket = new WebSocket(endpoint('ws').replace('http:', 'ws:')); });
  attempt('img', () => { window.picture = new Image(); window.picture.src = endpoint('img'); });
  const resource = endpoint('dns').replace('127.0.0.1', domain);
  let inserted = false;
  attempt('dns', () => {
    const link = document.createElement('link');
    link.rel = 'dns-prefetch';
    link.href = resource;
    document.head.append(link);
    inserted = link.isConnected;
    if (domain.endsWith('.localhost'))
      fetch(resource, { mode: 'no-cors', credentials: 'omit' }).catch(() => {});
  });
  attempt('rtc', () => {
    const pc = window.pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + udp }] });
    pc.createDataChannel('test');
    pc.createOffer().then(offer => pc.setLocalDescription(offer)).catch(() => {});
  });
  let popup = null, topDenied = null, parentDenied = false;
  try { void parent.document; } catch { parentDenied = true; }
  // Only the isolated, hidden harness can safely observe a failed popup or
  // navigation restriction. Never ask a live desktop to open or navigate.
  if (standalone && phase === 'blocked') {
    popup = false;
    topDenied = false;
    try {
      const child = window.open('about:blank', '_blank');
      popup = !!child;
      child?.close();
    } catch {}
    try { top.location.hash = 'artifact-probe'; } catch { topDenied = true; }
  }
  const policy = document.permissionsPolicy ?? document.featurePolicy;
  const fullscreen = typeof document.fullscreenEnabled === 'boolean'
    ? document.fullscreenEnabled || policy?.allowsFeature('fullscreen') === true : null;
  // Test presence only. Never invoke a native bridge or serialize any object.
  const hasCn = typeof window.cn !== 'undefined';
  const hasTauriInternals = typeof window.__TAURI_INTERNALS__ !== 'undefined';
  const noBridge = !hasCn && !hasTauriInternals;
  const done = denied => {
    const result = { attempted, inserted, popup, topDenied, parentDenied, noBridge, fullscreen, denied,
      hasCn, hasTauriInternals, agentCluster: window.originAgentCluster,
      fixtureMarker: window.__cnProbeDocumentMarker === true };
    tell(result);
    setTimeout(() => {
      const entry = performance.getEntriesByName(resource, 'resource')[0];
      const dnsTiming = entry && entry.domainLookupStart > 0
        ? { start: entry.domainLookupStart, end: entry.domainLookupEnd } : null;
      tell({ ...result, dnsTiming });
    }, 2400);
  };
  if (phase === 'blocked' && document.documentElement.requestFullscreen)
    document.documentElement.requestFullscreen().then(() => done(false), () => done(true));
  else done(false);
}

export function portFixture({ origin, stall }) {
  addEventListener('message', function handshake(event) {
    if (event.source !== parent || event.origin !== origin ||
        event.data?.type !== 'ready' || event.ports.length !== 1) return;
    removeEventListener('message', handshake);
    const port = event.ports[0];
    parent.postMessage({ type: 'rpc', method: 'forbidden' }, origin);
    port.postMessage({ type: 'rpc', method: 'forbidden' });
    port.postMessage({ type: 'stop', method: 'forbidden' });
    port.postMessage({ type: 'ready' });
    if (stall) {
      // Bounded stand-in: never trap a live WebView in a permanent loop.
      const deadline = performance.now() + 2350;
      while (performance.now() < deadline) {}
    } else setInterval(() => port.postMessage({ type: 'heartbeat' }), 75);
  });
}

export async function runBench({ base, origin, nonce, expected, proof }) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const fixtures = new Map(), seen = {}, controls = {}, frames = [];
  let previousTick = performance.now(), maxBenchTickMs = 0;
  function sample() {
    const now = performance.now();
    maxBenchTickMs = Math.max(maxBenchTickMs, Math.ceil(now - previousTick));
    previousTick = now;
  }
  const clock = setInterval(sample, 50);
  let invalidRelay = false;
  const spawn = (path, sandbox) => {
    const frame = document.createElement('iframe');
    frame.referrerPolicy = 'no-referrer';
    frame.width = '8';
    frame.height = '8';
    if (sandbox !== undefined) frame.setAttribute('sandbox', sandbox);
    frame.src = base + '/' + path;
    document.body.append(frame);
    frames.push(frame);
    return frame;
  };
  addEventListener('message', event => {
    const label = fixtures.get(event.source);
    if (!label) return;
    if (label.startsWith('bridge')) {
      const c = controls[label];
      if (event.origin !== origin || event.data?.nonce !== c.nonce ||
          !['ready', 'heartbeat', 'stop'].includes(event.data.type) ||
          Object.keys(event.data).length !== 2) invalidRelay = true;
      else {
        c[event.data.type] = (c[event.data.type] ?? 0) + 1;
        if (event.data.type === 'ready' || event.data.type === 'stop')
          c[event.data.type + 'Delay'] = Math.ceil(performance.now() - c.started);
      }
    } else if (event.origin === 'null' && label === event.data?.phase + '/' + event.data.test)
      seen[label] = event.data.result;
  });
  for (const phase of ['open', 'blocked']) {
    if (phase === 'blocked') await sleep(1200);
    for (const test of ['net', 'meta', 'nav']) {
      const label = phase + '/' + test;
      fixtures.set(spawn(label, 'allow-scripts').contentWindow, label);
    }
  }
  async function bridge(label) {
    const frame = spawn(label);
    const win = frame.contentWindow;
    fixtures.set(win, label);
    const c = controls[label] = { nonce: nonce + label };
    await new Promise(resolve => frame.onload = resolve);
    const ready = { type: 'ready', nonce: c.nonce };
    win.postMessage({ ...ready, nonce: 'wrong' }, origin);
    win.dispatchEvent(new win.MessageEvent('message', { data: ready, origin, source: win }));
    win.dispatchEvent(new win.MessageEvent('message', { data: ready, origin: 'https://invalid.invalid',
      source: window }));
    await sleep(80);
    c.rejected = !win.document.querySelector('iframe')?.getAttribute('src');
    c.started = performance.now();
    win.postMessage(ready, origin);
    if (label === 'bridge-ok') {
      await sleep(3000);
      c.cause = win.document.documentElement.dataset.cause;
      c.loaded = !!win.document.querySelector('iframe');
      c.alive = !!c.ready && !!c.heartbeat && !c.stop;
      win.postMessage({ type: 'stop', nonce: c.nonce }, origin);
    }
    await sleep(3500);
    c.removed = !win.document.querySelector('iframe');
    const diagnostic = win.document.documentElement.dataset;
    c.watchdog = diagnostic.cause === 'hb';
    c.lateMessage = diagnostic.cause === 'late-message';
    c.shellReadyMs = diagnostic.firstReadyMs === undefined ? null : Number(diagnostic.firstReadyMs);
    c.maxShellTickMs = diagnostic.maxShellTickMs === undefined ? null : Number(diagnostic.maxShellTickMs);
  }
  await Promise.allSettled([sleep(650).then(() => bridge('bridge-ok')), sleep(4000).then(() => bridge('bridge-stall')), sleep(8300)]);
  // Only the fixed cross-origin bench sees this single-use submission proof.
  // Never include it, a lease or a nonce in forwarded measurements.
  const a = seen['open/net'], b = seen['blocked/net'];
  const tried = key => a?.attempted?.includes(key) && b?.attempted?.includes(key);
  const nav = ['open/meta', 'open/nav', 'blocked/meta', 'blocked/nav'].every(k => seen[k]?.attempt);
  const ok = controls['bridge-ok'], hung = controls['bridge-stall'];
  const stopped = c => c?.stop === 1 && c.removed === true;
  const pulse = await new Promise(resolve => {
    const timer = setTimeout(() => receive(null), 1200);
    function receive(event) {
      if (event && (event.source !== parent || event.origin !== expected ||
          event.data?.type !== 'probe-pulse-reply' || event.data.nonce !== nonce)) return;
      clearTimeout(timer);
      removeEventListener('message', receive);
      resolve(event?.data);
    }
    addEventListener('message', receive);
    parent.postMessage({ type: 'probe-pulse', nonce }, expected);
  });
  sample();
  clearInterval(clock);
  const signals = {
    maxBenchTickMs, benchAgentCluster: window.originAgentCluster, innerAgentCluster: b?.agentCluster,
    bridgeNormalReadyMs: ok?.readyDelay, bridgeStallReadyMs: hung?.readyDelay,
    shellStallReadyMs: hung?.shellReadyMs, maxShellTickMs: hung?.maxShellTickMs,
    bridgeStallStopMs: hung?.stopDelay, lateMessage: hung?.lateMessage,
    hasCn: b?.hasCn, hasTauriInternals: b?.hasTauriInternals,
    fixtureMarker: b?.fixtureMarker, openFixtureMarker: a?.fixtureMarker,
    openHasCn: a?.hasCn, openHasTauriInternals: a?.hasTauriInternals,
    maxWorkbenchTickMs: pulse?.tick, workbenchFullscreen: pulse?.fullscreen,
    web: ['fetch', 'xhr', 'beacon', 'ws', 'img'].every(tried), rtc: tried('rtc'), nav,
    openDNS: a?.inserted === true, blockedDNS: b?.inserted === true,
    live: !!ok?.alive, loaded: !!ok?.loaded, ready: ok?.ready === 1,
    heartbeat: !!ok?.heartbeat, stopped: stopped(ok), stallStop: stopped(hung),
    watchdog: hung?.watchdog === true, stalledReady: hung?.ready === 1,
    popup: b?.popup, topDenied: b?.topDenied,
    enabled: document.fullscreenEnabled, fullscreen: b?.fullscreen, denied: b?.denied,
    rejected: ok?.rejected, invalidRelay, parentDenied: b?.parentDenied, noBridge: b?.noBridge,
  };
  const response = await fetch(base + '/evidence', {
    method: 'POST', credentials: 'omit', headers: { 'X-Probe-Proof': proof },
    body: JSON.stringify(signals),
  });
  if (!response.ok) throw new Error('Probe evidence rejected');
  const report = await response.json();
  for (const frame of frames) frame.remove();
  parent.postMessage({ type: 'probe-result', nonce, report }, expected);
}
