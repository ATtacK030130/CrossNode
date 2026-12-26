import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fail } from '../../contracts/src/index.ts';
import type { AgentProfileRecord, AgentProvider } from '../../agent-host/src/profile.ts';
import { checkNativeExecutable } from '../../agent-host/src/native-diagnostics.ts';
import { resolveAgentExecutable } from '../../agent-host/src/quota-executable.ts';
import { managedClaudeInstallation, resolveAgentExecutableUpdate } from '../../agent-host/src/agent-executable-update.ts';
import { DISCOVERY_ADAPTERS } from './agent-discovery-adapters.ts';
import { agentDiscoveryBinding } from './agent-discovery-service.ts';
import { resolveRemoteProviderExecutable } from './provider-capabilities.ts';
import type { Nodes } from './nodes.ts';
import {
  buildRegistryCheckPlan, buildUpdateCommandPlan, classifyLocalInstallation, classifyRemoteInstallation,
  compareSemver, computeInstallationCapabilities, extractSemver, fetchClaudeReleaseChannels, installationEntry,
  isBrokenProbe, isPackageOwner, makeInstallationKey, normalizePathForKey, parseGrokLeaderList,
  providerDisplayLabel, publicRegistry, resolveCommandOnPath, resolveReinstallMeta, standaloneCodexToolsRoot,
  writeClaudeUpdateChannel,
} from './agent-updates-classify.ts';
import {
  fetchAntigravityReleaseChannels, fetchNpmDistTags, inspectGitSourceRepo, installMinimaxPrefixRelease,
  installStandaloneCodexVersion, queryGrokReleaseChannels, readGrokConfiguredChannel, resolveGrokHome,
  updateGitSourceRepo,
} from './agent-updates-providers.ts';
import type {
  AgentUpdateBlocker, AgentUpdateChannel, AgentUpdateInstallation, AgentUpdateJob, AgentUpdateJobItem,
  AgentUpdateLastKnownMeta, AgentUpdateLastResult, InstallationClassification, RemoteAgentUpdater,
  RemoteCheckItemResult, RemoteCheckNodeResult, RemoteInspectTarget, RemoteUpdateTargetResult,
} from './agent-updates-types.ts';

export const AGENT_UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_JOB_LOG_CHARS = 65536;
const MAX_JOBS_RETAINED = 24;
const CHECK_TIMEOUT_MS = 20000;
const UPDATE_TIMEOUT_MS = 5 * 60 * 1000;

interface StoredUpdateRecord extends Pick<AgentUpdateInstallation,
  'current_version' | 'latest_version' | 'update_available' | 'health' | 'check_status' | 'checked_at' |
  'check_error' | 'last_update_result'> {
  last_known_meta: AgentUpdateLastKnownMeta | null;
  classification?: InstallationClassification;
  resolved_path?: string | null;
  channel_versions?: Record<string, string> | null;
  source_branch?: string | null;
  source_commit?: string | null;
  source_remote_commit?: string | null;
  source_dirty?: boolean | null;
}

export interface CommandRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  error?: string | null;
}

export interface ExternalProcessMatch {
  pid: number;
  name: string;
  detail: string;
}

export interface AgentUpdatesHooks {
  listProfiles: () => AgentProfileRecord[];
  assertAppUpdateAvailable: () => void;
  listActiveBlockers: (nodeId: string, provider: AgentProvider, profileIds: readonly string[]) => AgentUpdateBlocker[];
  drainLocalProvider?: (provider: AgentProvider, profileIds: readonly string[]) => Promise<void>;
  drainProvider?: (nodeId: string, provider: AgentProvider, profileIds: readonly string[]) => Promise<void>;
  remoteUpdater?: RemoteAgentUpdater;
  invalidateCachesAfterUpdate: (profiles: readonly AgentProfileRecord[]) => Promise<void>;
  onEvent?: (kind: string, payload: Record<string, unknown>) => void;
  now?: () => number;
  platform?: NodeJS.Platform;
  runCommand?: (options: {
    executable: string;
    args: string[];
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
  }) => Promise<CommandRunResult>;
  probeVersion?: (profile: AgentProfileRecord, signal?: AbortSignal) => Promise<{
    available: boolean;
    version: string | null;
    reason: string | null;
  }>;
  scanExternalProcesses?: (target: {
    provider: AgentProvider;
    resolvedPath: string | null;
    executable: string | null;
    installDir: string | null;
    packageName: string | null;
  }) => Promise<ExternalProcessMatch[]>;
  fetchClaudeReleaseChannels?: () => Promise<{ channels: Record<string, string>; error: string | null }>;
  fetchNpmDistTags?: typeof fetchNpmDistTags;
  fetchAntigravityReleaseChannels?: typeof fetchAntigravityReleaseChannels;
  updateProfileExecutable?: (profileIds: readonly string[], nextExecutable: string) => Promise<void> | void;
}

interface InternalInstallation extends RemoteInspectTarget {
  node_id: string;
  node_name: string;
  platform: NodeJS.Platform;
  binding: string | null;
  resolved_path: string | null;
  classification: InstallationClassification;
  channel_versions?: Record<string, string> | null;
  source_branch?: string | null;
  source_commit?: string | null;
  source_remote_commit?: string | null;
  source_dirty?: boolean | null;
  profileRecords: AgentProfileRecord[];
}

const ADAPTER_BY_PROVIDER = new Map(DISCOVERY_ADAPTERS.map((adapter) => [adapter.provider, adapter]));
const CMD_SHELL_META = /[&|<>^%\r\n";]/;

function sanitizeLogChunk(text: string): string {
  return text
    .replace(/(?:Bearer|token|password|secret|api[_-]?key)[=:\s]+\S+/gi, '[REDACTED]')
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1[REDACTED]@')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

function appendBoundedLog(current: string, chunk: string): string {
  const combined = current + sanitizeLogChunk(chunk);
  if (combined.length <= MAX_JOB_LOG_CHARS) return combined;
  return '…[truncated]\n' + combined.slice(combined.length - MAX_JOB_LOG_CHARS + 14);
}

function stripEnvCaseInsensitive(source: NodeJS.ProcessEnv, stripKeys?: readonly string[]): NodeJS.ProcessEnv {
  if (!stripKeys?.length) return { ...source };
  const blocked = new Set(stripKeys.map((k) => k.toUpperCase()));
  const next: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (blocked.has(key.toUpperCase())) continue;
    next[key] = value;
  }
  return next;
}

function quoteCmdArg(arg: string): string {
  if (CMD_SHELL_META.test(arg)) {
    fail('INVALID_REQUEST', 'Update command argument contains disallowed shell characters.');
  }
  return /[\s()]/.test(arg) ? `"${arg}"` : arg;
}

function defaultRunCommand(options: Parameters<NonNullable<AgentUpdatesHooks['runCommand']>>[0]): Promise<CommandRunResult> {
  return new Promise((resolve) => {
    const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(options.executable);
    let spawnExe = options.executable;
    let spawnArgs = options.args;
    if (isWinCmd) {
      const line = [quoteCmdArg(options.executable), ...options.args.map(quoteCmdArg)].join(' ');
      spawnExe = process.env.ComSpec || 'cmd.exe';
      spawnArgs = ['/d', '/v:off', '/s', '/c', `"${line}"`];
    }
    const child = spawn(spawnExe, spawnArgs, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      ...(isWinCmd ? { windowsVerbatimArguments: true } : {}),
    });
    let stdout = '';
    let stderr = '';
    const finish = (result: CommandRunResult) => {
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish({ exitCode: null, stdout, stderr, timedOut: true, error: 'COMMAND_TIMED_OUT' });
    }, options.timeoutMs);
    timer.unref?.();
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-MAX_JOB_LOG_CHARS);
      options.onOutput?.(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_JOB_LOG_CHARS);
      options.onOutput?.(chunk);
    });
    child.once('error', (error) => finish({ exitCode: 1, stdout, stderr, error: error.message }));
    child.once('close', (code) => finish({ exitCode: code, stdout, stderr }));
  });
}

async function defaultScanWindowsExternalProcesses(target: { resolvedPath: string | null }): Promise<ExternalProcessMatch[]> {
  const file = target.resolvedPath;
  if (process.platform !== 'win32' || !file) return [];
  const name = path.win32.basename(file, path.win32.extname(file));
  const result = await defaultRunCommand({
    executable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command',
      'Get-Process -Name $env:CN_TARGET_NAME -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:CN_TARGET_EXE } | ForEach-Object { $_.Id }'],
    env: { ...process.env, CN_TARGET_NAME: name, CN_TARGET_EXE: path.win32.normalize(file) },
    timeoutMs: 8000,
  });
  if (result.exitCode !== 0) return [];
  return result.stdout.trim().split(/\s+/).map(Number).filter((pid) => pid > 0)
    .map((pid) => ({ pid, name, detail: `${name} (PID ${pid})` }));
}

