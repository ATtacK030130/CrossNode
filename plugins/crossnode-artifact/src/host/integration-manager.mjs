/**
 * CrossNode Artifact Plugin (M1a) — AI 指令载体托管与集成状态（host 侧）。
 *
 * 职责边界（硬红线）：
 *  - 只写插件私有 cn.dataDir：integration-lease.json 与 ai-kit/ 托管目录。
 *  - 绝不写用户项目目录，绝不改 CrossNode 本体，绝不调用写接口
 *    （extensions.create / update / set_providers / import_local、extension_bindings.*、plugins.* 写方法）。
 *  - 只读查询只用：extensions.list、extension_bindings.list、agent_profiles.list、plugins.list。
 *  - 停用清理不能只靠 onDispose（3 秒超时、强杀不跑）：靠租约自拒 + 启动对账。
 *  - 卸载/停用绝不删除用户项目内的产物文件。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

import { PLUGIN_ID, PLUGIN_VERSION } from '../shared/contracts.mjs';

export const LEASE_FILE_NAME = 'integration-lease.json';
export const MANAGED_DIR_NAME = 'ai-kit';
export const MANIFEST_FILE_NAME = 'MANAGED.json';
export const SKILL_DIR_NAME = 'artifact-skill';
export const SKILL_ID = 'crossnode-artifact-skill';
export const LEASE_SCHEMA = 1;
export const LEASE_TTL_MS = 15 * 60 * 1000;

/** CrossNode 0.6.3 的扩展 provider 枚举（packages/extensions/src/contracts.ts）。 */
export const INTEGRATION_PROVIDERS = Object.freeze([
  'antigravity',
  'codex',
  'minimax',
  'dsh',
  'claude',
  'zcode',
  'grok',
  'pi',
]);

/** 本期必须在集成检查页里逐家展示的 provider。 */
export const REQUIRED_PROVIDERS = Object.freeze(['antigravity', 'codex', 'minimax', 'dsh', 'claude']);

/** 本模块唯一会调用的只读接口。 */
export const READ_ONLY_METHODS = Object.freeze({
  EXTENSIONS_LIST: 'extensions.list',
  EXTENSION_BINDINGS_LIST: 'extension_bindings.list',
  AGENT_PROFILES_LIST: 'agent_profiles.list',
  PLUGINS_LIST: 'plugins.list',
});

/** 本模块永不调用的写接口，列出来只为自检与审计。 */
export const NEVER_CALLED_METHODS = Object.freeze([
  'extensions.create',
  'extensions.update',
  'extensions.set_providers',
  'extensions.import_local',
  'extensions.archive',
  'extension_bindings.create',
  'extension_bindings.update',
  'extension_bindings.archive',
  'plugins.install',
  'plugins.update',
  'plugins.set_enabled',
  'plugins.reload',
  'plugins.remove',
]);

/** CrossNode 技能包限制（与 0.6.3 契约一致）。 */
export const SKILL_LIMITS = Object.freeze({
  MAX_BYTES: 1024 * 1024,
  MAX_FILE_BYTES: 256 * 1024,
  MAX_FILES: 128,
});

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function defaultIsPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM 说明进程存在但当前用户无权发信号。
    return error?.code === 'EPERM';
  }
}

function isSafeRelPath(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 512) return false;
  if (rel.includes('\\') || rel.includes(':') || rel.startsWith('/')) return false;
  if (CONTROL_CHARACTER_PATTERN.test(rel)) return false;
  return rel.split('/').every((segment) => segment && segment !== '.' && segment !== '..' && !/[. ]$/.test(segment));
}

async function readJsonFile(file) {
  try {
    const text = await fs.readFile(file, 'utf8');
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return {
      ok: false,
      reason: error?.code === 'ENOENT' ? 'missing' : 'unreadable',
      detail: String(error?.message ?? error),
    };
  }
}

async function writeFileAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

async function writeJsonAtomic(file, value) {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** 递归列文件；不跟随符号链接，不越出 root。 */
async function listFilesRecursive(root) {
  const out = [];
  const walk = async (current, prefix) => {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(path.join(current, entry.name), rel);
        continue;
      }
      if (!entry.isFile()) continue;
      out.push({ relPath: rel, absPath: path.join(current, entry.name) });
    }
  };
  await walk(root, '');
  out.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return out;
}

