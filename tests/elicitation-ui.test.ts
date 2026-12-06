import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ElicitationFormSchema } from '../packages/contracts/src/elicitation.ts';
import {
  elicitationDraftResponse, elicitationFieldNames, elicitationOptions,
  elicitationUrlTarget, initialElicitationDrafts,
  invalidElicitationFields,
} from '../packages/workbench/src/lib-elicitation.ts';
import { intents, mutate, replayIntent } from '../packages/workbench/src/lib-api.ts';

const schema: ElicitationFormSchema = {
  type: 'object', required: ['title', 'count', 'enabled', 'tags'], properties: {
    title: { type: 'string', default: '' },
    count: { type: 'integer', default: 0 },
    enabled: { type: 'boolean', default: false },
    tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, default: [] },
    notes: { type: 'string' },
    color: { type: 'string', oneOf: [{ const: 'r', title: 'Red' }, { const: 'g', title: 'Green' }] },
  },
};

test('elicitation defaults retain typed zero, false and empty values; omitted optional fields stay absent', () => {
  const draft = initialElicitationDrafts(schema);
  assert.equal(draft.notes.included, false);
  assert.equal(draft.color.value, undefined, 'A choice without a default must not silently select the first option');
  assert.deepEqual(elicitationDraftResponse(schema, draft), {
    action: 'accept', content: { title: '', count: 0, enabled: false, tags: [] },
  });
  draft.notes = { included: true, value: '' };
  draft.color = { included: true, value: 'g' };
  assert.deepEqual(elicitationDraftResponse(schema, draft).content, { title: '', count: 0, enabled: false, tags: [], notes: '', color: 'g' });
  (draft.tags.value as string[]).push('a');
  assert.deepEqual(initialElicitationDrafts(schema).tags.value, [], 'Editing a draft cannot mutate the requesting schema default');
});

test('elicitation options preserve protocol values and field ordering cannot hide or duplicate fields', () => {
  assert.deepEqual(elicitationOptions(schema.properties.color), [{ value: 'r', label: 'Red' }, { value: 'g', label: 'Green' }]);
  assert.deepEqual(elicitationOptions({ type: 'array', items: { anyOf: [{ const: 'x', title: 'First choice' }] } }), [{ value: 'x', label: 'First choice' }]);
  assert.deepEqual(elicitationFieldNames(schema, ['color', 'color', 'unknown', 'title']), ['color', 'title', 'count', 'enabled', 'tags', 'notes']);
  const requiredBoolean: ElicitationFormSchema = { type: 'object', required: ['continue'], properties: { continue: { type: 'boolean' } } };
  assert.deepEqual(elicitationDraftResponse(requiredBoolean, initialElicitationDrafts(requiredBoolean)).content, {}, 'An unanswered boolean must not become false');
});

test('URL elicitation displays the actual destination without signed paths, credentials or executable schemes', () => {
  const target = elicitationUrlTarget('https://example.test:8443/authorize/private?code=synthetic-secret#private');
  assert.equal(target?.host, 'example.test:8443');
  assert.equal(target?.origin, 'https://example.test:8443');
  for (const value of ['javascript:alert(1)', 'data:text/html,test', 'file:///C:/secret', 'https://user:secret@example.test/', 'http://example.test/'])
    assert.equal(elicitationUrlTarget(value), null);
  assert.equal(elicitationUrlTarget('http://127.0.0.1:6000/callback')?.host, '127.0.0.1:6000');
});

test('field errors reuse shared validation without running server-supplied regex on the UI thread', () => {
  const request = { mode: 'form' as const, server_name: 'fixture', message: 'Check fields', requested_schema: {
    type: 'object' as const, required: ['count', 'choice'], properties: {
      count: { type: 'integer' as const, minimum: 0 },
      choice: { type: 'string' as const, enum: ['yes', 'no'] },
      notes: { type: 'string' as const, pattern: '(' },
    },
  } };
  assert.deepEqual(invalidElicitationFields(request, { action: 'accept', content: { count: -1, choice: 'maybe', notes: 'test' } }), ['count', 'choice']);
  assert.deepEqual(invalidElicitationFields(request, { action: 'accept', content: { count: 0, notes: '' } }), ['choice']);
});

test('uncertain elicitation submission stays in memory and retries only the original response identity', async context => {
  const requests: Array<{ request_id: string; params: unknown }> = [];
  let fail = true;
  context.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    requests.push(request);
    if (fail) throw new TypeError('Disconnected after response dispatch');
    return new Response(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: { id: 'elicitation', status: 'answered' } }), { headers: { 'Content-Type': 'application/json' } });
  });
  intents.set([]);
  try {
    const params = { project_id: 'project', question_id: 'elicitation', response: { action: 'accept' as const, content: { title: 'private draft', count: 0, enabled: false } } };
    await assert.rejects(mutate('questions.respond', params, 'Submit information'), (error: { uncertain?: boolean }) => error.uncertain === true);
    const original = intents.get()[0]!;
    assert.equal(original.persisted, false);
    fail = false;
    await replayIntent(original);
    assert.equal(requests[1].request_id, requests[0].request_id);
    assert.deepEqual(requests[1].params, requests[0].params);
    assert.deepEqual(intents.get(), []);
  } finally { intents.set([]); }
});
