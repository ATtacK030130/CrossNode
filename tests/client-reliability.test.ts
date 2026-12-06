import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CrossnodeClient, CrossnodeApiError } from '../packages/client/src/index.ts';

test('SDK retains original request and HTTP status for HTML auth errors, proxy errors and malformed success responses without replay', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  for (const [status, body, code] of [
    [401, '<html>PRIVATE_LOGIN_BODY</html>', 'AUTH_REQUIRED'],
    [502, 'PRIVATE_PROXY_BODY', 'HTTP_ERROR'],
    [200, '', 'INVALID_RESPONSE'],
    [200, 'null', 'INVALID_RESPONSE'],
    [200, '{"ok":false,"error":{"code":{},"message":{}}}', 'INVALID_RESPONSE'],
    [200, '{"ok":true,"api_version":"1","request_id":"wrong","data":{}}', 'INVALID_RESPONSE'],
  ] as const) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(body, { status });
    };
    await assert.rejects(
      new CrossnodeClient().call('projects.list', {}, { requestId: 'original-intent' }),
      (error: any) => {
        assert.ok(error instanceof CrossnodeApiError);
        assert.equal(error.code, code);
        assert.equal(error.httpStatus, status);
        assert.equal(error.requestId, 'original-intent');
        assert.equal(error.outcome, status === 401 ? 'rejected' : 'unknown');
        assert.doesNotMatch(error.message, /PRIVATE/);
        return true;
      },
    );
    assert.equal(calls, 1);
  }
});
test('SDK preserves structured domain errors and marks broken transports uncertain', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'STATE_UNKNOWN', message: 'Inspect original intent' },
      }),
      { status: 400 },
    );
  await assert.rejects(
    new CrossnodeClient().call('projects.list', {}, { requestId: 'domain-error' }),
    { code: 'STATE_UNKNOWN', httpStatus: 400, requestId: 'domain-error', outcome: 'unknown' },
  );
  globalThis.fetch = async () => {
    throw new TypeError('PRIVATE_NETWORK_DETAIL');
  };
  await assert.rejects(
    new CrossnodeClient().call('projects.list', {}, { requestId: 'network-error' }),
    { code: 'TRANSPORT_UNKNOWN', httpStatus: null, requestId: 'network-error' },
  );
});
test('SDK event stream exposes epoch metadata, handles reset separately, and rejects unhandled resets', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const reset = {
    sequence: 0,
    kind: 'stream.reset',
    epoch: 'new-epoch',
    payload: { reason: 'epoch_changed', previous_cursor: 900 },
    created_at: 'now',
  };
  const event = {
    sequence: 1,
    kind: 'team.created',
    team_id: 'team',
    payload: {},
    created_at: 'now',
  };
  let url = '';
  globalThis.fetch = async (input) => {
    url = String(input);
    return new Response(
      'event: reset\ndata: ' +
        JSON.stringify(reset) +
        '\n\nevent: team\ndata: ' +
        JSON.stringify(event) +
        '\n\n',
      {
        headers: {
          'Content-Type': 'text/event-stream',
          'X-Crossnode-Event-Epoch': 'new-epoch',
          'X-Crossnode-Event-Last': '1',
        },
      },
    );
  };
  let metadata: any;
  const resets: any[] = [],
    events: any[] = [];
  for await (const row of new CrossnodeClient().teamEvents(
    'team',
    900,
    undefined,
    (value) => {
      metadata = value;
    },
    { epoch: 'old-epoch', onReset: (value) => resets.push(value) },
  ))
    events.push(row);
  assert.match(url, /epoch=old-epoch/);
  assert.deepEqual(metadata, { epoch: 'new-epoch', last_sequence: 1 });
  assert.deepEqual(resets, [reset]);
  assert.deepEqual(events, [event]);
  await assert.rejects(
    async () => {
      for await (const row of new CrossnodeClient().teamEvents('team', 900)) {
        void row;
      }
    },
    { code: 'EVENT_STREAM_RESET', httpStatus: 200 },
  );
});
test('SDK SSE distinguishes HTTP auth failure from malformed or non-stream success', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  for (const [status, body, type, code] of [
    [401, 'login', 'text/html', 'AUTH_REQUIRED'],
    [200, '{}', 'application/json', 'INVALID_EVENT_STREAM'],
    [200, 'data: broken\n\n', 'text/event-stream', 'INVALID_EVENT_STREAM'],
  ] as const) {
    globalThis.fetch = async () =>
      new Response(body, { status, headers: { 'Content-Type': type } });
    await assert.rejects(
      async () => {
        for await (const row of new CrossnodeClient().sessionEvents('session')) void row;
      },
      { code, httpStatus: status },
    );
  }
});
