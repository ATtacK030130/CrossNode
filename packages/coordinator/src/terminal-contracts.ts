import {z} from 'zod';
import {id} from '../../contracts/src/index.ts';

export const terminalTargetSchema=z.object({kind:z.enum(['conversation','team_conversation']),id}).strict();
export const terminalScopeSchema=z.object({project_id:id,target:terminalTargetSchema}).strict();
export type TerminalScope=z.infer<typeof terminalScopeSchema>;
export type TerminalTarget=z.infer<typeof terminalTargetSchema>;
const terminalCreateSchema=terminalScopeSchema.extend({id,node_id:z.string().min(1).default('local'),cols:z.number().int().min(2).max(1000).default(100),rows:z.number().int().min(1).max(1000).default(30),shell:z.enum(['default','pwsh','powershell','cmd','zsh','bash','sh']).optional(),cwd:z.string().min(1).max(4096).optional()});
export const terminalProcedures={
  'terminals.targets':terminalScopeSchema,
  'terminals.list':terminalScopeSchema,
  'terminals.create':terminalCreateSchema,
  'terminals.ensure':terminalCreateSchema,
  'terminals.get':terminalScopeSchema.extend({terminal_id:id}),
  'terminals.close':terminalScopeSchema.extend({terminal_id:id}),
  'terminals.preview':terminalScopeSchema.extend({terminal_id:id,id,url:z.string().min(1).max(4096),native_view:z.boolean().optional()}),
};
export interface TerminalNodeTarget {node_id:string;name:string;username?:string;shell?:string;connected?:boolean;kind:'local'|'remote'}
export interface TerminalRecord extends TerminalScope {
  id:string;node_id:string;name:string;username?:string;shell:string;cwd:string;
  status:'starting'|'running'|'exited'|'disconnected'|'failed';epoch:string;last_seq:number;
  exit_code:number|null;created_at:string;updated_at:string;error?:{code:string;message:string};
}
export type TerminalEvent={type:'output';epoch:string;seq:number;data:string}|{type:'state';terminal:TerminalRecord}|{type:'detached';reason:'superseded'|'closed'};
