import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {normalizeClaudeQuota,claudeModelQuotaId} from '../packages/contracts/src/claude-quota.ts';
import {dashboardQuotaSchema,type DashboardQuota,type DashboardSnapshot} from '../packages/contracts/src/dashboard.ts';
import {DashboardQuotas} from '../packages/coordinator/src/dashboard-quota.ts';
import {catalogProfileSchema} from '../packages/agent-host/src/model-catalog.ts';
import type {QuotaReaderResult} from '../packages/agent-host/src/quota-reader-contract.ts';
import type {Nodes} from '../packages/coordinator/src/nodes.ts';

const legacy={id:'seven_day_overage_included',scope:'Overage',unit:'percent' as const,used_percent:9,window_minutes:10080};
const structured={id:'limit:weekly_scoped:e156db7845534515',scope:'Fable',unit:'percent' as const,used_percent:37,window_minutes:10080};
test('known semantic aliases collapse even when readings disagree; unrelated equal values remain separate',()=>{
 const q=normalizeClaudeQuota({windows:[legacy,structured,{...structured,id:'different-scope'},
   {...legacy,id:'seven_day_opus',scope:'Opus'},{...legacy,id:'seven_day',scope:undefined}]});
 assert.equal(q.windows.length,4);assert.equal(q.windows[0].id,'seven_day_fable');
 assert.equal(q.windows[0].used_percent,37);assert.equal(q.windows[0].scope,'Fable');
 assert.equal(q.windows.some(w=>w.id==='different-scope'),true);
 for(const scope of [{model:{display_name:'Fable'},surface:{display_name:'Cowork'}},
   {model:{id:'claude-opus',display_name:'Fable'}},{model:{display_name:'Fable 5.2'}},
   {model:{display_name:'Fable'},pool:'separate'}])assert.equal(claudeModelQuotaId(scope),undefined);
 assert.equal(claudeModelQuotaId({model:{display_name:'Fable'}}),'seven_day_fable');
 assert.deepEqual(normalizeClaudeQuota(q),q);
});

test('paid spend is a separate identity and money replaces its old percentage representation',()=>{
 const q=normalizeClaudeQuota({windows:[legacy,{id:'overage',unit:'percent' as const,used_percent:9},
  {id:'extra_usage',unit:'USD' as const,used:2.5,limit:10,remaining:7.5,enabled:false}]} as Pick<DashboardQuota,'windows'>);
 assert.equal(q.windows.length,2);assert.equal(q.windows[0].id,'seven_day_fable');
 assert.equal(q.windows[1].id,'extra_usage');assert.equal(q.windows[1].unit,'USD');
 assert.equal(q.windows[1].enabled,false);assert.equal(q.windows[1].used,2.5);
 assert.equal(q.windows[1].window_minutes,undefined);assert.equal(q.windows[1].calendar_period,'month');
 assert.equal(dashboardQuotaSchema.safeParse({status:'available',windows:[{...q.windows[1],limit:0}]}).success,true);
 assert.equal(dashboardQuotaSchema.safeParse({status:'available',windows:[{id:'normal',unit:'tokens',limit:0}]}).success,false);
});

test('persisted Claude cache normalizes before refresh, then fresh readings replace the legacy alias',async t=>{
 const db=new DatabaseSync(':memory:');let now=Date.now(),reads=0;
 const profile=catalogProfileSchema.parse({id:'p',name:'Claude',provider:'claude',node_id:'local',executable:process.execPath});
 const base:DashboardSnapshot={schema_version:1,project_id:'p',conversation_id:'c',team_conversation_id:null,session_id:null,
 agent_profile_id:'p',provider:'claude',model:null,revision:0,members:[],context:{used_tokens:null,window_tokens:null,used_percent:null,quality:'unavailable',observed_at:null,stale:false},
 speed:{tokens_per_second:null,output_tokens:null,duration_ms:null,quality:'unavailable',phase:'idle',basis:'generation',observed_at:null,stale:false},
 quota:{status:'unavailable',windows:[],reason:'not_reported',observed_at:null,stale:false,shared:false}};
 let quota:DashboardQuota={status:'available',windows:[structured]};
 const reader=async():Promise<QuotaReaderResult>=>{reads++;return{source:'fixture',model_called:false,update:{version:1,provider:'claude',observed_at:new Date(now).toISOString(),quota}};};
 let service=new DashboardQuotas(db,{} as Nodes,reader,()=>now);
 t.after(async()=>{await service.close();db.close();});
 await service.get(profile,base,true);await service.close();
 const row=db.prepare('SELECT result_json FROM dashboard_quota_sources').get()!;
 const saved=JSON.parse(String(row.result_json));saved.update.quota.windows=[legacy,structured];
 db.prepare('UPDATE dashboard_quota_sources SET result_json=?').run(JSON.stringify(saved));
 service=new DashboardQuotas(db,{} as Nodes,reader,()=>now);
 const restored=await service.get(profile,base);
 assert.equal(reads,1);assert.equal(restored.quota.windows.length,1);assert.equal(restored.quota.windows[0].used_percent,37);
 now+=61000;quota={status:'available',windows:[{...structured,used_percent:0}]};
 const fresh=await service.get(profile,base,true);
 assert.equal(fresh.quota.windows.length,1);assert.equal(fresh.quota.windows[0].used_percent,0);assert.equal(fresh.quota.stale,false);
 now+=61000;quota={status:'available',windows:[{id:'extra_usage',unit:'USD',used:2,limit:10,enabled:true}]};
 await service.get(profile,base,true);
 now+=61000;quota={status:'available',windows:[{id:'extra_usage',unit:'USD',used:3,limit:null,enabled:true}]};
 const uncapped=await service.get(profile,base,true);const paid=uncapped.quota.windows.find(w=>w.id==='extra_usage')!;
 assert.equal(paid.used,3);assert.equal(paid.limit,null);
});
