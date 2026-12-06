import { z } from 'zod';
import {codexPermissionProfilesSchema} from './codex-permission-profiles.ts';

/** Public projection only: native config, credentials, URLs and raw errors never leave the adapter. */
export const nativeMcpServerSchema = z.object({
  name: z.string().min(1).max(512),
  status: z.enum(['connected','failed','needs-auth','pending','disabled','unknown']),
  source: z.enum(['sdk','plugin','user','project','local','dynamic','managed','enterprise','claudeai','agent','unknown']),
}).strict();
const reason = z.string().regex(/^[A-Z0-9_]{1,100}$/);
export const nativeMcpStatusResultSchema = z.object({
  status: z.enum(['available','unavailable']),
  observed_at: z.string().datetime(),
  native_session_id: z.string().min(1).max(200).nullable(),
  reconnect_allowed: z.boolean(),
  reload_allowed:z.boolean().optional(),
  oauth_login_allowed:z.boolean().optional(),
  reload_scope:z.literal('all').optional(),
  permission_profiles:codexPermissionProfilesSchema.optional(),
  reason: reason.optional(),
  servers: z.array(nativeMcpServerSchema),
}).strict();
export const nativeMcpReconnectResultSchema = z.object({
  status: z.enum(['connected','not_connected','rejected','unknown']),
  native_session_id: z.string().min(1).max(200).nullable(),
  server_name: z.string().min(1).max(512),
  reason: reason.optional(),
  snapshot: nativeMcpStatusResultSchema.optional(),
}).strict();
export type NativeMcpServer = z.infer<typeof nativeMcpServerSchema>;
export type NativeMcpStatusResult = z.infer<typeof nativeMcpStatusResultSchema>;
export type NativeMcpReconnectResult = z.infer<typeof nativeMcpReconnectResultSchema>;
export const nativeMcpReloadResultSchema=z.object({
  status:z.enum(['accepted','rejected','unknown']),
  native_session_id:z.string().min(1).max(200).nullable(),
  reason:reason.optional(),
}).strict();
export type NativeMcpReloadResult=z.infer<typeof nativeMcpReloadResultSchema>;
export type ConversationMcpReloadResult=NativeMcpReloadResult & {id:string;conversation_id:string;session_id:string};
export type ConversationMcpStatus = NativeMcpStatusResult & {
  conversation_id: string;
  conversation_revision: number;
  session_id: string | null;
  pending_reconnect_id?: string;
  pending_reload_id?:string;
  pending_oauth_ids?:string[];
};
export type ConversationMcpReconnectResult = NativeMcpReconnectResult & {
  id: string;
  conversation_id: string;
  session_id: string;
};
