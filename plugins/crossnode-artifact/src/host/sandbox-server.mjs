import { trustedImageTags } from './markdown-images.mjs';
import { isSafeStaticFragment } from '../shared/sanitizer.mjs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { LIMITS } from '../shared/contracts.mjs';

const permissions = ['fullscreen', 'camera', 'microphone', 'geolocation', 'payment',
  'display-capture', 'usb', 'serial', 'hid', 'midi', 'clipboard-read', 'clipboard-write',
  'screen-wake-lock', 'picture-in-picture', 'publickey-credentials-get', 'web-share',
  'local-fonts', 'accelerometer', 'gyroscope', 'magnetometer', 'autoplay', 'encrypted-media',
  'gamepad', 'publickey-credentials-create', 'xr-spatial-tracking', 'storage-access',
  'window-management'].map(name => name + '=()').join(', ');

export function checkedOrigin(origin) {
  if (typeof origin !== 'string' || !/^https?:\/\//.test(origin) ||
      new URL(origin).origin !== origin) throw new Error('Invalid workbench origin');
  return origin;
}

// Also used with fixed, non-user-controlled fixtures in the diagnostic harness.
// This function is serialized into a nonce script. Do not close over host variables.
export function shellController({ expected, nonce, framePath, interactive, interval, misses, lease, control = '' }) {
  const frame = document.querySelector('iframe');
  let port, timer, started = false, stopped = false, ready = false, busy = false;
  let last = performance.now();
  let sampleAt, largestGap = 0;
  const notify = type => parent.postMessage({ type, nonce }, expected);
  function update(action) {
    return fetch(control + '/' + action, { method: 'POST', credentials: 'omit',
      headers: { 'X-Preview-Lease': lease }, keepalive: action === 'stop' });
  }
  function stop(cause) {
    if (control) document.documentElement.dataset.cause = String(cause);
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    port?.close();
    frame.src = 'about:blank';
    frame.remove();
    notify('stop');
    update('stop').catch(() => {});
  }
  function receive({ data }) {
    if (stopped || !data || typeof data !== 'object' || Array.isArray(data)) return;
    const keys = Object.keys(data);
    if (data.type === 'resize' && keys.length === 2 && Number.isSafeInteger(data.height) &&
        data.height > 0 && data.height <= 4096) {
      // The workbench controls the actual viewport. Never forward arbitrary child fields.
      return;
    }
    if (keys.length !== 1) return;
    if (data.type === 'error' || data.type === 'stop') return stop();
    if ((data.type === 'ready' && !ready) || (data.type === 'heartbeat' && ready)) {
      const now = performance.now();
      if (control && !ready) document.documentElement.dataset.firstReadyMs = String(Math.ceil(now - last));
      // An overdue MessagePort event may run before an equally delayed timer.
      // Never let it reset the deadline after a shared renderer stall.
      if (now - last > interval * misses) return stop('late-message');
      last = now;
      if (!ready) notify('ready');
      ready = true;
    }
  }
  function loaded() {
    if (stopped) return;
    if (port || ready) return stop('repeat-load');
    if (!interactive) {
      ready = true;
      notify('ready');
      return;
    }
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = receive;
    // The child has an opaque origin. Transfer only this port.
    frame.contentWindow.postMessage({ type: 'ready' }, '*', [channel.port2]);
  }
  addEventListener('message', event => {
    if (stopped || event.source !== parent || event.origin !== expected) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.nonce !== nonce ||
        Object.keys(data).length !== 2 || event.ports.length) return;
    if (data.type === 'stop') return stop();
    if (data.type !== 'ready' || started) return;
    started = true;
    last = performance.now();
    if (control) sampleAt = last;
    frame.addEventListener('load', loaded);
    frame.src = framePath;
    timer = setInterval(async () => {
      if (control) {
        const now = performance.now();
        largestGap = Math.max(largestGap, Math.ceil(now - sampleAt));
        document.documentElement.dataset.maxShellTickMs = String(largestGap);
        sampleAt = now;
      }
      if ((!ready || interactive) && performance.now() - last > interval * misses) return stop(port ? 'hb' : 'load');
      if (!ready || busy) return;
      busy = true;
      try {
        if (!(await update('lease')).ok) stop('lease');
        else if (!stopped) notify('heartbeat');
      } catch { stop('connection'); }
      finally { busy = false; }
    }, interval);
  });
  addEventListener('pagehide', stop, { once: true });
}

