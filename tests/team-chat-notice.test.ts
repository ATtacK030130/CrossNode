import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamChatNotice } from '../packages/coordinator/src/team-chat-notice.ts';

test('a successful write followed by a disconnected Agent is a connection notice, not a permission denial', () => {
  const notice = teamChatNotice({status:'failed',result:{session_result:{
    stderr:'failed to connect to websocket, os error 10054, secret-token-do-not-display',
    project_operations:[{status:'succeeded',tool:'changes_apply'}],
  }}})!;
  assert.equal(notice.kind,'connection');
  assert.doesNotMatch(JSON.stringify(notice),/secret-token|10054|changes_apply/);
  assert.doesNotMatch(notice.message,/权限/);
});

test('only confirmed terminal execution produces a notice; historical stderr cannot taint success or live replies', () => {
  for (const status of ['queued','starting','running','succeeded'] as const)
    assert.equal(teamChatNotice({status,result:{session_result:{stderr:'ECONNRESET'}}}),undefined);
  assert.equal(teamChatNotice({status:'cancelled',result:{}})?.kind,'stopped');
  assert.equal(teamChatNotice({status:'unknown',result:{}})?.kind,'unknown');
  assert.equal(teamChatNotice({status:'failed',result:{session_result:{stop_reason:'timeout'}}})?.kind,'timeout');
  assert.equal(teamChatNotice({status:'failed',result:{error:{code:'SCOPE_DENIED',message:'PRIVATE'}}})?.kind,'authorization');
  const unknown = teamChatNotice({status:'failed',result:{session_result:{stderr:'PRIVATE arbitrary error and access denied model prose'}}})!;
  assert.equal(unknown.kind,'error');
  assert.doesNotMatch(JSON.stringify(unknown),/PRIVATE|access denied/);
});
