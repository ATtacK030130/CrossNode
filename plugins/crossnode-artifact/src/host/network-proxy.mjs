/**
 * CrossNode Artifact Plugin (Epoch 21) — Per-Instance Loopback Network Proxy & Single-Use Domain Authorization.
 *
 * Security invariants:
 * 1. Default-deny: before explicit user authorization, ZERO outbound sockets and ZERO DNS lookups occur.
 * 2. Proxy-only: intended to be paired with `--proxy-server=http://127.0.0.1:<port>` and
 *    `--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"` so the renderer can NEVER connect or resolve DNS directly.
 * 3. Single-use grant bound to (instanceId, artifactId, rev, expectedSha256, allowedDomains[]):
 *    - Before EVERY outbound request/tunnel, `verifyFileSha256()` re-validates the artifact file hash on disk.
 *      If the file changed or was removed, the grant is IMMEDIATELY revoked and all active sockets are destroyed.
 * 4. Strict SSRF & private-IP protection:
 *    - Only the exact `artifactOrigin` (127.0.0.1:<sandboxPort>) is permitted to serve the artifact itself.
 *    - Other loopback ports (e.g. CrossNode workbench/daemon) and all private/link-local/CGNAT/ULA IPs are blocked.
 *    - External grants allow HTTPS (CONNECT :443) only, connecting to the verified resolved IP to prevent DNS rebinding.
 */

import { watch } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns/promises';
import { randomBytes } from 'node:crypto';

const MAX_BLOCKED_DOMAINS = 32;
const MAX_GRANTED_DOMAINS = 16;
const DEFAULT_GRANT_TTL_MS = 15_000;
const MAX_GRANT_TTL_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// Known Chromium/Edge internal background telemetry domains.
// These are ALWAYS hard-blocked with 403 and 0 DNS lookups at the proxy layer,
// and excluded from the user-facing artifact authorization prompt unless requested directly by the artifact page (source === 'page_fetch').
const BROWSER_TELEMETRY_EXACT = new Set([
  'www.google.com',
  'www.gstatic.com',
  'update.googleapis.com',
  'clientservices.googleapis.com',
  'optimizationguide-pa.googleapis.com',
  'safebrowsing.googleapis.com',
  'content-autofill.googleapis.com',
  'chromefeedcontentsuggestions-pa.googleapis.com',
  'accounts.google.com',
  'clients2.google.com',
  'clients4.google.com',
  'android.clients.google.com',
  'edgedl.me.gvt1.com',
  'config.edge.skype.com',
  'nav-edge.smartscreen.microsoft.com',
  'edge.microsoft.com',
]);

const BROWSER_TELEMETRY_SUFFIXES = [
  '.gvt1.com',
  '.gvt2.com',
  '.gstatic.com',
  '.googleapis.com',
  '.google.com',
  '.edge.microsoft.com',
  '.smartscreen.microsoft.com',
];

export function isBrowserTelemetryHost(host) {
  if (typeof host !== 'string' || !host) return false;
  const h = host.trim().toLowerCase();
  if (BROWSER_TELEMETRY_EXACT.has(h)) return true;
  return BROWSER_TELEMETRY_SUFFIXES.some((suffix) => h.endsWith(suffix));
}

/**
 * Normalize an external hostname for domain allowlisting.
 * Rejects IP literals, wildcards, schemes, paths, whitespace, and non-ASCII/punycode control chars.
 */
export function normalizeExternalDomain(raw) {
  if (typeof raw !== 'string') return null;
  let host = raw.trim().toLowerCase();
  if (!host) return null;
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (net.isIP(host) !== 0) return null;
  if (!DOMAIN_RE.test(host)) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return null;
  }
  return host;
}

/**
 * Check whether an IPv4 or IPv6 address is private, loopback, link-local, multicast, CGNAT, or otherwise non-public.
 */
