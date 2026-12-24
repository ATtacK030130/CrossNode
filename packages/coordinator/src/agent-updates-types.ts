import type { AgentProvider } from '../../agent-host/src/profile.ts';

export type AgentUpdateOwner =
  | 'npm_global'
  | 'pnpm_global'
  | 'bun_global'
  | 'volta'
  | 'homebrew'
  | 'npm_local_dir'
  | 'npm_prefix'
  | 'native_self_updater'
  | 'standalone_versioned'
  | 'desktop_managed'
  | 'vscode_extension'
  | 'source_checkout'
  | 'unknown';

export type AgentUpdateCapability =
  | 'auto_update'
  | 'check_only'
  | 'managed_externally'
  | 'source_checkout'
  | 'unsupported';

export type AgentUpdateCheckMode =
  | 'grok_cli_json'
  | 'npm_registry'
  | 'claude_native_release'
  | 'antigravity_release'
  | 'git_source'
  | 'update_only'
  | 'none';

export type AgentUpdateChannel = 'stable' | 'latest' | 'next' | 'alpha' | 'beta';

/** Backward-compatible alias for AgentUpdateChannel. */
export type ClaudeReleaseChannel = AgentUpdateChannel;

export type AgentInstallationHealth = 'ok' | 'broken' | 'unknown';

export type AgentUpdateCheckStatus = 'unchecked' | 'ok' | 'offline' | 'error';

export interface AgentUpdateLastResult {
  status: 'updated' | 'up_to_date' | 'failed' | 'uncertain';
  from_version: string | null;
  to_version: string | null;
  finished_at: string;
  message?: string | null;
}

export interface AgentUpdateLastKnownMeta {
  owner: AgentUpdateOwner;
  package_name: string | null;
  install_dir: string | null;
  registry: string | null;
  dist_tag: string | null;
  update_executable?: string | null;
  verified?: boolean;
}

export interface AgentUpdateBlocker {
  code:
    | 'APP_UPDATE_ACTIVE'
    | 'SESSION_ACTIVE'
    | 'RUNTIME_BUSY'
    | 'EXTERNAL_PROCESS'
    | 'GROK_LEADER_ACTIVE'
    | 'SOURCE_DIRTY'
    | 'NODE_OFFLINE'
    | 'UNSUPPORTED_TARGET';
  message: string;
  detail?: string;
}

export interface AgentUpdateProfileRef {
  id: string;
  name: string;
}

export interface AgentUpdateInstallation {
  installation_key: string;
  node_id: string;
  node_name: string;
  provider: AgentProvider;
  provider_label: string;
  executable: string | null;
  executable_args: string[];
  resolved_path: string | null;
  /** User-facing logical entry path (script path preferred over shared node.exe interpreter). */
  display_path: string | null;
  /** Actual executable/wrapper invoked for self-update (e.g. mcode.cmd or ~/.local/bin/claude). */
  update_executable: string | null;
  owner: AgentUpdateOwner;
  capability: AgentUpdateCapability;
  check_mode: AgentUpdateCheckMode;
  check_status: AgentUpdateCheckStatus;
  package_name: string | null;
  install_dir: string | null;
  registry: string | null;
  dist_tag: string | null;
  channel_versions?: Record<string, string> | null;
  supported_channels?: AgentUpdateChannel[];
  supports_version_pin?: boolean;
  source_branch?: string | null;
  source_commit?: string | null;
  source_remote_commit?: string | null;
  source_dirty?: boolean | null;
  profiles: AgentUpdateProfileRef[];
  current_version: string | null;
  latest_version: string | null;
  update_available: boolean | null;
  health: AgentInstallationHealth;
  checked_at: string | null;
  check_error: string | null;
  last_update_result: AgentUpdateLastResult | null;
  can_reinstall: boolean;
  updating: boolean;
}

