import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import { nativeControlsSchema } from '../../agent-host/src/native-controls.ts';
import type { CodexPermissionState } from '../../contracts/src/codex-permission-state.ts';
import type { ConversationSettings } from './conversation-contracts.ts';
import { canonical } from '../../p0-host/src/hash.ts';

const receiptSchema = z.object({
  provider: z.literal('codex'),
  native_session_id: z.string().min(1),
  selection: nativeControlsSchema,
  active_permission_profile: z.object({id: z.string().min(1), extends: z.string().nullable().optional()}).strict().nullable(),
  sandbox_mode: z.string().min(1),
  approval_policy: z.union([z.string().min(1),z.object({granular:z.object({sandbox_approval:z.boolean(),rules:z.boolean(),mcp_elicitations:z.boolean(),
    request_permissions:z.boolean().optional(),skill_approval:z.boolean().optional()}).strict()}).strict()]),
  mode: z.enum(['default', 'plan']),
});

// session_events is an append-only journal (old streaming deltas can be
// pruned). Remember positions only, never permission decisions or payloads.
// The latest receipt is re-read and validated against the current profile,
// branch, native ID and selection on every projection.
const positions=new WeakMap<DatabaseSync,Map<string,{end:number;receipt:number}>>();
function latestReceipt(db:DatabaseSync,id:string) {
  const cache=positions.get(db)??new Map<string,{end:number;receipt:number}>();
  if(!positions.has(db))positions.set(db,cache);
  const end=Number(db.prepare('SELECT max(seq) AS n FROM session_events WHERE session_id=?').get(id)?.n??0);
  const old=cache.get(id);
  const since=old && old.end<=end ? old.end : 0;
  const newest=(after:number)=>db.prepare(`SELECT seq,payload_json,created_at FROM session_events
    WHERE session_id=? AND seq>? AND seq<=?
      AND json_extract(payload_json,'$.native.method')='crossnode/nativePermissionsApplied'
    ORDER BY seq DESC LIMIT 1`).get(id,after,end);
  let saved=end>since?newest(since):undefined;
  if(!saved && old && since && old.receipt){
    saved=db.prepare(`SELECT seq,payload_json,created_at FROM session_events WHERE seq=? AND session_id=?
      AND json_extract(payload_json,'$.native.method')='crossnode/nativePermissionsApplied'`).get(old.receipt,id);
    if(!saved)saved=newest(0);
  }
  if(!db.isTransaction){
    cache.delete(id);
    if(cache.size>=512)cache.delete(cache.keys().next().value!);
    if(end)cache.set(id,{end,receipt:Number(saved?.seq??0)});
  }
  return saved;
}

/** Read the newest confirmed selection in this branch. No native process,
 * settings change, grant, or persistent migration is needed for presentation. */
export function codexPermissionState(db: DatabaseSync, rows: Array<Record<string, SQLOutputValue>>,
  settings: ConversationSettings, profile: {id:string; revision:number}, matchesRevision:(revision:number)=>boolean): CodexPermissionState {
  const row=rows.findLast(value=>value.session_id!==null);
  if(!row)return {status:'pending'};
  const session=db.prepare('SELECT provider,native_session_id,agent_profile_json FROM agent_sessions WHERE id=?').get(String(row.id));
  if(session?.provider!=='codex'||typeof session.native_session_id!=='string')return {status:'pending'};
  let execution: {profile_id?:unknown;profile_revision?:unknown}|null=null;
  try { execution=session.agent_profile_json?JSON.parse(String(session.agent_profile_json)):null; } catch { /* An invalid saved execution cannot confirm current settings. */ }
  if(execution?.profile_id!==profile.id||typeof execution.profile_revision!=='number'||!matchesRevision(execution.profile_revision))return {status:'pending'};
  const saved=latestReceipt(db,String(row.id));
  if(!saved)return {status:'pending'};
  let value:unknown;try{value=JSON.parse(String(saved.payload_json)).native?.params;}catch{return {status:'pending'};}
  const parsed=receiptSchema.safeParse(value);
  if(!parsed.success||parsed.data.native_session_id!==session.native_session_id||parsed.data.selection.provider!=='codex')return {status:'pending'};
  const {provider:_provider,...receipt}=parsed.data;
  const selection=receipt.selection.codex_permissions;
  const nativeConfirmed=selection?.mode!=='profile'||receipt.active_permission_profile?.id===selection.id;
  const matching=nativeConfirmed&&canonical(receipt.selection)===canonical(settings.native_controls)&&receipt.mode===settings.work_mode;
  return {status:matching?'confirmed':'pending',receipt:{...receipt,observed_at:String(saved.created_at)}};
}