function remoteTarget(target: InternalInstallation): RemoteInspectTarget {
  const { installation_key, provider, executable, executable_args, config_dir } = target;
  return { installation_key, provider, executable, executable_args, ...(config_dir ? { config_dir } : {}) };
}

function metaFor(classification: InstallationClassification): AgentUpdateLastKnownMeta {
  const { owner, package_name, install_dir, registry, dist_tag, update_executable } = classification;
  return { owner, package_name, install_dir, registry, dist_tag, update_executable, verified: true };
}

function versionAvailable(current: string | null, latest: string | null): boolean | null {
  const comparison = compareSemver(current, latest);
  return comparison === null ? null : comparison < 0;
}

function emptyCheck(): StoredUpdateRecord {
  return { current_version: null, latest_version: null, update_available: null,
    health: 'unknown', check_status: 'unchecked', checked_at: null, check_error: null,
    last_update_result: null, last_known_meta: null, channel_versions: null,
    source_branch: null, source_commit: null, source_remote_commit: null, source_dirty: null };
}

export class AgentUpdates {
  private db: DatabaseSync;
  private nodes: Nodes;
  private hooks: AgentUpdatesHooks;
  private now: () => number;
  private platform: NodeJS.Platform;
  private jobs = new Map<string, AgentUpdateJob>();
  private activeInstallations = new Set<string>();
  private activeRuntimeKeys = new Map<string, readonly string[]>();
  private nodeQueues = new Map<string, Promise<void>>();
  private runningJobs = new Set<Promise<void>>();
  private checkTokens = new Map<string, symbol>();
  private closing = false;

