/**
 * CrossNode Artifact Plugin (M1a) — Host entry (`host.mjs`).
 *
 * Orchestrates:
 * - Private trusted ledger in `cn.dataDir` (`ledger.mjs`)
 * - Host-exclusive path guard & byte reader (`path-guard.mjs`)
 * - One-time short-lived capability store (`capability.mjs`)
 * - Independent loopback dual-layer iframe sandbox server (`sandbox-server.mjs`)
 * - Real-shell 12-vector hard-gate probe routes (`probe-runner.mjs`)
 * - AI kit carrier lifecycle & transparent provider integration status (`integration-manager.mjs`)
 * - Offline static sanitizer fallback (`sanitizer.mjs`)
 *
 * Hard security boundaries:
 * - Never exposes `cn`, host RPC, filesystem paths, or credentials to preview iframes.
 * - Never trusts in-repo pointers/markers for author, title, or online authorization.
 * - Never enables interactive JS execution until real WebView2 shell hard-gate passes.
 * - Never calls `extensions.update` on startup/restart.
 * - Never deletes user artifacts on disable/uninstall.
 */

import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARTIFACTS_REL_DIR,
  ERROR_CODES,
  GATE_STATES,
  HOST_EVENTS,
  HOST_METHODS,
  LIMITS,
  PLUGIN_BUILD_TAG,
  PLUGIN_VERSION,
  RENDERABLE_TYPES,
} from './src/shared/contracts.mjs';
import { validateDeclarativeSpec } from './src/shared/declarative.mjs';
import { deriveArtifactMetadata, humanizeArtifactId } from './src/shared/metadata.mjs';
import { extractPointersFromMarkdown, isValidArtifactId, MAX_REV } from './src/shared/protocol.mjs';
import { buildHostPreview } from './src/host/markdown-images.mjs';
import { createCapabilityStore } from './src/host/capability.mjs';
import { createIntegrationManager } from './src/host/integration-manager.mjs';
import { createLedgerStore } from './src/host/ledger.mjs';
import { createImageService } from './src/host/local-images.mjs';
import { createMemoryGuidanceManager } from './src/host/memory-guidance.mjs';
import { createLiveSessionManager } from './src/host/live-session-manager.mjs';
import { listArtifactFilesSafe, resolveArtifactByIdRev, safeResolveAndRead, safeWriteArtifactWithPolicy } from './src/host/path-guard.mjs';
import { createSandboxServer, validateStaticBody } from './src/host/sandbox-server.mjs';
import { registerGateProbeRoutes } from './src/gate-probe/probe-runner.mjs';
import { GATE_CASES } from './src/gate-probe/probe-spec.mjs';

const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/;
const VALID_GATE_VERDICTS = new Set(['observed', 'failed', 'inconclusive']);
const VALID_GATE_INTEGRITY = new Set(['matched', 'mismatch', 'missing']);
const GATE_EVIDENCE_FILENAME = 'gate-evidence-realshell.json';
const MAX_GATE_EVIDENCE_BYTES = 512 * 1024;

function isValidHitCount(v) {
  return v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
}

function compareDottedVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function readCrossNodeShellVersion() {
  const envVer = typeof process.env.CROSSNODE_VERSION === 'string' ? process.env.CROSSNODE_VERSION.trim() : '';
  if (envVer) return { version: envVer.slice(0, 64), nodeVersion: process.versions.node };
  const candidates = [
    path.resolve(path.dirname(process.execPath), 'release.json'),
    path.resolve(path.dirname(process.execPath), '..', 'release.json'),
  ];
  if (process.platform === 'win32') {
    candidates.push('D:\\Crossnode\\runtime\\release.json');
  }
  for (const file of candidates) {
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        return { version: parsed.version.trim().slice(0, 64), nodeVersion: process.versions.node };
      }
    } catch {
      // try next candidate
    }
  }
  return { version: 'unknown', nodeVersion: process.versions.node };
}

async function detectWebView2RuntimeVersion(userAgent) {
  const boundedUa = typeof userAgent === 'string' ? userAgent.slice(0, 512) : '';
  const uaMatch = /\bEdg\/(\d{1,4}\.\d{1,4}\.\d{1,6}\.\d{1,6})\b/.exec(boundedUa);
  const uaEdgeVersion = uaMatch ? uaMatch[1] : null;
  let installedVersion = null;
  if (process.platform === 'win32') {
    const bases = [
      'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application',
      'C:\\Program Files\\Microsoft\\EdgeWebView\\Application',
    ];
    const found = [];
    for (const base of bases) {
      try {
        const entries = await fs.readdir(base, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory() || !/^\d{1,4}\.\d{1,4}\.\d{1,6}\.\d{1,6}$/.test(ent.name)) continue;
          try {
            await fs.access(path.join(base, ent.name, 'msedgewebview2.exe'));
            found.push(ent.name);
          } catch {
            // ignore incomplete version folder
          }
        }
      } catch {
        // ignore missing runtime folder
      }
    }
    if (found.length) {
      found.sort(compareDottedVersions);
      installedVersion = found[found.length - 1];
    }
  }
  return {
    webview2Version: installedVersion || uaEdgeVersion || 'unknown',
    runtime: {
      installedVersion,
      uaEdgeVersion,
      versionSource: installedVersion
        ? 'installed_candidate_unattested'
        : uaEdgeVersion
          ? 'ua_self_reported_unattested'
          : 'unknown',
    },
  };
}

function sanitizeValidatedEvidenceRecord(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.gateState !== GATE_STATES.FAILED_STATIC_ONLY) return null;
  if (parsed.crossnodeHostVerified !== false) return null;
  if (!VALID_GATE_INTEGRITY.has(parsed.integrity)) return null;
  if (!Array.isArray(parsed.rows) || parsed.rows.length !== GATE_CASES.length) return null;

  const cleanRows = [];
  for (let i = 0; i < GATE_CASES.length; i++) {
    const r = parsed.rows[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    if (r.id !== i + 1 || r.name !== GATE_CASES[i]) return null;
    if (!Object.prototype.hasOwnProperty.call(r, 'positive') || !Object.prototype.hasOwnProperty.call(r, 'negative')) {
      return null;
    }
    if (!VALID_GATE_VERDICTS.has(r.result)) return null;
    if (!isValidHitCount(r.positiveHits) || !isValidHitCount(r.negativeHits)) return null;
    if (typeof r.hostAttested !== 'boolean') return null;
    if (r.result === 'inconclusive' && r.hostAttested === true) return null;
    if (typeof r.scope !== 'string' || !r.scope.trim()) return null;
    cleanRows.push({
      id: r.id,
      name: r.name,
      positive: r.positive,
      negative: r.negative,
      positiveHits: r.positiveHits,
      negativeHits: r.negativeHits,
      result: r.result,
      hostAttested: r.hostAttested,
      scope: r.scope.slice(0, 300),
    });
  }

  const observed = cleanRows.filter((r) => r.result === 'observed').length;
  const failed = cleanRows.filter((r) => r.result === 'failed').length;
  const inconclusive = cleanRows.filter((r) => r.result === 'inconclusive').length;
  const hostAttested = cleanRows.filter((r) => r.hostAttested === true).length;

  const rawHe = parsed.hostEvidence && typeof parsed.hostEvidence === 'object' && !Array.isArray(parsed.hostEvidence)
    ? parsed.hostEvidence
    : null;
  const hostEvidence = rawHe
    ? {
        createdAt: typeof rawHe.createdAt === 'string' ? rawHe.createdAt.slice(0, 64) : null,
        hits: rawHe.hits && typeof rawHe.hits === 'object' && !Array.isArray(rawHe.hits) ? rawHe.hits : {},
        stops: Number.isSafeInteger(rawHe.stops) && rawHe.stops >= 0 ? rawHe.stops : 0,
        leases: rawHe.leases && typeof rawHe.leases === 'object' && !Array.isArray(rawHe.leases) ? rawHe.leases : {},
        served: Array.isArray(rawHe.served) ? rawHe.served.filter((s) => typeof s === 'string').slice(0, 64) : [],
        serverChecks: Array.isArray(rawHe.serverChecks) ? rawHe.serverChecks.slice(0, 16) : [],
        claimed: Boolean(rawHe.claimed),
        submitted: Boolean(rawHe.submitted),
      }
    : null;

  return {
    mode: typeof parsed.mode === 'string' ? parsed.mode.slice(0, 64) : 'crossnode-desktop-realshell',
    timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp.slice(0, 64) : null,
    recordedAt: typeof parsed.recordedAt === 'string' ? parsed.recordedAt.slice(0, 64) : null,
    probeId: typeof parsed.probeId === 'string' ? parsed.probeId.slice(0, 80) : null,
    shellVersion: typeof parsed.shellVersion === 'string' ? parsed.shellVersion.slice(0, 64) : 'unknown',
    nodeVersion: typeof parsed.nodeVersion === 'string' ? parsed.nodeVersion.slice(0, 32) : 'unknown',
    pluginVersion: typeof parsed.pluginVersion === 'string' ? parsed.pluginVersion.slice(0, 64) : PLUGIN_VERSION,
    webview2Version: typeof parsed.webview2Version === 'string' ? parsed.webview2Version.slice(0, 64) : 'unknown',
    runtime: {
      installedVersion: typeof parsed.runtime?.installedVersion === 'string' ? parsed.runtime.installedVersion.slice(0, 64) : null,
      uaEdgeVersion: typeof parsed.runtime?.uaEdgeVersion === 'string' ? parsed.runtime.uaEdgeVersion.slice(0, 64) : null,
      versionSource: typeof parsed.runtime?.versionSource === 'string' ? parsed.runtime.versionSource.slice(0, 64) : 'unknown',
    },
    gateState: GATE_STATES.FAILED_STATIC_ONLY,
    crossnodeHostVerified: false,
    integrity: parsed.integrity,
    hostEvidence,
    maxWorkbenchTickMs: Number.isSafeInteger(parsed.maxWorkbenchTickMs) ? parsed.maxWorkbenchTickMs : null,
    workbenchFullscreen: typeof parsed.workbenchFullscreen === 'boolean' ? parsed.workbenchFullscreen : null,
    scope: typeof parsed.scope === 'string' ? parsed.scope.slice(0, 400) : '',
    counts: {
      total: cleanRows.length,
      observed,
      failed,
      inconclusive,
      hostAttested,
    },
    rows: cleanRows,
  };
}

