/**
 * Unified Crossnode Smart Tool Redirection map.
 *
 * When any agent (Claude Code, Antigravity, Codex, MiniMax, DSH) invokes a disabled native
 * tool—or hallucinates another provider's native tool name (e.g. Read/Edit/Bash/apply_patch)—the
 * runtime guard returns a precise, actionable pointer to the equivalent Crossnode MCP tool
 * instead of a generic blind denial. Security & execution-node boundaries remain unchanged.
 *
 * Names are matched case-insensitively with every non-alphanumeric character removed, so
 * `MultiEdit`, `multi_edit`, `multi-edit` and `Multi Edit` all resolve to the same entry.
 */

export interface NativeToolRedirect {
  readonly mcpTools: readonly string[];
  readonly guidance: string;
}

type RedirectEntry = readonly [aliases: readonly string[], redirect: NativeToolRedirect];

const READ_GUIDANCE =
  'Read execution-node files with `files_read` (line ranges via `range.start_line`/`end_line`, `range.line_numbers:true` for numbered output, up to 10 files per call). Use `images_read` for images and `documents_read` for PDF/DOCX.';
const EDIT_GUIDANCE =
  'Edit files with `changes_apply` using `replacements:[{old_text,new_text,replace_all?}]` plus the whole-file `expected_hash` from `files_read`/`files_stat`. One call can edit up to 30 files atomically.';
const WRITE_GUIDANCE =
  'Create or overwrite files with `changes_apply` using `content` and `expected_hash` (null creates the file and its parent directories; otherwise the sha256 from `files_read`/`files_stat`).';
const SHELL_GUIDANCE =
  'Run commands on the execution node with `commands_exec` (`wait_ms` up to 600000 for synchronous runs; for longer jobs poll `commands_status` with `wait_ms` and read new text with `commands_output`).';
const SWARM_GUIDANCE =
  'Delegate parallel or cross-model work with `swarm_models` (models in your profile) and `swarm_spawn` (workers on the shared Swarm board).';

