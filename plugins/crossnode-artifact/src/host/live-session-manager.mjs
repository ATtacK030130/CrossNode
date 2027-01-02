/**
 * CrossNode Artifact Plugin (Epoch 21) — Live Isolated Interactive Session Manager.
 *
 * Orchestrates Route A isolated interactive HTML rendering:
 * - Private loopback-only document server (127.0.0.1:0) with strict CSP sandbox headers
 *   (`sandbox allow-scripts allow-forms; object-src 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'`)
 *   serving ONLY verified artifact snapshots to isolated headless Chrome/Edge child processes.
 * - Per-instance loopback network proxy (`network-proxy.mjs`): default-deny (0 DNS, 0 sockets),
 *   single-use domain grants bound to `(instanceId, artifactId, rev, sha256)`, re-checked live
 *   against disk file SHA-256 on every outbound connection so file edits immediately revoke access.
 * - Bounded LRU session pool (default max 4 concurrent isolated renderers) + idle reaping + guaranteed cleanup.
 */

import http from 'node:http';
import { ERROR_CODES } from '../shared/contracts.mjs';
import fs from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { createArtifactNetworkProxy } from './network-proxy.mjs';
import {
  createIsolatedBrowserSession,
  findLocalIsolatedBrowser,
  reapOrphanedBrowsers,
} from './isolated-browser.mjs';

const DEFAULT_MAX_SESSIONS = 4;
const DEFAULT_IDLE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_REAP_INTERVAL_MS = 30_000;

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function buildLiveDocumentCsp() {
  return [
    'sandbox allow-scripts allow-forms',
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
  ].join('; ');
}

