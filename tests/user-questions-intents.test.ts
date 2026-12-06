import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intents, mutate, replayIntent } from '../packages/workbench/src/lib-api.ts';

test('unknown question submissions preserve the original payload and request ID; rejected answers allow correction', async context => {
  const requests: Array<{request_id: string; method: string; params: unknown}> = [];
  let mode: 'unknown' | 'answered' | 'rejected' = 'unknown';
  context.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    requests.push(request);
    if (mode === 'unknown') throw new TypeError('Connection lost after dispatch');
    return new Response(JSON.stringify(mode === 'rejected'
      ? {api_version: '1', request_id: request.request_id, ok: false, error: {code: 'INVALID_ANSWER', message: 'Choose an answer', outcome: 'rejected'}}
      : {api_version: '1', request_id: request.request_id, ok: true, data: {id: 'question', status: 'answered'}}), {
      status: mode === 'rejected' ? 400 : 200, headers: {'Content-Type': 'application/json'},
    });
  });
  const params = { project_id: 'project', question_id: 'question', answers: [{id: 'q', selected: [], custom: 'private answer'}] };
  intents.set([]);
  try {
    await assert.rejects(mutate('questions.answer', params, 'Answer'), (error: {uncertain?: boolean}) => error.uncertain === true);
    const saved = intents.get()[0]!;
    assert.equal(saved.method, 'questions.answer');
    assert.equal(saved.persisted, false, 'Native secret answers must never persist in localStorage');
    assert.deepEqual(saved.params, params);
    assert.ok(saved.error);
    mode = 'answered';
    await replayIntent(saved);
    assert.equal(requests[1]!.request_id, requests[0]!.request_id);
    assert.deepEqual(requests[1]!.params, requests[0]!.params);
    assert.equal(intents.get().length, 0);

    mode = 'rejected';
    await assert.rejects(mutate('questions.answer', {...params, answers: []}, 'Answer'), (error: {uncertain?: boolean}) => error.uncertain === false);
    assert.equal(intents.get().length, 0, 'A known rejection cannot leave the answer form blocked');
  } finally { intents.set([]); }
});