function innerController(origin, interval) {
  addEventListener('message', function connect(event) {
    if (event.source !== parent || event.origin !== origin ||
        event.data?.type !== 'ready' || event.ports.length !== 1) return;
    removeEventListener('message', connect);
    event.stopImmediatePropagation();
    const port = event.ports[0];
    port.postMessage({ type: 'ready' });
    const timer = setInterval(() => port.postMessage({ type: 'heartbeat' }), interval);
    addEventListener('pagehide', () => { clearInterval(timer); port.close(); }, { once: true });
  }, true);
}

export function shellDocument(res, config, ancestors = config.expected) {
  const nonce = randomBytes(24).toString('base64url');
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'", "frame-src 'self'", "connect-src 'self'", "base-uri 'none'",
    "form-action 'none'", "object-src 'none'", "worker-src 'none'", 'frame-ancestors ' + ancestors,
    "script-src 'nonce-" + nonce + "'", "style-src 'nonce-" + nonce + "'",
  ].join('; '));
  res.end('<!doctype html><meta charset="utf-8"><style nonce="' + nonce +
    '">html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fbf8f2}iframe{margin:0;border:0;width:100%;height:100%;display:block;background:#fbf8f2}</style>' +
    '<iframe title="AI 生成预览" sandbox="' + (config.interactive ? 'allow-scripts' : '') +
    '" referrerpolicy="no-referrer"></iframe><script nonce="' + nonce + '">(' +
    shellController.toString() + ')(' + JSON.stringify(config).replaceAll('<', '\\u003c') + ')</script>');
}

/** Host can preflight the same immutable string before issuing the preview.
 * The fast reject applies only to tags. Attribute checks belong to the strict parser. */
