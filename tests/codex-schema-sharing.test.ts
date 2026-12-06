import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {codexThreadToolSupport, assertCodexForkSupport} from '../packages/agent-host/src/codex-fork.ts';
import {codexSessionCapabilities} from '../packages/agent-host/src/codex-session-controls.ts';

async function fixture(t:TestContext, failFirst=false) {
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-schema-sharing-'));
 t.after(async()=>{assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-schema-sharing-'));await fs.rm(root,{recursive:true,force:true});});
 const script=path.join(root,'cli.mjs'),log=path.join(root,'log.jsonl');
 await fs.writeFile(script,`import fs from 'node:fs';import path from 'node:path';
const root=${JSON.stringify(root)},log=${JSON.stringify(log)};
const first=!fs.existsSync(log);fs.appendFileSync(log,JSON.stringify(process.argv.slice(2))+'\\n');
if(${failFirst}&&first)process.exit(2);
await new Promise(r=>setTimeout(r,130));
const out=process.argv[process.argv.indexOf('--out')+1];fs.mkdirSync(out+'/v2',{recursive:true});
const save=(p,v)=>fs.writeFileSync(path.join(out,p),JSON.stringify(v));
save('ClientRequest.json',['thread/fork','thread/compact/start','collaborationMode/list','thread/goal/set','thread/goal/get','thread/goal/clear']);
save('v2/ThreadResumeParams.json',{properties:{dynamicTools:{}}});
save('v2/ThreadForkParams.json',{properties:{dynamicTools:{},beforeTurnId:{},lastTurnId:{},deferGoalContinuation:{}}});
save('v2/TurnStartParams.json',{properties:{collaborationMode:{}},definitions:{ModeKind:{enum:['plan','default']},Settings:{properties:{developer_instructions:{}}}}});
save('v2/ThreadCompactStartParams.json',{properties:{threadId:{}}});
save('v2/ThreadGoalSetParams.json',{properties:{origin:{},status:{}}});`);
 return {root,script,log,base:{executable:process.execPath,executableArgs:[script],cwd:root,env:{...process.env}},count:async()=>(await fs.readFile(log,'utf8')).trim().split('\n').length};
}

test('fork, tool catalog and session controls share one version-bound schema across runtime directories',async t=>{
 const f=await fixture(t);const other=path.join(f.root,'next-session');await fs.mkdir(other);
 const [tools,,capabilities]=await Promise.all([
  codexThreadToolSupport(f.base),assertCodexForkSupport({...f.base,boundary:'after'}),codexSessionCapabilities({...f.base,cwd:other}),
 ]);
 assert.deepEqual(tools,{resume_dynamic_tools:true,fork_dynamic_tools:true});assert.equal(capabilities.plan,true);assert.equal(capabilities.compact,true);
 assert.equal(await f.count(),1);
 await fs.appendFile(f.script,'\n// installed executable update\n');
 await codexSessionCapabilities(f.base);assert.equal(await f.count(),2,'an actual CLI file change invalidates its schema');
});

test('a transient schema-generation failure can be retried without restarting Crossnode',async t=>{
 const f=await fixture(t,true);
 assert.equal((await codexSessionCapabilities(f.base)).compact,false);
 assert.equal((await codexSessionCapabilities(f.base)).compact,true);
 await assertCodexForkSupport(f.base);assert.equal(await f.count(),2,'only successful schema reads are retained');
});

test('cancelling a capability caller does not poison concurrent fork and catalog checks',async t=>{
 const f=await fixture(t);const abort=new AbortController();
 const pending=codexSessionCapabilities({...f.base,signal:abort.signal});
 const rejected=assert.rejects(pending,/cancel fixture/);
 const sibling=assertCodexForkSupport(f.base);
 while(!await fs.access(f.log).then(()=>true,()=>false))await delay(5);
 abort.abort(new Error('cancel fixture'));await rejected;await sibling;
 assert.equal((await codexThreadToolSupport(f.base)).resume_dynamic_tools,true);assert.equal(await f.count(),1);
});
