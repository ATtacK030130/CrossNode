import assert from 'node:assert/strict';
import {test} from 'node:test';
import {claudeNativeResultError,normalizeClaudeEvent} from '../packages/agent-host/src/claude.ts';

const assistant=(error='authentication_failed',extra:Record<string,unknown>={})=>({type:'assistant',session_id:'same',
  user_message_uuids:['input'],parent_tool_use_id:null,is_api_error_message:true,error,
  message:{content:[{type:'text',text:'PRIVATE_TOKEN must never enter the public diagnostic'}]},...extra});
const terminal=(extra:Record<string,unknown>={})=>({type:'result',session_id:'same',user_message_uuids:['input'],
  subtype:'success',is_error:true,terminal_reason:'api_error',result:'PRIVATE_TOKEN arbitrary result',...extra});

test('a success-shaped API error retains the exact OAuth cause without copying native text',()=>{
  const result=terminal({result:'Failed to authenticate: OAuth session expired and could not be refreshed'});
  const event=normalizeClaudeEvent(result,[assistant()]);
  assert.equal(event.status,'failed');assert.equal(event.native_session_id,'same');
  assert.equal(event.error?.code,'CLAUDE_AUTHENTICATION_FAILED');
  assert.match(event.error!.message,/OAuth.*刷新失败/);
  assert.doesNotMatch(JSON.stringify(event),/PRIVATE_TOKEN/);
});

for (const [native,expected] of [
  ['oauth_org_not_allowed','CLAUDE_ORGANIZATION_ACCESS_DENIED'],['account_on_hold','CLAUDE_ACCOUNT_RESTRICTED'],
  ['cloud_credential_error','CLAUDE_CLOUD_CREDENTIAL_ERROR'],['billing_error','CLAUDE_BILLING_ERROR'],
  ['rate_limit','CLAUDE_RATE_LIMITED'],['overloaded','CLAUDE_PROVIDER_FAILED'],
  ['invalid_request','CLAUDE_MODEL_REQUEST_REJECTED'],['model_not_found','CLAUDE_MODEL_UNAVAILABLE'],
  ['server_error','CLAUDE_PROVIDER_FAILED'],['unknown','CLAUDE_PROVIDER_FAILED'],
] as const)test('native failure metadata is presented for '+native,()=>{
  const error=claudeNativeResultError(terminal(),[assistant(native)]);
  assert.equal(error?.code,expected);assert.doesNotMatch(JSON.stringify(error),/PRIVATE_TOKEN/);
});

for (const extra of [
  {user_message_uuids:['old-input']},{session_id:'foreign'},
  {parent_tool_use_id:'subagent-tool'},{agent_id:'subagent'},
  {is_api_error_message:false},{error:'not_a_native_error'},
])test('a different input, context, subagent or untyped assistant cannot supply a failure: '+JSON.stringify(extra),()=>{
  assert.equal(claudeNativeResultError(terminal(),[assistant('authentication_failed',extra)]),undefined);
});

test('success, refusal and aborted-streaming terminals never inherit preceding API failures',()=>{
  for(const result of [terminal({is_error:false,result:'success'}),terminal({terminal_reason:'aborted_streaming'}),
    terminal({terminal_reason:'refusal'}),{type:'assistant',error:'authentication_failed',message:'OAuth session expired'}])
    assert.equal(claudeNativeResultError(result,[assistant()]),undefined);
});

test('missing credentials are distinguished from server rejection without exposing native text',()=>{
  const missing=assistant('authentication_failed',{api_error:'no_credential'});
  const local=claudeNativeResultError(terminal(),[missing]);
  assert.equal(local?.code,'CLAUDE_AUTHENTICATION_FAILED');
  assert.match(local!.message,/未找到.*凭据/);
  assert.doesNotMatch(local!.message,/PRIVATE_TOKEN|401/);
  assert.equal(claudeNativeResultError(terminal(),[{...missing,user_message_uuids:['other']}]),undefined);
  const rejected=claudeNativeResultError(terminal({api_error_status:401}),[assistant()]);
  assert.equal(rejected?.code,'CLAUDE_AUTHENTICATION_FAILED');
  assert.match(rejected!.message,/HTTP 401/);
});

test('fixed older OAuth and HTTP diagnostics work without a preceding assistant frame',()=>{
  assert.equal(claudeNativeResultError(terminal({result:'Failed to authenticate: OAuth session expired and could not be refreshed'}))?.code,'CLAUDE_AUTHENTICATION_FAILED');
  assert.equal(claudeNativeResultError(terminal({api_error_status:403}))?.code,'CLAUDE_ORGANIZATION_ACCESS_DENIED');
  assert.equal(claudeNativeResultError(terminal({api_error_status:429}))?.code,'CLAUDE_RATE_LIMITED');
  assert.match(claudeNativeResultError(terminal({api_error_status:503}))!.message,/HTTP 503/);
  assert.equal(claudeNativeResultError(terminal({result:'Unable to connect to API'}))?.code,'CLAUDE_MODEL_CONNECTION_FAILED');
  assert.equal(claudeNativeResultError(terminal({result:'My document says OAuth session expired'})),undefined);
});

test('the public SDK error discriminator does not require an undocumented private API-error flag',()=>{
  const value=assistant();delete (value as Record<string,unknown>).is_api_error_message;
  assert.equal(claudeNativeResultError(terminal(),[value])?.code,'CLAUDE_AUTHENTICATION_FAILED');
});