export function validateStaticBody(html, type, imageManifest) {
  const tags = trustedImageTags(html, type, imageManifest);
  const ok = typeof html === 'string' &&
    !/<\s*(?:script|iframe|frame|meta|base|object|embed|link|form|foreignobject|animate\w*|set)\b|<[^<>]*\s(?:fill|stroke|mask|clip-path)=["']url\((?!#)/i.test(html) &&
    isSafeStaticFragment(html, tags);
  return { ok, downgraded: !ok,
    downgradedReason: ok ? null : '静态预览未通过安全校验，已改为显示转义源码。' };
}

function staticBody(session) {
  const { staticHtml, type, imageManifest } = session;
  const result = validateStaticBody(staticHtml, type, imageManifest);
  if (result.ok) return { html: staticHtml, images: Boolean(trustedImageTags(staticHtml, type, imageManifest)?.length) };
  const text = session.contentBytes.toString('utf8');
  return { images: false, html: '<p>' + result.downgradedReason + '</p><pre>' +
    text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</pre>' };
}

// No controller, bridge, or gate-dependent permissions on the inline path.
function inlineDocument(res, s) {
  const body = staticBody(s);
  res.setHeader('Connection-Allowlist', '()');
  res.setHeader('Content-Security-Policy', [
    'sandbox', "default-src 'none'", "frame-src 'none'", "worker-src 'none'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'",
    'frame-ancestors ' + s.workbenchOrigin, "style-src 'unsafe-inline'", "script-src 'none'",
    body.images ? 'img-src data:' : "img-src 'none'", "font-src 'none'", "media-src 'none'", "connect-src 'none'",
  ].join('; '));
  res.end('<!doctype html><meta charset="utf-8">' + body.html);
}

function frameDocument(res, s, origin, expected) {
  const js = s.interactiveAllowed;
  const fragment = js ? null : staticBody(s);
  const online = js && s.onlineApproved && !!s.onlineGrantId;
  if (!online) res.setHeader('Connection-Allowlist', '()');
  res.setHeader('Content-Security-Policy', [
    js ? 'sandbox allow-scripts' : 'sandbox', "default-src 'none'", "frame-src 'none'",
    "worker-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
    "frame-ancestors 'self' " + expected, "style-src 'unsafe-inline'",
    js ? "script-src 'unsafe-inline'" : "script-src 'none'",
    online ? 'img-src data: https:' : (js || fragment.images) ? 'img-src data:' : "img-src 'none'",
    online ? 'connect-src https: wss:' : "connect-src 'none'",
  ].join('; '));
  const body = js ? '<script>(' + innerController.toString() + ')(' + JSON.stringify(origin) +
    ',' + LIMITS.HEARTBEAT_INTERVAL_MS + ')</script>' + s.contentBytes.toString('utf8') : fragment.html;
  res.end('<!doctype html><meta charset="utf-8">' + body);
}

export function createSandboxServer({ allowedWorkbenchOrigins, capabilityStore: store,
  gateProbeHandler, logger } = {}) {
  const origins = new Set(Array.from(allowedWorkbenchOrigins ?? [], checkedOrigin));
  if (!origins.size || !store) throw new Error('Missing sandbox configuration');
  let origin, timer;
  const leases = new Map();
  const deny = (res, status = 403) => {
    res.statusCode = status;
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'");
    res.end();
  };

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Permissions-Policy', permissions);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    const headers = req.headersDistinct;
    const dest = headers['sec-fetch-dest'];
    if (!origin || headers.host?.length !== 1 || 'http://' + headers.host[0] !== origin ||
        (headers.origin && (headers.origin.length !== 1 ||
        (headers.origin[0] !== origin && !origins.has(headers.origin[0])))) ||
        dest?.length !== 1) return deny(res);

    if (req.method === 'POST' && (req.url === '/stop' || req.url === '/lease')) {
      if (headers.origin?.[0] !== origin || dest[0] !== 'empty' ||
          headers['x-preview-lease']?.length !== 1) return deny(res);
      const lease = headers['x-preview-lease'][0];
      const id = leases.get(lease);
      if (!id) return deny(res);
      if (req.url === '/stop') {
        leases.delete(lease);
        store.revokePreview(id);
      } else if (!store.touch(id)) return deny(res);
      res.statusCode = 204;
      return res.end();
    }
    if (req.url.startsWith('/probe/') && gateProbeHandler) {
      if (await gateProbeHandler(req, res, { origin, dest: dest[0], origins: new Set(origins) })) return;
      return deny(res);
    }
    if (req.method !== 'GET' || dest[0] !== 'iframe') return deny(res);
    const match = /^\/(shell|frame|inline)\/([A-Za-z0-9_-]{43})$/.exec(req.url);
    if (!match) return deny(res, 404);
    if (match[1] === 'inline') {
      const requestOrigin = headers.origin?.[0];
      const s = store.readInlinePreview(match[2], requestOrigin);
      if (!s || s.expired) return deny(res, s?.expired ? 410 : 403);
      if (!origins.has(s.workbenchOrigin) ||
          (requestOrigin !== undefined && requestOrigin !== s.workbenchOrigin)) return deny(res);
      return inlineDocument(res, s);
    }
    const shell = match[1] === 'shell';
    const s = shell ? store.consumeShellToken(match[2]) : store.consumeFrameToken(match[2]);
    if (!s || s.expired) return deny(res, s?.expired ? 410 : 403);
    const expected = s.workbenchOrigin ?? origins.values().next().value;
    if (!origins.has(expected)) {
      store.revokePreview(s.previewInstanceId);
      return deny(res);
    }
    if (!shell) return frameDocument(res, s, origin, expected);
    const lease = randomBytes(32).toString('base64url');
    leases.set(lease, s.previewInstanceId);
    shellDocument(res, { expected, nonce: s.handshakeNonce, framePath: '/frame/' + s.frameToken,
      interactive: s.interactiveAllowed, interval: LIMITS.HEARTBEAT_INTERVAL_MS,
      misses: LIMITS.HEARTBEAT_MISS_LIMIT, lease });
  }

  const httpd = http.createServer({ requestTimeout: 10000, headersTimeout: 5000,
    keepAliveTimeout: 2000 }, (req, res) => handle(req, res).catch(() => {
    if (!res.headersSent) deny(res, 500);
    else res.destroy();
    logger?.warn?.('Sandbox request rejected');
  }));
  httpd.maxConnections = 64;
  httpd.on('clientError', (_, socket) => socket.destroy());

  async function start() {
    if (origin) return origin;
    await new Promise((resolve, reject) => {
      httpd.once('error', reject);
      httpd.listen(0, '127.0.0.1', () => {
        httpd.off('error', reject);
        resolve();
      });
    });
    origin = 'http://127.0.0.1:' + httpd.address().port;
    timer = setInterval(() => {
      store.cleanupExpired();
      for (const [lease, id] of leases) if (!store.getSession(id)) leases.delete(lease);
    }, LIMITS.HEARTBEAT_INTERVAL_MS);
    timer.unref();
    return origin;
  }

  async function stop() {
    clearInterval(timer);
    origin = undefined;
    leases.clear();
    store.revokeAll();
    if (httpd.listening) await new Promise(resolve => {
      httpd.close(resolve);
      httpd.closeAllConnections();
    });
  }

  function buildUrl(route, token) {
    if (!origin || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new Error('Invalid sandbox reference');
    return origin + route + token;
  }

  return { start, stop, getOrigin: () => origin,
    buildShellUrl: token => buildUrl('/shell/', token),
    buildInlineUrl: token => buildUrl('/inline/', token),
  };
}
