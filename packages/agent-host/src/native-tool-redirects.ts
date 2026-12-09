/**
 * Unified Crossnode Smart Tool Redirection map.
 *
 * When any agent (Claude Code, Antigravity, Codex, MiniMax, DSH) invokes a disabled native
 * tool—or hallucinates another provider's native tool name (e.g. Read/Edit/Bash/swarm)—the
 * runtime guard returns a precise, actionable pointer to the equivalent Crossnode MCP tool
 * instead of a generic blind denial. Security & execution-node boundaries remain unchanged.
 */

export interface NativeToolRedirect {
  readonly mcpTools: readonly string[];
  readonly guidance: string;
}

const REDIRECT_ENTRIES: ReadonlyArray<readonly [string, NativeToolRedirect]> = [
  // File read / inspect
  ['read', { mcpTools: ['files_read'], guidance: 'Read text files on the execution node via Crossnode MCP `files_read` (supports line ranges and sha256 hashes).' }],
  ['read_file', { mcpTools: ['files_read'], guidance: 'Read project files on the execution node via Crossnode MCP `files_read` (use `images_read` for images, `documents_read` for PDF/DOCX).' }],
  ['view_file', { mcpTools: ['files_read'], guidance: 'Inspect workspace files via Crossnode MCP `files_read`.' }],
  ['view_file_outline', { mcpTools: ['files_read', 'files_search'], guidance: 'Inspect file contents/symbols via Crossnode MCP `files_read` or `files_search`.' }],
  ['stat', { mcpTools: ['files_stat'], guidance: 'Check file metadata/hashes via Crossnode MCP `files_stat`.' }],

  // File write / edit / delete
  ['write', { mcpTools: ['changes_apply'], guidance: 'Create or overwrite workspace files via Crossnode MCP `changes_apply` (expected_hash: null to create, or sha256 from `files_read`).' }],
  ['write_file', { mcpTools: ['changes_apply'], guidance: 'Create or overwrite workspace files via Crossnode MCP `changes_apply` (pass expected_hash: null to create, or sha256 from `files_read`).' }],
  ['edit', { mcpTools: ['changes_apply'], guidance: 'Apply targeted edits via Crossnode MCP `changes_apply` using `replacements: [{ old_text, new_text }]` and the `expected_hash` from `files_read`.' }],
  ['edit_file', { mcpTools: ['changes_apply'], guidance: 'Apply targeted edits via Crossnode MCP `changes_apply` using `replacements: [{ old_text, new_text }]` and `expected_hash` from `files_read`.' }],
  ['multi_edit', { mcpTools: ['changes_apply'], guidance: 'Batch up to 30 file edits atomically via Crossnode MCP `changes_apply`.' }],
  ['notebookedit', { mcpTools: ['files_read', 'changes_apply'], guidance: 'Inspect notebooks with `files_read` and edit via Crossnode MCP `changes_apply`.' }],

  // Directory listing & search
  ['ls', { mcpTools: ['files_list'], guidance: 'List workspace directories/files via Crossnode MCP `files_list`.' }],
  ['list_dir', { mcpTools: ['files_list'], guidance: 'List workspace directories/files via Crossnode MCP `files_list`.' }],
  ['glob', { mcpTools: ['files_list'], guidance: 'Find files by glob pattern via Crossnode MCP `files_list(pattern: ...)`.' }],
  ['find_by_name', { mcpTools: ['files_list'], guidance: 'Find files by glob pattern via Crossnode MCP `files_list(pattern: ...)`.' }],
  ['grep', { mcpTools: ['files_search'], guidance: 'Search code with text/regex via Crossnode MCP `files_search`.' }],
  ['grep_search', { mcpTools: ['files_search'], guidance: 'Search code with text/regex via Crossnode MCP `files_search`.' }],
  ['ripgrep', { mcpTools: ['files_search'], guidance: 'Search code via Crossnode MCP `files_search`.' }],

  // Shell / command execution
  ['bash', { mcpTools: ['commands_exec'], guidance: 'Run commands on the execution node via Crossnode MCP `commands_exec` (poll async ops with `commands_status` + `commands_output`).' }],
  ['run_command', { mcpTools: ['commands_exec'], guidance: 'Run commands on the execution node via Crossnode MCP `commands_exec` (use `commands_status` / `commands_output` / `commands_cancel` for async tasks).' }],
  ['shell', { mcpTools: ['commands_exec'], guidance: 'Run shell commands on the execution node via Crossnode MCP `commands_exec`.' }],
  ['execute_command', { mcpTools: ['commands_exec'], guidance: 'Run commands on the execution node via Crossnode MCP `commands_exec`.' }],
  ['manage_task', { mcpTools: ['commands_status', 'commands_output', 'commands_cancel'], guidance: 'Inspect or cancel running execution-node commands via Crossnode MCP `commands_status`, `commands_output`, or `commands_cancel`.' }],

  // Multi-agent / Swarm / Worktree
  ['swarm', { mcpTools: ['swarm_models', 'swarm_spawn'], guidance: 'Use Crossnode MCP `swarm_models` (to inspect models in your profile) and `swarm_spawn` (to launch parallel/multi-model workers on the shared Swarm board).' }],
  ['enterworktree', { mcpTools: ['swarm_spawn'], guidance: 'For isolated Git worktree execution, delegate via Crossnode MCP `swarm_spawn(workspace: "worktree")`.' }],
  ['exitworktree', { mcpTools: ['swarm_land_plan', 'swarm_land_execute'], guidance: 'Plan and merge isolated worktrees via Crossnode MCP `swarm_land_plan` and `swarm_land_execute`.' }],
  ['workflow', { mcpTools: ['swarm_spawn', 'swarm_overview_update'], guidance: 'Orchestrate multi-track parallel work via Crossnode MCP `swarm_overview_update` + `swarm_spawn`.' }],
  ['run_workflow', { mcpTools: ['swarm_spawn', 'swarm_overview_update'], guidance: 'Orchestrate multi-track parallel work via Crossnode MCP `swarm_overview_update` + `swarm_spawn`.' }],
  ['agent', { mcpTools: ['swarm_spawn', 'swarm_models'], guidance: 'Coordinate parallel or cross-model agents via Crossnode MCP `swarm_models` + `swarm_spawn`.' }],
  ['task', { mcpTools: ['swarm_spawn', 'swarm_models'], guidance: 'Delegate parallel work via Crossnode MCP `swarm_models` + `swarm_spawn`.' }],
  ['subagent', { mcpTools: ['swarm_spawn'], guidance: 'Delegate parallel work via Crossnode MCP `swarm_spawn`.' }],
  ['spawn_agent', { mcpTools: ['swarm_spawn'], guidance: 'Spawn workers via Crossnode MCP `swarm_spawn`.' }],

  // Web / Browser
  ['webfetch', { mcpTools: ['browser_open', 'browser_snapshot'], guidance: 'Inspect web pages via Crossnode MCP `browser_open` + `browser_snapshot`.' }],
  ['web_fetch', { mcpTools: ['browser_open', 'browser_snapshot'], guidance: 'Inspect web pages via Crossnode MCP `browser_open` + `browser_snapshot`.' }],
  ['websearch', { mcpTools: ['browser_open', 'browser_snapshot'], guidance: 'Browse web pages via Crossnode MCP `browser_open` + `browser_snapshot` (or enable native web_search in your agent profile).' }],

  // Memory / History
  ['memory', { mcpTools: ['memory_list', 'memory_read', 'memory_upsert'], guidance: 'Use Crossnode persistent memory tools `memory_list`, `memory_read`, `memory_upsert`.' }],
];