export function isPrivateOrReservedIp(ip) {
  if (typeof ip !== 'string' || !ip) return true;
  let addr = ip.trim().toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);

  // Unwrap IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (addr.startsWith('::ffff:')) {
    const rest = addr.slice(7);
    if (net.isIPv4(rest)) {
      addr = rest;
    } else {
      const hexParts = rest.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (Number.isInteger(hi) && Number.isInteger(lo)) {
          addr = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        }
      }
    }
  }

  if (net.isIPv4(addr)) {
    const parts = addr.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b, c] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(addr)) {
    // Expand IPv6 into 8 canonical 16-bit hextets and ONLY allow confirmed global unicast (2000::/3)
    // excluding documentation (2001:db8::/32), Teredo (2001:0::/32), ORCHID (2001:10::/28),
    // benchmarking (2001:2::/48), and 6to4 (2002::/16). Everything else is denied by default.
    const parts = addr.split('::');
    if (parts.length > 2) return true;
    const left = parts[0] ? parts[0].split(':') : [];
    const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
    // Reject embedded IPv4 tail not already unwrapped above
    if ([...left, ...right].some((seg) => seg.includes('.'))) return true;
    const missing = 8 - (left.length + right.length);
    if (parts.length === 1 && left.length !== 8) return true;
    if (parts.length === 2 && missing < 0) return true;
    const full = parts.length === 2
      ? [...left, ...Array(missing).fill('0'), ...right]
      : left;
    if (full.length !== 8) return true;
    const h = full.map((seg) => parseInt(seg || '0', 16));
    if (h.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return true;
    const [h0, h1] = h;
    // Must be in 2000::/3 (0x2000..0x3fff)
    if ((h0 & 0xe000) !== 0x2000) return true;
    if (h0 === 0x2001 && h1 === 0x0db8) return true; // 2001:db8::/32 documentation
    if (h0 === 0x2001 && h1 === 0x0000) return true; // 2001:0::/32 Teredo
    if (h0 === 0x2001 && (h1 & 0xfff0) === 0x0010) return true; // 2001:10::/28 ORCHID
    if (h0 === 0x2001 && h1 === 0x0002) return true; // 2001:2::/48 benchmarking
    if (h0 === 0x2002) return true; // 2002::/16 6to4
    return false;
  }

  return true;
}

