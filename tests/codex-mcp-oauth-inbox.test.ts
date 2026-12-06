import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {RuntimeMcpOAuthInbox} from '../packages/agent-host/src/runtime-mcp-oauth-inbox.ts';
import type {NativeMcpOAuthResult} from '../packages/contracts/src/native-mcp-oauth.ts';

const lease='e'.repeat(48);
const request=(id='login')=>({lease,session_id:'execution-1',id,action:'mcp_oauth_login',
  expected_native_session_id:'native-1',server_name:'fixture',expires_at:Date.now()+5000});
const result=(status:NativeMcpOAuthResult['status']):NativeMcpOAuthResult=>({status,
  native_session_id:'native-1',server_name:'fixture',...(status==='pending'?{authorization_url:'https://example.invalid/authorize?state=original'}:{})});
async function fixture(t:any,login?:ConstructorParameters<typeof RuntimeMcpOAuthInbox>[0]['login']){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-oauth-inbox-')),frames:any[]=[];
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const options={directory,lease,emit:(value:unknown)=>frames.push(value),login};
  return {directory,frames,options,inbox:new RuntimeMcpOAuthInbox(options)};
}
test('OAuth login submits once and persists completion under the original execution identity',async t=>{
  let calls=0;const f=await fixture(t,async()=>{calls++;return result('pending');});
  assert.equal((await f.inbox.deliver(request(),new AbortController().signal)).status,'pending');
  assert.equal((await f.inbox.deliver(request(),new AbortController().signal)).status,'pending');
  assert.equal(calls,1);
  await f.inbox.update('login',result('succeeded'));
  await f.inbox.update('login',result('pending'));
  const reopened=new RuntimeMcpOAuthInbox(f.options);
  const saved=await reopened.deliver({...request(),action:'mcp_oauth_result'},new AbortController().signal);
  assert.equal(saved.status,'succeeded');assert.equal(saved.authorization_url,undefined);assert.equal(calls,1);
  assert.ok(f.frames.every(frame=>frame.session_id==='execution-1'&&frame.lease===lease&&frame.id==='login'));
  assert.equal((await reopened.deliver({...request(),session_id:'other'},new AbortController().signal)).reason,'IDEMPOTENCY_CONFLICT');
  assert.equal(calls,1);
});
test('OAuth completion racing the initial response wins; unknown reads never replay a login',async t=>{
  let calls=0;let inbox:RuntimeMcpOAuthInbox;
  const f=await fixture(t,async()=>{calls++;await inbox.update('login',result('succeeded'));return result('pending');});inbox=f.inbox;
  assert.equal((await inbox.deliver({...request('missing'),action:'mcp_oauth_result'},new AbortController().signal)).status,'unknown');
  assert.equal(calls,0);
  assert.equal((await inbox.deliver(request(),new AbortController().signal)).status,'succeeded');
  await assert.rejects(inbox.update('login',{...result('failed'),native_session_id:'other'}),/identity mismatch/);
  assert.equal((await inbox.deliver(request(),new AbortController().signal)).status,'succeeded');assert.equal(calls,1);
});
test('OAuth expired and unsupported requests do not publish; claims with lost receipts never resubmit',async t=>{
  let calls=0;const f=await fixture(t,async()=>{calls++;throw Error('connection lost');});
  assert.equal((await f.inbox.deliver({...request(),expires_at:Date.now()-1},new AbortController().signal)).status,'rejected');
  assert.equal(calls,0);
  assert.equal((await f.inbox.deliver(request(),new AbortController().signal)).status,'unknown');
  const names=await fs.readdir(f.directory);
  const saved=names.find(name=>name.endsWith('-result.json'))!;
  await fs.unlink(path.join(f.directory,saved));
  const reopened=new RuntimeMcpOAuthInbox(f.options);
  assert.equal((await reopened.deliver(request(),new AbortController().signal)).status,'unknown');assert.equal(calls,1);
});
