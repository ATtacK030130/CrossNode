/**
 * Private trusted ledger in cn.dataDir for CrossNode Artifact Plugin (M1a).
 *
 * Security invariants:
 * 1. Trusted metadata (publisher/creator provider, sha256 index, gate status, rollback switches,
 *    runtime lease) lives EXCLUSIVELY inside cn.dataDir — NEVER in project trees.
 * 2. In-repo pointers/markers (title, author, online flags) are NEVER trusted.
 * 3. Project artifacts stay in <projectRoot>/.crossnode-artifacts/, excluded via .git/info/exclude
 *    (NEVER modifying team .gitignore).
 * 4. Uninstall/disable NEVER deletes user artifacts in project trees.
 * 5. Crash/kill recovery relies on lease self-rejection + startup reconciliation, not only onDispose.
 */

import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { listArtifactFilesSafe, prepareArtifactDeletion, safeResolveAndRead, verifyLocalPath, verifyProjectRoot } from './path-guard.mjs';
import { isDeepStrictEqual } from 'node:util';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  ARTIFACTS_REL_DIR,
  ERROR_CODES,
  DEFAULT_SETTINGS,
  GATE_STATES,
  GUIDANCE_MODES,
  ARTIFACT_INTENSITIES,
  SKILL_CONFLICT_POLICIES,
  normalizeProviderKey,
} from '../shared/contracts.mjs';

const LEDGER_SCHEMA_VERSION = 2;
const GIT_EXCLUDE_MARKER = '# CrossNode Artifact plugin (local only)';
const GIT_EXCLUDE_ENTRY = `${ARTIFACTS_REL_DIR}/`;

async function atomicWriteJson(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  const handle = await fs.open(tmpPath, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(payload, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (err) {
      const code = err?.code ?? '';
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }
      await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
    }
  }
}

async function readJsonSafe(filePath, requiredIfPresent = false) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (requiredIfPresent && (!parsed || typeof parsed !== 'object')) throw new Error('Invalid ledger');
    return parsed;
  } catch (err) {
    if (requiredIfPresent && err.code !== 'ENOENT') throw err;
    return null;
  }
}

/**
 * Ensures `.crossnode-artifacts/` is ignored in `.git/info/exclude` without EVER touching `.gitignore`.
 */
export async function ensureGitInfoExclude(projectRoot) {
  // A checkout-supplied gitdir/commondir cannot establish a trusted write root.
  // Only an ordinary local .git directory is eligible for this explicit operation.
  let isGit = false;
  const unconfirmed = () => ({ ok: false, confirmed: false, updated: false, isGit,
    code: 'GIT_EXCLUDE_UNCONFIRMED', reason: '本地排除未确认' });
  try {
    const root = await verifyProjectRoot(projectRoot);
    const git = path.join(root, '.git');
    const info = path.join(git, 'info');
    const excludePath = path.join(info, 'exclude');
    const checkGit = async () => {
      await verifyProjectRoot(root);
      await verifyLocalPath(git, false);
      try {
        await fs.lstat(path.join(git, 'commondir'));
        throw new Error('Unverified Git common directory');
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
    };
    await checkGit();
    isGit = true;
    try { await fs.mkdir(info); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    await verifyLocalPath(info, false);
    let before;
    try { before = await verifyLocalPath(excludePath, true); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    const flags = constants.O_RDWR | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0)
      | (constants.O_NONBLOCK ?? 0) | (before ? 0 : constants.O_CREAT | constants.O_EXCL);
    const file = await fs.open(excludePath, flags, 0o600);
    try {
      const checkIdentity = async (prior) => {
        await checkGit();
        await verifyLocalPath(info, false);
        const actual = await file.stat({ bigint: true });
        const target = await verifyLocalPath(excludePath, true);
        for (const st of [target, prior]) {
          if (st && (st.dev !== actual.dev || st.ino !== actual.ino || st.size !== actual.size ||
              st.mtimeNs !== actual.mtimeNs || st.ctimeNs !== actual.ctimeNs)) {
            throw new Error('Changed Git exclude file');
          }
        }
        return actual;
      };
      const initial = await checkIdentity(before);
      if (initial.size > 2n * 1024n * 1024n) return unconfirmed();
      const buf = Buffer.alloc(Number(initial.size) + 1);
      const { bytesRead } = await file.read(buf, 0, buf.length, 0);
      if (bytesRead !== Number(initial.size)) return unconfirmed();
      const existing = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, bytesRead));
      if (existing.includes('\0')) return unconfirmed();
      await checkIdentity(initial);
      const lines = existing.split(/\r?\n/);
      const updated = !lines.includes(GIT_EXCLUDE_ENTRY) && !lines.includes(ARTIFACTS_REL_DIR);
      if (updated) {
        const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
        await file.appendFile(prefix + GIT_EXCLUDE_MARKER + '\n' + GIT_EXCLUDE_ENTRY + '\n', 'utf8');
        await file.sync();
        await checkIdentity();
      }
      return { ok: true, confirmed: true, updated, isGit, excludePath };
    } finally {
      await file.close();
    }
  } catch {
    return unconfirmed();
  }
}

const LEGACY_CHECKOUT = '__legacy_unverified__';
const MAX_REFERENCES = 64;

function scopePart(value) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
      value.includes(':') || value.includes('\0')) throw new TypeError('Invalid ledger scope');
  return value;
}

