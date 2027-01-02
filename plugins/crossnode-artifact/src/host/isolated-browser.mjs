/**
 * CrossNode Artifact Plugin (Epoch 21) — Isolated Headless Browser (CDP) Child-Process Session Manager.
 *
 * Route A architecture:
 * - Launches a completely independent OS headless Edge/Chrome process with an ephemeral temp profile,
 *   ZERO Tauri/CrossNode host bridges (`cn`, `__TAURI_INTERNALS__`, `__TAURI__`, `chrome.webview` do not exist),
 *   strict `--proxy-server` + `--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"` (ZERO direct network/DNS),
 *   CDP-layer popup & top-level navigation blocking, and an active busy-loop watchdog that kills hung renderers
 *   with ZERO workbench stall.
 * - Streams live PNG/JPEG frames & dispatches mouse/wheel/keyboard/resize input back to the CrossNode chat bubble
 *   and side panel over pure Node 24 built-in `WebSocket` (ZERO external npm dependencies).
 */

import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ERROR_CODES } from '../shared/contracts.mjs';

// Both Chromium capture paths encode baseline JPEG. Read the SOF marker from
// the small header only, without decoding the entire frame on the event loop.
const JPEG_QUALITY = 88;
function jpegSize(data) {
  const header = Buffer.from(data.slice(0, 2048), 'base64');
  for (let i = 2; i + 8 < header.length && header[i] === 0xff;) {
    const marker = header[i + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return { pixelWidth: header.readUInt16BE(i + 7), pixelHeight: header.readUInt16BE(i + 5) };
    }
    i += 2 + header.readUInt16BE(i + 2);
  }
  return null;
}

const DEFAULT_BROWSER_CANDIDATES = [
  process.env.CROSSNODE_ARTIFACT_BROWSER_PATH || '',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

export function findLocalIsolatedBrowser(override = null) {
  if (override === false || process.env.CN_ART_DISABLE_BROWSER === '1') return null;
  for (const candidate of override == null ? DEFAULT_BROWSER_CANDIDATES : [override]) {
    try {
      if (typeof candidate === 'string' && fsSync.statSync(candidate).isFile()) return path.resolve(candidate);
    } catch { /* ignore */ }
  }
  return null;
}

function killProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve());
    });
  }
  try { process.kill(-pid, 'SIGKILL'); } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
  return Promise.resolve();
}

async function removeDirWithRetries(dirPath, attempts = 8) {
  if (!dirPath) return;
  for (let i = 0; i < attempts; i++) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 120 * (i + 1)));
    }
  }
}

const OWNER_FILE = '.cn-art-owner.json';

function pidGone(pid) {
  try { process.kill(pid, 0); } catch (err) { return err.code === 'ESRCH'; }
  return false; // Includes access denied and indeterminate states.
}

// Keep the Windows process handle open across the CIM check and tree termination.
// Metadata is untrusted. Never interpolate a path from the profile into shell code.
const REAP_WINDOWS = String.raw`
  $ErrorActionPreference = 'Stop'
  $target = [int]$env:CN_ART_BROWSER
  $profileArg = '--user-data-dir=' + $env:CN_ART_PROFILE
  $proc = Get-Process -Id $target -ErrorAction SilentlyContinue
  if (!$proc) {
    # The browser may have exited with its host (e.g. a Windows Job Object).
    # Concurrent tests can catch an unrelated browser mid-exit with no command line;
    # only treat missing CommandLine as ambiguous when ParentProcessId matches our dead host/browser,
    # and always reject if any browser CommandLine still references our profile path.
    $hostId = [int]$env:CN_ART_HOST
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
      $unknown = $false
      $others = Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'"
      foreach ($other in $others) {
        if (!$other.CommandLine) {
          if ($other.ParentProcessId -eq $target -or $other.ParentProcessId -eq $hostId) { $unknown = $true }
          continue
        }
        if ($other.CommandLine.IndexOf($env:CN_ART_PROFILE, [StringComparison]::OrdinalIgnoreCase) -ge 0) { exit 1 }
      }
      if (!$unknown) { exit 0 }
      Start-Sleep -Milliseconds 150
    }
    exit 1
  }
  $null = $proc.Handle
  $entry = Get-CimInstance Win32_Process -Filter "ProcessId=$target"
  if ($entry.Name -notin 'chrome.exe','msedge.exe' -or
      [IO.Path]::GetFileName($proc.Path) -ne $entry.Name -or
      $entry.ParentProcessId -ne [int]$env:CN_ART_HOST -or
      $entry.CommandLine -notmatch ('(?:^|\s)"?' + [regex]::Escape($profileArg) + '"?(?:\s|$)') -or
      $entry.CommandLine -notmatch '(?:^|\s)--headless=new(?:\s|$)' -or
      $entry.CommandLine -notmatch '(?:^|\s)--remote-debugging-port=0(?:\s|$)' -or
      $entry.CommandLine -match '(?:^|\s)--type=' -or $proc.HasExited) { exit 1 }
  & "$env:SystemRoot\System32\taskkill.exe" /PID $target /T /F | Out-Null
  if ($LASTEXITCODE -ne 0 -or !$proc.WaitForExit(3000)) { exit 1 }
`;