const REDIRECT_ENTRIES: readonly RedirectEntry[] = [
  // File read / inspect
  [['read', 'read_file', 'view_file', 'view', 'cat', 'read_many_files', 'open_file'], { mcpTools: ['files_read'], guidance: READ_GUIDANCE }],
  [['notebookread', 'read_notebook'], { mcpTools: ['files_read'], guidance: 'Read notebooks as JSON text with `files_read`; edit cells with `changes_apply` replacements.' }],
  [['view_file_outline', 'view_code_item', 'document_symbols', 'workspace_symbols'], { mcpTools: ['files_search', 'files_read'], guidance: 'Locate symbols with `files_search` (`regex:true`, `glob`) and inspect them with `files_read` line ranges.' }],
  [['stat', 'file_info', 'get_file_info'], { mcpTools: ['files_stat'], guidance: 'Check file existence, size and sha256 with `files_stat` (cheaper than a full read when you only need the hash for `changes_apply`).' }],
  [['view_image', 'read_image', 'image_view', 'screenshot_view'], { mcpTools: ['images_read'], guidance: 'Inspect execution-node PNG/JPEG/WebP files with `images_read` (use `crop` or `detail:"original"` for fine detail).' }],
  [['read_pdf', 'read_document', 'read_docx', 'pdf'], { mcpTools: ['documents_read'], guidance: 'Read PDF/DOCX files with `documents_read` (`mode:"text"` with `pages`/`query`, `mode:"pages"` for layout or scans).' }],
  [['view_video', 'read_video', 'video_frames'], { mcpTools: ['video_frames'], guidance: 'Sample timestamped frames from execution-node videos with `video_frames`.' }],

  // File write / edit / delete
  [['write', 'write_file', 'write_to_file', 'create_file', 'save_file'], { mcpTools: ['changes_apply'], guidance: WRITE_GUIDANCE }],
  [['edit', 'edit_file', 'str_replace', 'str_replace_editor', 'str_replace_based_edit_tool', 'replace', 'replace_in_file', 'replace_file_content', 'search_replace'], { mcpTools: ['changes_apply'], guidance: EDIT_GUIDANCE }],
  [['multi_edit', 'multi_replace_file_content', 'batch_edit'], { mcpTools: ['changes_apply'], guidance: EDIT_GUIDANCE }],
  [['apply_patch', 'patch', 'apply_diff'], { mcpTools: ['changes_apply'], guidance: 'Crossnode has no patch tool: express each hunk as `changes_apply` `replacements:[{old_text,new_text}]` (or full `content`) with the file\'s `expected_hash`.' }],
  [['notebookedit', 'edit_notebook'], { mcpTools: ['files_read', 'changes_apply'], guidance: 'Read the notebook JSON with `files_read`, then edit cell sources with `changes_apply` replacements.' }],
  [['delete_file', 'remove_file', 'rm'], { mcpTools: ['changes_apply'], guidance: 'Delete files with `changes_apply` using `{path, expected_hash, delete:true}`.' }],

  // Directory listing & search
  [['ls', 'list_dir', 'list_directory', 'list_files', 'dir'], { mcpTools: ['files_list'], guidance: 'List directories with `files_list` (`path`, `limit`/`offset`, `include_ignored:true`).' }],
  [['glob', 'find_by_name', 'find_files', 'file_search', 'find'], { mcpTools: ['files_list'], guidance: 'Find files by pattern with `files_list(pattern:"**/*.tsx")`.' }],
  [['grep', 'grep_search', 'ripgrep', 'rg', 'search_file_content', 'search_files', 'codebase_search', 'search_code', 'lsp'], { mcpTools: ['files_search'], guidance: 'Search code with `files_search` (`regex:true`, `glob`, `context_lines` 0-5, `case_sensitive:false`, `next_cursor` pagination).' }],

  // Shell / command execution
  [['bash', 'shell', 'local_shell', 'run_command', 'run_shell_command', 'execute_command', 'exec_command', 'run_terminal_command', 'terminal', 'powershell'], { mcpTools: ['commands_exec'], guidance: SHELL_GUIDANCE }],
  [['bashoutput', 'taskoutput', 'command_status', 'get_command_status', 'manage_task', 'monitor', 'read_terminal'], { mcpTools: ['commands_status', 'commands_output'], guidance: 'Follow a running command with `commands_status` (long-poll with `wait_ms`) and read new output with `commands_output` from the saved offsets.' }],
  [['killshell', 'killbash', 'taskstop', 'kill_command', 'terminate_command', 'stop_command'], { mcpTools: ['commands_cancel'], guidance: 'Stop a running execution-node command with `commands_cancel` and its `op_...` operation id.' }],
  [['write_stdin', 'send_command_input', 'send_input'], { mcpTools: ['commands_exec'], guidance: 'Interactive stdin is not supported: rerun the command non-interactively with `commands_exec` (pass answers as flags, args, or a script).' }],

  // Multi-agent / Swarm / Worktree
  [['swarm', 'workflow', 'run_workflow'], { mcpTools: ['swarm_overview_update', 'swarm_spawn'], guidance: 'Orchestrate multi-track work with `swarm_overview_update` (workstreams) + `swarm_spawn` (workers).' }],
  [['agent', 'task', 'subagent', 'spawn_agent', 'invoke_subagent', 'define_subagent', 'create_agent'], { mcpTools: ['swarm_models', 'swarm_spawn'], guidance: SWARM_GUIDANCE }],
  [['sendmessage', 'send_message', 'message_agent'], { mcpTools: ['swarm_post'], guidance: 'Message other Swarm members with `swarm_post` (`mentions:[name]` wakes them).' }],
  [['listagents', 'manage_subagents', 'agent_status'], { mcpTools: ['swarm_status'], guidance: 'Inspect Swarm members and their state with `swarm_status`.' }],
  [['enterworktree'], { mcpTools: ['swarm_spawn'], guidance: 'For isolated Git worktree execution, delegate via `swarm_spawn(workspace:"worktree")`.' }],
  [['exitworktree'], { mcpTools: ['swarm_land_plan', 'swarm_land_execute'], guidance: 'Worktree results are merged by the Swarm coordinator with `swarm_land_plan` + `swarm_land_execute`; workers report with `swarm_post`.' }],

  // Planning / interaction / scheduling
  [['todowrite', 'todo_write', 'update_plan', 'write_todos', 'todo'], { mcpTools: [], guidance: 'Keep your checklist in your reply (Swarm coordinators track workstreams with `swarm_overview_update`).' }],
  [['askuserquestion', 'ask_user', 'ask_followup_question', 'request_user_input', 'ask_question'], { mcpTools: ['swarm_post'], guidance: 'Ask the user directly in your reply. Unattended Swarm workers post `swarm_post(kind:"question")` to their coordinator instead.' }],
  [['enterplanmode', 'exitplanmode', 'plan_mode'], { mcpTools: [], guidance: 'Plan mode follows the Crossnode conversation permission; present the plan in your reply and wait for the owner when changes need approval.' }],
  [['skill', 'skills', 'load_skill', 'activate_skill', 'use_skill'], { mcpTools: ['extensions_list', 'skills_read'], guidance: 'List assigned skills with `extensions_list` and load the full SKILL.md and references with `skills_read`.' }],
  [['croncreate', 'crondelete', 'cronlist', 'schedulewakeup', 'schedule', 'remotetrigger'], { mcpTools: ['swarm_schedule'], guidance: 'Native scheduling tools are not available inside a Crossnode turn. In Swarm mode, use `swarm_schedule` (`action:"create"|"list"|"cancel"`, with `delay_seconds` / `interval_seconds` / `cron` and `target_name` to autonomously wake the coordinator or a worker). For long commands use `commands_exec` + `commands_status(wait_ms)`.' }],
  [['listmcpresourcestool', 'list_mcp_resources', 'readmcpresourcetool', 'read_mcp_resource'], { mcpTools: ['extensions_list', 'mcp_call'], guidance: 'Inspect assigned MCP extensions with `extensions_list` and call them through their `ext_` aliases or `mcp_call`.' }],

  // Web / Browser
  [['webfetch', 'web_fetch', 'fetch', 'read_url_content', 'url_fetch', 'fetch_url'], { mcpTools: ['browser_open', 'browser_snapshot'], guidance: 'Open pages with `browser_open` and read them with `browser_snapshot` (native fetch follows the profile\'s web_search setting).' }],
  [['websearch', 'web_search', 'search_web', 'google_search'], { mcpTools: ['browser_open', 'browser_snapshot'], guidance: 'Native web search follows the agent profile\'s web_search setting. Otherwise open a search results URL with `browser_open` and read it with `browser_snapshot`.' }],

  // Memory / History
  [['memory', 'save_memory', 'remember', 'memory_write'], { mcpTools: ['memory_list', 'memory_read', 'memory_upsert'], guidance: 'Use Crossnode persistent memory: `memory_list`, `memory_read`, and `memory_upsert` (when memory writes are allowed for this turn).' }],
];

