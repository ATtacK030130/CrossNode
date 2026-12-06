import { z } from 'zod';

/** An authorization URL is user-facing state for this attempt, never a token
 * or proof of connection. Preserve its query exactly for the native callback. */
export const nativeMcpOAuthUrlSchema = z.string().refine(value => {
  try {
    const url=new URL(value);
    return ['http:','https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}, 'Codex returned an invalid MCP authorization URL.');

export const nativeMcpOAuthResultSchema = z.object({
  status:z.enum(['pending','succeeded','failed','unknown','rejected']),
  native_session_id:z.string().min(1).max(200).nullable(),
  server_name:z.string().min(1).max(512),
  login_id:z.string().min(1).optional(),
  authorization_url:nativeMcpOAuthUrlSchema.optional(),
  reason:z.string().regex(/^[A-Z0-9_]{1,100}$/).optional(),
}).strict();
export type NativeMcpOAuthResult=z.infer<typeof nativeMcpOAuthResultSchema>;
export type ConversationMcpOAuthResult=NativeMcpOAuthResult & {
  id:string;conversation_id:string;session_id:string;
  /** Host-side callback tunnel readiness. Native adapters never assert this. */
  browser_ready?:boolean;
  /** An explicit new intent may retry an unconfirmed attempt; get never retries. */
  restart_allowed?:boolean;
};

