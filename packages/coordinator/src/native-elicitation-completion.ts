import {z} from 'zod';
import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Host} from '../../p0-host/src/host.ts';

const id=z.string().min(1).max(512);
const frameSchema=z.object({type:z.literal('crossnode.runtime.elicitation_completed'),id,
  receipt:z.object({operation_id:id,request_id:id,server_name:id,elicitation_id:id,native_session_id:id}).strict()}).strict();
export interface ElicitationRuntimeScope {projectId:string;nodeId:string;directory:string;leaseDigest:string}
/** A completion reports only an existing accepted URL's outcome. It grants no
 * capability and never issues a tool call using a retired turn's token. */
export function applyNativeElicitationCompletion(db:DatabaseSync,host:Host,scope:ElicitationRuntimeScope,input:unknown):boolean {
  const parsed=frameSchema.safeParse(input);if(!parsed.success)return false;
  const {id:sessionId,receipt}=parsed.data;
  const session=db.prepare('SELECT project_id,node_id,grant_id,native_session_id,runtime_directory FROM agent_sessions WHERE id=?').get(sessionId);
  if(!session||session.project_id!==scope.projectId||session.node_id!==scope.nodeId||
    session.runtime_directory!==scope.directory||session.native_session_id!==receipt.native_session_id||host.config.workspace.id!==scope.projectId)return false;
  const saved=db.prepare('SELECT record_json FROM session_durable_turns WHERE session_id=?').get(sessionId);
  if(scope.nodeId!=='local'&&!saved)return false;
  if(saved){const record=JSON.parse(String(saved.record_json));if(record.lease_sha256!==scope.leaseDigest||record.runtime_directory!==scope.directory)return false;}
  const key='elicitation-'+createHash('sha256').update(receipt.request_id).digest('hex');
  const operation=host.store.lookup(String(session.grant_id),key);
  if(!operation||operation.id!==receipt.operation_id||operation.tool!=='agent_user_input')return false;
  const request=host.store.operationRequest(operation.id) as {provider?:string;native_tool?:string;elicitation?:{mode?:string;server_name?:string;elicitation_id?:string}};
  if(request.provider!=='claude'||request.native_tool!=='mcp_elicitation'||request.elicitation?.mode!=='url'||
    request.elicitation.server_name!==receipt.server_name||request.elicitation.elicitation_id!==receipt.elicitation_id)return false;
  return host.completeUserElicitation(operation.id);
}