function parseAuthority(authority, defaultPort = 443) {
  if (typeof authority !== 'string' || !authority.trim()) return null;
  const raw = authority.trim();
  if (raw.startsWith('[')) {
    const close = raw.indexOf(']');
    if (close === -1) return null;
    const host = raw.slice(1, close).toLowerCase();
    const portStr = raw.slice(close + 1);
    const port = portStr.startsWith(':') ? Number(portStr.slice(1)) : defaultPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  const idx = raw.lastIndexOf(':');
  if (idx !== -1 && raw.indexOf(':') === idx) {
    const host = raw.slice(0, idx).toLowerCase();
    const port = Number(raw.slice(idx + 1));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  return { host: raw.toLowerCase(), port: defaultPort };
}

/**
 * Create a per-instance loopback HTTP/HTTPS proxy bound to one artifact snapshot.
 */
export function createArtifactNetworkProxy({
  instanceId,
  artifactId,
  rev,
  expectedSha256,
  artifactOrigin = null,
  verifyFileSha256 = null,
  watchFilePath = null,
  onBlockedDomain = null,
  onGrantChanged = null,
  // Test-only override: maps an authorized test hostname to a local loopback test sink { host: '127.0.0.1', port, allowHttp }
  testUpstreamMap = null,
  log = () => {},
} = {}) {
  if (!instanceId || !expectedSha256) {
    throw new Error('createArtifactNetworkProxy requires instanceId and expectedSha256');
  }

  const parsedArtifactOrigin = artifactOrigin ? new URL(artifactOrigin) : null;
  const artifactHost = parsedArtifactOrigin ? parsedArtifactOrigin.hostname.toLowerCase() : null;
  const artifactPort = parsedArtifactOrigin
    ? Number(parsedArtifactOrigin.port || (parsedArtifactOrigin.protocol === 'https:' ? 443 : 80))
    : null;

  let server = null;
  let port = 0;
  let closed = false;

  /** @type {null | { grantId: string, sha256: string, domains: Set<string>, expiresAt: number, requireDocument: boolean, documentServed: boolean, directUsed: boolean }} */
  let activeGrant = null;
  let lastRevokeReason = null;
  let grantExpiryTimer = null;
  let hashMonitorTimer = null;
  let fileWatcher = null;
  let hashCheck = null;

  /** @type {Map<string, { domain: string, count: number, lastReason: string, lastAt: number, methods: Set<string> }>} */
  const blockedMap = new Map();
  const activeSockets = new Set();

  const stats = {
    totalBlocked: 0,
    backgroundBlocked: 0,
    totalAllowed: 0,
    totalArtifactLoopback: 0,
    dnsLookupsPerformed: 0,
    hashChecksPerformed: 0,
    hashMismatchRevocations: 0,
  };

  function trackSocket(sock) {
    activeSockets.add(sock);
    sock.once('close', () => activeSockets.delete(sock));
  }

  function destroyExternalSockets() {
    for (const sock of [...activeSockets]) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    activeSockets.clear();
  }

  function recordBlockedDomain(rawHost, { reason = 'unauthorized', method = 'GET', protocol = 'https', source = 'proxy' } = {}) {
    stats.totalBlocked += 1;
    const cleaned = normalizeExternalDomain(rawHost);
    const key = cleaned || String(rawHost || 'unknown').trim().toLowerCase().slice(0, 120);
    if (!key) return;
    const userVisible = source === 'page_fetch' ? true : !isBrowserTelemetryHost(key);
    if (!userVisible) {
      stats.backgroundBlocked += 1;
    }
    const now = Date.now();
    const existing = blockedMap.get(key);
    if (existing) {
      existing.count += 1;
      existing.lastReason = reason;
      existing.lastAt = now;
      existing.methods.add(method);
      if (userVisible) existing.userVisible = true;
    } else if (blockedMap.size < MAX_BLOCKED_DOMAINS) {
      blockedMap.set(key, {
        domain: key,
        grantable: Boolean(cleaned),
        userVisible,
        count: 1,
        lastReason: reason,
        lastAt: now,
        methods: new Set([method]),
      });
    }
    if (userVisible) {
      try {
        onBlockedDomain?.({
          instanceId,
          domain: key,
          grantable: Boolean(cleaned),
          reason,
          method,
          protocol,
          blockedDomains: getBlockedDomains(),
        });
      } catch { /* ignore */ }
    }
  }

  function getBlockedDomains({ includeBackground = false } = {}) {
    return [...blockedMap.values()]
      .filter((item) => includeBackground || item.userVisible)
      .map((item) => ({
        domain: item.domain,
        grantable: item.grantable,
        userVisible: item.userVisible,
        count: item.count,
        lastReason: item.lastReason,
        lastAt: item.lastAt,
        methods: [...item.methods],
      }));
  }

  function getGrantSummary() {
    if (activeGrant && Date.now() >= activeGrant.expiresAt) revokeGrant('grant_expired');
    return {
      mode: 'single_load',
      authorized: Boolean(activeGrant),
      grantId: activeGrant?.grantId ?? null,
      domains: activeGrant ? [...activeGrant.domains] : [],
      sha256: expectedSha256,
      expiresAt: activeGrant?.expiresAt ?? null,
      lastRevokeReason,
    };
  }

  // Called synchronously before serving the main document. A second navigation
  // must never inherit this load's permission, even during the settle period.
  function notifyDocumentServed() {
    if (!activeGrant) return;
    if (activeGrant.documentServed || activeGrant.directUsed) {
      revokeGrant('single_load_consumed');
      return;
    }
    activeGrant.documentServed = true;
  }

  async function completeSingleLoad({ grantId = null, settleMs = 150 } = {}) {
    const grant = activeGrant;
    if (!grant || (grantId !== null && grant.grantId !== grantId)) return getGrantSummary();
    const waitMs = Math.min(Number(settleMs) || 0, 150, grant.expiresAt - Date.now());
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    if (activeGrant === grant) revokeGrant('single_load_completed');
    return getGrantSummary();
  }

  function clearGrantTimers() {
    clearTimeout(grantExpiryTimer);
    clearInterval(hashMonitorTimer);
    grantExpiryTimer = hashMonitorTimer = null;
    fileWatcher?.close();
    fileWatcher = null;
    hashCheck = null;
  }

  async function readFileHash() {
    stats.hashChecksPerformed += 1;
    try { return await verifyFileSha256(); } catch { return null; }
  }

  // Coalesce bursts, but never drop an edit that arrives during a read.
  // A late result from an old grant cannot invalidate a replacement.
  function checkFileHashNow() {
    const grant = activeGrant;
    if (!grant || typeof verifyFileSha256 !== 'function') return Promise.resolve(false);
    if (hashCheck) {
      hashCheck.again = true;
      return hashCheck.promise;
    }
    const check = { again: false };
    hashCheck = check;
    check.promise = (async () => {
      try {
        do {
          check.again = false;
          const current = await readFileHash();
          if (activeGrant !== grant) return false;
          if (current !== expectedSha256) {
            stats.hashMismatchRevocations += 1;
            revokeGrant('file_hash_changed');
            return false;
          }
        } while (check.again);
        return true;
      } finally {
        if (hashCheck === check) hashCheck = null;
      }
    })();
    return check.promise;
  }

  function armGrantTimers(grantId, ttlMs) {
    clearGrantTimers();
    grantExpiryTimer = setTimeout(() => {
      if (activeGrant?.grantId === grantId) revokeGrant('grant_expired');
    }, ttlMs);
    grantExpiryTimer.unref?.();

    if (typeof verifyFileSha256 !== 'function') return;
    const verify = () => {
      if (activeGrant?.grantId === grantId) void checkFileHashNow();
    };
    // Keep polling as a fallback for unavailable or lossy filesystem notifications.
    hashMonitorTimer = setInterval(verify, 1500);
    hashMonitorTimer.unref?.();
    if (!watchFilePath) return;
    try {
      // Watch the directory so atomic replacement does not strand an inode watch.
      const fileName = path.basename(watchFilePath).toLowerCase();
      const watcher = watch(path.dirname(watchFilePath), { persistent: false }, (_, name) => {
        if (!name || name.toLowerCase() === fileName) verify();
      });
      fileWatcher = watcher;
      watcher.on('error', () => {
        watcher.close();
        if (fileWatcher === watcher) fileWatcher = null;
        verify();
      });
    } catch {
      log('Artifact file watch unavailable, using periodic hash verification');
    }
  }

  // For reloads the old page stays offline until the document is served.
  // Direct callers without a navigation can open just one connection. The
  // short timeout bounds even a stalled load or a persistent CONNECT socket.
  async function grantDomains({ sha256, domains = [], ttlMs = DEFAULT_GRANT_TTL_MS, requireDocument = false } = {}) {
    if (closed) return { ok: false, code: 'PROXY_CLOSED', reason: '代理已关闭' };
    if (typeof sha256 !== 'string' || !sha256 || sha256 !== expectedSha256) {
      return { ok: false, code: 'HASH_MISMATCH', reason: '产物哈希不匹配，拒绝授予联网权限' };
    }
    if (typeof verifyFileSha256 === 'function') {
      const current = await readFileHash();
      if (closed) return { ok: false, code: 'PROXY_CLOSED', reason: '代理已关闭' };
      if (!current || current !== expectedSha256) {
        revokeGrant('file_hash_changed');
        return { ok: false, code: 'HASH_MISMATCH', reason: '磁盘文件已变更，当前快照不可授权联网' };
      }
    }
    const cleanSet = new Set();
    for (const raw of Array.isArray(domains) ? domains : []) {
      const normalized = normalizeExternalDomain(raw);
      if (!normalized) {
        return {
          ok: false,
          code: 'INVALID_DOMAIN',
          reason: `域名 "${String(raw).slice(0, 64)}" 不合法（禁止 IP、通配符、本机或内网域名）`,
        };
      }
      cleanSet.add(normalized);
      if (cleanSet.size > MAX_GRANTED_DOMAINS) {
        return { ok: false, code: 'TOO_MANY_DOMAINS', reason: `单次最多授权 ${MAX_GRANTED_DOMAINS} 个域名` };
      }
    }
    if (cleanSet.size === 0) {
      return { ok: false, code: 'EMPTY_DOMAINS', reason: '请至少选择一个需要授权的域名' };
    }

    // New grant strictly REPLACES any prior grant and cuts prior external tunnels (no silent accumulation/extension)
    const boundedTtl = Math.min(Math.max(500, Number(ttlMs) || DEFAULT_GRANT_TTL_MS), MAX_GRANT_TTL_MS);
    destroyExternalSockets();
    const grantId = randomBytes(16).toString('base64url');
    activeGrant = {
      grantId,
      sha256: expectedSha256,
      domains: cleanSet,
      requireDocument,
      documentServed: false,
      directUsed: false,
      expiresAt: Date.now() + boundedTtl,
    };
    lastRevokeReason = null;
    armGrantTimers(grantId, boundedTtl);
    try { onGrantChanged?.(getGrantSummary()); } catch { /* ignore */ }
    return { ok: true, grant: getGrantSummary() };
  }

  function revokeGrant(reason = 'user_revoked') {
    const hadGrant = Boolean(activeGrant);
    activeGrant = null;
    lastRevokeReason = reason;
    clearGrantTimers();
    destroyExternalSockets();
    if (hadGrant) {
      try { onGrantChanged?.(getGrantSummary()); } catch { /* ignore */ }
    }
    return { ok: true, revoked: hadGrant, reason };
  }

  function isArtifactLoopback(host, targetPort) {
    if (!artifactHost || !artifactPort) return false;
    return host === artifactHost && targetPort === artifactPort;
  }

  /**
   * Synchronous check for CDP Fetch gate (no DNS, no I/O).
   * Actual proxy socket connection ALSO performs live hash check & SSRF DNS check.
   */
  function isDomainCurrentlyAuthorized(rawHost) {
    if (!activeGrant) return false;
    if (Date.now() >= activeGrant.expiresAt) {
      revokeGrant('grant_expired');
      return false;
    }
    const domain = normalizeExternalDomain(rawHost);
    if (!domain) return false;
    return (!activeGrant.requireDocument || activeGrant.documentServed)
      && !activeGrant.directUsed && activeGrant.domains.has(domain);
  }

  /**
   * Full async authorization + live file hash + DNS/SSRF check right before opening an outbound socket.
   */
  async function authorizeAndResolveTarget(rawHost, targetPort, { isConnect = true } = {}) {
    if (closed) return { ok: false, reason: 'proxy_closed' };

    const domain = normalizeExternalDomain(rawHost);
    if (!domain) {
      return { ok: false, reason: 'invalid_or_local_host' };
    }

    if (!activeGrant) {
      return { ok: false, reason: 'unauthorized' };
    }
    if (Date.now() >= activeGrant.expiresAt) {
      revokeGrant('grant_expired');
      return { ok: false, reason: 'grant_expired' };
    }
    if (!activeGrant.domains.has(domain)) {
      return { ok: false, reason: 'domain_not_in_grant' };
    }
    if (activeGrant.requireDocument && !activeGrant.documentServed) {
      return { ok: false, reason: 'awaiting_document' };
    }
    const grantId = activeGrant.grantId;

    // Live file SHA-256 verification before EVERY outbound connection (invalidates immediately on file edit!)
    if (typeof verifyFileSha256 === 'function') {
      const currentSha = await readFileHash();
      if (closed || !activeGrant || activeGrant.grantId !== grantId) {
        return { ok: false, reason: 'grant_revoked_or_superseded' };
      }
      if (!currentSha || currentSha !== expectedSha256) {
        stats.hashMismatchRevocations += 1;
        revokeGrant('file_hash_changed');
        return { ok: false, reason: 'file_hash_changed' };
      }
    }

    if (Date.now() >= activeGrant.expiresAt) {
      revokeGrant('grant_expired');
      return { ok: false, reason: 'grant_expired' };
    }
    // Explicit test-only upstream override (never populated in production; supports Map or plain object)
    const testTarget = testUpstreamMap instanceof Map
      ? testUpstreamMap.get(domain)
      : (testUpstreamMap && Object.hasOwn(testUpstreamMap, domain) ? testUpstreamMap[domain] : null);
    if (!testTarget && (!isConnect || targetPort !== 443)) {
      return { ok: false, reason: 'https_443_only' };
    }
    if (testTarget && !isConnect && !testTarget.allowHttp) {
      return { ok: false, reason: 'https_required' };
    }

    // Reserve the only direct connection before asynchronous DNS resolution.
    if (activeGrant.directUsed) return { ok: false, reason: 'single_load_consumed' };
    if (!activeGrant.documentServed) activeGrant.directUsed = true;
    if (testTarget) {
      return {
        ok: true,
        grantId,
        domain,
        connectHost: testTarget.host || '127.0.0.1',
        connectPort: testTarget.port,
      };
    }

    // Perform DNS resolution ONLY AFTER domain + hash authorization passed!
    stats.dnsLookupsPerformed += 1;
    let addresses;
    try {
      addresses = await dns.lookup(domain, { all: true, verbatim: true });
    } catch {
      return { ok: false, reason: 'dns_resolution_failed' };
    }
    if (closed || !activeGrant || activeGrant.grantId !== grantId || Date.now() >= activeGrant.expiresAt) {
      return { ok: false, reason: 'grant_revoked_or_expired' };
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
      return { ok: false, reason: 'dns_empty' };
    }
    for (const entry of addresses) {
      if (isPrivateOrReservedIp(entry.address)) {
        return { ok: false, reason: 'ssrf_private_ip_blocked' };
      }
    }

    return {
      ok: true,
      grantId,
      domain,
      connectHost: addresses[0].address,
      connectPort: 443,
    };
  }

  function handleHttpRequest(req, res) {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad proxy request');
      return;
    }

    const host = parsedUrl.hostname.toLowerCase();
    const targetPort = Number(parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80));

    // Allow forwarding to our own artifact sandbox loopback origin ONLY
    if (isArtifactLoopback(host, targetPort) && parsedUrl.protocol === 'http:') {
      stats.totalArtifactLoopback += 1;
      const upstreamReq = http.request(
        {
          host: '127.0.0.1',
          port: targetPort,
          method: req.method,
          path: parsedUrl.pathname + parsedUrl.search,
          headers: { ...req.headers, host: `${host}:${targetPort}` },
          timeout: DEFAULT_CONNECT_TIMEOUT_MS,
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstreamReq.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Artifact upstream error');
      });
      req.pipe(upstreamReq);
      return;
    }

    // All non-artifact HTTP requests: check authorization (production enforces HTTPS CONNECT :443 only; test map may allow HTTP)
    authorizeAndResolveTarget(host, targetPort, { isConnect: false })
      .then((auth) => {
        if (!auth.ok) {
          recordBlockedDomain(host, { reason: auth.reason, method: req.method || 'GET', protocol: parsedUrl.protocol });
          res.writeHead(403, {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-CrossNode-Proxy-Blocked': auth.reason,
          });
          res.end(`Blocked by CrossNode Artifact Proxy: ${auth.reason}`);
          return;
        }
        stats.totalAllowed += 1;
        const headers = { ...req.headers };
        delete headers['proxy-connection'];
        delete headers['proxy-authorization'];
        headers.host = `${auth.domain}:${targetPort}`;
        const upstreamReq = http.request(
          {
            host: auth.connectHost,
            port: auth.connectPort,
            method: req.method,
            path: parsedUrl.pathname + parsedUrl.search,
            headers,
            timeout: DEFAULT_CONNECT_TIMEOUT_MS,
          },
          (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
            upstreamRes.pipe(res);
          },
        );
        upstreamReq.on('socket', (sock) => trackSocket(sock));
        upstreamReq.on('error', () => {
          if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('Upstream connection failed');
        });
        req.pipe(upstreamReq);
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Blocked by CrossNode Artifact Proxy');
      });
  }

  function handleConnect(req, clientSocket, head) {
    // Attach error handler immediately so client ECONNRESET never surfaces uncaught
    clientSocket.on('error', () => {
      try { clientSocket.destroy(); } catch { /* ignore */ }
    });
    const parsed = parseAuthority(req.url, 443);
    if (!parsed) {
      try { clientSocket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch { /* ignore */ }
      clientSocket.destroy();
      return;
    }

    authorizeAndResolveTarget(parsed.host, parsed.port, { isConnect: true })
      .then((auth) => {
        if (clientSocket.destroyed) return;
        if (!auth.ok) {
          recordBlockedDomain(parsed.host, { reason: auth.reason, method: 'CONNECT', protocol: 'https' });
          try {
            clientSocket.write(
              `HTTP/1.1 403 Forbidden\r\nX-CrossNode-Proxy-Blocked: ${auth.reason}\r\nConnection: close\r\n\r\n`,
            );
          } catch { /* ignore */ }
          clientSocket.destroy();
          return;
        }
        stats.totalAllowed += 1;
        const upstream = net.connect({
          host: auth.connectHost,
          port: auth.connectPort,
        });
        trackSocket(upstream);
        trackSocket(clientSocket);
        clientSocket.once('close', () => {
          if (activeGrant?.grantId === auth.grantId && activeGrant.directUsed) {
            revokeGrant('single_load_consumed');
          }
        });
        upstream.setTimeout(DEFAULT_IDLE_TIMEOUT_MS, () => upstream.destroy());
        clientSocket.setTimeout(DEFAULT_IDLE_TIMEOUT_MS, () => clientSocket.destroy());

        upstream.once('connect', () => {
          if (closed || !activeGrant || activeGrant.grantId !== auth.grantId || Date.now() >= activeGrant.expiresAt) {
            upstream.destroy();
            clientSocket.destroy();
            return;
          }
          try {
            clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head && head.length > 0) upstream.write(head);
            upstream.pipe(clientSocket);
            clientSocket.pipe(upstream);
          } catch {
            upstream.destroy();
            clientSocket.destroy();
          }
        });
        upstream.on('error', () => {
          try {
            if (!clientSocket.destroyed) {
              clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
              clientSocket.destroy();
            }
          } catch { /* ignore */ }
        });
        clientSocket.on('error', () => upstream.destroy());
      })
      .catch(() => {
        try {
          if (!clientSocket.destroyed) {
            clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            clientSocket.destroy();
          }
        } catch { /* ignore */ }
      });
  }

  async function start() {
    if (server) return { port, proxyUrl: `http://127.0.0.1:${port}` };
    server = http.createServer(handleHttpRequest);
    server.on('connect', handleConnect);
    server.on('upgrade', (req, sock) => {
      sock.on('error', () => {
        try { sock.destroy(); } catch { /* ignore */ }
      });
      const host = String(req?.headers?.host || 'unknown').split(':')[0];
      recordBlockedDomain(host, { reason: 'ws_upgrade_blocked', method: 'UPGRADE', protocol: 'ws' });
      try {
        sock.write('HTTP/1.1 403 Forbidden\r\nX-CrossNode-Proxy-Blocked: ws_upgrade_blocked\r\nConnection: close\r\n\r\n');
        sock.destroy();
      } catch { /* ignore */ }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
    log(`artifact network proxy listening on 127.0.0.1:${port} for ${artifactId}@r${rev}`);
    return { port, proxyUrl: `http://127.0.0.1:${port}` };
  }

  async function close() {
    closed = true;
    activeGrant = null;
    clearGrantTimers();
    destroyExternalSockets();
    if (!server) return;
    const srv = server;
    server = null;
    await new Promise((resolve) => {
      try { srv.close(() => resolve()); } catch { resolve(); }
    });
  }

  return {
    start,
    close,
    grantDomains,
    revokeGrant,
    notifyDocumentServed,
    completeSingleLoad,
    checkFileHashNow,
    recordBlockedDomain,
    isDomainCurrentlyAuthorized,
    getBlockedDomains,
    getGrantSummary,
    getStats: () => ({ ...stats }),
    getPort: () => port,
    getProxyUrl: () => (port ? `http://127.0.0.1:${port}` : null),
  };
}