export type AgentUpdateJobItemStatus =
  | 'queued'
  | 'preflight'
  | 'draining'
  | 'updating'
  | 'verifying'
  | 'updated'
  | 'up_to_date'
  | 'skipped'
  | 'blocked'
  | 'failed'
  | 'uncertain'
  | 'cancelled';

export interface AgentUpdateJobItem {
  installation_key: string;
  node_id: string;
  node_name: string;
  provider: AgentProvider;
  provider_label: string;
  status: AgentUpdateJobItemStatus;
  from_version: string | null;
  to_version: string | null;
  target_version: string | null;
  broken: boolean;
  blockers: AgentUpdateBlocker[];
  message: string | null;
  log: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface AgentUpdateJob {
  id: string;
  state: 'running' | 'completed' | 'failed' | 'uncertain' | 'cancelled';
  reinstall: boolean;
  skip_busy: boolean;
  target_channel?: AgentUpdateChannel | null;
  target_version?: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  items: AgentUpdateJobItem[];
}

export interface InstallationClassification {
  owner: AgentUpdateOwner;
  capability: AgentUpdateCapability;
  check_mode: AgentUpdateCheckMode;
  package_name: string | null;
  install_dir: string | null;
  registry: string | null;
  dist_tag: string | null;
  display_path: string | null;
  update_executable: string | null;
}

export interface UpdateCommandPlan {
  executable: string;
  args: string[];
  cwd?: string;
  stripEnvKeys?: string[];
  extraEnv?: Record<string, string>;
  displayCommand: string;
  targetVersion: string | null;
  /** True when the updater replaces the binary in-place (vs side-by-side release dir). */
  inPlace?: boolean;
}

export interface RemoteInspectTarget {
  installation_key: string;
  provider: AgentProvider;
  executable: string | null;
  executable_args: string[];
  config_dir?: string | null;
}

export interface RemoteCheckItemResult {
  installation_key: string;
  resolved_path: string | null;
  classification: InstallationClassification;
  available: boolean;
  current_version: string | null;
  latest_version: string | null;
  update_available: boolean | null;
  dist_tag: string | null;
  channel_versions?: Record<string, string> | null;
  source_branch?: string | null;
  source_commit?: string | null;
  source_remote_commit?: string | null;
  source_dirty?: boolean | null;
  probe_reason: string | null;
  check_error: string | null;
}

export interface RemoteCheckNodeResult {
  ok: boolean;
  offline?: boolean;
  platform?: NodeJS.Platform;
  error?: string | null;
  items: RemoteCheckItemResult[];
}

export interface RemoteUpdateTargetRequest {
  installation_key: string;
  provider: AgentProvider;
  executable: string | null;
  executable_args: string[];
  config_dir?: string | null;
  expected_owner: AgentUpdateOwner;
  expected_package_name: string | null;
  expected_install_dir: string | null;
  expected_registry: string | null;
  expected_dist_tag: string | null;
  expected_update_executable: string | null;
  exact_version: string | null;
  target_channel?: AgentUpdateChannel | null;
  reinstall: boolean;
}

export interface RemoteUpdateTargetResult {
  status: 'updated' | 'up_to_date' | 'blocked' | 'failed' | 'uncertain';
  from_version: string | null;
  to_version: string | null;
  target_version: string | null;
  broken: boolean;
  blockers: AgentUpdateBlocker[];
  message: string;
  resolved_path?: string | null;
  classification?: InstallationClassification;
  channel_versions?: Record<string, string> | null;
  source_branch?: string | null;
  source_commit?: string | null;
  source_remote_commit?: string | null;
  source_dirty?: boolean | null;
}

export interface RemoteAgentUpdater {
  checkNode(
    nodeId: string,
    targets: readonly RemoteInspectTarget[],
    signal?: AbortSignal,
  ): Promise<RemoteCheckNodeResult>;
  updateTarget(
    nodeId: string,
    request: RemoteUpdateTargetRequest,
    hooks?: { onLog?: (chunk: string) => void; signal?: AbortSignal },
  ): Promise<RemoteUpdateTargetResult>;
}
