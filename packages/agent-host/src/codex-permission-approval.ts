import { z } from 'zod';
import type { NativeApprovalDecision, NativeApprovalRequest } from './native-approval.ts';
import type { NativeAgentSource } from '../../contracts/src/native-subagents.ts';

// Public app-server PermissionsRequestApprovalParams. Keep legacy read/write
// paths and current permission-profile entries in their execution-node form.
const specialPath = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('root')}),
  z.object({kind:z.literal('minimal')}),
  z.object({kind:z.literal('project_roots'),subpath:z.string().nullish()}),
  z.object({kind:z.literal('tmpdir')}),
  z.object({kind:z.literal('slash_tmp')}),
  z.object({kind:z.literal('unknown'),path:z.string(),subpath:z.string().nullish()}),
]);
const fileSystemPath = z.discriminatedUnion('type', [
  z.object({type:z.literal('path'),path:z.string()}),
  z.object({type:z.literal('glob_pattern'),pattern:z.string()}),
  z.object({type:z.literal('special'),value:specialPath}),
]);
export const codexRequestedPermissionsSchema = z.object({
  network:z.object({enabled:z.boolean().nullish()}).nullish(),
  fileSystem:z.object({
    read:z.array(z.string()).nullish(),
    write:z.array(z.string()).nullish(),
    entries:z.array(z.object({path:fileSystemPath,access:z.enum(['read','write','deny'])})).nullish(),
    globScanMaxDepth:z.number().int().positive().nullish(),
  }).nullish(),
}).strict();

export const codexPermissionsApprovalParamsSchema = z.object({
  threadId:z.string().min(1),turnId:z.string().min(1),itemId:z.string().min(1),cwd:z.string(),
  environmentId:z.string().nullish(),reason:z.string().nullish(),
  // Display metadata added by recent servers; older requests remain actionable.
  startedAtMs:z.number().int().optional(),
  permissions:codexRequestedPermissionsSchema,
});

export type CodexGrantedPermissions = z.infer<typeof codexRequestedPermissionsSchema>;
export interface CodexPermissionsApprovalResponse {
  permissions: CodexGrantedPermissions;
  scope: 'turn';
}

/** NativeApprovalHandler grants one reviewed operation. It cannot authorize a
 * session-persistent permission profile or change Crossnode's project grant.
 * The generic approve action grants exactly the displayed requested subset;
 * future UI subset/session choices must be represented explicitly. */
export function prepareCodexPermissionsApproval(
  requestId: string,
  params: unknown,
  source?: NativeAgentSource,
): {request:NativeApprovalRequest; respond:(decision:NativeApprovalDecision)=>CodexPermissionsApprovalResponse} {
  const parsed=codexPermissionsApprovalParamsSchema.parse(params);
  const requested=structuredClone(parsed.permissions);
  return {
    request:{request_id:requestId,tool_name:'item/permissions/requestApproval',input:parsed,...(source?{source}:{})},
    respond: decision => ({
      // updatedInput belongs to command-edit approval, not permission grants.
      // Never let it inject additional rights or promote this to session scope.
      permissions:decision.behavior==='allow'?structuredClone(requested):{},
      scope:'turn',
    }),
  };
}

export function denyCodexPermissionsApproval(): CodexPermissionsApprovalResponse {
  return {permissions:{},scope:'turn'};
}