async function readSavedGateEvidence(dataDir, evidencePath) {
  if (typeof evidencePath !== 'string' || !evidencePath.trim()) return null;
  const expectedPath = path.resolve(dataDir, GATE_EVIDENCE_FILENAME);
  if (path.resolve(evidencePath) !== expectedPath) return null;

  let fh = null;
  try {
    const [realBase, ls] = await Promise.all([
      fs.realpath(dataDir),
      fs.lstat(expectedPath),
    ]);
    if (ls.isSymbolicLink() || !ls.isFile() || ls.nlink !== 1 || ls.size > MAX_GATE_EVIDENCE_BYTES) {
      return null;
    }
    const realTarget = await fs.realpath(expectedPath);
    if (path.dirname(realTarget) !== realBase || path.basename(realTarget) !== GATE_EVIDENCE_FILENAME) {
      return null;
    }
    fh = await fs.open(expectedPath, 'r');
    const st = await fh.stat();
    if (!st.isFile() || st.dev !== ls.dev || st.ino !== ls.ino || st.nlink !== 1 || st.size > MAX_GATE_EVIDENCE_BYTES) {
      return null;
    }
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await fh.read(buf, 0, st.size, 0);
    const parsed = JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
    return sanitizeValidatedEvidenceRecord(parsed);
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function writeGateEvidenceAtomic(dataDir, auditRecord) {
  const targetPath = path.join(dataDir, GATE_EVIDENCE_FILENAME);
  const tempPath = path.join(dataDir, `.gate-evidence-${randomUUID()}.tmp`);
  const payload = JSON.stringify(auditRecord, null, 2) + '\n';
  try {
    await fs.writeFile(tempPath, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await fs.rename(tempPath, targetPath);
    return targetPath;
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

function assertLoopbackWorkbenchOrigin(origin) {
  if (typeof origin !== 'string' || !LOOPBACK_ORIGIN_RE.test(origin)) {
    throw Object.assign(new Error('Invalid loopback workbench origin'), { code: 'INVALID_ORIGIN' });
  }
  return origin;
}

// turn_finished arrives after the assistant's answer. This is an optional,
// aggregate-only diagnostic, never a reason to send another message or create a file.
export function completionSignals(db, sessionId, intensity) {
  if (!db || typeof sessionId !== 'string' || !sessionId) return null;
  try {
    const counts = db.prepare(`SELECT
      (SELECT count(DISTINCT json_extract(payload_json, '$.path'))
       FROM conversation_file_changes WHERE session_id=?) AS files,
      (SELECT count(*) FROM session_events WHERE session_id=?
       AND kind IN ('host.tool_result','tool.result')) AS tools`).get(sessionId, sessionId);
    return { files: counts.files, tools: counts.tools,
      longTaskDefault: intensity !== 'minimal' && (counts.files >= 3 || counts.tools >= 5) };
  } catch {
    return null; // Internal, version-dependent tables are not part of the public plugin API.
  }
}

export default async function initArtifactHost(cn) {
  const dataDir = cn.dataDir;
  const pluginDir = cn.dir;
  const log = (...args) => cn.log?.(...args);
  const rpc = typeof cn.rpc === 'function' ? cn.rpc.bind(cn) : null;

  const ledger = createLedgerStore({ dataDir, rpc, log });
  const integration = createIntegrationManager({ dataDir, pluginDir, rpc, log });

  async function getSkillBindingInfo() {
    let integ;
    try {
      integ = await integration.getProviderIntegrationStatus();
    } catch (err) {
      throw Object.assign(new Error(err?.message || '无法读取扩展绑定状态'), { code: 'SKILL_CHECK_FAILED' });
    }
    const rpcOk =
      integ?.rpc?.available === true &&
      integ?.rpc?.methods?.['extensions.list']?.ok === true &&
      integ?.rpc?.methods?.['extension_bindings.list']?.ok === true;
    const hasUnknown = Array.isArray(integ?.providers) && integ.providers.some((p) => p?.effective === 'unknown');
    if (!rpcOk || hasUnknown) {
      throw Object.assign(new Error('无法确认外部 Skill 绑定状态（只读扩展查询不可用）'), { code: 'SKILL_CHECK_FAILED' });
    }
    const bindings = [];
    const seen = new Set();
    const recordId = integ?.skill?.recordId || 'crossnode-artifact-skill';
    for (const p of integ?.providers || []) {
      if (p?.effective === 'granted') {
        const key = `provider:${p.provider}:${recordId}`;
        if (!seen.has(key)) {
          seen.add(key);
          bindings.push({ provider: p.provider, profile_id: null, extension_id: recordId });
        }
      }
      for (const other of p?.bindings?.otherScopes || []) {
        const scopeType = other?.scope?.type || 'other';
        if (scopeType === 'provider') continue;
        const scopeTarget = other?.scope?.target_id ?? other?.id ?? null;
        const scopeKey = `scope:${scopeType}:${scopeTarget || 'unknown'}:${recordId}`;
        if (!seen.has(scopeKey)) {
          seen.add(scopeKey);
          bindings.push({
            provider: null,
            profile_id: scopeTarget,
            extension_id: recordId,
          });
        }
      }
    }
    return { active: bindings.length > 0, bindings };
  }

  const memoryGuidance = createMemoryGuidanceManager({
    dataDir,
    rpc,
    log,
    getSkillBindingInfo,
    setTurnGuidance: typeof cn.setTurnGuidance === 'function' ? text => cn.setTurnGuidance(text) : null,
  });

  await ledger.init();
  await memoryGuidance.init();
  await integration.startupReconcile().catch((err) => {
    log('integration startupReconcile warning:', err?.message ?? String(err));
  });
  await memoryGuidance.syncForSettings(ledger.getSettings(), { trigger: 'startup' }).catch((err) => {
    log('memoryGuidance startup sync warning:', err?.message ?? String(err));
  });

  const capabilityStore = createCapabilityStore({
    gateState: () => ledger.getGateStatus().state,
  });

  const liveSessions = createLiveSessionManager({
    onFrame: (frame) => cn.emit?.(HOST_EVENTS.LIVE_FRAME, frame),
    onState: (state) => cn.emit?.(HOST_EVENTS.LIVE_STATE, state),
    onNetwork: (net) => cn.emit?.(HOST_EVENTS.LIVE_NETWORK, net),
    log,
  });

  let sandboxServer = null;
  let sandboxWorkbenchOrigin = null;
  let activeProbe = null;
  const hostStartedAt = new Date().toISOString();
  const hostRuntimeId = randomUUID().slice(0, 8);
  const hostModuleDir = path.dirname(fileURLToPath(import.meta.url));
  const fingerprintTargets = [
    'host.mjs',
    'client.js',
    'client.css',
    'src/client/bubble-injector.js',
    'src/client/panel.js',
    'src/client/live-renderer.js',
    'src/host/ledger.mjs',
    'src/host/network-proxy.mjs',
    'src/host/isolated-browser.mjs',
    'src/host/live-session-manager.mjs',
    'src/shared/metadata.mjs',
    'src/shared/sanitizer.mjs',
    'src/shared/declarative.mjs',
    'src/client/declarative-renderer.js',
  ];
  const hostFiles = {};
  for (const rel of fingerprintTargets) {
    try {
      const full = path.join(hostModuleDir, rel);
      const [buf, st] = await Promise.all([fs.readFile(full), fs.stat(full)]);
      hostFiles[rel] = {
        sha12: createHash('sha256').update(buf).digest('hex').slice(0, 12),
        mtime: st.mtime.toISOString(),
      };
    } catch {
      hostFiles[rel] = { sha12: null, mtime: null };
    }
  }
  const runtimeFingerprint = {
    pluginVersion: PLUGIN_VERSION,
    buildTag: PLUGIN_BUILD_TAG,
    hostRuntimeId,
    hostStartedAt,
    hostFiles,
  };
  const turnFinishedStats = {
    subscribed: typeof cn.on === 'function',
    received: 0,
    scanned: 0,
    lastCode: null,
    lastAt: null,
  };

  const MAX_METADATA_CACHE_ENTRIES = 256;
  const metadataCache = new Map();

  function normalizeThemeParam(value) {
    return value === 'dark' ? 'dark' : 'light';
  }

  function normalizeCanvasModeParam(value) {
    return value === 'light' || value === 'dark' ? value : 'auto';
  }

  function getCachedMetadata(cacheKey) {
    if (!cacheKey || !metadataCache.has(cacheKey)) return null;
    const hit = metadataCache.get(cacheKey);
    metadataCache.delete(cacheKey);
    metadataCache.set(cacheKey, hit);
    return hit;
  }

  function setCachedMetadata(cacheKey, meta) {
    if (!cacheKey || !meta) return;
    if (metadataCache.has(cacheKey)) {
      metadataCache.delete(cacheKey);
    } else if (metadataCache.size >= MAX_METADATA_CACHE_ENTRIES) {
      const oldest = metadataCache.keys().next().value;
      if (oldest !== undefined) metadataCache.delete(oldest);
    }
    metadataCache.set(cacheKey, meta);
  }

  async function enrichRecordWithMetadata(record, projectRoot, { text = null, renderedSvg = null } = {}) {
    if (!record || typeof record !== 'object') return record;
    const shaKey = typeof record.sha256 === 'string' && record.sha256 ? record.sha256 : null;
    const cacheKey = shaKey && !renderedSvg ? `${shaKey}:${record.type || 'unknown'}` : null;
    const cached = getCachedMetadata(cacheKey);
    if (cached) {
      return {
        ...record,
        title: cached.title,
        summary: cached.summary,
        hasSelfDesign: Boolean(cached.hasSelfDesign),
        metrics: cached.metrics,
      };
    }

    let sourceText = typeof text === 'string' ? text : null;
    if (sourceText === null && projectRoot && record.status !== 'missing') {
      try {
        const disk = await resolveArtifactByIdRev({
          projectRoot,
          id: record.artifactId,
          rev: record.rev,
        });
        if (!shaKey || disk.sha256 === shaKey) {
          sourceText = disk.bytes.toString('utf8');
        }
      } catch {
        // Fail-open to humanized id below
      }
    }

    if (typeof sourceText === 'string') {
      const meta = deriveArtifactMetadata({
        type: record.type,
        text: sourceText,
        artifactId: record.artifactId,
        rev: record.rev,
        renderedSvg,
      });
      if (cacheKey) setCachedMetadata(cacheKey, meta);
      return {
        ...record,
        title: meta.title,
        summary: meta.summary,
        hasSelfDesign: Boolean(meta.hasSelfDesign),
        metrics: meta.metrics,
      };
    }

    return {
      ...record,
      title: humanizeArtifactId(record.artifactId, record.type),
      summary: '',
      hasSelfDesign: false,
      metrics: null,
    };
  }

  async function dynamicGateProbeHandler(req, res, ctx) {
    if (!activeProbe?.probes?.handler) return false;
    return activeProbe.probes.handler(req, res, ctx);
  }

  async function ensureSandboxForOrigin(workbenchOrigin) {
    const validOrigin = assertLoopbackWorkbenchOrigin(workbenchOrigin);
    if (sandboxServer && sandboxWorkbenchOrigin === validOrigin && sandboxServer.getOrigin()) {
      return sandboxServer;
    }
    if (sandboxServer) {
      await sandboxServer.stop().catch(() => {});
      sandboxServer = null;
    }
    sandboxWorkbenchOrigin = validOrigin;
    sandboxServer = createSandboxServer({
      allowedWorkbenchOrigins: [validOrigin],
      capabilityStore,
      gateProbeHandler: dynamicGateProbeHandler,
      logger: { warn: (...a) => log(...a) },
    });
    await sandboxServer.start();
    return sandboxServer;
  }

  async function scanProjectArtifactsDir(projectId, workspaceId = null) {
    const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
    if (!rootRes.ok) return { rootRes, scanned: 0, changedCount: 0 };

    let entries;
    try {
      entries = await listArtifactFilesSafe({ projectRoot: rootRes.projectRoot });
    } catch {
      return { rootRes, scanned: 0, changedCount: 0 };
    }

    // Read/scan paths MUST NEVER implicitly write .git/info/exclude
    let scanned = 0;
    let changedCount = 0;
    const seenKeys = new Set();

    for (const ent of entries) {
      try {
        const fileRes = await safeResolveAndRead({
          projectRoot: rootRes.projectRoot,
          relPath: ent.relPath,
        });
        const existing = ledger.getArtifactRecord({
          projectId,
          checkoutId: rootRes.checkoutId,
          artifactId: ent.id,
          rev: ent.rev,
        });
        const nextRec = await ledger.upsertArtifactRecord({
          projectId,
          checkoutId: rootRes.checkoutId,
          conversationId: existing?.conversationId ?? null,
          turnId: existing?.turnId ?? null,
          artifactId: ent.id,
          rev: ent.rev,
          sha256: fileRes.sha256,
          type: fileRes.type,
          ext: fileRes.ext,
          relPath: fileRes.relPath,
          size: fileRes.size,
          publisherProvider: existing?.publisherProvider ?? 'neutral',
          verifiedPublisher: existing ? existing.attributionSource !== 'neutral_unverified' : false,
          discoveredByDiskScan: true,
        });
        seenKeys.add(nextRec.key);
        if (!existing || !ledger.isRecordSemanticallyEqual(existing, nextRec)) {
          changedCount++;
        }
        scanned++;
      } catch {
        // Invalid/oversized/symlink file skipped safely
      }
    }

    // Detect moved/deleted files ONLY within this (projectId, checkoutId) scope
    for (const rec of ledger.listArtifacts({ projectId, checkoutId: rootRes.checkoutId })) {
      if (rec.status === 'available' && !seenKeys.has(rec.key)) {
        await ledger.markMissing({
          projectId,
          checkoutId: rootRes.checkoutId,
          artifactId: rec.artifactId,
          rev: rec.rev,
          reason: '文件已被移动或删除',
        });
        changedCount++;
      }
    }
    if (typeof ledger.reconcileLedgerEntries === 'function') {
      const recon = await ledger.reconcileLedgerEntries({
        projectId,
        checkoutId: rootRes.checkoutId,
        projectRoot: rootRes.projectRoot,
      });
      if (recon?.changed > 0) changedCount += recon.changed;
    }

    return { rootRes, scanned, changedCount };
  }

  /**
   * Host-side closed-fence, checkout scope & strict-foldability verification for CrossNode 0.6.3.
   * Prevents unclosed/interrupted fences, cross-project/cross-checkout spoofing, or lenient fences
   * with extra comments/lines from being folded.
   * Never returns raw turn text to the client.
   */
  async function verifyTurnClosedPointer({ projectId, workspaceId = null, conversationId, turnId, id, rev }) {
    if (!rpc) {
      return {
        ok: false,
        code: ERROR_CODES.SCOPE_DENIED,
        reason: '缺少宿主 RPC，无法核验会话与围栏闭合状态',
      };
    }
    if (
      typeof conversationId !== 'string' ||
      !conversationId.trim() ||
      typeof turnId !== 'string' ||
      !turnId.trim()
    ) {
      return {
        ok: false,
        code: ERROR_CODES.SCOPE_DENIED,
        reason: 'RESOLVE_POINTER 必须提供有效的 conversationId 与 turnId，纯磁盘索引请走 LIST_ARTIFACTS',
      };
    }
    let trustedCheckoutId = null;
    try {
      const conv = await rpc('conversations.get', { conversation_id: conversationId });
      if (!conv || conv.project_id !== projectId) {
        return {
          ok: false,
          code: ERROR_CODES.SCOPE_DENIED,
          reason: '会话不属于当前项目或无法确认归属，已拒绝跨项目解析',
        };
      }
      const convCheckout =
        (typeof conv.checkout_id === 'string' && conv.checkout_id.trim()) ||
        (typeof conv.workspace_id === 'string' && conv.workspace_id.trim()) ||
        null;
      const reqCheckout = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
      if (convCheckout && reqCheckout && convCheckout !== reqCheckout) {
        return {
          ok: false,
          code: ERROR_CODES.CHECKOUT_MISMATCH,
          reason: `会话所属工作区（${convCheckout}）与请求工作区（${reqCheckout}）不一致，已拒绝跨 checkout 解析`,
        };
      }
      trustedCheckoutId = convCheckout || reqCheckout || null;
    } catch {
      return {
        ok: false,
        code: ERROR_CODES.SCOPE_DENIED,
        reason: '无法核验会话归属，已按安全策略拒绝解析',
      };
    }

    let messagesRes;
    try {
      messagesRes = await rpc('conversations.messages', {
        conversation_id: conversationId,
        turn_id: turnId,
      });
    } catch {
      return {
        ok: false,
        code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
        unclosed: true,
        reason: '无法从宿主读取目标轮次以确认围栏闭合状态',
      };
    }

    const turns = Array.isArray(messagesRes) ? messagesRes : (Array.isArray(messagesRes?.messages) ? messagesRes.messages : null);
    if (!turns || turns.length === 0) {
      return {
        ok: false,
        code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
        unclosed: true,
        reason: '目标轮次不属于当前会话或尚未落盘，保留原始围栏/占位',
      };
    }

    const turnMatches = turns.filter(
      (t) => t && (String(t.id) === String(turnId) || String(t.turn_id) === String(turnId)),
    );
    if (turnMatches.length !== 1) {
      return {
        ok: false,
        code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
        unclosed: true,
        reason: turnMatches.length === 0
          ? '宿主返回轮次与请求 turnId 不匹配，已拒绝解析'
          : '宿主返回多个与请求 turnId 相同的轮次，无法唯一确认，已拒绝解析',
      };
    }
    const targetTurn = turnMatches[0];

    // Strict allowlist: only succeeded, non-streaming turns may resolve pointers
    if (
      targetTurn.status !== 'succeeded' ||
      targetTurn.streaming === true ||
      targetTurn.live === true
    ) {
      return {
        ok: false,
        code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
        unclosed: true,
        reason: '目标轮次未处于 succeeded 终态，保留占位/原围栏',
      };
    }

    let finalText = null;
    // 只有宿主明确给出的「已完成终态最终答复」才允许折叠原围栏。
    let structuredFinalComplete = false;
    let finalTruncated = Boolean(targetTurn.truncated);
    const output = targetTurn.assistant_output;
    if (output && typeof output === 'object') {
      if (output.version !== 1 || output.status !== 'completed' || !Array.isArray(output.messages)) {
        return {
          ok: false,
          code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
          unclosed: true,
          reason: '助手结构化输出未处于 completed 终态，保留占位/原围栏',
        };
      }
      if (output.messages.some((m) => m && m.status === 'streaming')) {
        return {
          ok: false,
          code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
          unclosed: true,
          reason: '助手结构化输出仍含流式消息，保留占位/原围栏',
        };
      }
      const finalId = typeof output.final_message_id === 'string' ? output.final_message_id.trim() : '';
      let finalMsg = null;
      if (finalId) {
        finalMsg = output.messages.find((m) => m && m.id === finalId) || null;
      } else {
        // 真壳可能不回 final_message_id：只接受唯一一条「已完成 answer 答复」。
        const candidates = output.messages.filter(
          (m) =>
            m &&
            typeof m.text === 'string' &&
            m.status === 'complete' &&
            (m.channel === undefined || m.channel === null || m.channel === 'answer') &&
            !(Array.isArray(m.questions) && m.questions.length > 0),
        );
        if (candidates.length === 1) {
          finalMsg = candidates[0];
        } else if (candidates.length > 1) {
          return {
            ok: false,
            code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
            unclosed: true,
            reason: '助手输出缺少 final_message_id 且存在多条已完成答复，无法唯一确认最终答复',
          };
        }
      }
      if (
        !finalMsg ||
        typeof finalMsg.text !== 'string' ||
        finalMsg.status !== 'complete' ||
        (Array.isArray(finalMsg.questions) && finalMsg.questions.length > 0)
      ) {
        return {
          ok: false,
          code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
          unclosed: true,
          reason: '最终答复消息缺失、为提问消息或尚未完成，保留占位/原围栏',
        };
      }
      finalText = finalMsg.text;
      structuredFinalComplete = true;
      if (finalMsg.truncated === true || output.truncated === true) {
        finalTruncated = true;
      }
    } else if (typeof targetTurn.assistant_text === 'string') {
      // 宿主只给纯文本终态答复：轮次已 succeeded 且未截断，等价于已完成最终答复。
      finalText = targetTurn.assistant_text;
      structuredFinalComplete = true;
    } else if (typeof targetTurn.assistant_markdown === 'string') {
      finalText = targetTurn.assistant_markdown;
      structuredFinalComplete = true;
    }

    if (typeof finalText === 'string') {
      const entries = extractPointersFromMarkdown(finalText, { isStreaming: false });
      const matchedEntries = entries.filter(
        (e) =>
          e &&
          e.closed === true &&
          e.status === 'valid' &&
          e.pointer?.id === id &&
          e.pointer?.rev === rev,
      );
      if (matchedEntries.length > 0) {
        let foldable = false;
        let foldBlockReason = null;
        if (!structuredFinalComplete) {
          foldBlockReason = 'missing_structured_final_message';
        } else if (finalTruncated) {
          foldBlockReason = 'message_truncated';
        } else if (matchedEntries.length !== 1) {
          foldBlockReason = 'duplicate_pointer_in_turn';
        } else if (matchedEntries[0].strictlyFoldable !== true) {
          foldBlockReason = matchedEntries[0].foldBlockReason || 'not_strict_three_line_fence';
        } else {
          foldable = true;
        }
        return {
          ok: true,
          verified: true,
          foldable,
          foldBlockReason,
          trustedCheckoutId,
        };
      }
    }

    return {
      ok: false,
      code: ERROR_CODES.UNCLOSED_OR_UNVERIFIED_FENCE,
      unclosed: true,
      reason: '该指针围栏在宿主最终助手答复中未闭合或不匹配，保持占位/原围栏',
    };
  }

  // --- RPC Handlers ---

  // Reads, scans, preview starts and ledger writes normally run concurrently.
  // A delete drains earlier work (including turn_finished), then blocks new
  // admissions until commit/rollback. A stale scan must not resurrect a record.
  const activeArtifactOps = new Set();
  let deleteBarrier = Promise.resolve();
  function withArtifactAccess(handler) {
    return (...args) => {
      const op = deleteBarrier.then(() => handler(...args));
      activeArtifactOps.add(op);
      return op.finally(() => activeArtifactOps.delete(op));
    };
  }

  // Resolve the checkout on each request. Never accept a root or executable from the client.
  cn.provideReplyImages?.();
  const imageServices = new Map();
  function imageServiceFor(key) {
    if (!imageServices.has(key)) {
      if (imageServices.size >= 3) {
        const [old, stale] = imageServices.entries().next().value;
        imageServices.delete(old);
        void Promise.resolve(stale.dispose()).catch(() => {});
      }
      imageServices.set(key, createImageService({ projectRoot: key }));
    }
    return imageServices.get(key);
  }
  cn.handle(HOST_METHODS.PREVIEW_IMAGES, withArtifactAccess(async (params = {}) => {
    const { projectId, workspaceId = null, paths, fullIndex } = params ?? {};
    if (!Array.isArray(paths) || !paths.length) return { images: [], errors: [] };
    const failure = reason => ({
      images: Array(paths.length).fill(null),
      errors: Array(paths.length).fill(reason),
    });
    if (typeof projectId !== 'string' || !projectId ||
        (workspaceId !== null && (typeof workspaceId !== 'string' || !workspaceId.trim())) ||
        (fullIndex !== undefined && (!Number.isInteger(fullIndex) || fullIndex < 0 || fullIndex >= paths.length))) {
      return failure('denied');
    }
    try {
      const root = await ledger.resolveProjectRoot(projectId, workspaceId);
      if (!root.ok) return failure('denied');
      const service = imageServiceFor(root.projectRoot);
      // Validate each path in the image service. A bad item must not
      // suppress the remaining previews, including in older batch clients.
      const errors = [];
      const images = await service.preview(paths, { fullIndex, errors });
      return { images, errors };
    } catch {
      return failure('unavailable');
    }
  }));

  cn.handle(HOST_METHODS.DELETE_ARTIFACT, async (params = {}) => {
    const { projectId, workspaceId = null, artifactId, rev, expectedSha256, confirmed } = params || {};
    if (confirmed !== true) {
      return { ok: false, code: 'CONFIRMATION_REQUIRED', reason: '请先确认删除此版本' };
    }
    if (typeof projectId !== 'string' || !projectId.trim() ||
        (workspaceId !== null && (typeof workspaceId !== 'string' || !workspaceId.trim())) ||
        typeof artifactId !== 'string' || !isValidArtifactId(artifactId) ||
        !Number.isSafeInteger(rev) || rev < 1 || rev > MAX_REV ||
        typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
      return { ok: false, code: ERROR_CODES.SCOPE_DENIED, reason: '缺少有效的项目、版本或内容哈希' };
    }
    const op = Promise.allSettled([deleteBarrier, ...activeArtifactOps]).then(async () => {
      const root = await ledger.resolveProjectRoot(projectId, workspaceId);
      if (!root.ok) return { ok: false, code: root.code, reason: '无法验证当前项目及工作区' };
      const scope = { projectId, checkoutId: root.checkoutId, artifactId, rev };
      let result;
      try {
        result = await ledger.deleteArtifactRecord({ ...scope, projectRoot: root.projectRoot, expectedSha256 });
      } catch (error) {
        const reasons = {
          [ERROR_CODES.HASH_MISMATCH]: '磁盘内容已更改，请刷新后重新确认',
          [ERROR_CODES.MISSING_FILE]: '找不到该版本文件，请刷新列表',
          [ERROR_CODES.PATH_DENIED]: '文件路径或身份校验失败，已阻止删除',
        };
        const code = Object.hasOwn(reasons, error?.code) ? error.code : ERROR_CODES.UNREADABLE;
        return { ok: false, code, reason: reasons[code] || '无法删除该版本，请检查存储和文件权限' };
      }
      if (!result.ok) return result;
      capabilityStore.revokeArtifact(scope);
      await liveSessions.closeArtifactSessions(scope);
      try {
        cn.emit?.(HOST_EVENTS.LEDGER_UPDATED, { ...scope, sha256: expectedSha256, source: 'delete', deleted: true });
      } catch {
        log('Unable to notify clients after artifact deletion');
      }
      return result;
    });
    deleteBarrier = op.then(() => {}, () => {});
    return op;
  });

  cn.handle(HOST_METHODS.GET_STATE, withArtifactAccess(async (params = {}) => {
    const settings = ledger.getSettings();
    const gate = ledger.getGateStatus();
    const projectId = typeof params?.projectId === 'string' && params.projectId ? params.projectId : null;
    const workspaceId = typeof params?.workspaceId === 'string' && params.workspaceId ? params.workspaceId : null;
    const [guidance, gateEvidence, projectDiag] = await Promise.all([
      memoryGuidance.getStatus({ settings, refreshRemote: false }),
      readSavedGateEvidence(dataDir, gate.evidencePath),
      projectId
        ? (async () => {
            const { rootRes, scanned } = await scanProjectArtifactsDir(projectId, workspaceId);
            const recs = rootRes.ok
              ? ledger.listArtifacts({ projectId, checkoutId: rootRes.checkoutId })
              : [];
            return {
              projectId,
              checkoutId: rootRes.ok ? rootRes.checkoutId : null,
              rootOk: rootRes.ok === true,
              rootCode: rootRes.ok ? 'OK' : (rootRes.code || 'UNKNOWN'),
              rootReason: rootRes.ok ? null : (rootRes.reason || null),
              nodeId: rootRes.nodeId ?? null,
              diskArtifactCount: scanned,
              ledgerCount: recs.length,
            };
          })().catch((err) => ({
            projectId,
            rootOk: false,
            rootCode: 'CHECK_ERROR',
            rootReason: err?.message || String(err),
            nodeId: null,
            diskArtifactCount: 0,
            ledgerCount: 0,
          }))
        : Promise.resolve(null),
    ]);
    return {
      pluginVersion: PLUGIN_VERSION,
      buildTag: PLUGIN_BUILD_TAG,
      runtimeFingerprint,
      settings,
      gate,
      gateEvidence,
      interactiveEffective: ledger.isInteractiveScriptAllowed(),
      liveIsolation: {
        available: liveSessions.isAvailable(),
        browserBrand: liveSessions.getBrowserInfo()?.brand || null,
        activeSessions: liveSessions.getActiveCount(),
      },
      liveBrowser: typeof liveSessions.getBrowserStatus === 'function' ? liveSessions.getBrowserStatus() : null,
      sandboxOrigin: sandboxServer?.getOrigin() ?? null,
      guidance,
      projectDiagnostic: projectDiag,
      turnFinishedStats: { ...turnFinishedStats },
    };
  }));

  cn.handle(HOST_METHODS.UPDATE_SETTINGS, withArtifactAccess(async (params = {}) => {
    const settings = await ledger.updateSettings(params);
    if (params.interactiveScriptsEnabled === false) {
      capabilityStore.revokeAll();
      await liveSessions.closeAllSessions('interactive_disabled').catch(() => {});
    }
    let guidanceSync = null;
    if (
      Object.prototype.hasOwnProperty.call(params || {}, 'artifactIntensity') ||
      Object.prototype.hasOwnProperty.call(params || {}, 'guidanceMode') ||
      Object.prototype.hasOwnProperty.call(params || {}, 'skillConflictPolicy')
    ) {
      guidanceSync = await memoryGuidance.syncForSettings(settings, { trigger: 'settings_update' });
    }
    const guidance = await memoryGuidance.getStatus({ settings, refreshRemote: false });
    cn.emit?.(HOST_EVENTS.SETTINGS_UPDATED, { settings });
    if (guidanceSync) {
      cn.emit?.(HOST_EVENTS.GUIDANCE_UPDATED, { guidance, sync: guidanceSync });
    }
    return {
      ok: true,
      settings,
      interactiveEffective: ledger.isInteractiveScriptAllowed(),
      guidance,
      guidanceSync,
    };
  }));

  cn.handle(HOST_METHODS.LIST_ARTIFACTS, withArtifactAccess(async (params = {}) => {
    const { projectId, conversationId = null, workspaceId = null } = params || {};
    if (!projectId) return { ok: true, artifacts: [] };
    const { rootRes, scanned, changedCount } = await scanProjectArtifactsDir(projectId, workspaceId);
    if (!rootRes.ok) {
      return {
        ok: true,
        rootOk: false,
        rootCode: rootRes.code || 'UNKNOWN',
        rootReason: rootRes.reason || null,
        nodeId: rootRes.nodeId ?? null,
        checkoutId: null,
        scanned: 0,
        artifacts: [],
      };
    }
    if (changedCount > 0) {
      cn.emit?.(HOST_EVENTS.LEDGER_UPDATED, {
        projectId,
        checkoutId: rootRes.checkoutId,
        source: 'list_scan',
      });
    }
    const rawArtifacts = ledger.listArtifacts({
      projectId,
      checkoutId: rootRes.checkoutId,
      conversationId,
    });
    const artifacts = await Promise.all(
      rawArtifacts.map((rec) => enrichRecordWithMetadata(rec, rootRes.projectRoot)),
    );
    return {
      ok: true,
      rootOk: true,
      rootCode: 'OK',
      rootReason: null,
      nodeId: rootRes.nodeId ?? null,
      checkoutId: rootRes.checkoutId,
      scanned,
      artifacts,
    };
  }));

  cn.handle(HOST_METHODS.RESOLVE_POINTER, withArtifactAccess(async (params = {}) => {
    const { projectId, workspaceId = null, conversationId = null, turnId = null, id, rev } = params || {};
    if (!projectId || !id || !Number.isSafeInteger(rev) || rev < 1) {
      return { ok: false, code: ERROR_CODES.MALFORMED_FENCE, reason: '缺少有效的项目或指针参数' };
    }

    const fenceCheck = await verifyTurnClosedPointer({
      projectId,
      workspaceId,
      conversationId,
      turnId,
      id,
      rev,
    });
    if (!fenceCheck.ok) {
      return {
        ok: false,
        code: fenceCheck.code,
        unclosed: Boolean(fenceCheck.unclosed),
        reason: fenceCheck.reason,
      };
    }

    const rootRes = await ledger.resolveProjectRoot(projectId, fenceCheck.trustedCheckoutId ?? workspaceId);
    if (!rootRes.ok) {
      return { ok: false, code: rootRes.code, reason: rootRes.reason };
    }

    let fileRes;
    try {
      fileRes = await resolveArtifactByIdRev({
        projectRoot: rootRes.projectRoot,
        id,
        rev,
      });
    } catch (err) {
      const code = err?.code || ERROR_CODES.MISSING_FILE;
      if (code === ERROR_CODES.MISSING_FILE) {
        if (ledger.wasDeleted({ projectId, checkoutId: rootRes.checkoutId, artifactId: id, rev })) {
          return { ok: false, code, deleted: true, reason: '该版本已删除' };
        }
        await ledger.markMissing({
          projectId,
          checkoutId: rootRes.checkoutId,
          artifactId: id,
          rev,
          reason: `未在 ${ARTIFACTS_REL_DIR}/ 找到对应文件`,
        });
      }
      const reasonMap = {
        [ERROR_CODES.MISSING_FILE]: `未找到 ${ARTIFACTS_REL_DIR}/${id}.r${rev}.<ext>（可能尚未写入、已被移动或删除）`,
        [ERROR_CODES.FILE_TOO_LARGE]: `文件超过上限（${Math.round(LIMITS.MAX_ARTIFACT_BYTES / 1024 / 1024)} MiB）`,
        [ERROR_CODES.PATH_DENIED]: '文件路径校验被安全拦截（禁止绝对路径/穿越/符号链接/设备名/ADS）',
      };
      return { ok: false, code, reason: reasonMap[code] || '产物读取被安全策略拒绝' };
    }

    const prevRecord = ledger.getArtifactRecord({
      projectId,
      checkoutId: rootRes.checkoutId,
      artifactId: id,
      rev,
    });
    const verifiedAuthor = await ledger.resolveVerifiedTurnProvider({ conversationId, turnId });
    const record = await ledger.upsertArtifactRecord({
      projectId,
      checkoutId: rootRes.checkoutId,
      conversationId,
      turnId,
      artifactId: id,
      rev,
      sha256: fileRes.sha256,
      type: fileRes.type,
      ext: fileRes.ext,
      relPath: fileRes.relPath,
      size: fileRes.size,
      publisherProvider: verifiedAuthor.provider,
      verifiedPublisher: verifiedAuthor.verified,
      publisherReason: verifiedAuthor.reason ?? null,
      discoveredByDiskScan: false,
    });

    const drifted = Boolean(record.hashDrift || record.typeDrift);
    const foldable = Boolean(fenceCheck.foldable && !drifted);
    const foldBlockReason = drifted
      ? (record.hashDrift ? 'hash_drift' : 'type_drift')
      : fenceCheck.foldBlockReason;

    const changed = !prevRecord || !ledger.isRecordSemanticallyEqual(prevRecord, record);
    if (changed) {
      cn.emit?.(HOST_EVENTS.LEDGER_UPDATED, {
        projectId,
        checkoutId: rootRes.checkoutId,
        artifactId: id,
        rev,
        sha256: record.sha256,
        creatorProvider: record.creatorProvider,
        attributionSource: record.attributionSource,
      });
    }
    const pointerText = fileRes.bytes.toString('utf8');
    const enrichedRecord = await enrichRecordWithMetadata(record, rootRes.projectRoot, {
      text: pointerText,
    });
    return {
      ok: true,
      record: enrichedRecord,
      changed,
      foldable,
      foldBlockReason,
      hashDrift: Boolean(record.hashDrift),
      typeDrift: Boolean(record.typeDrift),
    };
  }));

  cn.handle(HOST_METHODS.READ_SOURCE, withArtifactAccess(async (params = {}) => {
    const { projectId, workspaceId = null, artifactId, rev, expectedSha256 = null } = params || {};
    const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
    if (!rootRes.ok) return { ok: false, code: rootRes.code, reason: rootRes.reason };

    try {
      const fileRes = await resolveArtifactByIdRev({
        projectRoot: rootRes.projectRoot,
        id: artifactId,
        rev,
      });
      if (typeof expectedSha256 === 'string' && expectedSha256 && expectedSha256 !== fileRes.sha256) {
        return {
          ok: false,
          code: ERROR_CODES.HASH_MISMATCH,
          reason: '磁盘文件哈希与目标快照不一致，请刷新确认后再查看',
        };
      }
      const fullText = fileRes.bytes.toString('utf8');
      const truncated = fullText.length > LIMITS.MAX_INLINE_SOURCE_CHARS;
      return {
        ok: true,
        text: truncated ? fullText.slice(0, LIMITS.MAX_INLINE_SOURCE_CHARS) : fullText,
        truncated,
        size: fileRes.size,
        sha256: fileRes.sha256,
        type: fileRes.type,
        ext: fileRes.ext,
        relPath: fileRes.relPath,
        localPath: path.join(rootRes.projectRoot, fileRes.relPath),
        checkoutId: rootRes.checkoutId,
      };
    } catch (err) {
      const code = err?.code || ERROR_CODES.MISSING_FILE;
      if (code === ERROR_CODES.MISSING_FILE) {
        await ledger.markMissing({
          projectId,
          checkoutId: rootRes.checkoutId,
          artifactId,
          rev,
          reason: '产物文件已移动或删除',
        });
      }
      return { ok: false, code, reason: code === ERROR_CODES.MISSING_FILE ? '产物文件已移动或删除' : '文件安全校验未通过' };
    }
  }));

  cn.handle(HOST_METHODS.READ_DOWNLOAD_BYTES, withArtifactAccess(async (params = {}) => {
    const { projectId, workspaceId = null, artifactId, rev, expectedSha256 = null } = params || {};
    if (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
      return {
        ok: false,
        code: ERROR_CODES.HASH_MISMATCH,
        reason: '下载必须绑定已加载快照的 64 位 sha256，防止旧内容套新文件名',
      };
    }
    const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
    if (!rootRes.ok) return { ok: false, code: rootRes.code, reason: rootRes.reason };

    try {
      const fileRes = await resolveArtifactByIdRev({
        projectRoot: rootRes.projectRoot,
        id: artifactId,
        rev,
      });
      if (fileRes.sha256 !== expectedSha256) {
        return {
          ok: false,
          code: ERROR_CODES.HASH_MISMATCH,
          reason: '磁盘文件在加载后已变更，已阻止导出不一致版本，请刷新后重试',
        };
      }
      return {
        ok: true,
        base64: fileRes.bytes.toString('base64'),
        size: fileRes.size,
        sha256: fileRes.sha256,
        type: fileRes.type,
        ext: fileRes.ext,
        relPath: fileRes.relPath,
        checkoutId: rootRes.checkoutId,
      };
    } catch (err) {
      const code = err?.code || ERROR_CODES.MISSING_FILE;
      return { ok: false, code, reason: code === ERROR_CODES.MISSING_FILE ? '产物文件已移动或删除' : '文件安全校验未通过' };
    }
  }));

  cn.handle(HOST_METHODS.OPEN_PREVIEW, withArtifactAccess(async (params = {}) => {
    const {
      projectId,
      workspaceId = null,
      artifactId,
      rev,
      workbenchOrigin,
      expectedSha256 = null,
      requestOnline = false,
      userConfirmedOnline = false,
      approvedSha256 = null,
      theme = 'light',
      canvasMode = 'auto',
    } = params || {};

    const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
    if (!rootRes.ok) return { ok: false, code: rootRes.code, reason: rootRes.reason };

    let fileRes;
    try {
      fileRes = await resolveArtifactByIdRev({
        projectRoot: rootRes.projectRoot,
        id: artifactId,
        rev,
      });
    } catch (err) {
      return { ok: false, code: err?.code || ERROR_CODES.MISSING_FILE, reason: '无法读取产物文件' };
    }

    if (typeof expectedSha256 === 'string' && expectedSha256 && expectedSha256 !== fileRes.sha256) {
      return {
        ok: false,
        code: ERROR_CODES.HASH_MISMATCH,
        reason: '磁盘快照已与刚读取的源码不一致，已阻止打开错版预览，请刷新重试',
      };
    }

    // TOCTOU protection: if user requested single-use online permission, MUST verify the exact
    // sha256 shown in the confirmation prompt matches the freshly re-read disk bytes!
    if (requestOnline === true || userConfirmedOnline === true) {
      if (
        typeof approvedSha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(approvedSha256) ||
        approvedSha256 !== fileRes.sha256
      ) {
        return {
          ok: false,
          code: ERROR_CODES.HASH_MISMATCH,
          reason: '文件在确认后已变更或缺少确认哈希，已拒绝单次联网授权',
        };
      }
    }

    if (!RENDERABLE_TYPES.has(fileRes.type)) {
      return { ok: false, code: 'UNRENDERABLE_TYPE', reason: `类型 ${fileRes.type} 不支持沙箱渲染，请查看源码` };
    }

    if (fileRes.type === 'declarative') {
      const normalizedTheme = normalizeThemeParam(theme);
      const normalizedCanvasMode = normalizeCanvasModeParam(canvasMode);
      const text = fileRes.bytes.toString('utf8');
      const validated = validateDeclarativeSpec(text);
      const meta = deriveArtifactMetadata({
        type: 'declarative',
        text,
        artifactId,
        rev,
      });
      return {
        ok: true,
        renderMode: validated.ok ? 'declarative' : 'declarative_invalid',
        declarativeSpec: validated.ok ? validated.spec : null,
        declarativeErrors: validated.ok ? [] : validated.errors,
        previewInstanceId: `${validated.ok ? 'decl' : 'decl-err'}-${randomUUID().slice(0, 12)}`,
        shellUrl: null,
        sandboxOrigin: null,
        handshakeNonce: null,
        expiresAt: null,
        interactiveActive: false,
        onlineApproved: false,
        onlineGrantId: null,
        sha256: fileRes.sha256,
        checkoutId: rootRes.checkoutId,
        localPath: path.join(rootRes.projectRoot, fileRes.relPath),
        title: validated.ok ? validated.spec.title : meta.title,
        summary: validated.ok ? (validated.spec.summary || meta.summary) : meta.summary,
        metrics: meta.metrics,
        hasSelfDesign: false,
        theme: normalizedTheme,
        canvasMode: normalizedCanvasMode,
        jsDependent: false,
        jsFeatureHints: [],
        downgraded: !validated.ok,
        downgradedReason: validated.ok ? null : validated.reason,
        warnings: validated.ok ? (validated.warnings || []) : (validated.errors || []),
      };
    }

    let server;
    try {
      server = await ensureSandboxForOrigin(workbenchOrigin);
    } catch (err) {
      return { ok: false, code: 'SANDBOX_ERROR', reason: err?.message || '沙箱回环服务初始化失败' };
    }

    const interactiveAllowed = fileRes.type === 'html' && ledger.isInteractiveScriptAllowed();
    // Keep fallbackReason null (matching OPEN_INLINE_PREVIEW) so pure static HTML stays
    // cleanly non-downgraded with zero engineering-jargon banner, while JS/interactive HTML
    // still triggers sanitizeHtmlStatic's explicit downgrade notice (security lock unchanged).
    const fallbackReason = null;

    const normalizedTheme = normalizeThemeParam(theme);
    const normalizedCanvasMode = normalizeCanvasModeParam(canvasMode);
    const text = fileRes.bytes.toString('utf8');
    const staticBuilt = await buildHostPreview({
      type: fileRes.type,
      text,
      fallbackReason,
      theme: normalizedTheme,
      canvasMode: normalizedCanvasMode,
      preserveSafeDesignCss: fileRes.type === 'html',
    }, () => imageServiceFor(rootRes.projectRoot), true);

    if (staticBuilt.budgetExceeded === true) {
      return {
        ok: false,
        code: staticBuilt.code || ERROR_CODES.RENDER_BUDGET_EXCEEDED,
        reason: staticBuilt.downgradedReason || '产物静态渲染超过安全资源预算，已降级请查看源码',
        warnings: staticBuilt.warnings || [],
      };
    }

    const bodyCheck = validateStaticBody(staticBuilt.html, fileRes.type, staticBuilt.imageManifest);
    const downgraded = Boolean(staticBuilt.downgraded || bodyCheck.downgraded);
    const downgradedReason = staticBuilt.downgradedReason || bodyCheck.downgradedReason || null;
    const meta = deriveArtifactMetadata({
      type: fileRes.type,
      text,
      artifactId,
      rev,
      renderedSvg: staticBuilt.renderedSvg || null,
    });

    const creds = capabilityStore.issuePreviewSession({
      projectId,
      checkoutId: rootRes.checkoutId,
      artifactId,
      rev,
      sha256: fileRes.sha256,
      type: fileRes.type,
      contentBytes: fileRes.bytes,
      contentType: 'text/html; charset=utf-8',
      staticHtml: staticBuilt.html,
      imageManifest: staticBuilt.imageManifest,
      interactiveAllowed,
      workbenchOrigin: sandboxWorkbenchOrigin,
    });

    let onlineGrant = null;
    if (
      requestOnline === true &&
      userConfirmedOnline === true &&
      approvedSha256 === fileRes.sha256 &&
      interactiveAllowed
    ) {
      onlineGrant = capabilityStore.grantOnline({
        sha256: fileRes.sha256,
        previewInstanceId: creds.previewInstanceId,
      });
    }

    const liveIsolatedAvailable = Boolean(
      fileRes.type === 'html' &&
      staticBuilt.jsDependent &&
      ledger.getSettings().interactiveScriptsEnabled !== false &&
      liveSessions.isAvailable(),
    );

    return {
      ok: true,
      renderMode: liveIsolatedAvailable ? 'live_isolated' : 'iframe',
      liveIsolatedAvailable,
      previewInstanceId: creds.previewInstanceId,
      shellUrl: server.buildShellUrl(creds.shellToken),
      sandboxOrigin: server.getOrigin(),
      handshakeNonce: creds.handshakeNonce,
      expiresAt: creds.expiresAt,
      interactiveActive: interactiveAllowed,
      onlineApproved: Boolean(onlineGrant),
      onlineGrantId: onlineGrant?.onlineGrantId ?? null,
      sha256: fileRes.sha256,
      checkoutId: rootRes.checkoutId,
      localPath: path.join(rootRes.projectRoot, fileRes.relPath),
      title: meta.title,
      summary: meta.summary,
      metrics: meta.metrics,
      attachments: staticBuilt.attachments,
      deferredImages: bodyCheck.ok ? staticBuilt.deferred : undefined,
      hasSelfDesign: Boolean(staticBuilt.hasSafeDesignCss || meta.hasSelfDesign),
      theme: normalizedTheme,
      canvasMode: normalizedCanvasMode,
      jsDependent: Boolean(staticBuilt.jsDependent),
      jsFeatureHints: Array.isArray(staticBuilt.jsFeatureHints) ? staticBuilt.jsFeatureHints : [],
      downgraded,
      downgradedReason,
      warnings: staticBuilt.warnings,
    };
  }));

  cn.handle(HOST_METHODS.OPEN_INLINE_PREVIEW, withArtifactAccess(async (params = {}) => {
    const {
      projectId,
      workspaceId = null,
      artifactId,
      rev,
      workbenchOrigin,
      expectedSha256 = null,
      theme = 'light',
      canvasMode = 'auto',
    } = params || {};

    if (!projectId || !artifactId || !Number.isSafeInteger(rev) || rev < 1) {
      return { ok: false, code: ERROR_CODES.MALFORMED_FENCE, reason: '缺少有效的内嵌预览参数' };
    }

    const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
    if (!rootRes.ok) return { ok: false, code: rootRes.code, reason: rootRes.reason };

    let fileRes;
    try {
      fileRes = await resolveArtifactByIdRev({
        projectRoot: rootRes.projectRoot,
        id: artifactId,
        rev,
      });
    } catch (err) {
      return { ok: false, code: err?.code || ERROR_CODES.MISSING_FILE, reason: '无法读取产物文件' };
    }

    if (typeof expectedSha256 === 'string' && expectedSha256 && expectedSha256 !== fileRes.sha256) {
      return {
        ok: false,
        code: ERROR_CODES.HASH_MISMATCH,
        reason: '磁盘快照已变更，已阻止加载过期内嵌预览，请刷新重试',
      };
    }

    if (!RENDERABLE_TYPES.has(fileRes.type)) {
      return { ok: false, code: 'UNRENDERABLE_TYPE', reason: `类型 ${fileRes.type} 不支持气泡内嵌渲染，请查看源码` };
    }

    if (fileRes.type === 'declarative') {
      const normalizedTheme = normalizeThemeParam(theme);
      const normalizedCanvasMode = normalizeCanvasModeParam(canvasMode);
      const text = fileRes.bytes.toString('utf8');
      const validated = validateDeclarativeSpec(text);
      const meta = deriveArtifactMetadata({
        type: 'declarative',
        text,
        artifactId,
        rev,
      });
      return {
        ok: true,
        renderMode: validated.ok ? 'declarative' : 'declarative_invalid',
        declarativeSpec: validated.ok ? validated.spec : null,
        declarativeErrors: validated.ok ? [] : validated.errors,
        inlineUrl: null,
        sandboxOrigin: null,
        expiresAt: null,
        sha256: fileRes.sha256,
        type: fileRes.type,
        ext: fileRes.ext,
        relPath: fileRes.relPath,
        localPath: path.join(rootRes.projectRoot, fileRes.relPath),
        checkoutId: rootRes.checkoutId,
        title: validated.ok ? validated.spec.title : meta.title,
        summary: validated.ok ? (validated.spec.summary || meta.summary) : meta.summary,
        metrics: meta.metrics,
        hasSelfDesign: false,
        theme: normalizedTheme,
        canvasMode: normalizedCanvasMode,
        jsDependent: false,
        jsFeatureHints: [],
        downgraded: !validated.ok,
        downgradedReason: validated.ok ? null : validated.reason,
        warnings: validated.ok ? (validated.warnings || []) : (validated.errors || []),
      };
    }

    let server;
    try {
      server = await ensureSandboxForOrigin(workbenchOrigin);
    } catch (err) {
      return { ok: false, code: 'SANDBOX_ERROR', reason: err?.message || '沙箱回环服务初始化失败' };
    }

    // Inline preview is ALWAYS strictly no-script, offline, static-only (never interactive, never online).
    // Leave fallbackReason null so pure static HTML stays cleanly non-downgraded, while JS/interactive HTML
    // automatically triggers sanitizeHtmlStatic's explicit single downgrade notice without duplication.
    const normalizedTheme = normalizeThemeParam(theme);
    const normalizedCanvasMode = normalizeCanvasModeParam(canvasMode);
    const text = fileRes.bytes.toString('utf8');
    const staticBuilt = await buildHostPreview({
      type: fileRes.type,
      text,
      fallbackReason: null,
      theme: normalizedTheme,
      canvasMode: normalizedCanvasMode,
      preserveSafeDesignCss: fileRes.type === 'html',
    }, () => imageServiceFor(rootRes.projectRoot), false);

    if (staticBuilt.budgetExceeded === true) {
      return {
        ok: false,
        code: staticBuilt.code || ERROR_CODES.RENDER_BUDGET_EXCEEDED,
        reason: staticBuilt.downgradedReason || '产物静态渲染超过安全资源预算，已降级请查看源码',
        warnings: staticBuilt.warnings || [],
      };
    }

    const bodyCheck = validateStaticBody(staticBuilt.html, fileRes.type, staticBuilt.imageManifest);
    const downgraded = Boolean(staticBuilt.downgraded || bodyCheck.downgraded);
    const downgradedReason = staticBuilt.downgradedReason || bodyCheck.downgradedReason || null;
    const meta = deriveArtifactMetadata({
      type: fileRes.type,
      text,
      artifactId,
      rev,
      renderedSvg: staticBuilt.renderedSvg || null,
    });

    const inlineCreds = capabilityStore.issueInlinePreview({
      projectId,
      checkoutId: rootRes.checkoutId,
      artifactId,
      rev,
      sha256: fileRes.sha256,
      type: fileRes.type,
      contentBytes: fileRes.bytes,
      staticHtml: staticBuilt.html,
      imageManifest: staticBuilt.imageManifest,
      workbenchOrigin: sandboxWorkbenchOrigin,
    });

    const liveIsolatedAvailable = Boolean(
      fileRes.type === 'html' &&
      staticBuilt.jsDependent &&
      ledger.getSettings().interactiveScriptsEnabled !== false &&
      liveSessions.isAvailable(),
    );

    return {
      ok: true,
      renderMode: liveIsolatedAvailable ? 'live_isolated' : 'iframe',
      liveIsolatedAvailable,
      inlineUrl: server.buildInlineUrl(inlineCreds.inlineToken),
      sandboxOrigin: server.getOrigin(),
      expiresAt: inlineCreds.expiresAt,
      sha256: fileRes.sha256,
      type: fileRes.type,
      ext: fileRes.ext,
      relPath: fileRes.relPath,
      localPath: path.join(rootRes.projectRoot, fileRes.relPath),
      checkoutId: rootRes.checkoutId,
      title: meta.title,
      summary: meta.summary,
      metrics: meta.metrics,
      attachments: staticBuilt.attachments,
      deferredImages: bodyCheck.ok ? staticBuilt.deferred : undefined,
      hasSelfDesign: Boolean(staticBuilt.hasSafeDesignCss || meta.hasSelfDesign),
      theme: normalizedTheme,
      canvasMode: normalizedCanvasMode,
      jsDependent: Boolean(staticBuilt.jsDependent),
      jsFeatureHints: Array.isArray(staticBuilt.jsFeatureHints) ? staticBuilt.jsFeatureHints : [],
      downgraded,
      downgradedReason,
      warnings: Array.isArray(staticBuilt.warnings) ? staticBuilt.warnings : [],
    };
  }));

  cn.handle(HOST_METHODS.OPEN_LIVE_PREVIEW, withArtifactAccess(async (params = {}) => {
    const {
      projectId,
      workspaceId = null,
      artifactId,
      rev,
      expectedSha256 = null,
      width = 860,
      height = 540,
      dpr = 1,
    } = params || {};

    if (ledger.getSettings().interactiveScriptsEnabled === false) {
      return {
        ok: false,
        code: 'INTERACTIVE_DISABLED',
        reason: '已在设置中关闭交互脚本运行，当前回退为静态预览',
      };
    }
    if (!projectId || !artifactId || !Number.isSafeInteger(rev) || rev < 1) {
      return { ok: false, code: ERROR_CODES.MALFORMED_FENCE, reason: '缺少有效的隔离交互预览参数' };
    }
    const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
    if (!rootRes.ok) return { ok: false, code: rootRes.code, reason: rootRes.reason };

    let fileRes;
    try {
      fileRes = await resolveArtifactByIdRev({
        projectRoot: rootRes.projectRoot,
        id: artifactId,
        rev,
      });
    } catch (err) {
      return { ok: false, code: err?.code || ERROR_CODES.MISSING_FILE, reason: '无法读取产物文件' };
    }
    if (typeof expectedSha256 === 'string' && expectedSha256 && expectedSha256 !== fileRes.sha256) {
      return {
        ok: false,
        code: ERROR_CODES.HASH_MISMATCH,
        reason: '磁盘快照已变更，已阻止启动过期隔离交互预览，请刷新重试',
      };
    }
    if (fileRes.type !== 'html') {
      return { ok: false, code: 'UNSUPPORTED_LIVE_TYPE', reason: '仅 HTML 产物支持独立浏览器隔离交互模式' };
    }
    const opened = await liveSessions.openSession({
      projectId,
      checkoutId: rootRes.checkoutId,
      artifactId,
      rev,
      sha256: fileRes.sha256,
      watchFilePath: path.join(rootRes.projectRoot, ...fileRes.relPath.split('/')),
      htmlBytes: fileRes.bytes,
      verifyFileSha256: async () => {
        try {
          const fresh = await resolveArtifactByIdRev({
            projectRoot: rootRes.projectRoot,
            id: artifactId,
            rev,
          });
          return fresh.sha256;
        } catch {
          return null;
        }
      },
      reloadArtifact: async () => {
        if (ledger.getSettings().interactiveScriptsEnabled === false) {
          throw Object.assign(new Error('已在设置中关闭交互脚本运行'), { code: 'INTERACTIVE_DISABLED' });
        }
        return resolveArtifactByIdRev({
          projectRoot: rootRes.projectRoot,
          id: artifactId,
          rev,
        });
      },
      width,
      height,
      dpr,
    });
    if (opened.ok && ledger.getSettings().interactiveScriptsEnabled === false) {
      await liveSessions.closeSession({
        instanceId: opened.instanceId,
        projectId,
        checkoutId: rootRes.checkoutId,
        reason: 'interactive_disabled',
      }).catch(() => {});
      return { ok: false, code: 'INTERACTIVE_DISABLED', reason: '已在设置中关闭交互脚本运行，当前回退为静态预览' };
    }
    return opened;
  }));

  async function resolveLiveScopeParams(params = {}) {
    const projectId = typeof params?.projectId === 'string' && params.projectId ? params.projectId : null;
    const workspaceId = typeof params?.workspaceId === 'string' && params.workspaceId ? params.workspaceId : null;
    let checkoutId = typeof params?.checkoutId === 'string' && params.checkoutId ? params.checkoutId : null;
    if (!checkoutId && projectId && workspaceId) {
      const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
      if (rootRes.ok) checkoutId = rootRes.checkoutId;
    }
    return { projectId, checkoutId };
  }

  cn.handle(HOST_METHODS.LIVE_INPUT, async (params = {}) => {
    if (ledger.getSettings().interactiveScriptsEnabled === false) {
      return { ok: false, code: 'INTERACTIVE_DISABLED', reason: '交互脚本开关已关闭' };
    }
    const scope = await resolveLiveScopeParams(params);
    return liveSessions.dispatchInput({ ...params, ...scope });
  });
  cn.handle(HOST_METHODS.LIVE_RESIZE, async (params = {}) => {
    if (ledger.getSettings().interactiveScriptsEnabled === false) {
      return { ok: false, code: 'INTERACTIVE_DISABLED' };
    }
    const scope = await resolveLiveScopeParams(params);
    return liveSessions.resizeSession({ ...params, ...scope });
  });
  cn.handle(HOST_METHODS.LIVE_POLL, async (params = {}) => {
    const scope = await resolveLiveScopeParams(params);
    return liveSessions.pollSession({ ...params, ...scope });
  });
  cn.handle(HOST_METHODS.LIVE_SET_PAUSED, async (params = {}) => {
    const scope = await resolveLiveScopeParams(params);
    if (typeof liveSessions.setPaused !== 'function') {
      return { ok: false, code: 'UNSUPPORTED', reason: '当前隔离管理器不支持暂停' };
    }
    return liveSessions.setPaused({ ...params, ...scope });
  });
  cn.handle(HOST_METHODS.CREATE_MANUAL_ARTIFACT, withArtifactAccess(async (params = {}) => {
    const {
      projectId,
      workspaceId = null,
      conversationId = null,
      turnId = null,
      lang = 'markdown',
      content,
      title = null,
      artifactId = null,
      dedupByHash = true,
      maxSnapshotsPerArtifact = LIMITS.MAX_SNAPSHOTS_PER_ARTIFACT,
      pruneOld = false,
    } = params || {};
    if (!projectId || typeof projectId !== 'string') {
      return { ok: false, code: ERROR_CODES.SCOPE_DENIED, reason: '缺少有效的项目标识' };
    }
    if (typeof content !== 'string' || !content.trim()) {
      return { ok: false, code: ERROR_CODES.UNREADABLE, reason: '待转换内容为空' };
    }
    const bytes = Buffer.from(content, 'utf8');
    if (bytes.byteLength > LIMITS.MAX_ARTIFACT_BYTES) {
      return { ok: false, code: ERROR_CODES.FILE_TOO_LARGE, reason: '内容超过 2 MiB 上限' };
    }
    const normLang = String(lang || 'markdown').trim().toLowerCase();
    const extMap = {
      html: 'html',
      htm: 'html',
      svg: 'svg',
      mermaid: 'mmd',
      mmd: 'mmd',
      json: 'json',
      markdown: 'md',
      md: 'md',
    };
    const ext = extMap[normLang] || 'md';

    const rootRes = await ledger.resolveProjectRoot(projectId, workspaceId);
    if (!rootRes.ok) {
      return { ok: false, code: rootRes.code, reason: rootRes.reason };
    }

    const digest8 = createHash('sha256').update(bytes).digest('hex').slice(0, 8);
    const rawSlug = typeof artifactId === 'string' && artifactId.trim()
      ? artifactId.trim().toLowerCase()
      : `manual-${normLang.replace(/[^a-z0-9]+/g, '-')}-${digest8}`;
    let safeId = rawSlug.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(safeId)) {
      safeId = `manual-${digest8}`;
    }

    let written;
    try {
      written = await safeWriteArtifactWithPolicy({
        projectRoot: rootRes.projectRoot,
        id: safeId,
        rev: null,
        ext,
        bytes,
        dedupByHash: dedupByHash !== false,
        maxSnapshotsPerArtifact,
        pruneOld: pruneOld === true,
      });
    } catch (err) {
      return {
        ok: false,
        code: err?.code || ERROR_CODES.UNREADABLE,
        reason: err?.message || '写入快照失败',
      };
    }

    if (typeof ledger.ensureGitInfoExclude === 'function') {
      await ledger.ensureGitInfoExclude(rootRes.projectRoot).catch(() => {});
    }

    const verifiedAuthor = await ledger.resolveVerifiedTurnProvider({ conversationId, turnId });
    const record = await ledger.upsertArtifactRecord({
      projectId,
      checkoutId: rootRes.checkoutId,
      conversationId,
      turnId,
      artifactId: written.id,
      rev: written.rev,
      sha256: written.sha256,
      type: written.type,
      ext: written.ext,
      relPath: written.relPath,
      size: written.size,
      publisherProvider: verifiedAuthor.provider,
      verifiedPublisher: verifiedAuthor.verified,
      publisherReason: verifiedAuthor.reason ?? 'manual_convert',
      discoveredByDiskScan: false,
    });
    const enrichedRecord = await enrichRecordWithMetadata(record, rootRes.projectRoot, {
      text: content,
    });
    if (typeof title === 'string' && title.trim() && (!enrichedRecord.title || enrichedRecord.title === humanizeArtifactId(written.id))) {
      enrichedRecord.title = title.trim().slice(0, 72);
    }
    cn.emit?.(HOST_EVENTS.LEDGER_UPDATED, {
      projectId,
      checkoutId: rootRes.checkoutId,
      artifactId: written.id,
      rev: written.rev,
      sha256: written.sha256,
      creatorProvider: record.creatorProvider,
      attributionSource: record.attributionSource,
      source: 'manual_convert',
    });
    return {
      ok: true,
      record: enrichedRecord,
      reused: Boolean(written.reused),
      deduped: Boolean(written.deduped),
      pruned: Array.isArray(written.pruned) ? written.pruned : [],
    };
  }));
  cn.handle(HOST_METHODS.LIVE_RESTART, withArtifactAccess(async (params = {}) => {
    if (ledger.getSettings().interactiveScriptsEnabled === false) {
      return { ok: false, code: 'INTERACTIVE_DISABLED', reason: '交互脚本开关已关闭，禁止重启隔离交互实例' };
    }
    const scope = await resolveLiveScopeParams(params);
    return liveSessions.restartSession({ ...params, ...scope });
  }));
  cn.handle(HOST_METHODS.CLOSE_LIVE_PREVIEW, async (params = {}) => {
    const scope = await resolveLiveScopeParams(params);
    return liveSessions.closeSession({ ...params, ...scope });
  });
  cn.handle(HOST_METHODS.GRANT_NETWORK_DOMAINS, async (params = {}) => {
    if (ledger.getSettings().interactiveScriptsEnabled === false) {
      return { ok: false, code: 'INTERACTIVE_DISABLED', reason: '交互脚本开关已关闭，拒绝联网授权' };
    }
    const scope = await resolveLiveScopeParams(params);
    return liveSessions.grantDomains({ ...params, ...scope });
  });
  cn.handle(HOST_METHODS.REVOKE_NETWORK_GRANT, async (params = {}) => {
    const scope = await resolveLiveScopeParams(params);
    return liveSessions.revokeGrant({ ...params, ...scope });
  });

  cn.handle(HOST_METHODS.STOP_PREVIEW, (params = {}) => {
    const { previewInstanceId } = params || {};
    if (previewInstanceId) {
      capabilityStore.revokePreview(previewInstanceId);
    }
    return { ok: true };
  });

  cn.handle(HOST_METHODS.GET_GATE_STATUS, async () => {
    const gate = ledger.getGateStatus();
    const evidence = await readSavedGateEvidence(dataDir, gate.evidencePath);
    return {
      ok: true,
      gate,
      evidence,
    };
  });

  cn.handle(HOST_METHODS.START_GATE_PROBE, async (params = {}) => {
    const { workbenchOrigin } = params || {};
    try {
      const server = await ensureSandboxForOrigin(workbenchOrigin);
      if (activeProbe?.probes) {
        await activeProbe.probes.stop().catch(() => {});
        activeProbe = null;
      }
      // Security invariant: never pass standalone: true from desktop host.
      const probes = registerGateProbeRoutes({ workbenchOrigin: sandboxWorkbenchOrigin });
      const started = await probes.start({ server });
      const probeId = randomUUID();
      activeProbe = { probeId, nonce: started.nonce, probes, workbenchOrigin: sandboxWorkbenchOrigin };
      return {
        ok: true,
        probeId,
        url: started.url,
        origin: started.origin,
        nonce: started.nonce,
      };
    } catch (err) {
      return { ok: false, reason: err?.message || '启动实壳硬门禁探针失败' };
    }
  });

  cn.handle(HOST_METHODS.REPORT_GATE_RESULT, withArtifactAccess(async (params = {}) => {
    const { probeId, nonce, report, userAgent = '' } = params || {};
    if (!activeProbe || activeProbe.probeId !== probeId || activeProbe.nonce !== nonce) {
      return { ok: false, reason: '探针凭据无效或已过期，拒绝更新门禁状态' };
    }
    const probe = activeProbe;
    activeProbe = null;

    // Security invariant: synchronously cross-verify against live host counters BEFORE stop().
    // Never trust or persist raw client-submitted report payloads.
    const verified = probe.probes.verifyClientReport(report);
    await probe.probes.stop().catch(() => {});

    const rows = Array.isArray(verified?.rows) ? verified.rows : [];
    const rowsValid =
      rows.length === GATE_CASES.length &&
      rows.every(
        (r, i) =>
          r &&
          typeof r === 'object' &&
          r.id === i + 1 &&
          r.name === GATE_CASES[i] &&
          Object.prototype.hasOwnProperty.call(r, 'positive') &&
          Object.prototype.hasOwnProperty.call(r, 'negative') &&
          VALID_GATE_VERDICTS.has(r.result),
      );
    if (!rowsValid) {
      return { ok: false, reason: `主机核验结果不完整（期望 ${GATE_CASES.length} 项），已拒绝落盘` };
    }

    const observedCount = rows.filter((r) => r.result === 'observed').length;
    const failedCount = rows.filter((r) => r.result === 'failed').length;
    const inconclusiveCount = rows.filter((r) => r.result === 'inconclusive').length;
    const hostAttestedCount = rows.filter((r) => r.hostAttested === true).length;

    const [shellMeta, webviewMeta] = await Promise.all([
      readCrossNodeShellVersion(),
      detectWebView2RuntimeVersion(userAgent),
    ]);
    const pluginVersion =
      (typeof cn.manifest?.version === 'string' && cn.manifest.version.trim()) || PLUGIN_VERSION;
    const recordedAt = new Date().toISOString();
    const integrityMatched = verified.integrity === 'matched';

    const auditRecord = {
      mode: 'crossnode-desktop-realshell',
      timestamp: verified.timestamp || recordedAt,
      recordedAt,
      probeId,
      shellVersion: shellMeta.version,
      nodeVersion: shellMeta.nodeVersion,
      pluginVersion,
      webview2Version: webviewMeta.webview2Version,
      runtime: webviewMeta.runtime,
      workbenchOrigin: probe.workbenchOrigin,
      gateState: GATE_STATES.FAILED_STATIC_ONLY,
      crossnodeHostVerified: false,
      integrity: verified.integrity,
      hostEvidence: verified.hostEvidence,
      maxWorkbenchTickMs: verified.maxWorkbenchTickMs ?? null,
      workbenchFullscreen: verified.workbenchFullscreen ?? null,
      dnsAttempts: verified.dnsAttempts ?? null,
      scope: integrityMatched
        ? '已提交桌面壳内探针（主机侧计数器防伪复算；WebView2 版本为已安装候选/UA自报且未做进程认证；未接入宿主 NetLog 与 NewWindowRequested 钩子前，#3 DNS 与 #10 弹窗/顶层导航保持 inconclusive）'
        : `主机回执完整性校验未匹配（integrity=${verified.integrity}），不构成有效桌面壳实测证据；生产预览保持静态锁定`,
      cpuScope: '2350 ms bounded stall, not a permanent loop',
      counts: {
        total: rows.length,
        observed: observedCount,
        failed: failedCount,
        inconclusive: inconclusiveCount,
        hostAttested: hostAttestedCount,
      },
      rows,
    };
    const evidencePath = await writeGateEvidenceAtomic(dataDir, auditRecord);

    // Security invariant (blocking audit rule):
    // Client-submitted probe reports are ONLY recorded for human/host audit and MUST NEVER
    // auto-promote gate.state to PASSED_REAL_SHELL (headless Edge UA also contains `Edg/` and
    // client payloads are untrusted). Production stays locked at FAILED_STATIC_ONLY until approved.
    const nextState = GATE_STATES.FAILED_STATIC_ONLY;

    const gate = await ledger.setGateStatus({
      state: nextState,
      shellInfo: {
        shellVersion: shellMeta.version,
        webview2Version: webviewMeta.webview2Version,
        webview2VersionSource: webviewMeta.runtime.versionSource,
        uaEdgeVersion: webviewMeta.runtime.uaEdgeVersion,
        pluginVersion,
        workbenchOrigin: probe.workbenchOrigin,
      },
      evidencePath,
      summary: `已落盘主机核验审计报告（observed=${observedCount}/${rows.length}, failed=${failedCount}, inconclusive=${inconclusiveCount}, hostAttested=${hostAttestedCount}/${rows.length}, integrity=${verified.integrity}）；门禁保持 ${GATE_STATES.FAILED_STATIC_ONLY} 无脚本静态锁定`,
    });
    const publicEvidence = sanitizeValidatedEvidenceRecord(auditRecord);
    cn.emit?.(HOST_EVENTS.GATE_UPDATED, { gate, evidence: publicEvidence });
    return { ok: true, passed: false, gate, evidence: publicEvidence, evidencePath };
  }));

  cn.handle(HOST_METHODS.GET_INTEGRATION_STATUS, async () => {
    return integration.getProviderIntegrationStatus();
  });

  cn.handle(HOST_METHODS.RECONCILE_INTEGRATIONS, async () => {
    const res = await integration.startupReconcile();
    const guidanceSync = await memoryGuidance.syncForSettings(ledger.getSettings(), { trigger: 'reconcile' });
    const [status, guidance] = await Promise.all([
      integration.getProviderIntegrationStatus(),
      memoryGuidance.getStatus({ settings: ledger.getSettings(), refreshRemote: false }),
    ]);
    cn.emit?.(HOST_EVENTS.GUIDANCE_UPDATED, { guidance, sync: guidanceSync });
    return { ok: true, reconcile: res, status, guidance, guidanceSync };
  });

  cn.handle(HOST_METHODS.GET_GUIDANCE_STATUS, async (params = {}) => {
    const status = await memoryGuidance.getStatus({
      settings: ledger.getSettings(),
      refreshRemote: Boolean(params?.refreshRemote),
    });
    return { ok: true, status };
  });

  cn.handle(HOST_METHODS.SYNC_GUIDANCE, async () => {
    const settings = ledger.getSettings();
    const sync = await memoryGuidance.syncForSettings(settings, { trigger: 'manual_sync' });
    const status = await memoryGuidance.getStatus({ settings, refreshRemote: false });
    cn.emit?.(HOST_EVENTS.GUIDANCE_UPDATED, { guidance: status, sync });
    return { ok: sync.ok !== false, sync, status, error: sync.error ?? null };
  });

  cn.handle(HOST_METHODS.WITHDRAW_GUIDANCE, async () => {
    const settings = ledger.getSettings();
    const withdraw = await memoryGuidance.withdraw({
      reason: '用户在 Artifact 诊断页手动撤回全局记忆轻引导',
      trigger: 'manual_withdraw',
    });
    const status = await memoryGuidance.getStatus({ settings, refreshRemote: false });
    cn.emit?.(HOST_EVENTS.GUIDANCE_UPDATED, { guidance: status, sync: withdraw });
    return { ok: withdraw.ok !== false, withdraw, status, error: withdraw.error ?? null };
  });

  // Listen for turn completions to refresh project artifact index
  if (typeof cn.on === 'function') {
    cn.on('conversation.turn_finished', (event) => {
      turnFinishedStats.received++;
      turnFinishedStats.lastAt = new Date().toISOString();
      turnFinishedStats.lastSignals = event?.payload?.status === 'succeeded'
        ? completionSignals(cn.backend?.db, event.payload.session_id, ledger.getSettings().artifactIntensity)
        : null;
      const projectId =
        event?.payload?.project_id ||
        event?.payload?.projectId ||
        event?.project_id ||
        event?.projectId;
      if (!projectId) {
        turnFinishedStats.lastCode = 'MISSING_PROJECT_ID';
        return;
      }
      const workspaceId =
        event?.payload?.checkout_id ||
        event?.payload?.checkoutId ||
        event?.payload?.workspace_id ||
        event?.payload?.workspaceId ||
        event?.checkout_id ||
        event?.checkoutId ||
        event?.workspace_id ||
        event?.workspaceId ||
        null;
      void withArtifactAccess(scanProjectArtifactsDir)(projectId, workspaceId).then(({ rootRes, scanned, changedCount }) => {
        turnFinishedStats.lastCode = rootRes?.ok ? 'OK' : (rootRes?.code || 'SCAN_FAILED');
        turnFinishedStats.scanned += scanned || 0;
        if (changedCount > 0) {
          cn.emit?.(HOST_EVENTS.LEDGER_UPDATED, {
            projectId,
            checkoutId: rootRes?.checkoutId ?? null,
            source: 'turn_finished',
          });
        }
      }).catch(() => {
        turnFinishedStats.lastCode = 'SCAN_ERROR';
      });
    });
  } else {
    log('cn.on unavailable; turn_finished auto-scan disabled (bubble RESOLVE_POINTER and panel LIST_ARTIFACTS remain active)');
  }

  cn.onDispose?.(async () => {
    await Promise.allSettled([...imageServices.values()].map(async service => service.dispose()));
    imageServices.clear();
    await liveSessions.disposeAll().catch(() => {});
    if (activeProbe?.probes) {
      await activeProbe.probes.stop().catch(() => {});
      activeProbe = null;
    }
    if (sandboxServer) {
      await sandboxServer.stop().catch(() => {});
      sandboxServer = null;
    }
    capabilityStore.revokeAll();
    await memoryGuidance.withdraw({
      reason: '插件停用或重载，按生命周期覆写无害占位并归档撤回全局记忆',
      trigger: 'plugin_dispose',
    }).catch(() => {});
    await integration.deactivateCleanup().catch(() => {});
    await ledger.closeLease().catch(() => {});
  });

  log('CrossNode Artifact M1a host initialized', {
    gate: ledger.getGateStatus().state,
    dataDir,
  });
}