function checkoutScope(value = 'primary') {
  if (value === LEGACY_CHECKOUT) throw new TypeError('Unverified checkout');
  return scopePart(value);
}

function recordKey({ projectId, checkoutId = 'primary', artifactId, rev }) {
  if (!Number.isSafeInteger(rev) || rev < 1) throw new TypeError('Invalid revision');
  return [scopePart(projectId), scopePart(checkoutId), scopePart(artifactId), 'r' + rev].join('::');
}

// Remember intentional removals across restarts without retaining a snapshot,
// file path, conversation ID or creator entry. A new file supersedes the marker.
function deletionKey(key) {
  return createHash('sha256').update(key).digest('hex');
}

const PUBLISHER_DETAILS = {
  missing_context: '缺少验真所需的宿主会话上下文',
  unmapped_provider: '宿主会话未返回可识别的模型来源',
  conversation_lookup_failed: '宿主会话查询失败，无法核实生成轮次的作者',
  profile_lookup_failed: '宿主代理解档查询失败，无法核实生成轮次的作者',
  ambiguous_profile_provider: '宿主返回多个互相冲突的模型来源，无法唯一确认作者',
  neutral_unverified: '宿主未能验真生成轮次的作者',
};
const ATTRIBUTION_DETAILS = {
  ...PUBLISHER_DETAILS,
  disk_scan_unclaimed: '仅由磁盘扫描发现，尚未关联到已验真的生成轮次',
  hash_drift_unverified: '磁盘内容哈希已偏离首次登记快照，作者归属已降级',
  type_drift_unverified: '文件类型已偏离首次登记快照，作者归属已降级',
  unclaimed_drift_history: '关联生成轮次前文件曾偏离首次登记快照，无法确认原作者',
  quoted_by_session: '已有引用记录，但缺少可唯一确认的原始生成轮次',
};

// Fill both new and restored records. Never display raw errors or provider claims.
function setAttributionDetails(record, publisherReason = null) {
  let reason = null;
  if (record.creatorProvider === 'neutral') {
    if (record.hashDrift) reason = 'hash_drift_unverified';
    else if (record.typeDrift) reason = 'type_drift_unverified';
    else if (record.unclaimedDrift) reason = 'unclaimed_drift_history';
    else if (record.references.length > 1 || (record.references.length && record.conversationId)) {
      reason = 'quoted_by_session';
    } else if (typeof publisherReason === 'string' && Object.hasOwn(PUBLISHER_DETAILS, publisherReason)) {
      reason = publisherReason;
    } else if (record.references.length === 1 && record.references[0].provider === 'neutral') {
      reason = 'neutral_unverified';
    } else if (record.references.length) reason = 'quoted_by_session';
    else if (record.discoveredByDiskScan) reason = 'disk_scan_unclaimed';
    else reason = 'neutral_unverified';
  }
  record.attributionReason = reason;
  record.attributionDetail = reason ? ATTRIBUTION_DETAILS[reason] : null;
}

// Keep first-seen provenance per checkout within each project-scoped hash bucket.
function indexCreator(state, record) {
  if (record.legacyScopeUnverified || record.discoveredByDiskScan ||
      record.firstCreatorProvider === 'neutral') return;
  const key = record.projectId + ':' + record.immutableSha256;
  const bucket = state.byHash[key] ??= [];
  if (!bucket.some(item => item.checkoutId === record.checkoutId)) {
    bucket.push({ checkoutId: record.checkoutId, creatorProvider: record.firstCreatorProvider,
      firstConversationId: record.conversationId, firstTurnId: record.turnId });
  }
}

const UNRECOGNIZED_TYPE = 'unknown';

function isRecognizedArtifactType(value) {
  return typeof value === 'string' && value.length > 0 && value !== UNRECOGNIZED_TYPE;
}

/**
 * Narrow one-way self-heal for snapshots registered before the plugin could
 * recognize a file type (`immutableType: "unknown"`).
 *
 * Recognizing a previously unknown type is a classifier upgrade, never tampering:
 * only a byte-identical file (sha256 === immutableSha256 with no recorded content
 * drift) may adopt the newly recognized type as its immutable snapshot. Any content
 * change still yields hash_drift_unverified and any drift between two recognized
 * types still yields type_drift_unverified. immutableType leaves "unknown" exactly
 * once, so this allowance can never widen afterwards.
 */
function healUnrecognizedTypeSnapshot(prev, { sha256, type }) {
  if (!prev || prev.immutableType !== UNRECOGNIZED_TYPE) return prev;
  if (!isRecognizedArtifactType(type)) return prev;
  if (prev.hashDrift === true || prev.driftedSha256) return prev;
  if (prev.attributionSource === 'hash_drift_unverified' ||
      prev.attributionReason === 'hash_drift_unverified') return prev;
  if (typeof sha256 !== 'string' || !sha256 || sha256 !== prev.immutableSha256) return prev;
  const healed = { ...prev, immutableType: type, typeDrift: false };
  // Only a downgrade caused solely by the misreported type may be reverted.
  if (prev.typeDrift === true || prev.attributionSource === 'type_drift_unverified') {
    delete healed.unclaimedDrift;
    healed.creatorProvider = healed.firstCreatorProvider;
    healed.attributionSource = healed.creatorAttributionSource;
  }
  return healed;
}