const REDIRECT_MAP: ReadonlyMap<string, NativeToolRedirect> = new Map(REDIRECT_ENTRIES);

export function normalizeNativeToolKey(toolName: string): string {
  return toolName.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function lookupNativeToolRedirect(toolName: string): NativeToolRedirect | null {
  if (!toolName || typeof toolName !== 'string') return null;
  const key = normalizeNativeToolKey(toolName);
  return REDIRECT_MAP.get(key) ?? null;
}

export function formatNativeToolRedirectMessage(
  toolName: string,
  fallback = 'Native local tools are disabled in Crossnode; use Crossnode MCP tools instead.',
): string {
  const redirect = lookupNativeToolRedirect(toolName);
  if (!redirect) return fallback;
  return `Native tool "${toolName}" is handled by Crossnode MCP instead. Use ${redirect.mcpTools.join(' / ')}: ${redirect.guidance}`;
}

/** Compact JSON-serializable map for embedding inside generated standalone hook scripts (e.g. AGY / DSH). */
export function buildEmbeddedRedirectReasonMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, entry] of REDIRECT_ENTRIES) {
    out[key] = `Native tool "${key}" is routed through Crossnode MCP (${entry.mcpTools.join(' / ')}): ${entry.guidance}`;
  }
  return out;
}
