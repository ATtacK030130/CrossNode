import { toolNames } from './index.ts';
import type { Mode, ToolName } from './index.ts';
import type { PermissionMode } from './permissions.ts';

export type TeamToolRole = 'none' | 'member' | 'supervisor';
export type SwarmToolRole = 'none' | 'coordinator' | 'worker';

/** Session-scoped capability profile advertised by the Host so MCP bridges
 * only expose built-in tools that are actually applicable to this session. */
export interface ToolScope {
  version: 1;
  permission_mode: PermissionMode | null;
  modes: Mode[];
  command_execution_available: boolean;
  has_command_profiles: boolean;
  team_role: TeamToolRole;
  is_call_sidecar: boolean;
  has_calls: boolean;
  has_mcp_extensions: boolean;
  has_visual_origins: boolean;
  has_artifacts: boolean;
  swarm_role?: SwarmToolRole;
  swarm_depth?: number | null;
  memory_enabled?: boolean;
  public_web_read?: boolean;
}

const RUNTIME_CONTROL_TOOLS = new Set<string>([
  'agent_native_approval',
  'agent_user_input',
  'agent_user_input_cancel',
]);

const TEAM_MEMBER_TOOLS = new Set<string>([
  'team_status',
  'team_job_evidence',
  'team_messages',
  'team_message',
  'team_interjections',
  'team_interjection_confirm',
  'team_report',
]);

const TEAM_SUPERVISOR_TOOLS = new Set<string>([
  'team_assign',
  'team_cancel_job',
  'team_request_review',
  'team_interjection_acknowledge',
]);

const TEAM_MUTATION_TOOLS = new Set<string>([
  'team_assign',
  'team_message',
  'team_interjection_confirm',
  'team_interjection_acknowledge',
  'team_report',
  'team_request_review',
  'team_cancel_job',
]);

const EDIT_TOOLS = new Set<string>(['changes_apply', 'changes_restore']);

const EXECUTE_COMMAND_TOOLS = new Set<string>(['commands_exec', 'commands_cancel']);

const BROWSER_READ_TOOLS = new Set<string>([
  'browser_tabs',
  'browser_snapshot',
  'browser_screenshot',
  'browser_release',
]);

const BROWSER_MUTATION_TOOLS = new Set<string>([
  'browser_open',
  'browser_navigate',
  'browser_action',
  'browser_batch',
  'browser_eval',
  'browser_emulate',
]);

const WORKER_PUBLIC_WEB_READ_MUTATION_TOOLS = new Set<string>([
  'browser_open',
  'browser_navigate',
]);

const SKILL_MUTATION_TOOLS = new Set<string>(['skills_install', 'skills_install_cancel']);

const SWARM_BASE_TOOLS = new Set<string>([
  'swarm_status',
  'swarm_post',
  'swarm_read_board',
  'swarm_inspect_evidence',
]);

/** Roster, Overview and landing control. Workers split their own work with native subagents and ask
 * the Coordinator on the board when they need another member. */
export const SWARM_COORDINATOR_ONLY_TOOLS: ReadonlySet<string> = new Set<string>([
  'swarm_models',
  'swarm_spawn',
  'swarm_switch_model',
  'swarm_cancel_turn',
  'swarm_kill',
  'swarm_overview_update',
  'swarm_land_plan',
  'swarm_land_execute',
]);

const MEMORY_READ_TOOLS = new Set<string>(['memory_list', 'memory_read']);
const MEMORY_MUTATION_TOOLS = new Set<string>(['memory_upsert', 'memory_archive', 'memory_revert']);