function restoreRecords(state, records) {
  // Rebuild from the private ledger. Never import a v1 global hash attribution.
  for (const prev of Object.values(records)) {
    const legacy = !prev.checkoutId || prev.checkoutId === LEGACY_CHECKOUT || prev.legacyScopeUnverified === true;
    const checkoutId = legacy ? LEGACY_CHECKOUT : checkoutScope(prev.checkoutId);
    const key = recordKey({ ...prev, checkoutId });
    const record = {
      ...prev, key, checkoutId, legacyScopeUnverified: legacy,
      immutableSha256: prev.immutableSha256 ?? prev.sha256,
      immutableType: prev.immutableType ?? prev.type,
      firstCreatorProvider: prev.firstCreatorProvider ?? prev.creatorProvider ?? 'neutral',
      creatorAttributionSource: prev.creatorAttributionSource ?? prev.attributionSource ?? 'neutral_unverified',
      baseRev: prev.baseRev ?? null,
      hashDrift: prev.hashDrift ?? false,
      typeDrift: prev.typeDrift ?? false,
      driftedSha256: prev.driftedSha256 ?? null,
      discoveredByDiskScan: prev.discoveredByDiskScan ?? !prev.conversationId,
      references: Array.isArray(prev.references) ? prev.references.slice(-MAX_REFERENCES) : [],
      referencedByProvider: prev.referencedByProvider ?? null,
    };
    if (state.records[key]) throw new Error('Duplicate ledger record');
    const healed = healUnrecognizedTypeSnapshot(record, { sha256: record.sha256, type: record.type });
    setAttributionDetails(healed, prev.attributionReason);
    state.records[key] = healed;
  }
  rebuildCreatorIndex(state);
}

function rebuildCreatorIndex(state) {
  // A copy may have been scanned before the original was verified.
  for (const record of Object.values(state.records)) {
    if (record.creatorAttributionSource !== 'quoted_original_creator') indexCreator(state, record);
  }
  for (const record of Object.values(state.records)) {
    if (record.creatorAttributionSource === 'quoted_original_creator') indexCreator(state, record);
  }
}

function createEmptyLedger() {
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    settings: { ...DEFAULT_SETTINGS },
    gate: {
      state: GATE_STATES.UNVERIFIED,
      verifiedAt: null,
      shellInfo: null,
      evidencePath: null,
      summary: '未完成真实 WebView2 实壳硬门禁验证，交互脚本已锁定为无脚本静态回退。',
    },
    /** Content-hash indexed first-seen verified creator registry (prevents spoofing on quote/re-reference) */
    byHash: {},
    /** Composite key `${projectId}::${checkoutId}::${artifactId}::r${rev}` -> trusted record */
    records: {},
  };
}

