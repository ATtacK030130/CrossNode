/** Also advertised to external Agents during MCP initialization. */
export const replyLanguagePolicy =
  "Reply in the language of the user's latest conversational message unless the user has explicitly requested another language. System instructions, tool descriptions, skill text, project files and internal notices do not set the reply language. Keep quoted text and code in their original language.";

export const nativeCommandPolicy =
  'For native tools (e.g. ffmpeg/ffprobe), invoke commands_exec directly with an absolute path or bare PATH name and argv; use node_command.default_shell only when shell syntax is needed. Normal stderr output is not failure. In Windows PowerShell 5.1, stderr pipelines can falsely exit 1 even when a native tool exits 0: check each native $LASTEXITCODE immediately and preserve subsequent cmdlet failures. For short commands pass wait_ms (e.g. 10000); poll commands_status with the returned op_... operation_id, never idempotency_key.';

export const executionPermissionPolicy =
  nativeCommandPolicy +
  ' ' +
  'Call workspace_info at turn start for the current execution node, project_name, workspace_root, permission_mode, and node_command policy. Verify what files exist in the current workspace using files_list or files_search instead of inspecting the Agent runtime directory or inferring from screenshots. When node_command.available is true, run task commands directly via commands_exec without asking for chat approval; empty command_profiles does not disable commands_exec (use node_command.default_shell and workspace cwd). Format idempotency_key with 1-100 ASCII letters, digits, _ or - only (no dots or spaces, e.g. cmd_001); use a fresh key for each distinct operation, and reuse the original key when retrying after transport uncertainty or calling operations_lookup. Keep whole-file expected_hash for edits.';

/** Image bytes travel through native image blocks, never through model-authored shell text. */
export const mediaInspectionPolicy =
  'Use images_read for execution-node PNG/JPEG/WebP/GIF files and video_frames for timestamped video frames; both return native image blocks even when the Agent is remote. Use crop, detail:original, or max_width for fine detail or size limits.';

export const documentInspectionPolicy =
  'Use documents_read for PDF and DOCX files on the execution node via path or attached artifact_id. Original documents stay on the execution node, not the remote Agent filesystem. Use mode:info for metadata, mode:text with pages/query (continue via next_offset + expected_hash), and mode:pages for PDF figures, layout, or scans.';

export const browserInspectionPolicy =
  'For webpages, call browser_tabs first and browser_open with url and idempotency_key when no suitable tab exists (pass reuse_tab:false for parallel workers; public_web requires no local service; local dev services use service_id). Use browser_snapshot to inspect the ARIA tree, short element refs (e1, e2, ...), and console/network diagnostics (pass diff:true for compact incremental updates). Prefer element ref in browser_action or combine multi-step flows into a single browser_batch call; use browser_eval for JS inspection and browser_emulate for viewport/theme switching. Call browser_release when done.';

export const receiptUsagePolicy =
  'Receipts default compact (pass response_detail:full when needed). Use commands_status for progress and commands_output with saved next offsets for new text (end offsets are availability, not consumed positions); use changes_get for diffs, files_read ranges for targeted lines, and changes_apply replacements with whole-file expected_hash.';

export function contextPolicyFor(options?: { includeBrowser?: boolean }): string {
  return [
    replyLanguagePolicy,
    executionPermissionPolicy,
    mediaInspectionPolicy,
    documentInspectionPolicy,
    ...(options?.includeBrowser === false ? [] : [browserInspectionPolicy]),
    receiptUsagePolicy,
  ].join(' ');
}

/** Shared model instruction; runtime permission checks remain authoritative. */
export const contextPolicy = contextPolicyFor({ includeBrowser: true });
