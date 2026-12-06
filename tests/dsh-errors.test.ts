import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DshRpcError, DshTransportError } from '../packages/agent-host/src/dsh-errors.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';

const context = {code:'DSH_SESSION_FAILED' as const, provider:'dsh' as const, phase:'submitting_message' as const};
test('DSH SDK failures survive runner-to-coordinator projection with safe protocol facts only', () => {
  for (const error of [new DshRpcError('session/prompt', {code:-32602,message:'private prompt',data:{secret:'key'}}, false),
    new DshTransportError(23, null, true)]) {
    const wire = runtimeFailure(error, context) as ReturnType<typeof runtimeFailure> & Record<string, unknown>;
    const final = runtimeFailure({...JSON.parse(JSON.stringify(wire)),code:wire.underlying_code,message:'must not be reflected'}, context);
    assert.deepEqual(final, wire);
    assert.doesNotMatch(JSON.stringify(final), /private|secret|reflected/);
  }
});

test('DSH RPC diagnostics distinguish unsupported methods, invalid parameters and server failures', () => {
  for (const [code, reason] of [[-32601,'sdk_method_unavailable'],[-32602,'sdk_parameters_rejected'],[-32603,'sdk_request_failed'],[-32000,'sdk_request_rejected']] as const) {
    const result = runtimeFailure(new DshRpcError('session/resume', {code}, false), {...context,phase:'restoring_session'});
    assert.equal(result.reason, reason);
    assert.equal(result.phase, 'restoring_session');
  }
});

test('foreign or malformed diagnostic fields cannot turn provider payloads into public error text', () => {
  for (const value of [
    {code:'DSH_RPC_REJECTED',sdk_method:'SECRET_METHOD',rpc_code:-32602,prompt_receipt_confirmed:false},
    {code:'DSH_RPC_REJECTED',sdk_method:'session/prompt',rpc_code:'SECRET_CODE',prompt_receipt_confirmed:false},
    {code:'DSH_TRANSPORT_CLOSED',exit_code:null,exit_signal:'SIGSECRET',prompt_receipt_confirmed:true},
  ]) assert.doesNotMatch(JSON.stringify(runtimeFailure({...value,message:'SECRET_MESSAGE'}, context)), /SECRET/);
  const otherProvider = runtimeFailure(new DshRpcError('session/prompt',{code:-32602},false), {...context,provider:'claude'});
  assert.equal(otherProvider.reason, 'message_submission_failed');
});