export function createLiveSessionManager({
  maxSessions = DEFAULT_MAX_SESSIONS,
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  watchdogIntervalMs = 2000,
  watchdogTimeoutMs = 2500,
  browserExecutable = null,
  orphanTempDir = null,
  testUpstreamMap = null,
  onFrame = null,
  onState = null,
  onNetwork = null,
  log = () => {},
} = {}) {
  const effectiveMaxSessions = Math.max(1, Math.floor(Number(maxSessions) || DEFAULT_MAX_SESSIONS));
  const sessions = new Map(); // instanceId -> sessionRecord
  const tokenToInstance = new Map(); // docToken -> instanceId
  let admissionQueue = Promise.resolve();
  let docServer = null;
  let docPort = 0;
  let docServerPromise = null;
  let reapTimer = null;
  let disposed = false;

  // U1: On startup, asynchronously reap any orphaned cn-art isolated Chrome processes & dirs
  // left behind by a previous host SIGKILL/crash. Never throws into constructor.
  const startupReapPromise = Promise.resolve()
    .then(() =>
      reapOrphanedBrowsers({
        ...(orphanTempDir ? { tempDir: orphanTempDir } : {}),
        log,
      }),
    )
    .catch((err) => {
      try {
        log('live.orphan_reap_failed', { error: err?.message || String(err) });
      } catch {
        // ignore
      }
      return { scanned: 0, reaped: 0, skipped: 0, error: err?.message || String(err) };
    });

  function withAdmissionLock(task) {
    const run = admissionQueue.then(task, task);
    admissionQueue = run.catch(() => {});
    return run;
  }

  let lastFailure = null;
  function getBrowserStatus() {
    const executable = findLocalIsolatedBrowser(browserExecutable);
    const brand = !executable ? null : /chrome\.exe$/i.test(executable) ? 'chrome'
      : /msedge\.exe$/i.test(executable) ? 'edge' : 'custom';
    const reason = !executable ? '未检测到可用的 Chrome 或 Edge，无法启动隔离交互预览。'
      : lastFailure?.executable === executable ? lastFailure.reason : null;
    return { available: !reason, brand, executable, reason };
  }

  async function ensureDocServer() {
    if (docServer && docPort) return docPort;
    if (docServerPromise) return docServerPromise;
    docServerPromise = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        let pathname = '';
        try {
          pathname = new URL(req.url, 'http://127.0.0.1').pathname;
        } catch {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Bad Request');
          return;
        }
        const match = /^\/live\/([A-Za-z0-9_-]{16,64})$/.exec(pathname);
        if (!match) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const instanceId = tokenToInstance.get(match[1]);
        const rec = instanceId ? sessions.get(instanceId) : null;
        if (!rec || rec.closed) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Session Expired');
          return;
        }
        if (req.method === 'GET') {
          rec.proxy?.notifyDocumentServed?.();
        }
        const body = rec.htmlBuffer;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': String(body.byteLength),
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': buildLiveDocumentCsp(),
        });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(body);
        }
      });
      server.once('error', (err) => {
        docServerPromise = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        docServer = server;
        const addr = server.address();
        docPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve(docPort);
      });
    });
    return docServerPromise;
  }

  function startReaper() {
    if (reapTimer) return;
    reapTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, rec] of [...sessions.entries()]) {
        if (now - rec.lastActiveAt > idleTtlMs) {
          closeSession({ instanceId: id, reason: 'idle_timeout' }).catch(() => {});
        }
      }
    }, DEFAULT_REAP_INTERVAL_MS);
    reapTimer.unref?.();
  }

  function buildStatePayload(rec) {
    const browserStatus = rec.browser ? rec.browser.getStatus() : {
      status: rec.status || 'closed',
      reason: rec.statusReason || null,
      width: rec.width,
      height: rec.height,
      frameSeq: 0,
      securityStats: {},
    };
    return {
      instanceId: rec.instanceId,
      artifactId: rec.artifactId,
      rev: rec.rev,
      sha256: rec.sha256,
      status: browserStatus.status,
      reason: browserStatus.reason,
      width: browserStatus.width,
      height: browserStatus.height,
      dpr: browserStatus.dpr ?? rec.dpr,
      frameSeq: browserStatus.frameSeq,
      skippedDirtyFrames: browserStatus.skippedDirtyFrames ?? 0,
      paused: browserStatus.paused ?? false,
      pauseReason: browserStatus.pauseReason ?? null,
      securityStats: browserStatus.securityStats,
      grant: rec.proxy ? rec.proxy.getGrantSummary() : null,
      blockedDomains: rec.proxy ? rec.proxy.getBlockedDomains() : [],
      proxyStats: rec.proxy ? rec.proxy.getStats() : null,
    };
  }

  // Some host adapters return a promise for each event. Never build a FIFO
  // of JPEGs behind a slow consumer. The browser already owns the newest one.
  function emitFrame(rec, frame) {
    if (!onFrame || rec.closed || rec.sendingFrame) return;
    try {
      const sent = onFrame({ ...frame, instanceId: rec.instanceId, projectId: rec.projectId, checkoutId: rec.checkoutId });
      if (typeof sent?.then !== 'function') return;
      rec.sendingFrame = true;
      const seq = frame.seq;
      const drained = () => {
        rec.sendingFrame = false;
        if (rec.closed || !rec.browser) return;
        const state = rec.browser.getStatus();
        const newest = rec.browser.getLatestFrame();
        if (!state.paused && state.status === 'ready' && newest?.seq > seq) emitFrame(rec, newest);
      };
      Promise.resolve(sent).then(drained, drained);
    } catch { /* passive polling can recover a dropped push */ }
  }

  function emitNetwork(rec) {
    if (!rec || rec.closed) return;
    try {
      onNetwork?.({
        instanceId: rec.instanceId,
        artifactId: rec.artifactId,
        rev: rec.rev,
        sha256: rec.sha256,
        grant: rec.proxy?.getGrantSummary() || null,
        blockedDomains: rec.proxy?.getBlockedDomains() || [],
        proxyStats: rec.proxy?.getStats() || null,
      });
    } catch { /* ignore */ }
  }

  async function verifyDiskFileSha256(filePath, fallbackSha256) {
    if (!filePath) return fallbackSha256;
    try {
      const buf = await fs.readFile(filePath);
      return sha256Hex(buf);
    } catch {
      return null;
    }
  }

  async function evictLruIfNeeded() {
    while (sessions.size >= effectiveMaxSessions) {
      let oldestId = null;
      let oldestTime = Infinity;
      let oldestCreated = Infinity;
      for (const [id, rec] of sessions.entries()) {
        if (
          rec.lastActiveAt < oldestTime ||
          (rec.lastActiveAt === oldestTime && rec.createdAt < oldestCreated)
        ) {
          oldestTime = rec.lastActiveAt;
          oldestCreated = rec.createdAt;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      await closeSession({ instanceId: oldestId, reason: 'lru_evicted' }).catch(() => {});
    }
  }

  function assertSessionOwner(rec, { projectId = null, checkoutId = null } = {}) {
    if (!rec) return { ok: false, code: 'SESSION_NOT_FOUND', reason: '隔离会话不存在或已关闭' };
    if (rec.projectId && projectId && rec.projectId !== projectId) {
      return { ok: false, code: 'SCOPE_DENIED', reason: '跨项目访问隔离会话被拒绝' };
    }
    if (rec.projectId && !projectId) {
      return { ok: false, code: 'SCOPE_DENIED', reason: '缺少会话所属项目上下文，拒绝访问' };
    }
    if (rec.checkoutId && checkoutId && rec.checkoutId !== checkoutId) {
      return { ok: false, code: 'SCOPE_DENIED', reason: '跨工作区访问隔离会话被拒绝' };
    }
    return { ok: true };
  }

  async function openSession({
    projectId = null,
    checkoutId = null,
    artifactId,
    rev = 1,
    sha256 = null,
    filePath = null,
    watchFilePath = null,
    htmlBytes = null,
    html = '',
    verifyFileSha256 = null,
    reloadArtifact = null,
    width = 860,
    height = 560,
    dpr = 1,
  } = {}) {
    if (disposed) {
      return { ok: false, code: 'MANAGER_DISPOSED', reason: '隔离会话管理器已关闭' };
    }
    const detectedBrowser = getBrowserStatus();
    if (!detectedBrowser.executable) {
      return {
        ok: false,
        code: ERROR_CODES.NO_ISOLATED_BROWSER, fallbackAvailable: true,
        reason: detectedBrowser.reason,
      };
    }

    let htmlBuffer;
    let resolvedSha256 = sha256;
    if (htmlBytes && (Buffer.isBuffer(htmlBytes) || htmlBytes instanceof Uint8Array)) {
      htmlBuffer = Buffer.isBuffer(htmlBytes) ? htmlBytes : Buffer.from(htmlBytes);
      const actualSha = sha256Hex(htmlBuffer);
      if (resolvedSha256 && resolvedSha256 !== actualSha) {
        return { ok: false, code: 'HASH_MISMATCH', reason: '传入字节与期望哈希不一致，已拒绝打开隔离会话' };
      }
      resolvedSha256 = actualSha;
    } else if (filePath) {
      try {
        htmlBuffer = await fs.readFile(filePath);
        const actualSha = sha256Hex(htmlBuffer);
        if (resolvedSha256 && resolvedSha256 !== actualSha) {
          return { ok: false, code: 'HASH_MISMATCH', reason: '磁盘文件哈希与期望快照不一致，已拒绝打开隔离会话' };
        }
        resolvedSha256 = actualSha;
      } catch (err) {
        return { ok: false, code: 'READ_FAILED', reason: `读取产物文件失败: ${err?.message || err}` };
      }
    } else {
      htmlBuffer = Buffer.from(String(html || ''), 'utf8');
      const actualSha = sha256Hex(htmlBuffer);
      if (resolvedSha256 && resolvedSha256 !== actualSha) {
        return { ok: false, code: 'HASH_MISMATCH', reason: '内联 HTML 与期望哈希不一致，已拒绝打开隔离会话' };
      }
      resolvedSha256 = actualSha;
    }

    // Serialize capacity eviction + slot reservation atomically so concurrent
    // openSession calls can never overshoot effectiveMaxSessions.
    const admitted = await withAdmissionLock(async () => {
      if (disposed) {
        return { ok: false, code: 'MANAGER_DISPOSED', reason: '隔离会话管理器已关闭' };
      }
      await evictLruIfNeeded();
      if (disposed) {
        return { ok: false, code: 'MANAGER_DISPOSED', reason: '隔离会话管理器已关闭' };
      }
      const port = await ensureDocServer();
      if (disposed) {
        return { ok: false, code: 'MANAGER_DISPOSED', reason: '隔离会话管理器已关闭' };
      }
      startReaper();

      const instanceId = `live_${randomBytes(10).toString('hex')}`;
      const docToken = randomBytes(18).toString('base64url');
      const artifactOrigin = `http://127.0.0.1:${port}`;
      const artifactUrl = `${artifactOrigin}/live/${docToken}`;
      const now = Date.now();
      let resolveBoot;
      const bootDone = new Promise((resolve) => { resolveBoot = resolve; });

      const rec = {
        instanceId,
        docToken,
        projectId,
        checkoutId,
        artifactId: artifactId || instanceId,
        rev,
        sha256: resolvedSha256,
        filePath,
        watchFilePath: watchFilePath || filePath || null,
        verifyFileSha256,
        reloadArtifact,
        htmlBuffer,
        artifactUrl,
        artifactOrigin,
        width: Math.max(280, Math.min(1920, Math.round(Number(width) || 860))),
        height: Math.max(200, Math.min(1600, Math.round(Number(height) || 560))),
        dpr: Math.max(1, Math.min(2, Number(dpr) || 1)),
        status: 'starting',
        statusReason: null,
        createdAt: now,
        lastActiveAt: now,
        closed: false,
        bootDone,
        resolveBoot,
        proxy: null,
        browser: null,
      };

      sessions.set(instanceId, rec);
      tokenToInstance.set(docToken, instanceId);
      return { ok: true, rec };
    });

    if (!admitted.ok) {
      return admitted;
    }

    const { rec } = admitted;
    const { instanceId, artifactOrigin, artifactUrl } = rec;

    try {
      const proxy = createArtifactNetworkProxy({
        instanceId,
        artifactId: rec.artifactId,
        rev: rec.rev,
        expectedSha256: rec.sha256,
        artifactOrigin,
        watchFilePath: rec.watchFilePath,
        verifyFileSha256: typeof rec.verifyFileSha256 === 'function'
          ? rec.verifyFileSha256
          : () => verifyDiskFileSha256(rec.filePath, rec.sha256),
        testUpstreamMap,
        onBlockedDomain: () => emitNetwork(rec),
        onGrantChanged: () => emitNetwork(rec),
        log,
      });
      await proxy.start();
      if (rec.closed || disposed) {
        await proxy.close().catch(() => {});
        rec.resolveBoot();
        return { ok: false, code: 'SESSION_CLOSED', reason: '会话在启动期间已被关闭' };
      }
      rec.proxy = proxy;

      const browser = await createIsolatedBrowserSession({
        instanceId,
        artifactUrl,
        proxyUrl: rec.proxy.getProxyUrl(),
        networkProxy: rec.proxy,
        browserExecutable: detectedBrowser.executable,
        tempDir: orphanTempDir ?? undefined,
        width: rec.width,
        height: rec.height,
        dpr: rec.dpr,
        watchdogIntervalMs,
        watchdogTimeoutMs,
        onFrame: (frame) => emitFrame(rec, frame),
        onStateChange: ({ status, reason }) => {
          rec.status = status;
          rec.statusReason = reason;
          if (status === 'hung' || status === 'exited') {
            rec.proxy?.revokeGrant('renderer_terminated');
          }
          if (rec.closed && status !== 'closed') return;
          try { onState?.(buildStatePayload(rec)); } catch { /* ignore */ }
        },
        onSecurityEvent: () => {
          if (rec.closed) return;
          try { onState?.(buildStatePayload(rec)); } catch { /* ignore */ }
        },
        log,
      });
      if (rec.closed || disposed) {
        await browser.close().catch(() => {});
        await proxy.close().catch(() => {});
        rec.resolveBoot();
        return { ok: false, code: 'SESSION_CLOSED', reason: '会话在启动期间已被关闭' };
      }
      lastFailure = null;
      rec.browser = browser;

      rec.status = rec.browser.getStatus().status;
      rec.lastActiveAt = Date.now();
      const frame = rec.browser.getLatestFrame() || (await rec.browser.captureFrameNow().catch(() => null));
      rec.resolveBoot();
      return {
        ok: true,
        reused: false,
        browserBrand: detectedBrowser.brand,
        ...buildStatePayload(rec),
        frame,
      };
    } catch (err) {
      rec.resolveBoot();
      await closeSession({ instanceId, projectId: rec.projectId, checkoutId: rec.checkoutId, reason: 'open_failed' }).catch(() => {});
      const missing = err?.code === ERROR_CODES.NO_ISOLATED_BROWSER;
      const reason = missing ? '未检测到可用的 Chrome 或 Edge。' : '隔离浏览器启动失败或连接超时。请重试，或查看静态快照与源码。';
      lastFailure = { executable: detectedBrowser.executable, reason };
      return {
        ok: false,
        code: missing ? ERROR_CODES.NO_ISOLATED_BROWSER : ERROR_CODES.BROWSER_LAUNCH_FAILED,
        reason, fallbackAvailable: true,
      };
    }
  }

  async function setPaused({ instanceId, projectId = null, checkoutId = null, paused, reason = null } = {}) {
    const rec = sessions.get(instanceId);
    const own = assertSessionOwner(rec, { projectId, checkoutId });
    if (!own.ok) return own;
    if (!rec.browser || rec.closed) return { ok: false, code: 'SESSION_NOT_FOUND' };
    if (typeof paused !== 'boolean') return { ok: false, code: 'INVALID_PARAMS' };
    // The pre-transition state is only known inside the serialized viewport queue.
    const result = await rec.browser.setPaused({ paused, reason: typeof reason === 'string' ? reason.slice(0, 80) : null })
      .catch(() => ({ ok: false, reason: '隔离画面暂停或恢复失败' }));
    if (!result.ok) return result;
    rec.lastActiveAt = Date.now();
    const state = buildStatePayload(rec);
    if (!rec.closed && result.changed) {
      try { onState?.(state); } catch { /* ignore */ }
    }
    return { ok: true, ...state, frame: !paused && result.changed ? rec.browser.getLatestFrame() : null };
  }

  async function dispatchInput({ instanceId, projectId = null, checkoutId = null, event } = {}) {
    const rec = sessions.get(instanceId);
    const own = assertSessionOwner(rec, { projectId, checkoutId });
    if (!own.ok) return own;
    if (rec.closed || !rec.browser) {
      return { ok: false, code: 'SESSION_NOT_FOUND', reason: '隔离会话不存在或已关闭' };
    }
    rec.lastActiveAt = Date.now();
    const seq = rec.browser.getLatestFrame()?.seq;
    const res = await rec.browser.dispatchInput(event);
    if (res.ok && !rec.closed && event?.kind === 'mouse' &&
        (event.type === 'mouseReleased' || event.type === 'mouseWheel')) {
      // A screenshot stalls the video stream. Keep one trailing fallback only
      // if the compositor has delivered no new frame since the last input.
      clearTimeout(rec.inputFallback);
      rec.inputFallback = setTimeout(() => {
        if (!rec.closed && rec.browser.getStatus().status === 'ready' &&
            rec.browser.getLatestFrame()?.seq === seq) {
          rec.browser.captureFrameNow().catch(() => {});
        }
      }, 120);
      rec.inputFallback.unref?.();
    }
    return res;
  }

  async function resizeSession({ instanceId, projectId = null, checkoutId = null, width, height, dpr } = {}) {
    const rec = sessions.get(instanceId);
    const own = assertSessionOwner(rec, { projectId, checkoutId });
    if (!own.ok) return own;
    if (rec.closed || !rec.browser) {
      return { ok: false, code: 'SESSION_NOT_FOUND' };
    }
    rec.lastActiveAt = Date.now();
    const res = await rec.browser.resize({ width, height, dpr });
    if (res.ok) {
      rec.width = res.width;
      rec.height = res.height;
      rec.dpr = res.dpr;
    }
    return { ...res, frame: rec.browser.getLatestFrame() };
  }

  async function pollSession({ instanceId, projectId = null, checkoutId = null, afterSeq = 0, capture = false } = {}) {
    const rec = sessions.get(instanceId);
    const own = assertSessionOwner(rec, { projectId, checkoutId });
    if (!own.ok) return { ...own, status: 'closed' };
    if (rec.closed) {
      return { ok: false, code: 'SESSION_NOT_FOUND', status: 'closed' };
    }
    // Passive polling intentionally does NOT extend rec.lastActiveAt so idle sessions are reaped cleanly
    let frame = rec.browser?.getLatestFrame() || null;
    if (capture && rec.browser?.getStatus()?.status === 'ready') {
      frame = (await rec.browser.captureFrameNow().catch(() => frame)) || frame;
    }
    const state = buildStatePayload(rec);
    return {
      ok: true,
      ...state,
      frame: frame && frame.seq > (Number(afterSeq) || 0) ? frame : null,
    };
  }

  async function grantDomains({ instanceId, projectId = null, checkoutId = null, sha256, domains = [], ttlMs, reloadAfterGrant = false } = {}) {
    const rec = sessions.get(instanceId);
    const own = assertSessionOwner(rec, { projectId, checkoutId });
    if (!own.ok) return own;
    if (rec.closed || !rec.proxy) {
      return { ok: false, code: 'SESSION_NOT_FOUND', reason: '隔离会话不存在或已关闭' };
    }
    if (typeof sha256 !== 'string' || !sha256) {
      return { ok: false, code: 'HASH_MISMATCH', reason: '联网授权必须显式提供产物 sha256 哈希' };
    }
    rec.lastActiveAt = Date.now();
    const shouldReload = Boolean(reloadAfterGrant);
    const result = await rec.proxy.grantDomains({
      sha256,
      domains,
      ttlMs,
      requireDocument: shouldReload,
    });
    emitNetwork(rec);
    if (result.ok && shouldReload) {
      const grantId = result.grant?.grantId ?? null;
      let reloadOk = false;
      try {
        if (rec.browser?.getStatus()?.status === 'ready') {
          const reloadRes = await rec.browser
            .reload({ waitForLoad: true, timeoutMs: 12_000 })
            .catch(() => ({ ok: false }));
          reloadOk = Boolean(reloadRes?.ok);
        }
      } finally {
        if (typeof rec.proxy?.completeSingleLoad === 'function') {
          await rec.proxy.completeSingleLoad({
            grantId,
            settleMs: reloadOk ? 150 : 0,
          }).catch(() => {});
        }
        emitNetwork(rec);
      }
    }
    const statePayload = buildStatePayload(rec);
    return {
      ...result,
      ...statePayload,
      grant: statePayload.grant,
    };
  }

  async function revokeGrant({ instanceId, projectId = null, checkoutId = null, reason = 'user_revoked' } = {}) {
    const rec = sessions.get(instanceId);
    const own = assertSessionOwner(rec, { projectId, checkoutId });
    if (!own.ok) return own;
    if (rec.closed || !rec.proxy) {
      return { ok: false, code: 'SESSION_NOT_FOUND' };
    }
    rec.lastActiveAt = Date.now();
    const result = rec.proxy.revokeGrant(reason);
    emitNetwork(rec);
    return {
      ...result,
      ...buildStatePayload(rec),
    };
  }

  async function restartSession({ instanceId, projectId = null, checkoutId = null } = {}) {
    const rec = sessions.get(instanceId);
    const own = assertSessionOwner(rec, { projectId, checkoutId });
    if (!own.ok) return own;
    let freshBytes = null;
    let freshSha = rec.sha256;
    if (typeof rec.reloadArtifact === 'function') {
      try {
        const reloaded = await rec.reloadArtifact();
        if (!reloaded || !reloaded.bytes || !reloaded.sha256) {
          return { ok: false, code: 'READ_FAILED', reason: '重启前安全重读产物文件失败' };
        }
        freshBytes = reloaded.bytes;
        freshSha = reloaded.sha256;
      } catch (err) {
        return { ok: false, code: err?.code || 'READ_FAILED', reason: `重启前路径安全校验未通过: ${err?.message || err}` };
      }
    }
    const opts = {
      projectId: rec.projectId,
      checkoutId: rec.checkoutId,
      artifactId: rec.artifactId,
      rev: rec.rev,
      sha256: freshBytes ? freshSha : (rec.filePath ? null : rec.sha256),
      filePath: freshBytes ? null : rec.filePath,
      watchFilePath: rec.watchFilePath || rec.filePath || null,
      htmlBytes: freshBytes || (rec.filePath ? null : rec.htmlBuffer),
      verifyFileSha256: rec.verifyFileSha256,
      reloadArtifact: rec.reloadArtifact,
      width: rec.width,
      height: rec.height,
      dpr: rec.dpr,
    };
    await closeSession({ instanceId, projectId: rec.projectId, checkoutId: rec.checkoutId, reason: 'restarting' }).catch(() => {});
    return openSession(opts);
  }

  async function closeSession({ instanceId, projectId = null, checkoutId = null, reason = 'closed' } = {}) {
    const rec = sessions.get(instanceId);
    if (!rec) return { ok: true, closed: false };
    if (projectId !== null || checkoutId !== null) {
      const own = assertSessionOwner(rec, { projectId, checkoutId });
      if (!own.ok) return own;
    }
    rec.closed = true;
    clearTimeout(rec.inputFallback);
    rec.status = 'closed';
    rec.statusReason = reason;
    sessions.delete(instanceId);
    tokenToInstance.delete(rec.docToken);
    if (!rec.browser && rec.bootDone) {
      await rec.bootDone.catch(() => {});
    }
    try { await rec.browser?.close(); } catch { /* ignore */ }
    try { await rec.proxy?.close(); } catch { /* ignore */ }
    try { onState?.(buildStatePayload(rec)); } catch { /* ignore */ }
    return { ok: true, closed: true, instanceId };
  }

  async function closeArtifactSessions({ projectId, checkoutId, artifactId, rev }) {
    const matching = [...sessions.values()].filter(s => s.projectId === projectId &&
      s.checkoutId === checkoutId && s.artifactId === artifactId && s.rev === rev);
    await Promise.all(matching.map(({ instanceId }) =>
      closeSession({ instanceId, projectId, checkoutId, reason: 'artifact_deleted' })));
  }

  async function closeAllSessions(reason = 'sessions_cleared') {
    const ids = [...sessions.keys()];
    await Promise.all(ids.map((id) => closeSession({ instanceId: id, reason }).catch(() => {})));
    return { ok: true, closedCount: ids.length };
  }

  async function disposeAll() {
    disposed = true;
    if (reapTimer) {
      clearInterval(reapTimer);
      reapTimer = null;
    }
    await closeAllSessions('manager_disposed');
    if (docServer) {
      const srv = docServer;
      docServer = null;
      docPort = 0;
      docServerPromise = null;
      await new Promise((resolve) => srv.close(() => resolve()));
    }
  }

  function getSessionForDiagnostics(instanceId) {
    return sessions.get(instanceId) || null;
  }

  return {
    isAvailable: () => Boolean(getBrowserStatus().executable),
    getBrowserStatus,
    getBrowserInfo: () => {
      const { brand, executable } = getBrowserStatus();
      return executable ? { brand, executable } : null;
    },
    setPaused,
    getActiveCount: () => sessions.size,
    startupReapPromise,
    openSession,
    dispatchInput,
    resizeSession,
    pollSession,
    grantDomains,
    revokeGrant,
    restartSession,
    closeSession,
    closeAllSessions,
    closeArtifactSessions,
    disposeAll,
    getSessionForDiagnostics,
  };
}
