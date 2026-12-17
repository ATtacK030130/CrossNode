import { z } from 'zod';
import type { Grant } from './index.ts';

export const permissionModeSchema = z.enum(['read_only', 'ask', 'auto', 'full_access']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;
export const nativePermissionAuthoritySchema = z
  .object({
    provider: z.literal('claude'),
    mode: z.enum(['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']),
  })
  .strict();
export const uploadGrantScopeSchema = z.enum(['once', 'session_origin']);
export const browserUploadPreviewSchema = z.object({
  browser_id: z.string(),
  target_url: z.string(),
  target_origin: z.string(),
  action: z.enum(['upload', 'drop_files']),
  upload_mode: z.string(),
  files: z.array(z.object({
    path: z.string(), name: z.string(), bytes: z.number().int().nonnegative(),
    mime_type: z.string(), external: z.boolean(),
  })),
});

export type BrowserUploadPreview = z.infer<typeof browserUploadPreviewSchema>;

export const approvalTools = [
  'changes_apply',
  'changes_restore',
  'commands_start',
  'commands_exec',
  'browser_upload',
  'browser_action',
  'browser_batch',
  'browser_eval',
  'browser_emulate',
  'browser_navigate',
  'browser_open',
  'mcp_call',
  'skills_install',
  'skills_install_cancel',
] as const;

export function permissionAuthorization(mode: PermissionMode, commandProfiles: readonly string[]) {
  return {
    permission_mode: mode,
    modes:
      mode === 'read_only'
        ? (['read'] as ('read' | 'edit' | 'execute')[])
        : (['read', 'edit', 'execute'] as ('read' | 'edit' | 'execute')[]),
    command_profiles: mode === 'read_only' ? [] : [...commandProfiles],
    approval_tools: [],
  };
}

export function permissionCanUseNodeCommand(grant: Pick<Grant, 'permission_mode' | 'modes'>) {
  return (
    grant.modes.includes('execute') &&
    ['ask', 'auto', 'full_access'].includes(grant.permission_mode ?? '')
  );
}

export interface TurnWorkspaceContext {
  project_name: string;
  workspace_root?: string;
  execution_node_platform: string;
  agent_host_is_remote: boolean;
  agent_cwd_is_workspace: boolean;
  checkout_id?: string;
}

/** Fresh per-turn policy: no static native process can retain an obsolete grant mode. */
export function turnPermissionContext(
  grant: Pick<Grant, 'permission_mode' | 'modes' | 'approval_tools'>,
  workspace?: TurnWorkspaceContext,
): string {
  if (!grant.permission_mode) return ''; // Legacy grants discover their exact capabilities via workspace_info.
  const canExecute = permissionCanUseNodeCommand(grant);
  const workspaceGuidance = workspace
    ? workspace.agent_cwd_is_workspace
      ? '\nVerify actual workspace contents with files_list or files_search rather than inferring from screenshots.'
      : '\nProject files live on the execution node at workspace_root, NOT in this Agent process working directory (an isolated runtime directory). Use Crossnode MCP tools (files_list, files_search, files_read, changes_apply, commands_exec) for project work; do not use native Bash/Read/Glob/LS on the Agent host to look for project files, and verify workspace contents with files_list/files_search rather than inferring them from user screenshots.'
    : '';
  return (
    '\n\n[Crossnode current-turn authorization]\n' +
    JSON.stringify({
      permission_mode: grant.permission_mode ?? null,
      command_execution_available: canExecute,
      command_requires_approval: false,
      ...(workspace
        ? {
            project_name: workspace.project_name,
            ...(workspace.workspace_root ? { workspace_root: workspace.workspace_root } : {}),
            execution_node_platform: workspace.execution_node_platform,
            agent_host_is_remote: workspace.agent_host_is_remote,
            agent_cwd_is_workspace: workspace.agent_cwd_is_workspace,
            ...(workspace.checkout_id && workspace.checkout_id !== 'primary'
              ? { checkout_id: workspace.checkout_id }
              : {}),
          }
        : {}),
    }) +
    workspaceGuidance +
    '\nFor background commands, poll commands_status(wait_ms:30000) and read commands_output from saved cursors when results are needed. Reuse the original operation_id to read prior command output on this branch.' +
    (canExecute
      ? '\nExecute task commands directly via commands_exec without asking for chat approval; missing command profiles do not restrict commands_exec.'
      : '\nRead-only turn; call workspace_info for current capabilities.') +
    '\n'
  );
}
