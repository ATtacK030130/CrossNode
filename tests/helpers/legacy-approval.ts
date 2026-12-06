import type {Grant,ToolName} from '../../packages/contracts/src/index.ts';
import {toolSchemas} from '../../packages/contracts/src/index.ts';
import {executionArguments} from '../../packages/contracts/src/tool-presentation.ts';
import type {Host} from '../../packages/p0-host/src/host.ts';
import type {ApprovalEnvelope} from '../../packages/p0-host/src/store.ts';
import {hash,canonical} from '../../packages/p0-host/src/hash.ts';
import {resolveNodeCommand} from '../../packages/p0-host/src/node-command.ts';

/** Data produced by the pre-removal Host. No opt-in approval behavior exists
 * in production; recovery tests construct historical records explicitly. */
export async function seedLegacyApproval(host:Host,grant:Grant,tool:ToolName,input:Record<string,unknown>){
  const args=toolSchemas[tool].parse(input) as Record<string,unknown>;
  delete args.response_detail;
  const intent=executionArguments(tool,args);
  const record=host.store.create(grant.id,tool,String(args.idempotency_key),args,intent);
  let resolved:ApprovalEnvelope['resolved_command'];
  if(tool==='commands_exec'){
    const command=await resolveNodeCommand(args,host.files.root);
    resolved={executable:command.profile.executable,cwd:command.cwd};
  }
  const envelope=(host as unknown as {approvalEnvelope:(grant:Grant,id:string,args:Record<string,unknown>,tool:string,origin:'agent_request',resolved?:ApprovalEnvelope['resolved_command'])=>ApprovalEnvelope})
    .approvalEnvelope(grant,record.operation.id,args,tool,'agent_request',resolved);
  host.store.requestApproval(record.operation.id,hash(canonical(envelope)),envelope);
  return host.store.localGet(record.operation.id);
}
