import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {BridgeClient} from '../packages/mcp-bridge/src/client.ts';
import {nativeUserDialogBroker,parseClaudeUserDialog,validateNativeUserDialogResult} from '../packages/agent-host/src/native-user-dialog.ts';

const request={request_id:'original-dialog',dialog_kind:'refusal_fallback_prompt',payload:{originalModel:'claude-opus-5-5',fallbackModel:'claude-opus-4-8',apiRefusalCategory:'cyber',retractedMessageUuids:['original-draft']}};
async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-dialog-broker-')),f=await createFixture(path.join(root,'fixture'));
 const host=await Host.open(f.config);await host.listen();const signal=new AbortController();
 t.after(async()=>{signal.abort();await host.close();assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));await fs.rm(root,{recursive:true});});
 const bridge=new BridgeClient({endpoint:'http://127.0.0.1:'+(host.server!.address() as {port:number}).port,token_file:path.join(root,'fixture','capability.token')});
 const ask=nativeUserDialogBroker(bridge,'local',signal.signal);
 const pending=async()=>{for(let i=0;i<100;i++){const records=host.store.userInputs(true);if(records.length)return records[0];await delay(20);}throw Error('No persisted dialog question');};
 return{host,ask,signal,pending};
}
test('dialog rejects unknown shape and only permits concrete native results',()=>{
 assert.throws(()=>parseClaudeUserDialog({dialog_kind:'unknown',payload:{}}));
 assert.throws(()=>parseClaudeUserDialog({dialog_kind:'refusal_fallback_prompt',payload:{originalModel:'old'}}));
 assert.equal(parseClaudeUserDialog(request).payload.fallbackModel,'claude-opus-4-8');
 assert.throws(()=>validateNativeUserDialogResult({behavior:'completed',result:{action:'allow'}}));
 assert.throws(()=>validateNativeUserDialogResult({behavior:'allow'}));
});
for(const [index,decision] of [[0,'retry_fallback'],[1,'edit_prompt']] as const)
test('real grant-bound dialog persists one '+decision+' choice and repeats only its original answer',{timeout:15000},async t=>{
 const f=await fixture(t),answer=f.ask(request);const row=await f.pending();
 assert.equal(row.operation.grant_id,f.host.config.grants[0].id);assert.equal(row.request.native_tool,'claude_dialog:refusal_fallback_prompt');
 assert.equal(row.request.questions[0].allow_custom,false);
 const choice=row.request.questions[0].options![index].label;
 f.host.answerUserInput(row.operation.id,[{id:'decision',selected:[choice]}]);
 assert.deepEqual(await answer,{behavior:'completed',result:decision});
 assert.deepEqual(await f.ask(request),{behavior:'completed',result:decision});
 assert.equal(f.host.store.userInputs(true).length,1);
 assert.equal(f.host.config.grants.length,1);
});
test('only an explicit owner cancel becomes the native cancelled choice',{timeout:15000},async t=>{
 const f=await fixture(t),answer=f.ask(request);const row=await f.pending();f.host.cancelUserInput(row.operation.id);
 assert.deepEqual(await answer,{behavior:'cancelled'});
});
test('request withdrawal is not reported as an owner choice',{timeout:15000},async t=>{
 const f=await fixture(t),answer=f.ask(request);void answer.catch(()=>{});const row=await f.pending();f.host.cancelUserInput(row.operation.id,'request_cancelled');
 await assert.rejects(answer,{code:'DIALOG_ANSWER_UNCONFIRMED'});
});
test('grant revocation cannot answer the dialog or gain a fresh grant',{timeout:15000},async t=>{
 const f=await fixture(t),answer=f.ask(request);void answer.catch(()=>{});await f.pending();f.host.store.revoke(f.host.config.grants[0].id,'owner_revoked');
 await assert.rejects(answer);assert.equal(f.host.config.grants.length,1);
});
