// Local protocol fixture; never contacts an inference provider.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const args=process.argv.slice(2);
const emit=x=>process.stdout.write(JSON.stringify(x)+'\n');
const log=x=>fs.appendFile(process.env.TEAM_FIXTURE_LOG,JSON.stringify(x)+'\n');
if(args.includes('--version')) console.log('Synthetic interjection peer 1.0.0');
else {
 let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
 const context=JSON.parse(prompt.split('\n[CROSSNODE_TEAM_CONTEXT]\n').at(-1).split('\n')[0]);
 const native='synthetic-interjection-'+process.pid;
 let client;
 try {
  emit({type:'system',subtype:'init',session_id:native});
  await log({event:'started',context,model_called:false});
  const config=JSON.parse(await fs.readFile(args[args.indexOf('--mcp-config')+1],'utf8'));
  client=new Client({name:'synthetic-interjection',version:'1'});
  await client.connect(new StdioClientTransport({...config.mcpServers.crossnode,env:{...process.env,...config.mcpServers.crossnode.env},stderr:'ignore'}));
  const call=async(name,arguments_={})=>{
   const result=await client.callTool({name,arguments:arguments_});
   assert.notEqual(result.isError,true,name+': '+JSON.stringify(result.content));
   await log({event:'tool',tool:name,context});
   return result.structuredContent.data;
  };
  let state=await call('team_status');
  const originalId=context.team_id+'-original';
  if(context.kind==='supervisor') {
   if(!state.jobs.some(j=>(j.id??j.job_id)===originalId)) {
    await call('team_assign',{id:originalId,member_id:context.team_id+'-worker',expected_revision:state.revision,supervisor_term:context.supervisor_term,title:'Synthetic ongoing work',prompt:'INTERJECTION_ORIGINAL',access:'read',idempotency_key:'assign-original'});
   } else {
    const pending=(await call('team_interjections',{include_resolved:false})).interjections;
    if(pending.length===0 && state.jobs.every(job=>!['queued','starting','running'].includes(job.status) || (job.id??job.job_id)===context.job_id)) {
     state=await call('team_status');
     await call('team_request_review',{expected_revision:state.revision,supervisor_term:context.supervisor_term,idempotency_key:'review'});
    }
   }
  } else if(context.job_id===originalId) {
   const deadline=Date.now()+30000;
   while(Date.now()<deadline) {
    try{await fs.stat(process.env.TEAM_FIXTURE_LOG+'.release');break;}catch{}
    await new Promise(r=>setTimeout(r,100));
   }
   await call('team_report',{summary:'Original synthetic work stopped naturally',reported_status:'completed',idempotency_key:'original-report'});
  } else {
   const entries=(await call('team_interjections',{include_resolved:true})).interjections;
   for(const summary of entries) {
    const entry=summary.text_truncated ? (await call('team_interjections',{interjection_id:summary.id})).interjections[0] : summary;
    if(summary.text_truncated) {assert.ok(entry.text.length>2000);await log({event:'full-interjection-read',context,id:entry.id});}
    assert.equal(entry.member_id,context.member_id);
    assert.ok(prompt.includes(entry.text),'The delivered turn includes the complete user message.');
    assert.equal(entry.status,'confirmed');
    await log({event:'handled-interjection',context,id:entry.id});
   }
  }
  emit({type:'result',subtype:'success',session_id:native,is_error:false,result:'Synthetic protocol complete; no model called.'});
 } catch(error) {
  await log({event:'failed',context,message:String(error.message)});
  emit({type:'result',subtype:'error',session_id:native,is_error:true,result:String(error.message)});process.exitCode=1;
 } finally {await client?.close();}
}