function normalizeLeaseFiles(lease) {
  const files = Array.isArray(lease?.files) ? lease.files : [];
  const out = [];
  for (const entry of files) {
    const rel = entry?.rel_path;
    if (!isSafeRelPath(rel)) continue;
    if (typeof entry?.sha256 !== 'string' || !SHA256_HEX_PATTERN.test(entry.sha256)) continue;
    out.push({ relPath: rel, sha256: entry.sha256, bytes: Number.isInteger(entry.bytes) ? entry.bytes : null });
  }
  return out;
}

/**
 * @param {{ dataDir: string, pluginDir: string, rpc?: (method: string, params?: unknown) => Promise<unknown>, log?: (...values: unknown[]) => void, now?: () => number, isPidAlive?: (pid: number) => boolean }} options
 */
export function createIntegrationManager({ dataDir, pluginDir, rpc, log, now, isPidAlive } = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new Error('integration-manager: dataDir 必填');
  }
  if (typeof pluginDir !== 'string' || pluginDir.length === 0) {
    throw new Error('integration-manager: pluginDir 必填');
  }

  const clock = typeof now === 'function' ? now : () => Date.now();
  const logger = typeof log === 'function' ? log : () => {};
  const alive = typeof isPidAlive === 'function' ? isPidAlive : defaultIsPidAlive;

  const leasePath = path.join(dataDir, LEASE_FILE_NAME);
  const managedDir = path.join(dataDir, MANAGED_DIR_NAME);
  const manifestPath = path.join(managedDir, MANIFEST_FILE_NAME);
  const sourceDir = path.join(pluginDir, 'assets', 'ai-kit');
  const skillSourceDir = path.join(sourceDir, SKILL_DIR_NAME);
  const skillManagedDir = path.join(managedDir, SKILL_DIR_NAME);

  /** 租约自拒：结构不对、归属不对、持有进程不在，都不算有效租约。 */
  function evaluateLease(lease) {
    if (!lease || typeof lease !== 'object') return { state: 'invalid', reason: 'not-an-object', expired: false };
    if (lease.schema !== LEASE_SCHEMA) return { state: 'invalid', reason: 'schema-mismatch', expired: false };
    if (lease.plugin_id !== PLUGIN_ID) return { state: 'invalid', reason: 'plugin-id-mismatch', expired: false };
    if (typeof lease.lease_id !== 'string' || lease.lease_id.length === 0) {
      return { state: 'invalid', reason: 'missing-lease-id', expired: false };
    }
    const pid = Number(lease.host_pid);
    if (!Number.isInteger(pid) || pid <= 0) return { state: 'invalid', reason: 'invalid-pid', expired: false };
    const expiresAt = Date.parse(lease.expires_at ?? '');
    const expired = Number.isFinite(expiresAt) ? expiresAt <= clock() : false;
    if (pid === process.pid) return { state: 'active', reason: 'same-process', expired };
    if (!alive(pid)) return { state: 'stale', reason: 'owner-process-gone', expired };
    return { state: 'foreign', reason: 'owner-process-alive', expired };
  }

  async function readLease() {
    const read = await readJsonFile(leasePath);
    if (!read.ok) return { ok: false, reason: read.reason, lease: null, evaluation: { state: 'missing', reason: read.reason, expired: false } };
    return { ok: true, reason: null, lease: read.value, evaluation: evaluateLease(read.value) };
  }

  async function removeManagedFile(rel) {
    if (!isSafeRelPath(rel)) return false;
    try {
      await fs.rm(path.join(managedDir, ...rel.split('/')), { force: true });
      return true;
    } catch {
      return false;
    }
  }

  /** 把插件目录里的 AI 载体同步到私有托管目录；只删自己记录过的旧文件。 */
  async function syncKit(ownedRelPaths) {
    const result = { written: [], unchanged: [], removed: [], orphans: [], errors: [], files: [] };
    let source;
    try {
      source = await listFilesRecursive(sourceDir);
    } catch (error) {
      result.errors.push(`source-unreadable:${String(error?.message ?? error)}`);
      return result;
    }
    if (source.length === 0) {
      result.errors.push('source-empty');
      return result;
    }

    await fs.mkdir(managedDir, { recursive: true });
    const desired = new Map();
    for (const file of source) {
      const bytes = await fs.readFile(file.absPath);
      const hash = sha256Hex(bytes);
      desired.set(file.relPath, { sha256: hash, bytes: bytes.length });
      const target = path.join(managedDir, ...file.relPath.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true });
      let current = null;
      try {
        current = await fs.readFile(target);
      } catch {
        current = null;
      }
      if (current && sha256Hex(current) === hash) {
        result.unchanged.push(file.relPath);
        continue;
      }
      await writeFileAtomic(target, bytes);
      result.written.push(file.relPath);
    }

    const existing = await listFilesRecursive(managedDir);
    const owned = new Set(ownedRelPaths);
    for (const file of existing) {
      if (desired.has(file.relPath)) continue;
      if (file.relPath === MANIFEST_FILE_NAME) continue;
      if (owned.has(file.relPath)) {
        if (await removeManagedFile(file.relPath)) result.removed.push(file.relPath);
        continue;
      }
      // 不属于本次租约也不属于新清单：只报告，不动手。
      result.orphans.push(file.relPath);
    }

    result.files = [...desired.entries()].map(([relPath, info]) => ({
      relPath,
      sha256: info.sha256,
      bytes: info.bytes,
    }));
    return result;
  }

  function buildLease(files) {
    const timestamp = clock();
    return {
      schema: LEASE_SCHEMA,
      plugin_id: PLUGIN_ID,
      plugin_version: PLUGIN_VERSION,
      lease_id: randomUUID(),
      host_pid: process.pid,
      managed_dir: managedDir,
      created_at: new Date(timestamp).toISOString(),
      heartbeat_at: new Date(timestamp).toISOString(),
      expires_at: new Date(timestamp + LEASE_TTL_MS).toISOString(),
      // 落盘形状必须是 rel_path：租约自拒与托管校验都按这个键读，写错会让整份清单变空。
      files: files.map((file) => ({ rel_path: file.relPath, sha256: file.sha256, bytes: file.bytes })),
    };
  }

  /**
   * 启动对账：清掉上次异常退出的失效租约与托管文件，再同步当前载体并写新租约。
   * 绝不调用 extensions.update，也不碰用户项目目录。
   */
  async function startupReconcile({ takeoverExpiredLease = false } = {}) {
    const report = {
      ok: false,
      state: 'unknown',
      leaseId: null,
      staleLeaseCleaned: false,
      removedStaleFiles: [],
      foreignLease: null,
      written: [],
      unchanged: [],
      removed: [],
      orphans: [],
      errors: [],
      paths: { leasePath, managedDir, sourceDir },
    };

    try {
      await fs.mkdir(dataDir, { recursive: true });
      const previous = await readJsonFile(leasePath);
      let ownedRelPaths = [];

      if (previous.ok && previous.value && typeof previous.value === 'object') {
        const evaluation = evaluateLease(previous.value);
        report.state = evaluation.state;
        const mayTakeover = evaluation.state === 'foreign' && takeoverExpiredLease && evaluation.expired;
        if (evaluation.state === 'foreign' && !mayTakeover) {
          report.foreignLease = {
            leaseId: previous.value.lease_id ?? null,
            hostPid: previous.value.host_pid ?? null,
            reason: evaluation.reason,
            expired: evaluation.expired,
          };
          report.errors.push('foreign-lease');
          logger('integration: 检测到另一个存活实例持有租约，不覆盖。');
          return report;
        }
        if (evaluation.state === 'stale' || mayTakeover) {
          ownedRelPaths = normalizeLeaseFiles(previous.value).map((file) => file.relPath);
          for (const rel of ownedRelPaths) {
            if (await removeManagedFile(rel)) report.removedStaleFiles.push(rel);
          }
          await removeManagedFile(MANIFEST_FILE_NAME);
          await fs.rm(leasePath, { force: true });
          report.staleLeaseCleaned = true;
          logger('integration: 清理上次异常退出遗留的失效租约。');
        } else if (evaluation.state === 'active') {
          ownedRelPaths = normalizeLeaseFiles(previous.value).map((file) => file.relPath);
        }
        // invalid：结构不对、归属不明，不删任何文件，只覆盖租约。
      } else if (!previous.ok && previous.reason === 'unreadable') {
        report.errors.push('lease-unreadable');
      }

      const sync = await syncKit(ownedRelPaths);
      report.written = sync.written;
      report.unchanged = sync.unchanged;
      report.removed = sync.removed;
      report.orphans = sync.orphans;
      if (sync.errors.length > 0) {
        report.errors.push(...sync.errors);
        return report;
      }

      const lease = buildLease(sync.files);
      await writeJsonAtomic(manifestPath, {
        schema: LEASE_SCHEMA,
        plugin_id: PLUGIN_ID,
        plugin_version: PLUGIN_VERSION,
        lease_id: lease.lease_id,
        generated_at: lease.created_at,
        files: lease.files,
      });
      await writeJsonAtomic(leasePath, lease);

      report.ok = true;
      report.state = 'active';
      report.leaseId = lease.lease_id;
      return report;
    } catch (error) {
      report.errors.push(String(error?.message ?? error));
      return report;
    }
  }

  /** 停用清理：撤销租约与托管文件；不删任何用户产物。 */
  async function deactivateCleanup() {
    const report = { ok: false, leaseRemoved: false, removedFiles: [], skipped: [], errors: [] };
    try {
      const read = await readJsonFile(leasePath);
      if (!read.ok) {
        report.ok = true;
        report.skipped.push(read.reason === 'missing' ? 'no-lease' : 'lease-unreadable');
        return report;
      }
      const evaluation = evaluateLease(read.value);
      if (evaluation.state === 'foreign') {
        report.skipped.push('foreign-lease');
        return report;
      }
      for (const file of normalizeLeaseFiles(read.value)) {
        if (await removeManagedFile(file.relPath)) report.removedFiles.push(file.relPath);
      }
      await removeManagedFile(MANIFEST_FILE_NAME);
      await fs.rm(leasePath, { force: true });
      report.leaseRemoved = true;
      await fs.rmdir(skillManagedDir).catch(() => {});
      await fs.rmdir(managedDir).catch(() => {});
      report.ok = true;
      return report;
    } catch (error) {
      report.errors.push(String(error?.message ?? error));
      return report;
    }
  }

  async function renewLease() {
    const read = await readJsonFile(leasePath);
    if (!read.ok) return { ok: false, reason: read.reason };
    const evaluation = evaluateLease(read.value);
    if (evaluation.state !== 'active') return { ok: false, reason: evaluation.state };
    const timestamp = clock();
    const lease = {
      ...read.value,
      heartbeat_at: new Date(timestamp).toISOString(),
      expires_at: new Date(timestamp + LEASE_TTL_MS).toISOString(),
    };
    await writeJsonAtomic(leasePath, lease);
    return { ok: true, leaseId: lease.lease_id, expiresAt: lease.expires_at };
  }

  /** 只读核对托管载体是否完整、是否被改过。 */
  async function verifyManagedKit(lease) {
    const files = [];
    for (const entry of normalizeLeaseFiles(lease)) {
      const target = path.join(managedDir, ...entry.relPath.split('/'));
      let present = false;
      let matches = false;
      let actualBytes = null;
      try {
        const bytes = await fs.readFile(target);
        present = true;
        actualBytes = bytes.length;
        matches = sha256Hex(bytes) === entry.sha256;
      } catch {
        present = false;
      }
      files.push({ relPath: entry.relPath, sha256: entry.sha256, bytes: entry.bytes, present, matches, actualBytes });
    }
    const manifestRead = await readJsonFile(manifestPath);
    const manifest = manifestRead.ok ? manifestRead.value : null;
    const manifestLeaseMatches = Boolean(manifest && lease && manifest.lease_id === lease.lease_id);
    return {
      managedDir,
      files,
      manifestLeaseMatches,
      complete: files.length > 0 && manifestLeaseMatches && files.every((file) => file.present && file.matches),
    };
  }

  async function callReadOnly(method, params, rpcReport) {
    if (typeof rpc !== 'function') {
      rpcReport.methods[method] = { ok: false, reason: 'rpc-unavailable' };
      return null;
    }
    try {
      const data = await rpc(method, params);
      rpcReport.methods[method] = { ok: true };
      return data;
    } catch (error) {
      const reason = String(error?.message ?? error);
      rpcReport.methods[method] = { ok: false, reason };
      rpcReport.errors.push(`${method}: ${reason}`);
      return null;
    }
  }

  function findKitSkills(records, managedHashes) {
    const exact = [];
    const byContent = [];
    for (const record of records) {
      const definition = record?.definition;
      if (!definition || definition.kind !== 'skill') continue;
      if (definition.id === SKILL_ID) {
        exact.push(record);
        continue;
      }
      const files = Array.isArray(definition.files) ? definition.files : [];
      const hit = files.some((file) => {
        if (typeof file?.content !== 'string') return false;
        try {
          const encoding = file.encoding === 'base64' ? 'base64' : 'utf8';
          return managedHashes.has(sha256Hex(Buffer.from(file.content, encoding)));
        } catch {
          return false;
        }
      });
      if (hit) byContent.push(record);
    }
    return { exact, byContent };
  }

  function recordSkillFileHash(record, filePath) {
    const files = Array.isArray(record?.definition?.files) ? record.definition.files : [];
    const file = files.find((candidate) => candidate?.path === filePath);
    if (!file || typeof file.content !== 'string') return null;
    try {
      const encoding = file.encoding === 'base64' ? 'base64' : 'utf8';
      return sha256Hex(Buffer.from(file.content, encoding));
    } catch {
      return null;
    }
  }

  function describeProvider(provider, context) {
    const { skillRecord, bindings, profiles, kit, rpcAvailable, managedSkillHash } = context;
    const definition = skillRecord?.definition ?? null;
    const skillId = definition?.id ?? null;
    const listedProviders = Array.isArray(definition?.metadata?.providers) ? definition.metadata.providers : [];
    const listedForProvider = skillId ? listedProviders.includes(provider) : false;

    const applicable = bindings.filter((record) => {
      const binding = record?.definition;
      if (!binding || binding.enabled === false || record?.archived_at) return false;
      const scope = binding.scope;
      if (!scope || typeof scope.type !== 'string') return false;
      return scope.type === 'global' || (scope.type === 'provider' && scope.target_id === provider);
    });

    const granted = skillId
      ? applicable.some((record) => Array.isArray(record.definition.allow) && record.definition.allow.includes(skillId))
      : false;
    const denied = skillId
      ? applicable.some((record) => Array.isArray(record.definition.deny) && record.definition.deny.includes(skillId))
      : false;

    const otherScopes = skillId
      ? bindings
          .filter((record) => {
            const binding = record?.definition;
            if (!binding || binding.enabled === false || record?.archived_at) return false;
            const scope = binding.scope;
            if (!scope || typeof scope.type !== 'string') return false;
            if (scope.type === 'global' || (scope.type === 'provider' && scope.target_id === provider)) return false;
            return Array.isArray(binding.allow) && binding.allow.includes(skillId);
          })
          .map((record) => ({ id: record.definition?.id ?? null, scope: record.definition?.scope ?? null }))
      : [];

    let effective;
    let note;
    if (!rpcAvailable) {
      effective = 'unknown';
      note = '只读查询不可用，无法判定这家是否已接入。';
    } else if (!skillRecord) {
      effective = 'not_registered';
      note = '注册表里没有本插件的技能条目。插件不会自动写入注册表；如需让 AI 主动使用，请在扩展页从本机文件夹导入托管目录里的 artifact-skill。';
    } else if (definition.enabled === false) {
      effective = 'registered_disabled';
      note = '技能条目存在但已停用。';
    } else if (!listedForProvider) {
      effective = 'registered_provider_not_listed';
      note = '技能条目的 metadata.providers 不含这家。';
    } else if (denied) {
      effective = 'denied';
      note = '有适用 binding 明确拒绝该技能。';
    } else if (!granted) {
      effective = 'not_granted';
      note = '技能已登记，但没有任何适用 binding 的 allow 授予它（空 allow 不授予任何东西）。';
    } else {
      effective = 'granted';
      note = '技能已登记且被适用 binding 授予；是否真正注入还取决于具体会话的 project / agent / session 作用域与该会话的禁用列表。';
    }

    const providerProfiles = profiles.filter((profile) => profile?.provider === provider && !profile?.archived_at);

    return {
      provider,
      configured: providerProfiles.length > 0,
      profiles: providerProfiles.map((profile) => ({ id: profile.id ?? null, name: profile.name ?? null })),
      skill: {
        registered: Boolean(skillRecord),
        recordId: skillId,
        revision: skillRecord?.revision ?? null,
        enabled: definition?.enabled ?? null,
        listedForProvider,
        kitMatchesManaged: Boolean(managedSkillHash && recordSkillFileHash(skillRecord, 'SKILL.md') === managedSkillHash),
      },
      bindings: {
        applicable: applicable.map((record) => ({
          id: record.definition?.id ?? null,
          scope: record.definition?.scope ?? null,
          allow: record.definition?.allow ?? [],
          deny: record.definition?.deny ?? [],
        })),
        granted,
        denied,
        otherScopes,
      },
      effective,
      carrierPath: kit.managedDir,
      note,
    };
  }

  /** 透明只读状态：给侧栏集成检查页用，绝不写任何文件。 */
  async function getProviderIntegrationStatus() {
    const generatedAt = new Date(clock()).toISOString();
    const leaseRead = await readLease();
    const lease = leaseRead.lease;
    const kit = await verifyManagedKit(lease);

    const rpcReport = { available: typeof rpc === 'function', methods: {}, errors: [] };
    const extensionRecords = await callReadOnly(READ_ONLY_METHODS.EXTENSIONS_LIST, { kind: 'skill', include_archived: false }, rpcReport);
    const bindingRecords = await callReadOnly(READ_ONLY_METHODS.EXTENSION_BINDINGS_LIST, {}, rpcReport);
    const profileRecords = await callReadOnly(READ_ONLY_METHODS.AGENT_PROFILES_LIST, {}, rpcReport);
    const pluginRecords = await callReadOnly(READ_ONLY_METHODS.PLUGINS_LIST, {}, rpcReport);

    const skills = Array.isArray(extensionRecords) ? extensionRecords : [];
    const bindings = Array.isArray(bindingRecords) ? bindingRecords : [];
    const profiles = Array.isArray(profileRecords) ? profileRecords : [];
    const pluginList = Array.isArray(pluginRecords) ? pluginRecords : [];

    const managedHashes = new Set(kit.files.map((file) => file.sha256));
    const { exact, byContent } = findKitSkills(skills, managedHashes);
    const skillRecord = exact[0] ?? byContent[0] ?? null;
    const managedSkillFile = kit.files.find((file) => file.relPath === `${SKILL_DIR_NAME}/SKILL.md`);
    const managedSkillHash = managedSkillFile?.sha256 ?? null;

    const rpcAvailable = rpcReport.available && rpcReport.methods[READ_ONLY_METHODS.EXTENSIONS_LIST]?.ok === true;

    const providers = INTEGRATION_PROVIDERS.map((provider) =>
      describeProvider(provider, { skillRecord, bindings, profiles, kit, rpcAvailable, managedSkillHash }),
    );

    const pluginRecord = pluginList.find((record) => record?.id === PLUGIN_ID) ?? null;

    return {
      generatedAt,
      plugin: { id: PLUGIN_ID, version: PLUGIN_VERSION, enabled: typeof pluginRecord?.enabled === 'boolean' ? pluginRecord.enabled : null },
      lease: {
        state: leaseRead.evaluation.state,
        reason: leaseRead.evaluation.reason,
        leaseId: lease?.lease_id ?? null,
        hostPid: lease?.host_pid ?? null,
        expiresAt: lease?.expires_at ?? null,
        expired: leaseRead.evaluation.expired === true,
      },
      managedKit: kit,
      rpc: rpcReport,
      skill: {
        id: SKILL_ID,
        registered: Boolean(skillRecord),
        recordId: skillRecord?.definition?.id ?? null,
        detectedBy: skillRecord ? (exact.length > 0 ? 'id' : 'content') : null,
        revision: skillRecord?.revision ?? null,
        enabled: skillRecord?.definition?.enabled ?? null,
        listedProviders: Array.isArray(skillRecord?.definition?.metadata?.providers)
          ? skillRecord.definition.metadata.providers
          : [],
        kitMatchesManaged: Boolean(managedSkillHash && recordSkillFileHash(skillRecord, 'SKILL.md') === managedSkillHash),
        managedSkillDir: skillManagedDir,
      },
      providers,
      requiredProviders: REQUIRED_PROVIDERS,
      notes: [
        '本模块只做只读查询：extensions.list、extension_bindings.list、agent_profiles.list、plugins.list。',
        '插件不会调用 extensions.create / extensions.update / extensions.set_providers / extensions.import_local，也不会修改用户项目文件。',
        '托管载体只在插件私有目录里；停用插件会撤销租约并删除托管文件，但不会删除用户项目内的产物文件。',
        '要让 AI 主动使用，需要用户在扩展页从本机文件夹导入托管目录里的 artifact-skill；插件不会代做这一步。',
        '若上次异常退出，可能遗留托管文件或已导入的技能条目；插件不会自动改注册表，请在扩展页手动停用。',
      ],
    };
  }

  /**
   * 生成可直接提交给 extensions.create 的技能包定义（纯函数，不发任何请求）。
   * 提交与否由用户决定；本模块不代提交。
   */
  async function buildSkillDefinition({ providers = INTEGRATION_PROVIDERS, from = 'managed' } = {}) {
    const errors = [];
    const root = from === 'source' ? skillSourceDir : skillManagedDir;
    const files = await listFilesRecursive(root).catch(() => []);
    if (files.length === 0) {
      return { ok: false, definition: null, errors: ['skill-dir-empty'] };
    }

    const seen = new Set();
    const out = [];
    let total = 0;
    for (const file of files) {
      if (!isSafeRelPath(file.relPath)) {
        errors.push(`unsafe-path:${file.relPath}`);
        continue;
      }
      const lower = file.relPath.toLowerCase();
      if (seen.has(lower)) {
        errors.push(`duplicate-path:${file.relPath}`);
        continue;
      }
      seen.add(lower);
      const bytes = await fs.readFile(file.absPath);
      if (bytes.length > SKILL_LIMITS.MAX_FILE_BYTES) {
        errors.push(`file-too-large:${file.relPath}`);
        continue;
      }
      total += bytes.length;
      out.push({ path: file.relPath, content: bytes.toString('utf8'), encoding: 'utf8' });
    }

    if (out.length > SKILL_LIMITS.MAX_FILES) errors.push('too-many-files');
    if (total > SKILL_LIMITS.MAX_BYTES) errors.push('package-too-large');
    if (!out.some((file) => file.path === 'SKILL.md' && file.content.trim().length > 0)) {
      errors.push('missing-SKILL.md');
    }

    const pathSet = new Set(out.map((file) => file.path.toLowerCase()));
    for (const file of out) {
      const segments = file.path.toLowerCase().split('/').slice(0, -1);
      for (let index = 0; index < segments.length; index += 1) {
        if (pathSet.has(segments.slice(0, index + 1).join('/'))) {
          errors.push(`path-is-parent:${file.path}`);
          break;
        }
      }
    }

    const unknownProviders = providers.filter((provider) => !INTEGRATION_PROVIDERS.includes(provider));
    if (unknownProviders.length > 0) errors.push(`unknown-provider:${unknownProviders.join(',')}`);

    if (errors.length > 0) return { ok: false, definition: null, errors };

    return {
      ok: true,
      errors: [],
      definition: {
        id: SKILL_ID,
        kind: 'skill',
        enabled: true,
        metadata: {
          name: 'CrossNode Artifact 产物选型与创作',
          description: '判断什么时候把回答做成可预览产物，并按固定文件名与指针围栏交付。',
          version: PLUGIN_VERSION,
          providers: [...providers],
          required_mcp_ids: [],
        },
        files: out,
      },
    };
  }

  return {
    startupReconcile,
    deactivateCleanup,
    getProviderIntegrationStatus,
    readLease,
    evaluateLease,
    renewLease,
    verifyManagedKit,
    buildSkillDefinition,
    paths: { dataDir, pluginDir, leasePath, managedDir, manifestPath, sourceDir, skillSourceDir, skillManagedDir },
  };
}