export function createLedgerStore({ dataDir, rpc = null, log = () => {} }) {
  const ledgerPath = path.join(dataDir, 'ledger.json');
  const leasePath = path.join(dataDir, 'runtime-lease.json');
  const runtimeInstanceId = randomUUID();
  let state = createEmptyLedger();
  let writeQueue = Promise.resolve();

  function enqueueWrite() {
    const snapshot = structuredClone(state);
    const pending = writeQueue.then(() => atomicWriteJson(ledgerPath, snapshot));
    writeQueue = pending.catch(() => log('ledger write error'));
    return pending;
  }

  async function init() {
    await fs.mkdir(dataDir, { recursive: true });
    const loaded = await readJsonSafe(ledgerPath, true);
    if (loaded && ![1, LEDGER_SCHEMA_VERSION].includes(loaded.schemaVersion)) {
      throw new Error('Unknown ledger version');
    }
    if (loaded) {
      state = {
        ...createEmptyLedger(),
        ...loaded,
        settings: {
          ...DEFAULT_SETTINGS,
          ...(loaded.settings || {}),
        },
        gate: {
          ...createEmptyLedger().gate,
          ...(loaded.gate || {}),
        },
        schemaVersion: LEDGER_SCHEMA_VERSION,
        byHash: {},
        records: {},
        deletedKeys: Array.isArray(loaded.deletedKeys)
          ? loaded.deletedKeys.filter(k => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)) : [],
      };
      if (!Object.values(ARTIFACT_INTENSITIES).includes(state.settings.artifactIntensity)) {
        state.settings.artifactIntensity = DEFAULT_SETTINGS.artifactIntensity;
      }
      restoreRecords(state, loaded.records ?? {});
    }

    // Lease startup reconciliation: detect ungraceful previous exit
    const prevLease = await readJsonSafe(leasePath);
    const crashedLastTime = Boolean(prevLease && prevLease.active === true);
    await atomicWriteJson(leasePath, {
      runtimeInstanceId,
      active: true,
      startedAt: new Date().toISOString(),
      recoveredFromCrash: crashedLastTime,
      previousInstanceId: prevLease?.runtimeInstanceId ?? null,
    });

    // Security invariant: online grants NEVER survive restart; NEVER trust persisted PASSED_REAL_SHELL
    // from disk on startup (fail-closed to static-only until trusted host+owner real-shell attestation).
    if (state.gate.state === GATE_STATES.PASSED_REAL_SHELL || state.gate.state === GATE_STATES.FAILED_STATIC_ONLY) {
      state.gate = {
        ...state.gate,
        state: GATE_STATES.FAILED_STATIC_ONLY,
        summary: '启动安全对账已重置门禁为无脚本静态回退（禁止轻信磁盘持久化通过状态）。',
      };
    } else {
      state.gate.state = GATE_STATES.UNVERIFIED;
    }

    await enqueueWrite();
    return { recoveredFromCrash: crashedLastTime, runtimeInstanceId };
  }

  async function closeLease() {
    await atomicWriteJson(leasePath, {
      runtimeInstanceId,
      active: false,
      stoppedAt: new Date().toISOString(),
    }).catch(() => {});
  }

  function getSettings() {
    return { ...state.settings };
  }

  async function updateSettings(patch = {}) {
    const next = { ...state.settings };
    if (typeof patch.interactiveScriptsEnabled === 'boolean') {
      next.interactiveScriptsEnabled = patch.interactiveScriptsEnabled;
    }
    if (typeof patch.bubbleInjectionEnabled === 'boolean') {
      next.bubbleInjectionEnabled = patch.bubbleInjectionEnabled;
    }
    if (patch.styleMode === 'provider' || patch.styleMode === 'unified') {
      next.styleMode = patch.styleMode;
    }
    if (Object.values(ARTIFACT_INTENSITIES).includes(patch.artifactIntensity)) {
      next.artifactIntensity = patch.artifactIntensity;
    }
    if (Object.values(GUIDANCE_MODES).includes(patch.guidanceMode)) {
      next.guidanceMode = patch.guidanceMode;
    }
    if (Object.values(SKILL_CONFLICT_POLICIES).includes(patch.skillConflictPolicy)) {
      next.skillConflictPolicy = patch.skillConflictPolicy;
    }
    if (typeof patch.s3AutoScanEnabled === 'boolean') {
      next.s3AutoScanEnabled = patch.s3AutoScanEnabled;
    }
    state.settings = next;
    await enqueueWrite();
    return getSettings();
  }

  function getGateStatus() {
    return { ...state.gate };
  }

  /**
   * Only host-attested real-shell probe verification may update gate state.
   * Never trusts arbitrary client claims without host-side verification.
   */
  async function setGateStatus({ state: nextState, shellInfo = null, evidencePath = null, summary = '' }) {
    if (!Object.values(GATE_STATES).includes(nextState)) {
      throw new Error(`Invalid gate state: ${nextState}`);
    }
    state.gate = {
      state: nextState,
      verifiedAt: new Date().toISOString(),
      shellInfo,
      evidencePath,
      summary,
    };
    await enqueueWrite();
    return getGateStatus();
  }

  function isInteractiveScriptAllowed() {
    return (
      state.gate.state === GATE_STATES.PASSED_REAL_SHELL &&
      state.settings.interactiveScriptsEnabled === true
    );
  }

  /**
   * Exact non-empty local project node_id allowlist matching CrossNode 0.6.3:
   * - 'local' (legacy/unit test local node)
   * - 'windows-local' (installed-project)
   * - `local-${project.id}` (backend-dispatch-project.ts local project convention)
   * Never uses loose prefix matching (startsWith) and never allows empty node_id.
   */
  function isExactLocalProjectNodeId(nodeId, projId) {
    if (typeof nodeId !== 'string' || !nodeId.trim()) return false;
    if (nodeId === 'local' || nodeId === 'windows-local') return true;
    if (typeof projId === 'string' && projId && nodeId === `local-${projId}`) return true;
    return false;
  }

  function isSafeLocalAbsoluteRoot(rootPath) {
    if (typeof rootPath !== 'string' || !rootPath.trim()) return false;
    // Reject UNC, mixed-separator UNC, Win32 device/extended paths (\\, //, \/, /\, \\?\, \\.\)
    if (/^[\\/]{2}/.test(rootPath) || /^\\\\[?.]\\/.test(rootPath)) return false;
    if (process.platform === 'win32') {
      // Strictly require drive letter + colon + slash/backslash (rejects root-relative \foo, /foo, drive-relative C:foo)
      return /^[A-Za-z]:[\\/]/.test(rootPath);
    }
    return rootPath.startsWith('/') && !rootPath.startsWith('//') && !rootPath.startsWith('/\\');
  }

  function isRecordSemanticallyEqual(prev, next) {
    if (!prev || !next) return false;
    const { updatedAt: previousTime, ...previous } = prev;
    const { updatedAt: nextTime, ...current } = next;
    return isDeepStrictEqual(previous, current);
  }

  /**
   * Resolve project workspace root strictly from CrossNode host RPC (never from untrusted files).
   */
  async function resolveProjectRoot(projectId, workspaceId = null) {
    if (!projectId) {
      return { ok: false, code: 'MISSING_PROJECT', reason: '未提供项目 ID', nodeId: null };
    }
    if (!rpc) {
      return { ok: false, code: 'NO_RPC', reason: '缺少宿主 RPC 接口', nodeId: null };
    }
    try {
      const projects = await rpc('projects.list', {});
      const list = Array.isArray(projects) ? projects : (projects?.projects ?? []);
      const project = list.find((p) => p && p.id === projectId);
      if (!project) {
        return { ok: false, code: 'PROJECT_NOT_FOUND', reason: `找不到项目 ${projectId}`, nodeId: null };
      }

      const rawNodeId = typeof project.node_id === 'string' ? project.node_id : null;

      // Fail-closed remote node verification via CrossNode 0.6.3 `nodes.list`
      let remoteNodes;
      try {
        const nodesRes = await rpc('nodes.list', {});
        if (Array.isArray(nodesRes)) {
          remoteNodes = nodesRes;
        } else if (nodesRes && typeof nodesRes === 'object' && Array.isArray(nodesRes.nodes)) {
          remoteNodes = nodesRes.nodes;
        } else {
          return {
            ok: false,
            code: 'REMOTE_NODE_CHECK_FAILED',
            reason: '无法验证远端节点列表（nodes.list 返回结构未知），已按安全策略拒绝本机直读',
            nodeId: rawNodeId,
          };
        }
      } catch (err) {
        return {
          ok: false,
          code: 'REMOTE_NODE_CHECK_FAILED',
          reason: `无法验证远端节点列表（${err?.message || 'nodes.list 调用失败'}），已按安全策略拒绝本机直读`,
          nodeId: rawNodeId,
        };
      }

      // Fail-closed validation of nodes.list elements: reject null/malformed entries without valid id
      for (const nodeEntry of remoteNodes) {
        if (!nodeEntry || typeof nodeEntry !== 'object') {
          return {
            ok: false,
            code: 'REMOTE_NODE_CHECK_FAILED',
            reason: 'nodes.list 包含非法空项或非对象条目，已按安全策略拒绝本机直读',
            nodeId: rawNodeId,
          };
        }
        const entryId = typeof nodeEntry.id === 'string' && nodeEntry.id.trim()
          ? nodeEntry.id.trim()
          : (typeof nodeEntry.node_id === 'string' && nodeEntry.node_id.trim() ? nodeEntry.node_id.trim() : '');
        if (!entryId) {
          return {
            ok: false,
            code: 'REMOTE_NODE_CHECK_FAILED',
            reason: 'nodes.list 条目缺少有效节点 ID，已按安全策略拒绝本机直读',
            nodeId: rawNodeId,
          };
        }
        if (entryId === rawNodeId) {
          return {
            ok: false,
            code: 'REMOTE_NODE_UNSUPPORTED',
            reason: `项目位于远端节点（${rawNodeId}），M1a 禁止本机直接读写远端路径`,
            nodeId: rawNodeId,
          };
        }
      }

      if (!isExactLocalProjectNodeId(rawNodeId, project.id)) {
        return {
          ok: false,
          code: 'REMOTE_NODE_UNSUPPORTED',
          reason: `项目位于远端或未确认本机节点（${rawNodeId || '缺失'}），M1a 禁止本机直接读写远端路径`,
          nodeId: rawNodeId,
        };
      }

      let resolvedRoot = project.root || null;
      let checkoutId = 'primary';

      if (workspaceId && workspaceId !== 'primary') {
        let wsRes;
        try {
          wsRes = await rpc('workspaces.list', { project_id: projectId });
        } catch (err) {
          return {
            ok: false,
            code: 'WORKSPACE_CHECK_FAILED',
            reason: `无法验证指定工作区 ${workspaceId}（${err?.message || 'workspaces.list 调用失败'}），禁止回落到 primary`,
            nodeId: rawNodeId,
          };
        }
        const workspaces = Array.isArray(wsRes) ? wsRes : (Array.isArray(wsRes?.workspaces) ? wsRes.workspaces : null);
        if (!workspaces) {
          return {
            ok: false,
            code: 'WORKSPACE_CHECK_FAILED',
            reason: `workspaces.list 返回结构未知，无法验证工作区 ${workspaceId}，禁止回落到 primary`,
            nodeId: rawNodeId,
          };
        }
        const matches = workspaces.filter(w => w && (w.id === workspaceId || w.checkout_id === workspaceId));
        const bound = matches[0];
        if (matches.length !== 1 || (bound.project_id != null && bound.project_id !== projectId) ||
            typeof bound.code_root !== 'string' || !bound.code_root.trim()) {
          return {
            ok: false,
            code: 'WORKSPACE_NOT_FOUND',
            reason: `未找到指定工作区 ${workspaceId} 的有效根目录，禁止回落到 primary`,
            nodeId: rawNodeId,
          };
        }
        resolvedRoot = bound.code_root;
        checkoutId = checkoutScope(bound.checkout_id ?? bound.id ?? workspaceId);
      }

      if (project.no_folder === true && checkoutId === 'primary') {
        const fallbackRoot = path.join(dataDir, 'no-folder-projects', projectId.replace(/[^a-zA-Z0-9_-]/g, '_'));
        await fs.mkdir(path.join(fallbackRoot, ARTIFACTS_REL_DIR), { recursive: true });
        return {
          ok: true,
          projectRoot: fallbackRoot,
          checkoutId,
          isNoFolderFallback: true,
          projectName: project.name || projectId,
          nodeId: rawNodeId,
        };
      }

      if (!resolvedRoot || !isSafeLocalAbsoluteRoot(resolvedRoot)) {
        return {
          ok: false,
          code: 'INVALID_LOCAL_ROOT',
          reason: '项目根目录缺失或不是合法的本机绝对路径（已拒绝相对路径、根相对路径与 UNC 路径）',
          nodeId: rawNodeId,
        };
      }

      return {
        ok: true,
        projectRoot: resolvedRoot,
        checkoutId,
        isNoFolderFallback: false,
        projectName: project.name || projectId,
        nodeId: rawNodeId,
      };
    } catch (err) {
      return { ok: false, code: 'RPC_ERROR', reason: err?.message ?? String(err), nodeId: null };
    }
  }

  /**
   * Resolve verified author provider STRICTLY from CrossNode host RPC.
   *
   * 真实 CrossNode 0.6.3 不一定回 `conv.agent_profile.provider`：可能只给
   * `agent_profile_id` / 不含 provider 的 profile 快照，或把来源放在
   * `conv.provider` / `conv.profile.provider` / 目标轮次字段上。
   * 只信任宿主 RPC（conversations.get / agent_profiles.list / conversations.messages），
   * 绝不信 AI 文本自报或仓库文件标记；无法识别或存在歧义一律降级为 neutral
   * 并给出可读中文原因，绝不伪造归属。
   */
  function readHostProvider(value) {
    if (typeof value !== 'string') return null;
    const normalized = normalizeProviderKey(value);
    return normalized === 'neutral' ? null : normalized;
  }

  async function resolveVerifiedTurnProvider({ conversationId, turnId = null }) {
    if (!rpc || !conversationId) {
      return { provider: 'neutral', verified: false, reason: 'missing_context' };
    }

    let conv;
    try {
      conv = await rpc('conversations.get', { conversation_id: conversationId });
    } catch {
      return { provider: 'neutral', verified: false, reason: 'conversation_lookup_failed' };
    }
    if (!conv || typeof conv !== 'object') {
      return { provider: 'neutral', verified: false, reason: 'unmapped_provider' };
    }

    const profile = conv.agent_profile && typeof conv.agent_profile === 'object' ? conv.agent_profile : null;
    const nestedProfile = conv.profile && typeof conv.profile === 'object' ? conv.profile : null;
    const profileName = typeof profile?.name === 'string' ? profile.name : null;
    const checkoutId = conv.checkout_id ?? 'primary';

    // 1) 宿主直接在会话/档案快照上给出的模型来源
    for (const candidate of [profile?.provider, conv.provider, nestedProfile?.provider]) {
      const direct = readHostProvider(candidate);
      if (direct) {
        return { provider: direct, verified: true, profileName, checkoutId, turnId };
      }
    }

    // 2) 只给了档案 id：必须回宿主 agent_profiles.list 解析，且必须唯一
    const profileIds = [conv.agent_profile_id, profile?.id, profile?.profile_id, conv.profile_id]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    if (profileIds.length > 0) {
      let profiles = null;
      try {
        const res = await rpc('agent_profiles.list', {});
        profiles = Array.isArray(res) ? res : (Array.isArray(res?.profiles) ? res.profiles : null);
      } catch {
        return { provider: 'neutral', verified: false, reason: 'profile_lookup_failed' };
      }
      if (!profiles) {
        return { provider: 'neutral', verified: false, reason: 'profile_lookup_failed' };
      }
      const matches = profiles.filter(
        (p) => p && profileIds.some((pid) => p.id === pid || p.profile_id === pid),
      );
      const resolved = new Set(matches.map((p) => readHostProvider(p.provider)).filter(Boolean));
      if (resolved.size > 1) {
        return { provider: 'neutral', verified: false, reason: 'ambiguous_profile_provider' };
      }
      if (resolved.size === 1) {
        const [provider] = [...resolved];
        const matched = matches.find((p) => readHostProvider(p.provider) === provider);
        return {
          provider,
          verified: true,
          profileName: typeof matched?.name === 'string' ? matched.name : profileName,
          checkoutId,
          turnId,
        };
      }
    }

    // 3) 宿主把来源挂在目标轮次上
    if (typeof turnId === 'string' && turnId.trim()) {
      try {
        const messagesRes = await rpc('conversations.messages', {
          conversation_id: conversationId,
          turn_id: turnId,
        });
        const turns = Array.isArray(messagesRes)
          ? messagesRes
          : (Array.isArray(messagesRes?.messages) ? messagesRes.messages : []);
        const matchedTurns = turns.filter(
          (t) => t && (String(t.id) === String(turnId) || String(t.turn_id) === String(turnId)),
        );
        if (matchedTurns.length === 1) {
          const turn = matchedTurns[0];
          const turnProfile = turn.agent_profile && typeof turn.agent_profile === 'object'
            ? turn.agent_profile
            : null;
          for (const candidate of [turnProfile?.provider, turn.provider]) {
            const direct = readHostProvider(candidate);
            if (direct) {
              return {
                provider: direct,
                verified: true,
                profileName: typeof turnProfile?.name === 'string' ? turnProfile.name : profileName,
                checkoutId,
                turnId,
              };
            }
          }
        }
      } catch {
        // 轮次级回退失败绝不能伪造作者
      }
    }

    return { provider: 'neutral', verified: false, reason: 'unmapped_provider' };
  }

  /** First registration fixes the snapshot. Only a verified turn may bind a
   * previously unclaimed disk snapshot. Disk observations never grant authorship. */
  async function upsertArtifactRecord({
    projectId, checkoutId = 'primary', conversationId = null, turnId = null,
    artifactId, rev, sha256, type, ext, relPath, size, baseRev = null,
    publisherProvider = 'neutral', verifiedPublisher = false, publisherReason = null, discoveredByDiskScan = false,
  }) {
    checkoutId = checkoutScope(checkoutId);
    const key = recordKey({ projectId, checkoutId, artifactId, rev });
    const stored = state.records[key];
    const prev = healUnrecognizedTypeSnapshot(stored, { sha256, type });
    const now = new Date().toISOString();
    const disk = discoveredByDiskScan === true;
    const hasTurn = typeof conversationId === 'string' && conversationId.trim().length > 0 &&
      typeof turnId === 'string' && turnId.trim().length > 0;
    const safePub = !disk && hasTurn && verifiedPublisher === true ? normalizeProviderKey(publisherProvider) : 'neutral';
    const first = state.byHash[projectId + ':' + sha256]?.find(item => item.checkoutId === checkoutId);
    const inherited = !disk && first && first.creatorProvider !== 'neutral';
    const original = inherited ? first.creatorProvider : safePub;
    const source = inherited ? 'quoted_original_creator'
      : original === 'neutral' ? 'neutral_unverified' : 'verified_turn';
    const hashDrift = !!prev && sha256 !== prev.immutableSha256;
    const typeDrift = !!prev && type !== prev.immutableType;
    // Older versions appended even the generating turn to references. Only
    // that exact turn may heal its self-reference, never a competing quote.
    const sameTurn = ref => ref.conversationId === conversationId && ref.turnId === turnId;
    const promote = prev?.discoveredByDiskScan === true && !prev.conversationId && !prev.turnId &&
      prev.firstCreatorProvider === 'neutral' && !prev.legacyScopeUnverified &&
      !prev.hashDrift && !prev.typeDrift && !prev.unclaimedDrift && !hashDrift && !typeDrift &&
      !!sha256 && !!type && safePub !== 'neutral' && prev.references.every(sameTurn);
    const origin = prev && !promote ? prev : {
      key, projectId, checkoutId, artifactId, rev, baseRev, createdAt: now,
      immutableSha256: sha256, immutableType: type, legacyScopeUnverified: false,
      ...prev,
      conversationId: disk ? null : conversationId, turnId: disk ? null : turnId,
      firstCreatorProvider: original, creatorAttributionSource: source, publisherProvider: safePub,
      discoveredByDiskScan: disk, references: [], referencedByProvider: inherited ? safePub : null,
    };
    const record = {
      ...origin, sha256, type, ext, relPath, size, status: 'available', updatedAt: now,
      hashDrift, typeDrift, driftedSha256: hashDrift ? sha256 : null,
      creatorProvider: origin.firstCreatorProvider,
      attributionSource: origin.creatorAttributionSource,
    };
    delete record.missingReason;
    if (record.dangling) {
      record.dangling = false;
      record.danglingCheckedAt = now;
    }
    delete record.danglingReason;
    // Clearing active drift on a rescan must not make an unclaimed snapshot
    // claimable again. Verified originals still recover on exact restoration.
    if (record.discoveredByDiskScan && (hashDrift || typeDrift || prev?.hashDrift || prev?.typeDrift)) {
      record.unclaimedDrift = true;
    }

    if (hashDrift || typeDrift) {
      record.creatorProvider = 'neutral';
      record.attributionSource = hashDrift ? 'hash_drift_unverified' : 'type_drift_unverified';
    } else {
      if (prev && !disk && hasTurn && !sameTurn(origin) && !record.references.some(sameTurn)) {
        record.references = [...record.references, { conversationId, turnId, provider: safePub }]
          .slice(-MAX_REFERENCES);
        record.referencedByProvider = safePub;
      }
      if (record.references.length) {
        record.attributionSource = record.creatorProvider === 'neutral' ? 'quoted_by_session' : 'quoted_original_creator';
      }
    }
    const reason = disk ? prev?.attributionReason : publisherReason ?? prev?.attributionReason;
    setAttributionDetails(record, reason);
    if (isRecordSemanticallyEqual(prev, record)) {
      if (prev !== stored) {
        state.records[key] = prev;
        await enqueueWrite();
      }
      return structuredClone(prev);
    }
    if (!prev && state.deletedKeys?.length) {
      const marker = deletionKey(key);
      state.deletedKeys = state.deletedKeys.filter(k => k !== marker);
    }
    state.records[key] = record;
    if (!prev || promote) indexCreator(state, record);
    await enqueueWrite();
    return structuredClone(record);
  }

  // Host holds exclusive access through both writes. Persist first so a failed
  // ledger write cannot destroy the only copy of a file. A crash before unlink
  // leaves the file discoverable by the next ordinary directory scan.
  async function deleteArtifactRecord({ projectId, checkoutId, artifactId, rev, expectedSha256, projectRoot }) {
    const key = recordKey({ projectId, checkoutId: checkoutScope(checkoutId), artifactId, rev });
    const record = state.records[key];
    if (!record || record.legacyScopeUnverified) {
      return { ok: false, code: ERROR_CODES.MISSING_FILE, reason: '账本中没有该版本，请刷新列表' };
    }
    if (record.status !== 'available' || record.dangling) {
      return { ok: false, code: ERROR_CODES.MISSING_FILE, reason: '版本文件不可用，请刷新列表' };
    }
    if (record.hashDrift || record.typeDrift || record.immutableSha256 !== expectedSha256 ||
        record.sha256 !== expectedSha256) {
      return { ok: false, code: ERROR_CODES.HASH_MISMATCH, reason: '版本内容已更改，请刷新后重新确认' };
    }

    const removeFile = await prepareArtifactDeletion({
      projectRoot, id: artifactId, rev, relPath: record.relPath, expectedSha256,
    });
    const next = { ...state, records: { ...state.records }, byHash: {} };
    delete next.records[key];
    next.deletedKeys = [...(state.deletedKeys || []), deletionKey(key)];
    rebuildCreatorIndex(next);
    await writeQueue;
    await atomicWriteJson(ledgerPath, next);
    try {
      await removeFile();
    } catch (error) {
      try {
        await atomicWriteJson(ledgerPath, state);
      } catch {
        return { ok: false, code: 'LEDGER_ROLLBACK_FAILED', reason: '删除未完成且账本回写失败，请检查存储后刷新列表' };
      }
      throw error;
    }
    state = next;
    return { ok: true };
  }

  async function markMissing({ projectId, checkoutId, artifactId, rev, reason = '文件已移动或删除' }) {
    const key = recordKey({ projectId, checkoutId: checkoutScope(checkoutId), artifactId, rev });
    const prev = state.records[key];
    if (!prev) return null;
    const now = new Date().toISOString();
    const missing = { ...prev, status: 'missing', missingReason: reason, updatedAt: now,
      dangling: true, danglingReason: '磁盘快照缺失（悬空记录）', danglingCheckedAt: now };
    state.records[key] = missing;
    await enqueueWrite();
    return structuredClone(missing);
  }

  async function reconcileLedgerEntries({ projectId, checkoutId = 'primary', projectRoot }) {
    const scope = checkoutScope(checkoutId);
    scopePart(projectId);
    const records = Object.entries(state.records).filter(([, r]) =>
      !r.legacyScopeUnverified && r.projectId === projectId && r.checkoutId === scope);
    const stats = { checked: 0, dangling: 0, restored: 0, changed: 0 };
    if (!records.length) return stats;
    await verifyProjectRoot(projectRoot);
    const files = await listArtifactFilesSafe({ projectRoot }).catch(err => {
      if (err.code === ERROR_CODES.MISSING_FILE) return [];
      throw err;
    });
    // Only compare canonical names from the safe directory scan. Never resolve a ledger-supplied path.
    const byPath = new Map(files.map(file => [file.relPath, file]));
    const now = new Date().toISOString();
    for (const [key, record] of records) {
      if (state.records[key] !== record) continue; // concurrent verified upsert wins
      const found = byPath.get(record.relPath);
      let missing = !found || found.id !== record.artifactId || found.rev !== record.rev;
      if (!missing && (record.dangling || record.status === 'missing')) {
        // A restored name could be an unsafe link. Revalidate it before clearing the warning.
        try {
          await safeResolveAndRead({ projectRoot, relPath: found.relPath });
        } catch {
          missing = true;
        }
        if (state.records[key] !== record) continue;
      }
      stats.checked++;
      if (missing) stats.dangling++;
      if (missing === !!record.dangling && missing === (record.status === 'missing')) continue;
      const next = { ...record, dangling: missing, danglingCheckedAt: now,
        status: missing ? 'missing' : 'available' };
      if (missing) {
        next.danglingReason = '磁盘快照缺失（悬空记录）';
        next.missingReason = next.danglingReason;
      } else {
        delete next.danglingReason;
        delete next.missingReason;
        stats.restored++;
      }
      state.records[key] = next;
      stats.changed++;
    }
    if (stats.changed) await enqueueWrite();
    return stats;
  }

  function listArtifacts({ projectId = null, checkoutId = 'primary', conversationId = null } = {}) {
    const scope = checkoutScope(checkoutId);
    const items = Object.values(state.records).filter(r =>
      !r.legacyScopeUnverified && r.checkoutId === scope && (projectId === null || r.projectId === projectId) &&
      (conversationId === null || r.conversationId === conversationId ||
        r.references.some(ref => ref.conversationId === conversationId)));
    items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    return structuredClone(items);
  }

  function getArtifactRecord({ projectId, checkoutId, artifactId, rev }) {
    const key = recordKey({ projectId, checkoutId: checkoutScope(checkoutId), artifactId, rev });
    return structuredClone(state.records[key] ?? null);
  }

  function getVersions({ projectId, checkoutId, artifactId }) {
    const scope = checkoutScope(checkoutId);
    return structuredClone(Object.values(state.records)
      .filter(r => r.projectId === projectId && r.checkoutId === scope && r.artifactId === artifactId)
      .sort((a, b) => b.rev - a.rev));
  }

  return {
    init,
    closeLease,
    getSettings,
    updateSettings,
    getGateStatus,
    setGateStatus,
    isInteractiveScriptAllowed,
    resolveProjectRoot,
    resolveVerifiedTurnProvider,
    upsertArtifactRecord,
    deleteArtifactRecord,
    wasDeleted: scope => Boolean(state.deletedKeys?.includes(deletionKey(recordKey(scope)))),
    markMissing,
    reconcileLedgerEntries,
    listArtifacts,
    getArtifactRecord,
    getVersions,
    isRecordSemanticallyEqual,
    ensureGitInfoExclude,
    getRuntimeInstanceId: () => runtimeInstanceId,
  };
}
