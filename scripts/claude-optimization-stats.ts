import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

type Entry={kind:string;payload_json:string};
/** Aggregate diagnostics only: no prompts, titles, accounts or individual IDs. */
export function summarizeClaudeOptimizations(events:Entry[]) {
  const titles:{samples:number;provider_hits:number;user_title_hits:number;fallback_tasks:number;
    native_tasks_avoided:number;outcomes:Record<string,number>;lookups:Record<string,number>;read_ms:number[]}=
    {samples:0,provider_hits:0,user_title_hits:0,fallback_tasks:0,native_tasks_avoided:0,outcomes:{},lookups:{},read_ms:[]};
  const prewarm:Record<string,Record<string,number>>={};
  const increment=(counts:Record<string,number>,key:string)=>{counts[key]=(counts[key]??0)+1;};
  for(const event of events){
    let value:any;try{value=JSON.parse(event.payload_json);}catch{continue;}
    if(event.kind==='conversation.title_observation'&&value?.version===1){
      if(!['native_applied','generated_applied','generation_incomplete','superseded','empty_generated','failed'].includes(value.outcome))continue;
      titles.samples++;increment(titles.outcomes,value.outcome);
      if(['not_supported','unavailable','no_title','context_mismatch','read_error','matched'].includes(value.native_lookup))increment(titles.lookups,value.native_lookup);
      if(Number.isSafeInteger(value.native_read_ms)&&value.native_read_ms>=0)titles.read_ms.push(value.native_read_ms);
      if(value.generated_task_started===true)titles.fallback_tasks++;
      if(value.outcome==='native_applied'&&value.generated_task_started===false){
        titles.native_tasks_avoided++;
        if(value.native_source==='provider')titles.provider_hits++;
        if(value.native_source==='user')titles.user_title_hits++;
      }
    }else if(event.kind==='runtime.claude_prewarm'&&['selection','prepare','reserve','worker'].includes(value?.stage)&&
      typeof value.reason==='string'&&/^[a-z_]{1,64}$/.test(value.reason)){
      increment(prewarm[value.stage]??=(Object.create(null) as Record<string,number>),value.reason);
      if(value.stage==='worker'&&['expired','cancelled','not_ready','configuration_changed','prepare_failed'].includes(value.miss_reason))
        increment(prewarm.worker_misses??=(Object.create(null) as Record<string,number>),value.miss_reason);
    }
  }
  const times=titles.read_ms.sort((a,b)=>a-b);
  const percentile=(fraction:number)=>times.length?times[Math.min(times.length-1,Math.ceil(times.length*fraction)-1)]:null;
  const {read_ms:_values,...counts}=titles;
  const resolved=titles.samples-(titles.outcomes.superseded??0)-(titles.outcomes.failed??0);
  return {title:{...counts,provider_hit_rate:resolved?titles.provider_hits/resolved:null,
    native_read_ms:{samples:times.length,p50:percentile(.5),p95:percentile(.95)}},prewarm,
    interpretation:'Provider titles and user-assigned titles are counted separately. SDK claims are distinct from directory reservations. Zero samples means unmeasured, not zero benefit.'};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [database,since]=process.argv.slice(2);
  if(!database|| (since&&!Number.isFinite(Date.parse(since))))throw Error('Usage: node scripts/claude-optimization-stats.ts <catalogue.sqlite> [ISO start time]');
  const db=new DatabaseSync(path.resolve(database),{readOnly:true});
  try{
    const rows=db.prepare("SELECT kind,payload_json FROM management_events WHERE kind IN ('conversation.title_observation','runtime.claude_prewarm') AND created_at>=?")
      .all(since?new Date(since).toISOString():'') as unknown as Entry[];
    console.log(JSON.stringify(summarizeClaudeOptimizations(rows),null,2));
  }finally{db.close();}
}
