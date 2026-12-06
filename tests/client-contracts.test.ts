import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CrossnodeClient,
  type StreamMetadata,
  type StreamReset,
} from '../packages/client/src/index.ts';

test('SDK trusts explicit outcomes only from the matching RPC error envelope without replay', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const envelope = {
    api_version: '1',
    request_id: 'original-intent',
    ok: false,
    error: { code: 'VERSION_CONFLICT', message: 'Inspect current revision', outcome: 'rejected' },
  };
  const cases = [
    { status: 400, body: envelope, outcome: 'rejected' },
    { status: 200, body: envelope, outcome: 'rejected' },
    {
      status: 400,
      body: { ...envelope, error: { ...envelope.error, outcome: 'unknown' } },
      outcome: 'unknown',
    },
    {
      status: 200,
      body: { ...envelope, error: { ...envelope.error, outcome: 'unknown' } },
      outcome: 'unknown',
    },
    { status: 400, body: { ...envelope, request_id: 'unrelated-intent' }, outcome: 'unknown' },
    { status: 200, body: { ...envelope, request_id: 'unrelated-intent' }, outcome: 'unknown' },
    { status: 400, body: { ...envelope, api_version: '2' }, outcome: 'unknown' },
    { status: 400, body: { ...envelope, ok: true }, outcome: 'unknown' },
    { status: 400, body: { error: envelope.error }, outcome: 'unknown' },
    {
      status: 400,
      body: { ...envelope, error: { ...envelope.error, outcome: 'completed' } },
      outcome: 'unknown',
    },
    {
      status: 400,
      body: { ...envelope, error: { code: 'VERSION_CONFLICT', message: 'Older backend' } },
      outcome: 'unknown',
    },
    {
      status: 400,
      body: { ...envelope, error: { code: {}, outcome: 'rejected' } },
      outcome: 'unknown',
    },
    // Authentication statuses remain compatible with older servers, but a matching
    // explicit unknown outcome must never be downgraded to a safe rejection.
    { status: 401, body: { error: { code: 'AUTH_REQUIRED' } }, outcome: 'rejected' },
    {
      status: 403,
      body: { ...envelope, error: { ...envelope.error, outcome: 'unknown' } },
      outcome: 'unknown',
    },
  ];
  for (const row of cases) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify(row.body), { status: row.status });
    };
    await assert.rejects(
      new CrossnodeClient().call('projects.list', {}, { requestId: 'original-intent' }),
      { outcome: row.outcome, requestId: 'original-intent', httpStatus: row.status },
    );
    assert.equal(calls, 1);
  }
});

test('connection event streams accept epoch and reset options while retaining the old positional API', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const reset: StreamReset = {
    sequence: 0,
    kind: 'stream.reset',
    epoch: 'connection-db-new',
    payload: { reason: 'epoch_changed', previous_cursor: 900 },
    created_at: new Date().toISOString(),
  };
  const event = {
    sequence: 1,
    kind: 'registered',
    connection_id: 'a/b',
    details: {},
    created_at: new Date().toISOString(),
  };
  let url = '';
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = async (input, init) => {
    url = String(input);
    signal = init?.signal;
    return new Response(
      `event: reset\ndata: ${JSON.stringify(reset)}\n\nevent: connection\ndata: ${JSON.stringify(event)}\n\n`,
      {
        headers: {
          'Content-Type': 'text/event-stream',
          'X-Crossnode-Event-Epoch': 'connection-db-new',
          'X-Crossnode-Event-Last': '1',
        },
      },
    );
  };
  const abort = new AbortController();
  const client = new CrossnodeClient();
  let metadata: StreamMetadata | undefined;
  const resets: StreamReset[] = [];
  const events: unknown[] = [];
  for await (const row of client.connectionEvents(
    900,
    abort.signal,
    (value) => {
      metadata = value;
    },
    'a/b',
    { epoch: 'old epoch', onReset: (value) => resets.push(value) },
  ))
    events.push(row);
  const request = new URL(url, 'http://127.0.0.1');
  assert.equal(request.searchParams.get('after'), '900');
  assert.equal(request.searchParams.get('connection_id'), 'a/b');
  assert.equal(request.searchParams.get('epoch'), 'old epoch');
  assert.equal(signal, abort.signal);
  assert.deepEqual(metadata, { epoch: 'connection-db-new', last_sequence: 1 });
  assert.deepEqual(resets, [reset]);
  assert.deepEqual(events, [event]);
  let opened = false;
  await assert.rejects(
    async () => {
      for await (const row of client.connectionEvents(
        900,
        undefined,
        () => {
          opened = true;
        },
        'a/b',
      ))
        void row;
    },
    { code: 'EVENT_STREAM_RESET', outcome: 'unknown' },
  );
  assert.equal(opened, true);
});