export function parseToolScope(value: unknown): ToolScope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (!Array.isArray(record.modes)) return null;
  const modes = record.modes.filter(
    (item): item is Mode => item === 'read' || item === 'edit' || item === 'execute',
  );
  const permissionMode =
    record.permission_mode === null ||
    record.permission_mode === 'read_only' ||
    record.permission_mode === 'ask' ||
    record.permission_mode === 'auto' ||
    record.permission_mode === 'full_access'
      ? record.permission_mode
      : null;
  const teamRole =
    record.team_role === 'none' ||
    record.team_role === 'member' ||
    record.team_role === 'supervisor'
      ? record.team_role
      : null;
  if (
    !teamRole ||
    typeof record.command_execution_available !== 'boolean' ||
    typeof record.has_command_profiles !== 'boolean' ||
    typeof record.is_call_sidecar !== 'boolean' ||
    typeof record.has_calls !== 'boolean' ||
    typeof record.has_mcp_extensions !== 'boolean' ||
    typeof record.has_visual_origins !== 'boolean' ||
    typeof record.has_artifacts !== 'boolean'
  ) {
    return null;
  }
  const swarmRole: SwarmToolRole | undefined =
    record.swarm_role === undefined
      ? undefined
      : record.swarm_role === 'none' ||
          record.swarm_role === 'coordinator' ||
          record.swarm_role === 'worker'
        ? record.swarm_role
        : 'none';
  const swarmDepth: number | null | undefined =
    record.swarm_depth === undefined
      ? undefined
      : record.swarm_depth === null ||
          record.swarm_depth === 0 ||
          record.swarm_depth === 1 ||
          record.swarm_depth === 2
        ? record.swarm_depth
        : null;
  const memoryEnabled: boolean | undefined =
    typeof record.memory_enabled === 'boolean' ? record.memory_enabled : undefined;
  const publicWebRead: boolean | undefined =
    typeof record.public_web_read === 'boolean' ? record.public_web_read : undefined;
  return {
    version: 1,
    permission_mode: permissionMode,
    modes,
    command_execution_available: record.command_execution_available,
    has_command_profiles: record.has_command_profiles,
    team_role: teamRole,
    is_call_sidecar: record.is_call_sidecar,
    has_calls: record.has_calls,
    has_mcp_extensions: record.has_mcp_extensions,
    has_visual_origins: record.has_visual_origins,
    has_artifacts: record.has_artifacts,
    ...(swarmRole !== undefined ? { swarm_role: swarmRole } : {}),
    ...(swarmDepth !== undefined ? { swarm_depth: swarmDepth } : {}),
    ...(memoryEnabled !== undefined ? { memory_enabled: memoryEnabled } : {}),
    ...(publicWebRead !== undefined ? { public_web_read: publicWebRead } : {}),
  };
}

export function filterAgentToolNames(
  scope: ToolScope,
  policy: { mode?: 'default' | 'plan'; disableTools?: boolean } = {},
): ToolName[] {
  if (policy.disableTools) return [];
  const readOnly = policy.mode === 'plan' || scope.permission_mode === 'read_only';
  const canEdit = !readOnly && scope.modes.includes('edit');
  const canExecute = !readOnly && scope.modes.includes('execute');
  const canRunCommands = canExecute && scope.command_execution_available;
  const canStartProfile = canExecute && scope.has_command_profiles;
  const swarmRole: SwarmToolRole = scope.swarm_role ?? 'none';
  const swarmDepth = scope.swarm_depth ?? null;
  const isSwarmCoordinator =
    swarmRole === 'coordinator' && (swarmDepth === null || swarmDepth === 0);

  return toolNames.filter((name) => {
    if (RUNTIME_CONTROL_TOOLS.has(name)) return false;

    if (EDIT_TOOLS.has(name)) return canEdit;
    if (name === 'commands_start') return canStartProfile;
    if (EXECUTE_COMMAND_TOOLS.has(name)) return canRunCommands;
    if (name === 'commands_status' || name === 'commands_output') {
      return canRunCommands || canStartProfile || scope.modes.includes('execute');
    }

    const workerPublicWebRead = swarmRole === 'worker' && scope.public_web_read === true;
    if (BROWSER_READ_TOOLS.has(name)) return swarmRole !== 'worker' || workerPublicWebRead;
    if (BROWSER_MUTATION_TOOLS.has(name)) {
      if (workerPublicWebRead) return WORKER_PUBLIC_WEB_READ_MUTATION_TOOLS.has(name);
      return canExecute && swarmRole !== 'worker';
    }
    if (name === 'visual_capture') return scope.has_visual_origins;
    if (name === 'artifacts_read') return scope.has_artifacts;
    if (name === 'artifacts_save') return canEdit && scope.has_artifacts;

    if (name === 'mcp_call') return canExecute && scope.has_mcp_extensions;
    if (SKILL_MUTATION_TOOLS.has(name)) return canExecute && swarmRole !== 'worker';

    if (name === 'host_conversation_read') return scope.is_call_sidecar;
    if (name === 'call_result_read') return scope.has_calls;

    if (TEAM_SUPERVISOR_TOOLS.has(name)) {
      if (scope.team_role !== 'supervisor') return false;
      return !readOnly;
    }
    if (TEAM_MEMBER_TOOLS.has(name)) {
      if (scope.team_role === 'none') return false;
      if (readOnly && TEAM_MUTATION_TOOLS.has(name)) return false;
      return true;
    }

    if (SWARM_COORDINATOR_ONLY_TOOLS.has(name)) {
      return isSwarmCoordinator;
    }
    if (SWARM_BASE_TOOLS.has(name)) {
      return isSwarmCoordinator || swarmRole === 'worker';
    }

    const memoryEnabled = scope.memory_enabled !== false;
    if (MEMORY_READ_TOOLS.has(name)) {
      return memoryEnabled;
    }
    if (MEMORY_MUTATION_TOOLS.has(name)) {
      return memoryEnabled && !readOnly && !scope.is_call_sidecar && swarmRole !== 'worker';
    }

    return true;
  });
}