  constructor(db: DatabaseSync, nodes: Nodes, hooks: AgentUpdatesHooks) {
    this.db = db;
    this.nodes = nodes;
    this.hooks = hooks;
    this.now = hooks.now ?? Date.now;
    this.platform = hooks.platform ?? process.platform;
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_update_checks(
      installation_key TEXT PRIMARY KEY, node_id TEXT NOT NULL, provider TEXT NOT NULL,
      record_json TEXT NOT NULL, checked_at INTEGER NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_update_jobs(
      id TEXT PRIMARY KEY, state TEXT NOT NULL, job_json TEXT NOT NULL
    )`);
    for (const row of db.prepare('SELECT job_json FROM agent_update_jobs ORDER BY rowid').all()) {
      let job: AgentUpdateJob;
      try { job = JSON.parse(String(row.job_json)); } catch { continue; }
      if (!job?.id || !Array.isArray(job.items)) continue;
      this.jobs.set(job.id, job);
      if (job.state !== 'running') continue;
      job.state = 'uncertain';
      job.finished_at = job.updated_at = this.isoNow();
      for (const item of job.items) {
        if (item.finished_at) continue;
        item.finished_at = job.finished_at;
        if (item.status === 'queued') {
          item.status = 'cancelled';
          item.message = '重启前未开始，已取消排队。';
          continue;
        }
        item.status = 'uncertain';
        item.message = '更新过程中服务重启，请重新检查当前版本。';
        const stored = this.readStored(item.installation_key);
        this.writeStored(item, { ...stored, check_status: 'error', check_error: item.message,
          last_update_result: { status: 'uncertain', from_version: item.from_version,
            to_version: null, message: item.message, finished_at: item.finished_at } });
      }
      this.saveJob(job);
    }
    this.trimJobs();
  }

  private isoNow() { return new Date(this.now()).toISOString(); }

  get activeCount(): number {
    return [...this.jobs.values()].filter((job) => job.state === 'running').length;
  }

  isRuntimeBusy(nodeId: string, provider: string, profileId?: string): boolean {
    const profiles = this.activeRuntimeKeys.get(`${nodeId}\0${provider}`);
    return !!profiles && (!profileId || profiles.includes(profileId));
  }

  private emit(kind: string, payload: Record<string, unknown>) {
    try { this.hooks.onEvent?.(kind, payload); } catch { /* Notifications are best effort. */ }
  }

  private saveJob(job: AgentUpdateJob) {
    this.db.prepare(`INSERT INTO agent_update_jobs(id,state,job_json) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET state=excluded.state, job_json=excluded.job_json`)
      .run(job.id, job.state, JSON.stringify(job));
  }

  private trimJobs() {
    for (const [id, job] of this.jobs) {
      if (this.jobs.size <= MAX_JOBS_RETAINED) break;
      if (job.state === 'running') continue;
      this.db.prepare('DELETE FROM agent_update_jobs WHERE id=?').run(id);
      this.jobs.delete(id);
    }
  }

  private touch(job: AgentUpdateJob, item?: AgentUpdateJobItem) {
    job.updated_at = this.isoNow();
    this.saveJob(job);
    this.emit('agent_update.changed', { job_id: job.id, state: job.state,
      ...(item ? { installation_key: item.installation_key, status: item.status } : {}) });
  }

  private readStored(key: string): StoredUpdateRecord {
    const row = this.db.prepare('SELECT record_json FROM agent_update_checks WHERE installation_key=?').get(key);
    if (row) {
      try {
        const record = JSON.parse(String(row.record_json)) as StoredUpdateRecord;
        if (!record.check_status && record.health === 'broken' &&
            (record.check_error === 'EXECUTABLE_CHECK_FAILED' || !isBrokenProbe(record.check_error))) {
          // Old EXECUTABLE_CHECK_FAILED included timeout/cancellation. Keep recovery metadata for a fresh probe.
          record.health = 'unknown';
        }
        return { ...emptyCheck(), ...record, check_status: record.check_status ?? (record.check_error ? 'error' : 'unchecked') };
      } catch { /* An unreadable cache is a miss. */ }
    }
    return emptyCheck();
  }

  private writeStored(target: Pick<InternalInstallation, 'installation_key' | 'node_id' | 'provider'>, record: StoredUpdateRecord) {
    this.db.prepare(`INSERT INTO agent_update_checks(installation_key,node_id,provider,record_json,checked_at,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(installation_key) DO UPDATE SET
        record_json=excluded.record_json, checked_at=excluded.checked_at, updated_at=excluded.updated_at`)
      .run(target.installation_key, target.node_id, target.provider, JSON.stringify(record),
        record.checked_at ? Date.parse(record.checked_at) : 0, this.isoNow());
  }

  private async resolveLocalExecutablePath(profile: AgentProfileRecord): Promise<string | null> {
    const raw = resolveAgentExecutable(profile, { platform: this.platform })?.trim() || ADAPTER_BY_PROVIDER.get(profile.provider)?.binaries[0];
    if (!raw) return null;
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    if (!paths.isAbsolute(raw)) return (await resolveCommandOnPath(raw, this.platform)) ?? raw;
    const updated = await resolveAgentExecutableUpdate({ provider: profile.provider, executable: raw,
      executable_args: profile.executable_args }, { platform: this.platform });
    return updated.executable;
  }

  private readCachedDiscoveryVersion(item: InternalInstallation): string | null {
    const { binding, platform, node_id, provider } = item;
    const entry = installationEntry(item.resolved_path ?? item.executable, item.executable_args);
    if (!binding || !entry) return null;
    const normalized = normalizePathForKey(entry, platform);
    try {
      const rows = this.db.prepare(`SELECT candidate_json FROM agent_discovery_installations
        WHERE binding=? ORDER BY last_seen_at DESC`).all(binding);
      for (const row of rows) {
        const candidate = JSON.parse(String(row.candidate_json));
        if (candidate.node_id !== node_id || candidate.provider !== provider || !candidate.version) continue;
        const candidateEntry = installationEntry(candidate.executable, candidate.executable_args ?? []);
        if ([candidateEntry, ...(candidate.detected_paths ?? [])].some((p) => normalizePathForKey(p, platform) === normalized)) {
          return extractSemver(candidate.version);
        }
      }
    } catch { /* Discovery has its own optional cache. */ }
    return null;
  }

  private binding(nodeId: string): string | null {
    try { return agentDiscoveryBinding(this.nodes, nodeId); } catch { return null; }
  }

  private async collectInstallations(nodeFilter?: string, providerFilter?: AgentProvider): Promise<InternalInstallation[]> {
    const profiles = this.hooks.listProfiles().filter((p) => !p.archived_at && (!nodeFilter || p.node_id === nodeFilter) &&
      (!providerFilter || p.provider === providerFilter));
    const groups = new Map<string, InternalInstallation>();
    for (const profile of profiles) {
      const { node_id, provider, executable_args } = profile;
      const local = node_id === 'local';
      const binding = this.binding(node_id);
      let node_name = node_id;
      let platform: NodeJS.Platform = local ? this.platform : 'linux';
      let executable = profile.executable ?? null;
      if (!local) {
        try {
          const config = this.nodes.config(node_id);
          node_name = config.name || node_id;
          platform = config.remote_platform === 'windows' ? 'win32' : 'linux';
          executable ||= resolveRemoteProviderExecutable(provider, config) ?? null;
        } catch { /* An offline profile is still listed. */ }
      }
      const resolved = local ? await this.resolveLocalExecutablePath(profile) : executable;
      const configDir = profile.native_config?.kind === 'claude' ? profile.native_config.config_dir : null;
      const entry = installationEntry(resolved ?? executable, executable_args);
      const classification = local ? await classifyLocalInstallation({ provider, executable, executableArgs: executable_args,
        resolvedPath: resolved, platform, configDir }) : classifyRemoteInstallation(entry);
      const managed = provider === 'claude' && entry ? managedClaudeInstallation(entry, platform) : null;
      const codexRoot = provider === 'codex' && classification.owner === 'standalone_versioned'
        ? standaloneCodexToolsRoot(entry, platform) : null;
      const codexCanonical = codexRoot ? (platform === 'win32' ? path.win32 : path.posix).join(codexRoot, 'codex-cli') : null;
      const canonical = managed?.stableExecutable ?? codexCanonical ?? classification.update_executable ?? entry ?? provider;
      const key = makeInstallationKey(node_id, provider, local ? canonical : `${binding ?? ''}\0${canonical}`, platform);
      const existing = groups.get(key);
      if (existing) {
        existing.profileRecords.push(profile);
        if (!existing.config_dir && configDir) existing.config_dir = configDir;
        continue;
      }
      const cached = local ? null : this.readStored(key);
      groups.set(key, { installation_key: key, node_id, node_name, binding, platform, provider,
        executable, executable_args: [...executable_args], config_dir: configDir, resolved_path: cached?.resolved_path ?? resolved,
        classification: cached?.classification ?? classification, channel_versions: cached?.channel_versions ?? null,
        source_branch: cached?.source_branch ?? null, source_commit: cached?.source_commit ?? null,
        source_remote_commit: cached?.source_remote_commit ?? null, source_dirty: cached?.source_dirty ?? null,
        profileRecords: [profile] });
    }
    return [...groups.values()].sort((a, b) => Number(b.node_id === 'local') - Number(a.node_id === 'local') ||
      a.node_name.localeCompare(b.node_name) || a.provider.localeCompare(b.provider) || a.installation_key.localeCompare(b.installation_key));
  }

  private hydrateInstallation(item: InternalInstallation): AgentUpdateInstallation {
    const stored = this.readStored(item.installation_key);
    const { classification, node_id, node_name, resolved_path } = item;
    // A dangling POSIX npm bin may now look like an ordinary standalone executable.
    const recovery = stored.health === 'broken' && stored.last_known_meta && isPackageOwner(stored.last_known_meta.owner) &&
      (classification.owner === 'unknown' || classification.owner === 'native_self_updater') ? stored.last_known_meta : null;
    const owner = recovery?.owner ?? classification.owner;
    const packageName = recovery?.package_name ?? classification.package_name;
    const installDir = recovery?.install_dir ?? classification.install_dir;
    const canRepairPackage = isPackageOwner(owner) && !!packageName && !!installDir;
    const canRebuildSource = owner === 'source_checkout' && classification.capability === 'auto_update' && !!installDir;
    const canReinstall = (stored.health === 'broken' && (canRepairPackage || canRebuildSource))
      || (canRebuildSource && stored.source_dirty !== true
        && (stored.last_update_result?.status === 'failed' || stored.last_update_result?.status === 'uncertain'));
    const channelVersions = stored.channel_versions ?? item.channel_versions ?? null;
    const effectiveClassification = recovery
      ? { ...classification, owner, package_name: packageName, capability: 'unsupported' as const }
      : { ...classification, owner, package_name: packageName };
    const { supported_channels, supports_version_pin } = computeInstallationCapabilities(
      item.provider,
      effectiveClassification,
      channelVersions,
    );
    return {
      ...remoteTarget(item), node_id, node_name, resolved_path, ...classification,
      owner, package_name: packageName, install_dir: recovery?.install_dir ?? classification.install_dir,
      ...(recovery ? { capability: 'unsupported' as const, check_mode: 'npm_registry' as const, update_executable: null } : {}),
      registry: publicRegistry(recovery?.registry ?? classification.registry),
      dist_tag: classification.dist_tag ?? (stored.classification?.owner === owner ? stored.classification.dist_tag : null),
      channel_versions: channelVersions,
      supported_channels,
      supports_version_pin,
      source_branch: stored.source_branch ?? item.source_branch ?? null,
      source_commit: stored.source_commit ?? item.source_commit ?? null,
      source_remote_commit: stored.source_remote_commit ?? item.source_remote_commit ?? null,
      source_dirty: stored.source_dirty ?? item.source_dirty ?? null,
      provider_label: providerDisplayLabel(item.provider), profiles: item.profileRecords.map(({ id, name }) => ({ id, name })),
      current_version: stored.current_version ?? this.readCachedDiscoveryVersion(item),
      latest_version: stored.latest_version, update_available: stored.update_available, health: stored.health,
      check_status: stored.check_status, checked_at: stored.checked_at, check_error: stored.check_error,
      last_update_result: stored.last_update_result, can_reinstall: canReinstall,
      updating: this.activeInstallations.has(item.installation_key),
    };
  }

  async inventory(options: { node_id?: string } = {}) {
    const items = await this.collectInstallations(options.node_id);
    const jobs = [...this.jobs.values()].reverse().filter((job) => !options.node_id || job.items.some((it) => it.node_id === options.node_id));
    const active_jobs = jobs.filter((job) => job.state === 'running');
    return { installations: items.map((item) => this.hydrateInstallation(item)), active_jobs: structuredClone(active_jobs),
      active_job: structuredClone(active_jobs[0] ?? null), latest_job: structuredClone(jobs[0] ?? null) };
  }

  private async runVersionProbe(target: InternalInstallation) {
    const profile = target.profileRecords[0]!;
    const executable = target.resolved_path ?? profile.executable;
    const effectiveProfile = { ...profile, executable };
    if (this.hooks.probeVersion) return this.hooks.probeVersion(effectiveProfile);
    if (this.platform === 'win32' && executable && /\.(?:cmd|bat)$/i.test(executable)) {
      const env = { ...process.env };
      if (profile.provider === 'antigravity') env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
      if (profile.provider === 'claude') env.DISABLE_AUTOUPDATER = '1';
      if (profile.provider === 'minimax') {
        env.MCODE_DISABLE_TELEMETRY = '1';
        env.DO_NOT_TRACK = '1';
      }
      const res = await defaultRunCommand({ executable, args: [...profile.executable_args, '--version'], env, timeoutMs: 12000 });
      const version = extractSemver(res.stdout) ?? extractSemver(res.stderr);
      return { available: res.exitCode === 0 && !!version, version,
        reason: res.timedOut ? 'EXECUTABLE_CHECK_TIMEOUT' : res.exitCode !== 0 ? 'EXECUTABLE_CHECK_FAILED' : version ? null : 'VERSION_UNRECOGNIZED' };
    }
    // Version probes never require API credentials; passing process.env avoids ENVIRONMENT_UNAVAILABLE crashes.
    return checkNativeExecutable(effectiveProfile, { environment: process.env, timeoutMs: 12000 });
  }

  private async queryLatest(classification: InstallationClassification, target?: Pick<InternalInstallation, 'resolved_path' | 'provider'>) {
    const runner = this.hooks.runCommand ?? defaultRunCommand;
    let distTag = classification.dist_tag;
    let latest: string | null = null;
    let available: boolean | null = null;
    let error: string | null = null;
    let channelVersions: Record<string, string> | null = null;
    let sourceBranch: string | null = null;
    let sourceCommit: string | null = null;
    let sourceRemoteCommit: string | null = null;
    let sourceDirty: boolean | null = null;
    if (classification.check_mode === 'npm_registry') {
      if (classification.package_name && !this.hooks.runCommand) {
        const httpFetcher = this.hooks.fetchNpmDistTags ?? fetchNpmDistTags;
        const httpRes = await httpFetcher(classification.package_name, {
          registry: classification.registry,
          timeoutMs: CHECK_TIMEOUT_MS,
        });
        if (Object.keys(httpRes.channels).length) {
          channelVersions = httpRes.channels;
          const tag = distTag || 'latest';
          latest = httpRes.channels[tag] ?? httpRes.channels.latest ?? null;
          if (latest) distTag = httpRes.channels[tag] ? tag : 'latest';
        }
      } else if (classification.package_name && this.hooks.fetchNpmDistTags) {
        const httpRes = await this.hooks.fetchNpmDistTags(classification.package_name, {
          registry: classification.registry,
          timeoutMs: CHECK_TIMEOUT_MS,
        });
        if (Object.keys(httpRes.channels).length) {
          channelVersions = httpRes.channels;
          const tag = distTag || 'latest';
          latest = httpRes.channels[tag] ?? httpRes.channels.latest ?? null;
          if (latest) distTag = httpRes.channels[tag] ? tag : 'latest';
        }
      }
      if (!latest) {
        const plan = buildRegistryCheckPlan(classification, this.platform);
        const result = plan && await runner({ ...plan, timeoutMs: CHECK_TIMEOUT_MS });
        if (result?.exitCode === 0) latest = extractSemver(result.stdout);
        if (!latest) error = result?.timedOut ? '查询版本超时，请重试。' : '无法从安装源获取版本，请检查包管理器及网络后重试。';
      }
    } else if (classification.check_mode === 'grok_cli_json' && classification.update_executable) {
      const executable = classification.update_executable;
      const grokHome = await resolveGrokHome(executable, this.platform);
      const configuredChannel = await readGrokConfiguredChannel(grokHome, this.platform);
      const preferred = distTag ?? configuredChannel;
      const res = await queryGrokReleaseChannels({
        executable,
        grokHome,
        preferredChannel: preferred,
        runCommand: runner,
        timeoutMs: CHECK_TIMEOUT_MS,
      });
      channelVersions = Object.keys(res.channels).length ? res.channels : null;
      distTag = res.activeChannel;
      latest = res.latestVersion;
      available = res.updateAvailable;
      if (!latest && res.error) error = res.error;
    } else if (classification.check_mode === 'claude_native_release') {
      const fetcher = this.hooks.fetchClaudeReleaseChannels ?? fetchClaudeReleaseChannels;
      const res = await fetcher();
      channelVersions = Object.keys(res.channels).length ? res.channels : null;
      const channel = distTag === 'stable' ? 'stable' : 'latest';
      distTag = channel;
      latest = res.channels[channel] ?? res.channels.latest ?? null;
      if (!latest && res.error) error = res.error;
    } else if (classification.check_mode === 'antigravity_release') {
      const fetcher = this.hooks.fetchAntigravityReleaseChannels ?? fetchAntigravityReleaseChannels;
      const res = await fetcher({ executablePath: target?.resolved_path ?? classification.update_executable });
      channelVersions = Object.keys(res.channels).length ? res.channels : null;
      distTag = 'stable';
      latest = res.channels.stable ?? res.channels.latest ?? null;
      if (!latest && res.error) error = res.error;
    } else if (classification.check_mode === 'git_source' && classification.install_dir) {
      const res = await inspectGitSourceRepo({
        installDir: classification.install_dir,
        runCommand: runner,
        timeoutMs: CHECK_TIMEOUT_MS,
      });
      sourceBranch = res.upstream ?? res.branch;
      sourceCommit = res.localCommit;
      sourceRemoteCommit = res.remoteCommit;
      sourceDirty = res.dirty;
      available = res.updateAvailable;
      if (res.error) error = res.error;
    }
    return {
      latest, available, error, distTag, channelVersions,
      sourceBranch, sourceCommit, sourceRemoteCommit, sourceDirty,
    };
  }

  private async checkLocal(target: InternalInstallation): Promise<RemoteCheckItemResult> {
    const probe = await this.runVersionProbe(target);
    const current = probe.available ? probe.version : null;
    const query = await this.queryLatest(target.classification, target).catch(() => ({
      latest: null, available: null, error: '查询版本失败，请检查更新源后重试。', distTag: target.classification.dist_tag,
      channelVersions: null, sourceBranch: null, sourceCommit: null, sourceRemoteCommit: null, sourceDirty: null,
    }));
    return { installation_key: target.installation_key, resolved_path: target.resolved_path,
      classification: target.classification, current_version: current, latest_version: query.latest,
      update_available: query.available ?? versionAvailable(current, query.latest), dist_tag: query.distTag,
      channel_versions: query.channelVersions,
      source_branch: query.sourceBranch, source_commit: query.sourceCommit,
      source_remote_commit: query.sourceRemoteCommit, source_dirty: query.sourceDirty,
      available: probe.available, probe_reason: probe.reason, check_error: query.error };
  }

  private saveCheck(target: InternalInstallation, result: RemoteCheckItemResult | undefined, node: RemoteCheckNodeResult) {
    const stored = this.readStored(target.installation_key);
    const current = result?.available ? result.current_version : null;
    const error = result ? (!current ? result.probe_reason ?? '无法读取当前版本。' : result.check_error)
      : node.error ?? '节点未返回检查结果。';
    if (result) {
      const classification = { ...result.classification, dist_tag: result.dist_tag ?? result.classification.dist_tag };
      stored.classification = classification;
      stored.resolved_path = result.resolved_path ?? stored.resolved_path;
      if (result.channel_versions !== undefined) stored.channel_versions = result.channel_versions;
      if (result.source_branch !== undefined) stored.source_branch = result.source_branch;
      if (result.source_commit !== undefined) stored.source_commit = result.source_commit;
      if (result.source_remote_commit !== undefined) stored.source_remote_commit = result.source_remote_commit;
      if (result.source_dirty !== undefined) stored.source_dirty = result.source_dirty;
      if (classification.capability === 'auto_update' && (current || isPackageOwner(classification.owner))) {
        stored.last_known_meta = metaFor(classification);
      }
      if (current) {
        stored.current_version = current;
        stored.health = 'ok';
      } else if (isBrokenProbe(result.probe_reason)) stored.health = 'broken';
      if (!error || result.latest_version || result.update_available !== null) {
        stored.latest_version = result.latest_version;
        stored.update_available = result.update_available;
      } else stored.update_available = null;
    }
    stored.check_status = node.offline ? 'offline' : error ? 'error' : 'ok';
    stored.check_error = error ? sanitizeLogChunk(error).slice(0, 320) : null;
    if (stored.check_status === 'ok' && current) {
      stored.checked_at = this.isoNow();
      if (stored.last_update_result?.status === 'uncertain') {
        const previous = stored.last_update_result.from_version;
        stored.last_update_result = { ...stored.last_update_result, status: previous && current !== previous ? 'updated' : 'up_to_date',
          to_version: current, message: `复测确认当前版本为 ${current}。` };
      }
    }
    this.writeStored(target, stored);
  }

  async check(options: { installation_key?: string; node_id?: string; force?: boolean } = {}) {
    const items = await this.collectInstallations(options.node_id);
    const targets = items.filter((t) => !options.installation_key || t.installation_key === options.installation_key);
    if (options.installation_key && !targets.length) fail('NOT_FOUND', 'Agent installation not found.');
    const token = Symbol();
    const batches = new Map<string, InternalInstallation[]>();
    for (const target of targets) {
      const key = target.installation_key;
      if (this.activeInstallations.has(key)) continue;
      const stored = this.readStored(key);
      const age = this.now() - Date.parse(stored.checked_at ?? '');
      if (!options.force && stored.check_status === 'ok' && age >= 0 && age < AGENT_UPDATE_CHECK_TTL_MS) continue;
      this.checkTokens.set(key, token);
      const batchKey = target.node_id === 'local' ? key : target.node_id;
      const batch = batches.get(batchKey) ?? [];
      batch.push(target);
      batches.set(batchKey, batch);
    }
    const queue = [...batches.values()];
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length && !this.closing) {
        const batch = queue.shift()!;
        const first = batch[0]!;
        const local = first.node_id === 'local';
        let node: RemoteCheckNodeResult;
        try {
          node = local ? { ok: true, items: [await this.checkLocal(first)] }
            : await this.hooks.remoteUpdater?.checkNode(first.node_id, batch.map(remoteTarget)) ??
              { ok: false, offline: true, items: [], error: '未连接远端更新服务，请检查节点连接。' };
        } catch {
          node = { ok: false, offline: !local, items: [], error: local ? '检查未完成，请重试。' : '节点连接中断，请重新检查。' };
        }
        for (const target of batch) {
          const key = target.installation_key;
          // A newer check or a write owns the result now, even if it has already finished.
          if (this.checkTokens.get(key) !== token) continue;
          this.checkTokens.delete(key);
          if (!this.closing) this.saveCheck(target, node.items.find((item) => item.installation_key === key), node);
        }
      }
    }));
    this.emit('agent_update.changed', { action: 'checked', installation_key: options.installation_key ?? null, node_id: options.node_id ?? null });
    const refreshed = await this.inventory({ node_id: options.node_id });
    return { installations: refreshed.installations, checked_at: this.isoNow() };
  }

  get(jobId: string): AgentUpdateJob {
    const job = this.jobs.get(jobId);
    if (!job) fail('NOT_FOUND', 'Agent update job not found.');
    return structuredClone(job);
  }

  cancel(jobId: string): AgentUpdateJob {
    const job = this.jobs.get(jobId);
    if (!job) fail('NOT_FOUND', 'Agent update job not found.');
    if (job.state === 'running') {
      for (const item of job.items) {
        if (item.status !== 'queued') continue;
        item.status = 'cancelled';
        item.finished_at = this.isoNow();
        item.message = '已取消排队，未执行更新。';
      }
      if (job.items.every((item) => item.status === 'cancelled')) {
        job.state = 'cancelled';
        job.finished_at = this.isoNow();
      }
      this.touch(job);
    }
    return structuredClone(job);
  }

  async start(options: {
    installation_keys: string[];
    skip_busy?: boolean;
    reinstall?: boolean;
    target_channel?: AgentUpdateChannel;
    target_version?: string;
  }): Promise<AgentUpdateJob> {
    if (this.closing) fail('BUSY', 'Coordinator is shutting down.');
    this.hooks.assertAppUpdateAvailable();
    const targetChannel = options.target_channel ?? null;
    const targetVersion = options.target_version?.trim() || null;
    if (targetVersion && targetVersion !== extractSemver(targetVersion)) {
      fail('INVALID_REQUEST', '目标版本号格式无效，请使用标准版本号（例如 2.1.354）。');
    }
    const uniqueKeys = [...new Set(options.installation_keys)];
    if ((targetChannel || targetVersion) && uniqueKeys.length !== 1) {
      fail('INVALID_REQUEST', '指定通道或目标版本时一次只能更新单个安装项。');
    }
    const byKey = new Map((await this.collectInstallations()).map((item) => [item.installation_key, item]));
    const targets = uniqueKeys.map((key) => {
      const target = byKey.get(key);
      if (!target) fail('NOT_FOUND', `Agent installation "${key}" was not found.`);
      const hydrated = this.hydrateInstallation(target);
      if (hydrated.capability !== 'auto_update' && !(options.reinstall && hydrated.can_reinstall)) {
        fail('UNSUPPORTED', `${hydrated.provider_label} (${hydrated.owner}) does not support managed updates.`);
      }
      if (targetChannel && !(hydrated.supported_channels ?? []).includes(targetChannel)) {
        fail('UNSUPPORTED', `${hydrated.provider_label} (${hydrated.owner}) 不支持切换至 ${targetChannel} 通道。`);
      }
      if (targetVersion && !hydrated.supports_version_pin) {
        fail('UNSUPPORTED', `${hydrated.provider_label} (${hydrated.owner}) 不支持指定版本号安装。`);
      }
      return target;
    });
    if (this.closing) fail('BUSY', 'Coordinator is shutting down.');
    const now = this.isoNow();
    const job: AgentUpdateJob = {
      id: `agupd_${randomUUID().replaceAll('-', '').slice(0, 16)}`, state: 'running',
      reinstall: !!options.reinstall, skip_busy: options.skip_busy ?? true,
      ...(targetChannel ? { target_channel: targetChannel } : {}),
      ...(targetVersion ? { target_version: targetVersion } : {}),
      created_at: now, updated_at: now, finished_at: null,
      items: targets.map((target) => {
        const h = this.hydrateInstallation(target);
        const plannedVersion = targetVersion ?? (targetChannel ? h.channel_versions?.[targetChannel] ?? null : h.latest_version);
        return { installation_key: target.installation_key, node_id: target.node_id, node_name: target.node_name,
          provider: target.provider, provider_label: h.provider_label, status: 'queued', from_version: h.current_version,
          to_version: null, target_version: plannedVersion, broken: h.health === 'broken', blockers: [], message: null,
          log: '', started_at: null, finished_at: null };
      }),
    };
    this.saveJob(job);
    this.jobs.set(job.id, job);
    this.trimJobs();
    this.emit('agent_update.changed', { job_id: job.id, state: job.state });
    const running = this.runJob(job, targets).catch(() => {
      // A storage failure must not leave the in-memory job running or replay a dispatched write.
      job.state = 'uncertain';
      job.finished_at = job.updated_at = this.isoNow();
      this.emit('agent_update.changed', { job_id: job.id, state: job.state });
    }).finally(() => this.runningJobs.delete(running));
    this.runningJobs.add(running);
    return structuredClone(job);
  }

  private async runJob(job: AgentUpdateJob, targets: InternalInstallation[]) {
    const groups = new Map<string, number[]>();
    targets.forEach(({ node_id }, i) => {
      const indices = groups.get(node_id) ?? [];
      indices.push(i);
      groups.set(node_id, indices);
    });
    const executions = [...groups].map(([nodeId, indices]) => {
      const previous = this.nodeQueues.get(nodeId) ?? Promise.resolve();
      const execution = previous.catch(() => {}).then(async () => {
        for (const index of indices) {
          const item = job.items[index]!;
          if (item.status === 'cancelled') continue;
          const target = targets[index]!;
          try {
            await this.runSingleTarget(job, item, target);
          } catch {
            const dispatched = item.status === 'updating' || item.status === 'verifying';
            item.status = dispatched ? 'uncertain' : 'failed';
            item.message = dispatched ? '更新结果未确认，请重新检查版本。' : '准备更新失败，未执行写入，请检查节点或安装状态后重试。';
          }
          item.finished_at = this.isoNow();
          try {
            if (item.status === 'uncertain' || item.status === 'updated' || item.status === 'up_to_date' || item.status === 'failed') {
              this.persistResult(target, item, item.status);
            }
            this.touch(job, item);
          } finally {
            this.activeInstallations.delete(item.installation_key);
            this.activeRuntimeKeys.delete(`${item.node_id}\0${item.provider}`);
          }
          if (item.status === 'updated' || item.status === 'uncertain' || item.broken) {
            try { await this.hooks.invalidateCachesAfterUpdate(target.profileRecords); } catch { /* Refresh is best effort. */ }
          }
        }
      }).finally(() => {
        if (this.nodeQueues.get(nodeId) === execution) this.nodeQueues.delete(nodeId);
      });
      this.nodeQueues.set(nodeId, execution);
      return execution;
    });
    await Promise.allSettled(executions);
    if (job.state === 'cancelled') return;
    for (const item of job.items) {
      if (item.finished_at) continue;
      item.status = 'failed';
      item.message = '任务记录未能保存，请检查存储状态并重新检查版本。';
      item.finished_at = this.isoNow();
    }
    job.state = job.items.some((i) => i.status === 'uncertain') ? 'uncertain'
      : job.items.some((i) => i.status === 'failed' || i.status === 'blocked') ? 'failed'
      : job.items.some((i) => i.status === 'cancelled') ? 'cancelled' : 'completed';
    job.finished_at = this.isoNow();
    this.touch(job);
    this.trimJobs();
  }

  private async runSingleTarget(job: AgentUpdateJob, item: AgentUpdateJobItem, target: InternalInstallation) {
    const { node_id, provider, installation_key } = target;
    const block = (blockers: AgentUpdateBlocker[]) => {
      item.blockers = blockers;
      item.status = job.skip_busy ? 'skipped' : 'blocked';
      item.message = blockers[0]!.message;
    };
    item.started_at = this.isoNow();
    item.status = 'preflight';
    this.touch(job, item);
    try { this.hooks.assertAppUpdateAvailable(); } catch {
      return block([{ code: 'APP_UPDATE_ACTIVE', message: 'Crossnode 正在准备更新，未更新 Agent，请稍后重试。' }]);
    }
    // The queue may have outlived an edit or archive. Compare the installation, not profile revisions.
    const current = (await this.collectInstallations(node_id, provider)).find((t) => t.installation_key === installation_key);
    if (!current) return block([{ code: 'UNSUPPORTED_TARGET', message: '安装入口已更换或移除，未执行更新，请重新检查。' }]);
    const hydrated = this.hydrateInstallation(target);
    Object.assign(target, current);
    const profileIds = target.profileRecords.map((p) => p.id);
    const blockers = () => this.hooks.listActiveBlockers(node_id, provider, profileIds);
    const active = blockers();
    if (active.length) return block(active);
    const remote = node_id !== 'local';
    if (remote && (!this.hooks.remoteUpdater || this.binding(node_id) !== target.binding)) {
      return block([{ code: 'NODE_OFFLINE', message: '节点连接或身份已变化，未执行更新，请重新检查。' }]);
    }
    const key = `${node_id}\0${provider}`;
    this.checkTokens.delete(installation_key);
    this.activeInstallations.add(installation_key);
    this.activeRuntimeKeys.set(key, profileIds);
    await this.drainAndUpdate(job, item, target, hydrated, profileIds, block);
  }

  private async drainAndUpdate(job: AgentUpdateJob, item: AgentUpdateJobItem, target: InternalInstallation,
    hydrated: AgentUpdateInstallation, profileIds: string[], block: (b: AgentUpdateBlocker[]) => void) {
      const { node_id, provider, installation_key } = target;
      const remote = node_id !== 'local';
      item.status = 'draining';
      this.touch(job, item);
      if (this.hooks.drainProvider) await this.hooks.drainProvider(node_id, provider, profileIds);
      else if (!remote) await this.hooks.drainLocalProvider?.(provider, profileIds);
      const postDrain = this.hooks.listActiveBlockers(node_id, provider, profileIds);
      if (postDrain.length) return block(postDrain);
      let lastLogEmitAt = 0;
      const onLog = (chunk: string) => {
        item.log = appendBoundedLog(item.log, chunk);
        if (this.now() - lastLogEmitAt >= 400) {
          lastLogEmitAt = this.now();
          this.emit('agent_update.changed', { job_id: job.id, installation_key, status: item.status });
        }
      };
      if (remote) {
        if (this.binding(node_id) !== target.binding) return block([{ code: 'NODE_OFFLINE', message: '节点已更换，请重新检查后再更新。' }]);
        item.status = 'updating';
        this.touch(job, item);
        const repair = job.reinstall && isPackageOwner(hydrated.owner);
        const exactForRemote = job.target_version
          ?? (job.target_channel ? null
            : hydrated.check_mode === 'claude_native_release' ? null
              : repair ? hydrated.latest_version ?? hydrated.current_version
                : hydrated.check_status === 'ok' ? hydrated.latest_version : null);
        const result: RemoteUpdateTargetResult = await this.hooks.remoteUpdater!.updateTarget(node_id, {
          ...remoteTarget(target), executable: repair ? target.resolved_path ?? target.executable : target.executable,
          expected_owner: hydrated.owner, expected_package_name: hydrated.package_name,
          expected_install_dir: hydrated.install_dir, expected_registry: hydrated.registry, expected_dist_tag: hydrated.dist_tag,
          expected_update_executable: hydrated.update_executable,
          exact_version: exactForRemote,
          ...(job.target_channel ? { target_channel: job.target_channel } : {}),
          reinstall: job.reinstall,
        }, { onLog });
        item.from_version = result.from_version ?? item.from_version;
        item.to_version = result.to_version;
        item.target_version = result.target_version;
        item.broken = result.broken;
        item.blockers = result.blockers;
        item.status = result.status === 'blocked' && job.skip_busy ? 'skipped' : result.status;
        item.message = sanitizeLogChunk(result.message);
        if (result.classification) target.classification = result.classification;
        if (result.channel_versions !== undefined) target.channel_versions = result.channel_versions;
        if (result.source_branch !== undefined) target.source_branch = result.source_branch;
        if (result.source_commit !== undefined) target.source_commit = result.source_commit;
        if (result.source_remote_commit !== undefined) target.source_remote_commit = result.source_remote_commit;
        if (result.source_dirty !== undefined) target.source_dirty = result.source_dirty;
        if (result.resolved_path) target.resolved_path = result.resolved_path;
      } else {
        await this.runLocal(job, item, target, hydrated, onLog, block);
      }
  }

  private async runLocal(job: AgentUpdateJob, item: AgentUpdateJobItem, target: InternalInstallation,
    hydrated: AgentUpdateInstallation, onLog: (chunk: string) => void, block: (b: AgentUpdateBlocker[]) => void) {
    const runner = this.hooks.runCommand ?? defaultRunCommand;
    const { provider } = target;
    const entry = installationEntry(target.resolved_path, target.executable_args);
    let classification = target.classification;
    if (job.reinstall && hydrated.can_reinstall && !isPackageOwner(classification.owner)) {
      const meta = this.readStored(target.installation_key).last_known_meta;
      const repair = meta && await resolveReinstallMeta(provider, entry, meta, this.platform);
      if (repair) classification = { ...classification, ...repair, update_executable: null, capability: 'auto_update', check_mode: 'npm_registry' };
    }
    const norm = (p: string | null) => normalizePathForKey(p, this.platform);
    if (classification.capability !== 'auto_update' || classification.owner !== hydrated.owner ||
        classification.package_name !== hydrated.package_name || norm(classification.update_executable) !== norm(hydrated.update_executable) ||
        (hydrated.capability === 'auto_update' && norm(classification.install_dir) !== norm(hydrated.install_dir)) ||
        (classification.owner === 'native_self_updater' && norm(classification.update_executable) !== norm(target.resolved_path))) {
      return block([{ code: 'UNSUPPORTED_TARGET', message: '未能确认原安装位置或包名，未执行更新，请重新检查。' }]);
    }
    target.classification = classification;
    const grokHome = classification.check_mode === 'grok_cli_json' && classification.update_executable
      ? await resolveGrokHome(classification.update_executable, this.platform)
      : null;
    if (classification.check_mode === 'grok_cli_json' && classification.update_executable) {
      const leaderEnv = grokHome && !process.env.GROK_HOME ? { ...process.env, GROK_HOME: grokHome } : process.env;
      const res = await runner({ executable: classification.update_executable, args: ['leader', 'list'], env: leaderEnv, timeoutMs: 8000 });
      const leader = parseGrokLeaderList(res.stdout, res.stderr, res.exitCode);
      if (leader.active) return block([{ code: 'GROK_LEADER_ACTIVE', message: '外部 Grok leader 正在运行，请先结束对应会话后再更新。', detail: leader.summary ?? undefined }]);
    }
    const targetChannel = job.target_channel ?? null;
    const explicitTarget = Boolean(job.target_version || targetChannel);
    const claudeNative = provider === 'claude' && classification.owner === 'native_self_updater';
    const grokNative = provider === 'grok' && classification.owner === 'native_self_updater';
    const codexStandalone = provider === 'codex' && classification.owner === 'standalone_versioned';
    const minimaxPrefix = provider === 'minimax' && classification.owner === 'npm_prefix';
    const gitSource = classification.owner === 'source_checkout' && (provider === 'dsh' || provider === 'zcode');
    let switchedChannel: AgentUpdateChannel | null = null;
    if (claudeNative && (targetChannel === 'stable' || targetChannel === 'latest')) {
      const previousChannel = classification.dist_tag === 'stable' ? 'stable' : 'latest';
      try {
        await writeClaudeUpdateChannel(targetChannel, { configDir: target.config_dir ?? null, platform: this.platform });
        classification = { ...classification, dist_tag: targetChannel };
        target.classification = classification;
        if (previousChannel !== targetChannel) {
          switchedChannel = targetChannel;
          onLog(`已将 Claude 更新通道从 ${previousChannel} 切换为 ${targetChannel}。\n`);
        }
      } catch (error) {
        item.status = 'failed';
        item.message = `切换 Claude 更新通道失败：${error instanceof Error ? error.message : '无法写入 settings.json'}。`;
        return;
      }
    }
    if (targetChannel && !claudeNative) {
      if (classification.dist_tag !== targetChannel) switchedChannel = targetChannel;
      classification = { ...classification, dist_tag: targetChannel };
      target.classification = classification;
    }
    const repairVersion = job.reinstall && isPackageOwner(classification.owner)
      ? hydrated.latest_version ?? hydrated.current_version : null;
    const query = repairVersion ? {
      latest: repairVersion, available: null, error: null, distTag: classification.dist_tag, channelVersions: null,
      sourceBranch: null, sourceCommit: null, sourceRemoteCommit: null, sourceDirty: null,
    } : await this.queryLatest(classification, target);
    if (query.channelVersions) target.channel_versions = query.channelVersions;
    if (query.sourceBranch !== undefined) target.source_branch = query.sourceBranch;
    if (query.sourceCommit !== undefined) target.source_commit = query.sourceCommit;
    if (query.sourceRemoteCommit !== undefined) target.source_remote_commit = query.sourceRemoteCommit;
    if (query.sourceDirty !== undefined) target.source_dirty = query.sourceDirty;
    if (query.error && !job.target_version) {
      item.status = 'failed';
      item.message = query.error;
      return;
    }
    classification.dist_tag = targetChannel ?? query.distTag ?? classification.dist_tag;
    const pre = await this.runVersionProbe(target);
    if (pre.available && pre.version) {
      item.from_version = pre.version;
      item.broken = false;
    } else if (!job.reinstall) {
      item.status = 'failed';
      item.broken = isBrokenProbe(pre.reason);
      item.message = '无法确认当前版本，未执行更新，请重新检查。';
      return;
    }

    // Managed Git source checkout update (DSH / ZCode)
    if (gitSource && classification.install_dir) {
      if (!job.reinstall && query.available === false && hydrated.last_update_result?.status !== 'failed') {
        item.status = 'up_to_date';
        item.to_version = item.from_version;
        item.message = target.source_commit
          ? `源码仓库已是最新提交（${target.source_commit}）。`
          : `已是最新版本 ${item.from_version}`;
        return;
      }
      item.status = 'updating';
      this.touch(job, item);
      const gitRes = await updateGitSourceRepo({
        provider: provider as 'dsh' | 'zcode',
        installDir: classification.install_dir,
        platform: this.platform,
        baseEnv: process.env,
        runCommand: runner,
        onLog,
      });
      if (gitRes.blockedDirty) {
        target.source_dirty = true;
        const stored = this.readStored(target.installation_key);
        stored.source_dirty = true;
        this.writeStored(target, stored);
        return block([{ code: 'SOURCE_DIRTY', message: gitRes.error ?? '源码仓库存在未提交改动，未执行自动更新。' }]);
      }
      item.status = 'verifying';
      this.touch(job, item);
      const post = await this.runVersionProbe(target);
      const postGit = await inspectGitSourceRepo({
        installDir: classification.install_dir,
        runCommand: runner,
        timeoutMs: CHECK_TIMEOUT_MS,
      }).catch(() => null);
      if (postGit) {
        target.source_branch = postGit.upstream ?? postGit.branch;
        target.source_commit = postGit.localCommit;
        target.source_remote_commit = postGit.remoteCommit;
        target.source_dirty = postGit.dirty;
      }
      item.to_version = post.available ? post.version : null;
      item.broken = !post.available && isBrokenProbe(post.reason);
      if (!gitRes.ok || item.broken || !item.to_version) {
        item.status = 'failed';
        item.message = gitRes.error ?? (item.broken ? '更新后无法运行 --version，请检查构建产物。' : '源码更新失败，请查看输出日志。');
        return;
      }
      const commitChanged = Boolean(gitRes.beforeCommit && gitRes.afterCommit && gitRes.beforeCommit !== gitRes.afterCommit);
      const versionChanged = item.to_version !== item.from_version;
      const noteSuffix = gitRes.note ? `（${gitRes.note}）` : '';
      item.status = commitChanged || versionChanged || job.reinstall || hydrated.last_update_result?.status === 'failed' ? 'updated' : 'up_to_date';
      item.message = item.status === 'updated'
        ? versionChanged && item.from_version
          ? `已从 ${item.from_version} 升级到 ${item.to_version}${commitChanged ? `（${gitRes.beforeCommit} → ${gitRes.afterCommit}）` : ''}${noteSuffix}`
          : commitChanged
            ? `已拉取并构建最新提交（${gitRes.beforeCommit} → ${gitRes.afterCommit}，v${item.to_version}）${noteSuffix}`
            : `已重新构建源码（${gitRes.afterCommit ?? item.to_version}，v${item.to_version}）${noteSuffix}`
        : `源码仓库已是最新（${gitRes.afterCommit ?? item.to_version}）。`;
      return;
    }

    let exact: string | null = job.target_version ?? query.latest;
    if (!job.target_version && targetChannel) {
      if (query.channelVersions?.[targetChannel]) {
        exact = query.channelVersions[targetChannel]!;
      } else if (claudeNative && targetChannel === 'next') {
        item.status = 'failed';
        item.message = '未在官方发布源查到 next 预览通道版本，请直接指定版本号安装。';
        return;
      } else if (!claudeNative && !grokNative) {
        item.status = 'failed';
        item.message = `未在更新源查到 ${targetChannel} 通道版本，请直接指定版本号安装。`;
        return;
      }
    }
    item.target_version = exact;
    const activeChannel = claudeNative ? (classification.dist_tag === 'stable' ? 'stable' : 'latest') : classification.dist_tag;
    const comparison = compareSemver(item.from_version, exact);
    if (!explicitTarget && !job.reinstall && (comparison === 0 || comparison === 1 || (!exact && query.available === false))) {
      item.status = 'up_to_date';
      item.to_version = item.from_version;
      item.message = claudeNative || grokNative
        ? comparison === 1
          ? `当前版本 ${item.from_version} 高于 ${activeChannel} 通道最新 ${exact}，已跳过。`
          : `当前 ${activeChannel} 通道已是最新（${item.from_version}）。`
        : comparison === 1 ? `当前版本 ${item.from_version} 比目标版本 ${exact} 更新，已跳过。` : `已是最新版本 ${item.from_version}`;
      return;
    }
    if (explicitTarget && exact && comparison === 0 && !job.reinstall && !(grokNative && switchedChannel)) {
      item.status = switchedChannel ? 'updated' : 'up_to_date';
      item.to_version = item.from_version;
      item.message = switchedChannel
        ? `已切换至 ${switchedChannel} 通道，当前已是 ${item.from_version}。`
        : `当前已是目标版本 ${item.from_version}。`;
      return;
    }

    // Side-by-side Codex standalone_versioned installer (Crossnode/tools/codex-cli-<ver>)
    if (codexStandalone) {
      const toolsRoot = standaloneCodexToolsRoot(entry, this.platform);
      if (!toolsRoot || !exact) {
        return block([{ code: 'UNSUPPORTED_TARGET', message: '未能确认 Codex 目标版本或安装目录，请重新检查。' }]);
      }
      item.status = 'updating';
      onLog(`$ install @openai/codex@${exact} -> ${toolsRoot}\n`);
      this.touch(job, item);
      const installRes = await installStandaloneCodexVersion({
        toolsRoot,
        targetVersion: exact,
        registry: classification.registry,
        platform: this.platform,
        arch: process.arch,
        reinstall: job.reinstall,
        runCommand: runner,
        onLog,
      });
      if (!installRes.ok || !installRes.executablePath || !installRes.installDir) {
        item.status = 'failed';
        item.message = installRes.error ?? `Codex ${exact} 安装失败，请查看输出日志。`;
        return;
      }
      await this.hooks.updateProfileExecutable?.(target.profileRecords.map((p) => p.id), installRes.executablePath);
      target.resolved_path = installRes.executablePath;
      target.executable = installRes.executablePath;
      target.classification = {
        ...classification,
        install_dir: installRes.installDir,
        display_path: installRes.executablePath,
      };
      item.status = 'verifying';
      this.touch(job, item);
      const post = await this.runVersionProbe(target);
      item.to_version = post.available ? post.version : installRes.verifiedVersion;
      if (!item.to_version || compareSemver(item.to_version, exact) !== 0) {
        item.status = 'failed';
        item.message = `更新后版本 ${item.to_version ?? '未知'} 与目标版本 ${exact} 不一致，请检查安装目录。`;
        return;
      }
      item.status = item.to_version !== item.from_version || job.reinstall || !!switchedChannel ? 'updated' : 'up_to_date';
      const prefix = switchedChannel ? `已切换至 ${switchedChannel} 通道并` : '已';
      item.message = job.reinstall ? `已重新安装 ${item.to_version}`
        : item.status === 'updated' ? `${prefix}从 ${item.from_version} 升级到 ${item.to_version}` : `已是目标版本 ${item.to_version}`;
      return;
    }

    // Non-interactive side-by-side MiniMax npm-prefix v2 installer (avoids TTY prompt in `mcode update`)
    if (minimaxPrefix && classification.install_dir && classification.package_name) {
      if (!exact) {
        item.status = 'failed';
        item.message = '未获取到 MiniMax 目标版本号，请重新检查后重试。';
        return;
      }
      item.status = 'updating';
      onLog(`$ npm install -g --prefix ${classification.install_dir}/releases/${exact} ${classification.package_name}@${exact}\n`);
      this.touch(job, item);
      const mmRes = await installMinimaxPrefixRelease({
        installRoot: classification.install_dir,
        targetVersion: exact,
        packageName: classification.package_name,
        registry: classification.registry,
        platform: this.platform,
        reinstall: job.reinstall,
        runCommand: runner,
        onLog,
      });
      if (!mmRes.ok) {
        item.status = 'failed';
        item.message = mmRes.error ?? `MiniMax ${exact} 安装失败，请查看输出日志。`;
        return;
      }
      if (mmRes.cliScriptPath) {
        target.classification = { ...classification, display_path: mmRes.cliScriptPath };
      }
      item.status = 'verifying';
      this.touch(job, item);
      const post = await this.runVersionProbe(target);
      item.to_version = post.available ? post.version : mmRes.verifiedVersion;
      if (!item.to_version || compareSemver(item.to_version, exact) !== 0) {
        item.status = 'failed';
        item.message = `更新后版本 ${item.to_version ?? '未知'} 与目标版本 ${exact} 不一致，请检查安装目录。`;
        return;
      }
      item.status = item.to_version !== item.from_version || job.reinstall || !!switchedChannel ? 'updated' : 'up_to_date';
      item.message = job.reinstall ? `已重新安装 ${item.to_version}`
        : item.status === 'updated' ? `已从 ${item.from_version} 升级到 ${item.to_version}` : `已是目标版本 ${item.to_version}`;
      return;
    }

    const planExact = grokNative && !job.target_version ? null : exact;
    const plan = buildUpdateCommandPlan({ provider, owner: classification.owner, executable: target.resolved_path,
      updateExecutable: classification.update_executable, packageName: classification.package_name,
      installDir: classification.install_dir, registry: classification.registry, distTag: classification.dist_tag,
      targetChannel, exactVersion: planExact, platform: this.platform, reinstall: job.reinstall });
    if (!plan) return block([{ code: 'UNSUPPORTED_TARGET', message: '没有可用于此安装的受控更新命令，请重新检查。' }]);
    if (this.platform === 'win32' && plan.inPlace && entry && /\.exe$/i.test(entry) && !/^(?:node|nodejs)\.exe$/i.test(path.win32.basename(entry))) {
      const scanner = this.hooks.scanExternalProcesses ?? defaultScanWindowsExternalProcesses;
      const matches = await scanner({ provider, executable: entry, resolvedPath: entry,
        installDir: classification.install_dir, packageName: classification.package_name });
      if (matches.length) return block([{ code: 'EXTERNAL_PROCESS', message: `外部进程正在使用 ${item.provider_label}，请先关闭该程序再更新。`,
        detail: matches.slice(0, 4).map((m) => m.detail).join(', ') }]);
    }
    item.status = 'updating';
    item.log = appendBoundedLog(item.log, `$ ${plan.displayCommand}\n`);
    this.touch(job, item);
    const env = stripEnvCaseInsensitive(process.env, plan.stripEnvKeys);
    if (plan.extraEnv) Object.assign(env, plan.extraEnv);
    if (grokHome && !env.GROK_HOME) env.GROK_HOME = grokHome;
    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    if (paths.isAbsolute(plan.executable)) {
      const exeDir = paths.dirname(plan.executable);
      const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
      const currentPath = env[pathKey] ?? '';
      if (!currentPath.split(paths.delimiter).some((seg) => normalizePathForKey(seg, this.platform) === normalizePathForKey(exeDir, this.platform))) {
        env[pathKey] = currentPath ? `${exeDir}${paths.delimiter}${currentPath}` : exeDir;
      }
    }
    if (classification.owner === 'bun_global' && classification.install_dir) env.BUN_INSTALL = path.dirname(path.dirname(classification.install_dir));
    const result = await runner({ executable: plan.executable, args: plan.args, cwd: plan.cwd, env,
      timeoutMs: UPDATE_TIMEOUT_MS, onOutput: onLog });
    item.status = 'verifying';
    this.touch(job, item);
    // Re-probe the selected installation, not another copy later on PATH after a failed uninstall.
    const post = await this.runVersionProbe(target);
    item.to_version = post.available ? post.version : null;
    const uncertain = result.timedOut || result.exitCode === null || result.error === 'CANCELLED';
    item.broken = !uncertain && !post.available && isBrokenProbe(post.reason);
    if (uncertain || (!item.broken && !item.to_version)) {
      item.status = 'uncertain';
      item.message = '更新结果未确认，请重新检查当前版本。';
    } else if (item.broken || result.exitCode !== 0 || result.error) {
      item.status = 'failed';
      item.message = item.broken ? '更新后无法运行 --version，请检查安装或重新安装。'
        : `更新命令失败，当前版本为 ${item.to_version}。`;
    } else if (explicitTarget && exact) {
      if (compareSemver(item.to_version, exact) !== 0) {
        item.status = 'failed';
        item.message = `更新后版本 ${item.to_version} 与目标版本 ${exact} 不一致，请检查安装位置。`;
      } else {
        item.status = item.to_version !== item.from_version || job.reinstall || !!switchedChannel ? 'updated' : 'up_to_date';
        const prefix = switchedChannel ? `已切换至 ${switchedChannel} 通道并` : '已';
        item.message = job.reinstall ? `已重新安装 ${item.to_version}`
          : item.status === 'updated' ? `${prefix}从 ${item.from_version} 更新到 ${item.to_version}` : `已是目标版本 ${item.to_version}`;
      }
    } else if (compareSemver(item.to_version, exact) === -1 || (!job.reinstall && compareSemver(item.to_version, item.from_version) === -1)) {
      item.status = 'failed';
      item.message = `更新后版本 ${item.to_version} 低于预期 ${exact ?? item.from_version}，请检查安装位置。`;
    } else {
      item.status = item.to_version !== item.from_version || job.reinstall ? 'updated' : 'up_to_date';
      item.message = job.reinstall ? `已重新安装 ${item.to_version}`
        : item.status === 'updated' ? `已从 ${item.from_version} 升级到 ${item.to_version}`
          : claudeNative ? `当前 ${activeChannel} 通道已是最新（${item.to_version}）。` : `已是最新版本 ${item.to_version}`;
    }
  }

  private persistResult(target: InternalInstallation, item: AgentUpdateJobItem, status: AgentUpdateLastResult['status']) {
    const stored = this.readStored(target.installation_key);
    const classification = target.classification;
    const ok = status === 'updated' || status === 'up_to_date';
    stored.current_version = item.to_version ?? item.from_version ?? stored.current_version;
    if (target.channel_versions !== undefined) stored.channel_versions = target.channel_versions;
    if (target.source_branch !== undefined) stored.source_branch = target.source_branch;
    if (target.source_commit !== undefined) stored.source_commit = target.source_commit;
    if (target.source_remote_commit !== undefined) stored.source_remote_commit = target.source_remote_commit;
    if (target.source_dirty !== undefined) stored.source_dirty = target.source_dirty;
    const channelKey = classification.dist_tag ?? (classification.check_mode === 'claude_native_release' ? 'latest' : null);
    const channelLatest = channelKey && stored.channel_versions?.[channelKey]
      ? stored.channel_versions[channelKey]!
      : stored.channel_versions?.latest ?? item.target_version;
    stored.latest_version = channelLatest;
    stored.update_available = classification.check_mode === 'git_source'
      ? (stored.source_commit && stored.source_remote_commit ? stored.source_commit !== stored.source_remote_commit : false)
      : versionAvailable(stored.current_version, stored.latest_version);
    stored.health = item.broken ? 'broken' : item.to_version ? 'ok' : stored.health;
    stored.check_status = ok ? 'ok' : 'error';
    if (ok) stored.checked_at = item.finished_at;
    stored.check_error = ok ? null : item.message;
    stored.last_update_result = { status, from_version: item.from_version, to_version: item.to_version,
      finished_at: item.finished_at!, message: item.message };
    stored.resolved_path = target.resolved_path;
    stored.classification = classification;
    if (classification.capability === 'auto_update') stored.last_known_meta = metaFor(classification);
    this.writeStored(target, stored);
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const job of this.jobs.values()) if (job.state === 'running') this.cancel(job.id);
    await Promise.allSettled([...this.runningJobs]);
  }
}