/** Case-insensitive key with every separator removed (`MultiEdit` === `multi_edit`). */
export function normalizeNativeToolKey(toolName: string): string {
  return toolName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** The key shape older generated hook scripts compute (lowercase, spaces/dashes → `_`). */
function legacyHookKey(toolName: string): string {
  return toolName.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

const REDIRECT_MAP: ReadonlyMap<string, NativeToolRedirect> = (() => {
  const map = new Map<string, NativeToolRedirect>();
  for (const [aliases, redirect] of REDIRECT_ENTRIES) {
    for (const alias of aliases) {
      const key = normalizeNativeToolKey(alias);
      if (!map.has(key)) map.set(key, redirect);
    }
  }
  return map;
})();

export function lookupNativeToolRedirect(toolName: string): NativeToolRedirect | null {
  if (!toolName || typeof toolName !== 'string') return null;
  // MCP-qualified names (mcp__server__tool) are never native tools.
  if (toolName.startsWith('mcp__')) return null;
  return REDIRECT_MAP.get(normalizeNativeToolKey(toolName)) ?? null;
}

function describeRedirect(redirect: NativeToolRedirect): string {
  return redirect.mcpTools.length
    ? `Use ${redirect.mcpTools.map((tool) => '`' + tool + '`').join(' / ')}: ${redirect.guidance}`
    : redirect.guidance;
}

export function formatNativeToolRedirectMessage(
  toolName: string,
  fallback = 'Native local tools are disabled in Crossnode; use Crossnode MCP tools instead.',
): string {
  const redirect = lookupNativeToolRedirect(toolName);
  if (!redirect) return fallback;
  return `Native tool "${toolName}" is handled by Crossnode MCP instead. ${describeRedirect(redirect)}`;
}

/**
 * Compact JSON-serializable map for embedding inside generated standalone hook scripts (AGY / DSH).
 * Every alias is emitted both in the normalized form and in the legacy `lower_snake` form those
 * scripts compute, so `MultiEdit`, `multi_edit` and `apply_patch` all resolve inside the hook.
 */
export function buildEmbeddedRedirectReasonMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [aliases, redirect] of REDIRECT_ENTRIES) {
    const reason = (alias: string) =>
      `Native tool "${alias}" is routed through Crossnode MCP. ${describeRedirect(redirect)}`;
    for (const alias of aliases) {
      for (const key of new Set([normalizeNativeToolKey(alias), legacyHookKey(alias)])) {
        if (!(key in out)) out[key] = reason(alias);
      }
    }
  }
  return out;
}

