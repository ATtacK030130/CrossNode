import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

async function fixture(t: any, handle: (request: any) => unknown) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-question-bridge-'));
  const token = path.join(directory, 'token');
  await fs.writeFile(token, 'x'.repeat(48));
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(handle(JSON.parse(body))));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-question-bridge-'));
    await fs.rm(real, { recursive: true });
  });
  return new BridgeClient({
    endpoint: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    token_file: token,
  });
}
const args = {
  idempotency_key: 'native-question',
  provider: 'claude',
  native_tool: 'AskUserQuestion',
  execution_node: 'local',
  questions: [{ id: 'choice', question: 'How?', options: [{ label: 'A' }], allow_custom: true }],
};
const receipt = (status: string, result: unknown = null) => ({
  ok: true,
  result: { data: { id: 'op_question', status, result } },
});

test('native question waits for answers without resubmission; transient poll failure preserves identity', async (t) => {
  let asks = 0,
    polls = 0;
  const answers = [{ id: 'choice', selected: ['A'], custom: 'Also keep the old behavior.' }];
  const bridge = await fixture(t, (request) => {
    if (request.tool === 'agent_user_input') {
      asks++;
      return receipt('running', { state: 'pending' });
    }
    assert.equal(request.tool, 'operations_get');
    assert.equal(request.arguments.operation_id, 'op_question');
    polls++;
    if (polls === 1)
      return { ok: false, error: { code: 'TRANSPORT_UNKNOWN', message: 'Temporary disconnect' } };
    if (polls === 2) return receipt('running', { state: 'pending' });
    return receipt('succeeded', { answers });
  });
  const result = (await bridge.call('agent_user_input', args)) as any;
  assert.equal(asks, 1);
  assert.equal(polls, 3);
  assert.deepEqual(result.data.result.answers, answers);
});

test('cancelling one native question settles its exact operation without sending an answer', async (t) => {
  const abort = new AbortController();
  let cancelled = 0;
  const bridge = await fixture(t, (request) => {
    if (request.tool === 'agent_user_input') {
      setTimeout(() => abort.abort(), 40);
      return receipt('running', { state: 'pending' });
    }
    assert.equal(request.tool, 'agent_user_input_cancel');
    assert.deepEqual(request.arguments, { operation_id: 'op_question' });
    cancelled++;
    return receipt('cancelled');
  });
  await assert.rejects(bridge.call('agent_user_input', args, { signal: abort.signal }), {
    code: 'CANCELLED',
  });
  assert.equal(cancelled, 1);
});

test('an already answered question returns the original answer immediately', async (t) => {
  let count = 0;
  const answers = [{ id: 'choice', selected: [], custom: 'User text' }];
  const bridge = await fixture(t, (request) => {
    count++;
    assert.equal(request.tool, 'agent_user_input');
    return receipt('succeeded', { answers });
  });
  const result = (await bridge.call('agent_user_input', args)) as any;
  assert.deepEqual(result.data.result.answers, answers);
  assert.equal(count, 1);
});