async function reapVerifiedTree(owner) {
  const { browserPid, hostPid, userDataDir } = owner;
  if (process.platform !== 'win32') return false;
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  return new Promise(resolve => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-Command', REAP_WINDOWS], {
      timeout: 10_000, windowsHide: true,
      env: { ...process.env, CN_ART_HOST: String(hostPid), CN_ART_BROWSER: String(browserPid), CN_ART_PROFILE: userDataDir },
    }, err => resolve(!err && pidGone(browserPid)));
  });
}

export async function reapOrphanedBrowsers({ tempDir = os.tmpdir(), log = () => {} } = {}) {
  const counts = { scanned: 0, reaped: 0, skipped: 0 };
  const validPid = pid => Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff;
  for (const entry of await fs.readdir(tempDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^cn-art-cdp-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    counts.scanned++;
    const dir = path.resolve(tempDir, entry.name);
    const file = path.join(dir, OWNER_FILE);
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > 4096) continue;
      const raw = await fs.readFile(file, 'utf8');
      const owner = JSON.parse(raw);
      if (owner.userDataDir !== dir || !validPid(owner.hostPid) || !validPid(owner.browserPid)
        || owner.hostPid === process.pid || owner.browserPid === process.pid
        || !Number.isFinite(owner.createdAt) || !pidGone(owner.hostPid)) continue;
      if (!await reapVerifiedTree(owner)) continue;
      // A concurrent sweep may already have removed or replaced this directory.
      if (!(await fs.lstat(dir)).isDirectory() || await fs.readFile(file, 'utf8') !== raw) continue;
      await removeDirWithRetries(dir);
      if (!fsSync.existsSync(dir)) counts.reaped++;
    } catch (err) {
      if (err.code !== 'ENOENT') log('isolated browser cleanup skipped', err.code || 'invalid_owner');
    }
  }
  counts.skipped = counts.scanned - counts.reaped;
  return counts;
}

/**
 * Minimal pure-Node-24 CDP WebSocket client supporting flattened target sessions.
 */
class CdpConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;
  }

  async connect(timeoutMs = 10_000) {
    const WS = globalThis.WebSocket;
    if (typeof WS !== 'function') {
      throw new Error('Node 24 built-in WebSocket is unavailable');
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), timeoutMs);
      const ws = new WS(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${ev?.message || 'connection failed'}`));
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('CDP connection closed'));
        }
        this.pending.clear();
      });
      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
        } catch {
          return;
        }
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(Object.assign(new Error(msg.error.message || 'CDP error'), { code: msg.error.code }));
          } else {
            entry.resolve(msg.result || {});
          }
          return;
        }
        if (typeof msg.method === 'string') {
          for (const fn of this.listeners) {
            try { fn(msg); } catch { /* ignore */ }
          }
        }
      });
    });
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  send(method, params = {}, { sessionId = null, timeoutMs = 8_000 } = {}) {
    if (this.closed || !this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error('CDP socket not open'));
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch { /* ignore */ }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('CDP closed'));
    }
    this.pending.clear();
  }
}

/**
 * Create and start an isolated headless browser session for a single interactive HTML artifact.
 */
export async function createIsolatedBrowserSession({
  instanceId = randomUUID(),
  artifactUrl,
  proxyUrl,
  networkProxy = null,
  width = 760,
  height = 520,
  dpr = 1,
  watchdogIntervalMs = 900,
  watchdogTimeoutMs = 2500,
  browserExecutable = null,
  tempDir = os.tmpdir(),
  onFrame = null,
  onStateChange = null,
  onSecurityEvent = null,
  log = () => {},
} = {}) {
  const executable = findLocalIsolatedBrowser(browserExecutable);
  if (!executable) {
    throw Object.assign(new Error('未找到本机可用的 Edge/Chrome 浏览器以启动隔离渲染子进程'), {
      code: ERROR_CODES.NO_ISOLATED_BROWSER, fallbackAvailable: true,
    });
  }
  if (!artifactUrl || !proxyUrl) {
    throw new Error('createIsolatedBrowserSession requires artifactUrl and proxyUrl');
  }

  const parsedArtifactUrl = new URL(artifactUrl);
  const artifactOrigin = parsedArtifactUrl.origin;

  const userDataDir = await fs.mkdtemp(path.resolve(tempDir, 'cn-art-cdp-'));
  const owner = { hostPid: process.pid, browserPid: null, userDataDir, createdAt: Date.now() };
  let child = null;
  let cdp = null;
  let pageTargetId = null;
  let pageSessionId = null;
  let disposed = false;
  let status = 'starting';
  let statusReason = null;
  let watchdogTimer = null;
  let watchdogInFlight = false;
  let currentWidth = Math.max(240, Math.min(1920, Math.round(width)));
  let currentHeight = Math.max(160, Math.min(1600, Math.round(height)));
  let currentDpr = Math.max(1, Math.min(2, Number(dpr) || 1));

  let latestFrame = null; // { seq, mimeType, dataBase64, width, height, at }
  let frameSeq = 0;
  let captureInFlight = null;
  let skippedDirtyFrames = 0;
  let paused = false;
  let pauseReason = null;
  let viewportQueue = Promise.resolve();

  const securityStats = {
    blockedPopups: 0,
    blockedNavigations: 0,
    blockedSubresources: 0,
    dismissedDialogs: 0,
    watchdogKills: 0,
  };

  function setStatus(nextStatus, reason = null) {
    if (status === nextStatus && statusReason === reason) return;
    status = nextStatus;
    statusReason = reason;
    try {
      onStateChange?.({
        instanceId,
        status,
        reason,
        securityStats: { ...securityStats },
      });
    } catch { /* ignore */ }
  }

  function recordSecurityEvent(kind, detail) {
    try {
      onSecurityEvent?.({ instanceId, kind, detail, at: Date.now() });
    } catch { /* ignore */ }
  }

  function pushFrame(base64, source) {
    if (!base64 || disposed || paused) return;
    const size = jpegSize(base64);
    // A frame from the old surface can arrive after stopScreencast.
    // Still and video paths round fractional device pixels differently.
    if (!size || Math.abs(size.pixelWidth - currentWidth * currentDpr) > 1 ||
        Math.abs(size.pixelHeight - currentHeight * currentDpr) > 1) return;
    if (latestFrame?.dataBase64 === base64 && latestFrame.width === currentWidth &&
        latestFrame.height === currentHeight && latestFrame.dpr === currentDpr) {
      skippedDirtyFrames++;
      return;
    }
    frameSeq += 1;
    latestFrame = {
      instanceId,
      seq: frameSeq,
      mimeType: 'image/jpeg',
      source,
      dataBase64: base64,
      ...size,
      dpr: currentDpr,
      width: currentWidth,
      height: currentHeight,
      at: Date.now(),
    };
    try { onFrame?.(latestFrame); } catch { /* ignore */ }
  }

  async function spawnAndConnect() {
    const args = [
      '--headless=new',
      '--disable-gpu',
      // CDP caps the video surface at the browser's native scale. Reserve
      // the supported maximum so a live session can move to a denser screen.
      '--force-device-scale-factor=2',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${userDataDir}`,
      `--proxy-server=${proxyUrl}`,
      '--proxy-bypass-list=<-loopback>',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-component-update',
      '--disable-sync',
      '--disable-translate',
      '--disable-default-apps',
      '--disable-notifications',
      '--disable-client-side-phishing-detection',
      '--disable-domain-reliability',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--no-pings',
      '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider',
      '--metrics-recording-only',
      '--mute-audio',
      '--disable-dev-shm-usage',
      `--window-size=${currentWidth},${currentHeight}`,
      'about:blank',
    ];

    child = spawn(executable, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });

    const endpoint = new Promise((resolve, reject) => {
      let stderrBuf = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('隔离浏览器启动超时（未获取到 CDP DevTools 端口）'));
        }
      }, 12_000);

      child.stderr.on('data', (chunk) => {
        if (settled) return;
        stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-8192);
        const m = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/.exec(stderrBuf);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(m[1]);
        }
      });

      child.once('exit', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`隔离浏览器提前退出（code=${code}）`));
        } else if (!disposed && status === 'ready') {
          setStatus('exited', `隔离渲染进程意外退出（code=${code}），可点击重启`);
          void terminateChildProcessOnly().then(() => removeDirWithRetries(userDataDir));
        }
      });
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
    });

    owner.browserPid = child.pid;
    const [wsUrl] = await Promise.all([
      endpoint,
      fs.writeFile(path.join(userDataDir, OWNER_FILE), JSON.stringify(owner), { flag: 'wx', mode: 0o600 }),
    ]);
    cdp = new CdpConnection(wsUrl);
    await cdp.connect(10_000);

    // Find initial page target or create one
    const { targetInfos } = await cdp.send('Target.getTargets');
    const existingPage = (targetInfos || []).find((t) => t.type === 'page');
    if (existingPage) {
      pageTargetId = existingPage.targetId;
    } else {
      const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
      pageTargetId = created.targetId;
    }

    const attached = await cdp.send('Target.attachToTarget', {
      targetId: pageTargetId,
      flatten: true,
    });
    pageSessionId = attached.sessionId;

    // Monitor & immediately kill ANY popup or secondary window target
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    cdp.onEvent((msg) => handleCdpEvent(msg));

    // Configure isolated page session
    await cdp.send('Page.enable', {}, { sessionId: pageSessionId });
    await cdp.send('Page.bringToFront', {}, { sessionId: pageSessionId }).catch(() => {});
    await cdp.send('Runtime.enable', {}, { sessionId: pageSessionId });
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true }, { sessionId: pageSessionId }).catch(() => {});
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: currentWidth,
      height: currentHeight,
      deviceScaleFactor: currentDpr,
      mobile: false,
    }, { sessionId: pageSessionId });

    // Defense-in-depth inside isolated document: block window.open immediately
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        try {
          Object.defineProperty(window, 'open', { value: () => null, writable: false, configurable: false });
        } catch {}
      })();`,
    }, { sessionId: pageSessionId });

    // Protocol-layer request & navigation interception
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', requestStage: 'Request' }],
    }, { sessionId: pageSessionId });

    // Subscribe before navigating so an early DOMContentLoaded cannot be missed.
    // Only accept events for the new document, never the initial about:blank.
    let unsubscribe, timer;
    const parsed = new Promise(resolve => {
      let committed = false;
      unsubscribe = cdp.onEvent(msg => {
        if (msg.sessionId !== pageSessionId) return;
        if (msg.method === 'Page.frameNavigated' && !msg.params.frame.parentId) {
          committed = msg.params.frame.url === artifactUrl;
        }
        if (committed && msg.method === 'Page.domContentEventFired') resolve();
      });
    });
    const deadline = performance.now() + watchdogTimeoutMs;
    const remaining = () => Math.max(1, deadline - performance.now());
    const options = () => ({ sessionId: pageSessionId, timeoutMs: remaining() });
    try {
      const nav = await cdp.send('Page.navigate', { url: artifactUrl }, options());
      if (nav.errorText) throw new Error('Artifact navigation failed');
      await Promise.race([parsed, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('CDP call timeout: DOMContentLoaded')), remaining());
      })]);
      await cdp.send('Runtime.evaluate', { expression: '1', returnByValue: true }, options());
    } catch (err) {
      if (!err.message?.startsWith('CDP call timeout:')) throw err;
      securityStats.watchdogKills++;
      setStatus('hung', 'initial_load_hung');
      recordSecurityEvent('watchdog_kill', { timeoutMs: watchdogTimeoutMs, stage: 'initial_load' });
      await terminateChildProcessOnly();
      await removeDirWithRetries(userDataDir);
      return; // Preserve a restartable hung session, without publishing ready.
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }

    // A failed transport/first screenshot is a launch failure, separate from a blocked script.
    await startScreencast();
    await captureFrameNow();
    if (!latestFrame || cdp.closed || child.exitCode !== null || child.signalCode !== null) {
      throw new Error('隔离进程未能提供首帧');
    }
    setStatus('ready', null);
    startWatchdog();
  }

  function handleCdpEvent(msg) {
    if (disposed) return;

    // 1. Kill any popup / secondary page target immediately
    if (msg.method === 'Target.targetCreated') {
      const info = msg.params?.targetInfo;
      if (info && info.type === 'page' && info.targetId && info.targetId !== pageTargetId) {
        securityStats.blockedPopups += 1;
        recordSecurityEvent('popup_blocked', { url: info.url || '' });
        cdp?.send('Target.closeTarget', { targetId: info.targetId }).catch(() => {});
      }
      return;
    }

    if (msg.sessionId !== pageSessionId) return;

    // 2. Auto-dismiss alert/confirm/prompt/beforeunload dialogs
    if (msg.method === 'Page.javascriptDialogOpening') {
      securityStats.dismissedDialogs += 1;
      recordSecurityEvent('dialog_dismissed', { type: msg.params?.type || 'alert' });
      cdp?.send('Page.handleJavaScriptDialog', { accept: false }, { sessionId: pageSessionId }).catch(() => {});
      return;
    }

    // 3. Block window.open event defensively
    if (msg.method === 'Page.windowOpen') {
      securityStats.blockedPopups += 1;
      recordSecurityEvent('popup_blocked', { url: msg.params?.url || '' });
      return;
    }

    // 4. Live screencast frame arrival
    if (msg.method === 'Page.screencastFrame') {
      const { data, sessionId: ackId } = msg.params || {};
      // Chromium emits a second, differently encoded JPEG during captureScreenshot.
      // Prefer the explicitly requested frame while it is in flight, but always ACK.
      if (data && !captureInFlight) pushFrame(data, 'screencast');
      if (ackId !== undefined) {
        cdp?.send('Page.screencastFrameAck', { sessionId: ackId }, { sessionId: pageSessionId }).catch(() => {});
      }
      return;
    }

    // 5. Protocol-layer navigation & subresource gate (defense-in-depth with loopback proxy)
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request, resourceType } = msg.params || {};
      const reqUrl = request?.url || '';
      const method = request?.method || 'GET';

      let parsed = null;
      try { parsed = new URL(reqUrl); } catch { parsed = null; }

      const failReq = (reason) => {
        const errorReason = resourceType === 'Document' ? 'Aborted' : 'BlockedByClient';
        cdp?.send('Fetch.failRequest', { requestId, errorReason }, { sessionId: pageSessionId }).catch(() => {});
        if (resourceType === 'Document') {
          securityStats.blockedNavigations += 1;
          recordSecurityEvent('navigation_blocked', { url: reqUrl.slice(0, 200), reason });
        } else {
          securityStats.blockedSubresources += 1;
          recordSecurityEvent('subresource_blocked', { url: reqUrl.slice(0, 200), reason });
        }
      };

      const continueReq = () => {
        cdp?.send('Fetch.continueRequest', { requestId }, { sessionId: pageSessionId }).catch(() => {});
      };

      // Allow inline data:/blob: ONLY for non-document subresources (e.g. inline SVG/images/fonts)
      if (parsed && (parsed.protocol === 'data:' || parsed.protocol === 'blob:')) {
        if (resourceType === 'Document') return failReq('document_data_nav_blocked');
        return continueReq();
      }

      if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
        return failReq('disallowed_scheme');
      }

      // Top-level document navigation: ONLY exact artifactUrl allowed!
      if (resourceType === 'Document') {
        if (reqUrl === artifactUrl) {
          return continueReq();
        }
        return failReq('top_level_navigation_blocked');
      }

      // Subresources on exact artifact loopback origin allowed
      if (parsed.origin === artifactOrigin) {
        return continueReq();
      }

      // External subresource: must be authorized in networkProxy (otherwise block right here AND notify UI)
      const host = parsed.hostname.toLowerCase();
      if (networkProxy && networkProxy.isDomainCurrentlyAuthorized(host)) {
        return continueReq();
      }
      networkProxy?.recordBlockedDomain(host, {
        reason: 'unauthorized',
        method,
        protocol: parsed.protocol,
        source: 'page_fetch',
      });
      return failReq('unauthorized_network');
    }
  }

  function startWatchdog() {
    stopWatchdog();
    watchdogTimer = setInterval(async () => {
      if (disposed || status !== 'ready' || watchdogInFlight) return;
      watchdogInFlight = true;
      try {
        await cdp.send(
          'Runtime.evaluate',
          { expression: '1', returnByValue: true },
          { sessionId: pageSessionId, timeoutMs: watchdogTimeoutMs },
        );
      } catch {
        if (!disposed && status === 'ready') {
          securityStats.watchdogKills += 1;
          recordSecurityEvent('watchdog_kill', { timeoutMs: watchdogTimeoutMs });
          setStatus('hung', '检测到页面脚本长时间阻塞（疑似忙循环/死循环），已强行隔离终止以保护工作台，可点击重启');
          await terminateChildProcessOnly();
          await removeDirWithRetries(userDataDir);
        }
      } finally {
        watchdogInFlight = false;
      }
    }, watchdogIntervalMs);
    watchdogTimer.unref?.();
  }

  function stopWatchdog() {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  async function terminateChildProcessOnly() {
    stopWatchdog();
    try { cdp?.close(); } catch { /* ignore */ }
    cdp = null;
    pageSessionId = null;
    pageTargetId = null;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await killProcessTree(child.pid);
    }
    child = null;
  }

  function startScreencast() {
    return cdp.send('Page.startScreencast', {
      format: 'jpeg', quality: JPEG_QUALITY, everyNthFrame: 1,
      maxWidth: Math.ceil(currentWidth * currentDpr),
      maxHeight: Math.ceil(currentHeight * currentDpr),
    }, { sessionId: pageSessionId });
  }

  function setPaused({ paused: next, reason = null } = {}) {
    const run = viewportQueue.then(async () => {
      if (typeof next !== 'boolean' || disposed || status !== 'ready' || !cdp) {
        return { ok: false, reason: '隔离实例不可用' };
      }
      if (paused === next) return { ok: true, paused, changed: false };
      // Drop in-flight frames before issuing stop. Serialize rapid hide/show transitions.
      if (next) {
        paused = true;
        pauseReason = reason;
        try {
          await cdp.send('Page.stopScreencast', {}, { sessionId: pageSessionId });
          await captureInFlight?.catch(() => {});
        } catch (err) {
          paused = false;
          pauseReason = null;
          throw err;
        }
      } else {
        await startScreencast();
        paused = false;
        pauseReason = null;
        await captureFrameNow();
      }
      return { ok: true, paused, changed: true };
    });
    viewportQueue = run.catch(() => {});
    return run;
  }

  async function captureFrameNow(timeoutMs = 4000) {
    if (paused || disposed || !cdp || !pageSessionId) return latestFrame;
    if (captureInFlight) return captureInFlight;
    captureInFlight = (async () => {
      try {
        const res = await cdp.send(
          'Page.captureScreenshot',
          { format: 'jpeg', quality: JPEG_QUALITY, fromSurface: true },
          { sessionId: pageSessionId, timeoutMs },
        );
        if (res?.data) pushFrame(res.data, 'screenshot');
        return latestFrame;
      } finally {
        captureInFlight = null;
      }
    })();
    return captureInFlight;
  }

  async function dispatchInput(ev = {}) {
    if (disposed || status !== 'ready' || !cdp || !pageSessionId) {
      return { ok: false, reason: 'session_not_ready' };
    }
    const kind = String(ev.kind || '');
    if (kind === 'mouse') {
      const type = ['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel'].includes(ev.type)
        ? ev.type
        : null;
      if (!type) return { ok: false, reason: 'invalid_mouse_type' };
      const x = Math.max(0, Math.min(currentWidth, Number(ev.x) || 0));
      const y = Math.max(0, Math.min(currentHeight, Number(ev.y) || 0));
      const params = {
        type,
        x,
        y,
        modifiers: Number.isInteger(ev.modifiers) ? (ev.modifiers & 0xf) : 0,
      };
      if (type === 'mouseWheel') {
        params.deltaX = Math.max(-2000, Math.min(2000, Number(ev.deltaX) || 0));
        params.deltaY = Math.max(-2000, Math.min(2000, Number(ev.deltaY) || 0));
      } else {
        const btn = ['left', 'middle', 'right', 'none'].includes(ev.button) ? ev.button : 'none';
        params.button = btn;
        params.buttons = Number.isInteger(ev.buttons) ? (ev.buttons & 0x1f) : (type === 'mousePressed' ? 1 : 0);
        params.clickCount = type === 'mousePressed' || type === 'mouseReleased'
          ? Math.max(1, Math.min(3, Number(ev.clickCount) || 1))
          : 0;
      }
      try {
        await cdp.send('Input.dispatchMouseEvent', params, { sessionId: pageSessionId, timeoutMs: 2500 });
        return { ok: true };
      } catch {
        return { ok: false, reason: 'renderer_busy_or_closed' };
      }
    }
    if (kind === 'key') {
      const type = ['keyDown', 'keyUp', 'char'].includes(ev.type) ? ev.type : null;
      if (!type) return { ok: false, reason: 'invalid_key_type' };
      const params = {
        type,
        modifiers: Number.isInteger(ev.modifiers) ? (ev.modifiers & 0xf) : 0,
      };
      if (typeof ev.key === 'string' && ev.key.length <= 32) params.key = ev.key;
      if (typeof ev.code === 'string' && ev.code.length <= 32) params.code = ev.code;
      if (typeof ev.text === 'string' && ev.text.length <= 16) params.text = ev.text;
      if (Number.isInteger(ev.windowsVirtualKeyCode)) params.windowsVirtualKeyCode = ev.windowsVirtualKeyCode;
      try {
        await cdp.send('Input.dispatchKeyEvent', params, { sessionId: pageSessionId, timeoutMs: 2500 });
        return { ok: true };
      } catch {
        return { ok: false, reason: 'renderer_busy_or_closed' };
      }
    }
    return { ok: false, reason: 'unsupported_input_kind' };
  }

  function resize(params) {
    const run = viewportQueue.then(() => applyResize(params));
    viewportQueue = run.catch(() => {});
    return run;
  }

  async function applyResize({ width: nextW, height: nextH, dpr: nextDpr } = {}) {
    if (disposed || status !== 'ready' || !cdp || !pageSessionId) return { ok: false };
    const w = Math.max(240, Math.min(1920, Math.round(Number(nextW) || currentWidth)));
    const h = Math.max(160, Math.min(1600, Math.round(Number(nextH) || currentHeight)));
    const scale = Math.max(1, Math.min(2, Number(nextDpr) || currentDpr));
    if (w === currentWidth && h === currentHeight && scale === currentDpr) {
      return { ok: true, width: w, height: h, dpr: scale };
    }
    // A second start without stop leaves Chromium using the old size limit.
    if (!paused) await cdp.send('Page.stopScreencast', {}, { sessionId: pageSessionId });
    try {
      await captureInFlight?.catch(() => {});
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: w, height: h, deviceScaleFactor: scale, mobile: false,
      }, { sessionId: pageSessionId });
      currentWidth = w;
      currentHeight = h;
      currentDpr = scale;
      latestFrame = null;
    } finally {
      if (!paused && cdp && !disposed) await startScreencast();
    }
    await captureFrameNow().catch(() => {});
    return { ok: true, width: w, height: h, dpr: scale };
  }

  async function reload({ waitForLoad = true, timeoutMs = 12_000 } = {}) {
    if (disposed || status !== 'ready' || !cdp || !pageSessionId) return { ok: false, reason: 'session_not_ready' };
    const client = cdp;
    const sessionId = pageSessionId;
    let timer, unsubscribe, onClose;
    try {
      // Register before Page.reload, which may finish loading before the RPC
      // response. Ignore a late load event from the previous document.
      const loaded = waitForLoad && new Promise((resolve) => {
        let navigated = false;
        unsubscribe = client.onEvent((msg) => {
          if (msg.sessionId !== sessionId) return;
          if (msg.method === 'Page.frameNavigated' && !msg.params?.frame?.parentId) {
            navigated = msg.params?.frame?.url === artifactUrl;
          }
          if (navigated && msg.method === 'Page.loadEventFired') resolve({ ok: true });
        });
        onClose = () => resolve({ ok: false, reason: 'session_closed' });
        client.ws.addEventListener('close', onClose, { once: true });
        timer = setTimeout(() => resolve({ ok: false, reason: 'load_timeout' }), timeoutMs);
      });
      await client.send('Page.reload', { ignoreCache: true }, { sessionId, timeoutMs });
      const result = waitForLoad ? await loaded : { ok: true };
      // Screenshot latency must not extend the network grant.
      if (result.ok) void captureFrameNow().catch(() => {});
      return result;
    } catch {
      return { ok: false, reason: 'reload_failed' };
    } finally {
      clearTimeout(timer);
      unsubscribe?.();
      if (onClose) client.ws.removeEventListener('close', onClose);
    }
  }

  async function evaluateForDiagnostics(expression, timeoutMs = 3000) {
    if (disposed || !cdp || !pageSessionId) throw new Error('Session not active');
    const res = await cdp.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      { sessionId: pageSessionId, timeoutMs },
    );
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Evaluation exception');
    }
    return res.result?.value;
  }

  async function close() {
    if (disposed) return;
    disposed = true;
    setStatus('closed', null);
    await terminateChildProcessOnly();
    await removeDirWithRetries(userDataDir);
  }

  try {
    await spawnAndConnect();
  } catch (err) {
    await close();
    throw Object.assign(new Error('隔离浏览器启动失败', { cause: err }), {
      code: ERROR_CODES.BROWSER_LAUNCH_FAILED, fallbackAvailable: true,
    });
  }

  return {
    instanceId,
    getPid: () => child?.pid ?? null,
    getUserDataDir: () => userDataDir,
    getStatus: () => ({
      status,
      reason: statusReason,
      width: currentWidth,
      height: currentHeight,
      dpr: currentDpr,
      frameSeq,
      skippedDirtyFrames,
      paused,
      pauseReason,
      securityStats: { ...securityStats },
    }),
    getLatestFrame: () => latestFrame,
    captureFrameNow,
    setPaused,
    dispatchInput,
    resize,
    reload,
    evaluateForDiagnostics,
    close,
  };
}