/**
 * A compact native → Crossnode cheat sheet for Claude Code when its own file/shell tools are
 * unavailable (restricted remote-node mode, or worktree-jailed Swarm writes).
 */
export function claudeCrossnodeToolCheatSheet(mode: 'restricted' | 'worktree_jailed'): string {
  const lines = [
    'Crossnode tool map (native → Crossnode MCP on the execution node):',
    mode === 'restricted'
      ? '- Native file and shell tools are not available for this project; use these instead.'
      : '- Native Edit/Write/NotebookEdit/Bash are disabled in this isolated worktree; write files and run commands through these tools.',
    '- Read → files_read (paths[] up to 10; range.start_line/end_line; range.line_numbers:true; keep the returned whole-file hash). Images → images_read; PDF/DOCX → documents_read; video → video_frames.',
    '- Edit/MultiEdit → changes_apply replacements:[{old_text,new_text,replace_all?}] + expected_hash (from files_read or the cheaper files_stat); up to 30 files atomically.',
    '- Write → changes_apply {path, content, expected_hash:null to create | current sha256}; delete → {path, expected_hash, delete:true}.',
    '- Glob → files_list(pattern:"**/*.ts", sort_by:"mtime"); LS → files_list(path).',
    '- Grep → files_search (regex:true, glob, output_mode:"content"|"files_with_matches"|"count", context_lines 0-20, case_sensitive:false, next_cursor).',
    '- Bash → commands_exec (wait_ms ≤ 600000); longer runs: commands_status(wait_ms) + commands_output; stop: commands_cancel. No interactive stdin.',
    '- Parallel/cross-model work → swarm_models + swarm_spawn; Swarm timers/wakeups → swarm_schedule (`action:"create"|"list"|"cancel"`, `delay_seconds`/`interval_seconds`/`cron`, `target_name`); skills → extensions_list + skills_read.',
  ];
  return lines.join('\n');
}
