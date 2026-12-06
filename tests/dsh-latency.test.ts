import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { normalizeDshEvent, runDsh } from '../packages/agent-host/src/dsh.ts';
import { projectConversationOutput } from '../packages/coordinator/src/conversation-output.ts';
import type { ConversationOutputProjection } from '../packages/coordinator/src/conversation-output.ts';

function normalized(native: Record<string, any>) {
  return { ...normalizeDshEvent(native), native };
}
const stream = (frame: Record<string, any>, sessionId = 's') =>
  normalized({
    method: 'crossnode/assistantStream',
    params: { sessionId, frame },
  });
const start = (attemptId = 's:1', revision = 1, step = 0) =>
  stream({ type: 'start', attemptId, revision, turn: 0, step });
const chunk = (text: string, revision = 2, attemptId = 's:1') =>
  stream({
    type: 'chunk',
    attemptId,
    revision,
    index: revision - 2,
    chunk: { type: 'text-delta', index: 0, text },
  });
const durable = (text: string, step = 0) =>
  normalized({
    method: 'session.event',
    params: {
      sessionId: 's',
      event: {
        type: 'assistant/message',
        data: {
          turn: 0,
          step,
          message: {
            role: 'assistant',
            content: [{ type: 'text', text }],
          },
        },
      },
    },
  });

test('DSH shows live body before durable settlement and reconciles the final message once', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-latency-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-dsh-latency-'));
    await fs.rm(root, { recursive: true });
  });
  const mcpConfig = path.join(root, 'mcp.json');
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['unused-keyless-bridge'],
          env: { CROSSNODE_BRIDGE_CONFIG: path.join(root, 'bridge.json') },
        },
      },
    }),
  );
  const events: Record<string, any>[] = [];
  let state: ConversationOutputProjection | undefined;
  let earlyAt = 0;
  let committedAt = 0;
  const started = performance.now();
  const result = await runDsh({
    executable: process.execPath,
    executableArgs: [path.resolve('tests/fixtures/dsh-latency-runtime.mjs')],
    cwd: root,
    mcpConfig,
    prompt: 'Synthetic only',
    model: 'fixture-model',
    dsh: {
      home: path.join(root, 'dsh'),
      profile: 'crossnode',
      provider: 'deepseek-official',
      patches: [],
    },
    signal: AbortSignal.timeout(10000),
    emit(native) {
      events.push(native);
      state = projectConversationOutput('dsh', state, normalized(native));
      if (!earlyAt && state.text === 'Early ') earlyAt = performance.now() - started;
      if (native.params?.event?.type === 'assistant/message')
        committedAt = performance.now() - started;
    },
    stderr() {},
  });
  assert.equal(result.status, 'completed');
  assert.equal(state?.text, 'Early 正文');
  assert.ok(
    earlyAt > 0 && committedAt > earlyAt,
    'text must be observable before final settlement',
  );
  const serialized = JSON.stringify(events);
  for (const excluded of ['PRIVATE_REASONING', 'PRIVATE_ARGUMENTS', 'FOREIGN_SESSION'])
    assert.equal(serialized.includes(excluded), false);
  assert.equal(events.filter((event) => event.method === 'crossnode/assistantStream').length, 4);
  const thinking = events.filter((event) => event.method === 'crossnode/activity' && event.params?.phase === 'thinking');
  assert.equal(thinking.length, 1);
  assert.deepEqual(Object.keys(thinking[0].params).sort(), ['phase', 'sessionId']);
  t.diagnostic(
    JSON.stringify({
      keyless: true,
      first_text_ms: earlyAt,
      durable_message_ms: committedAt,
      total_ms: performance.now() - started,
      output: state?.text,
    }),
  );
});

test('DSH body projection excludes stale, foreign, non-text and failed attempt output', () => {
  let state = projectConversationOutput('dsh', '', start());
  state = projectConversationOutput('dsh', state, chunk('retry prefix'));
  const before = JSON.stringify(state);
  for (const value of [
    chunk('DUPLICATE', 2),
    chunk('OTHER_ATTEMPT', 3, 's:2'),
    stream(
      {
        type: 'chunk',
        attemptId: 'other:1',
        revision: 3,
        chunk: { type: 'text-delta', text: 'FOREIGN' },
      },
      'other',
    ),
    stream({
      type: 'chunk',
      attemptId: 's:1',
      revision: 3,
      chunk: { type: 'reasoning-delta', text: 'PRIVATE' },
    }),
  ])
    state = projectConversationOutput('dsh', state, value);
  assert.equal(state.text, 'retry prefix');
  assert.ok(before.includes('retry prefix'));
  state = projectConversationOutput(
    'dsh',
    state,
    normalized({
      method: 'session.event',
      params: {
        sessionId: 's',
        event: { type: 'assistant/attempt', data: { turn: 0, step: 0 } },
      },
    }),
  );
  assert.equal(state.text, '');
  state = projectConversationOutput('dsh', state, start('s:2', 4));
  state = projectConversationOutput('dsh', state, chunk('Final', 5, 's:2'));
  state = projectConversationOutput('dsh', state, durable('Final正文'));
  state = projectConversationOutput('dsh', state, durable('Final正文'));
  assert.equal(state.text, 'Final正文');
  state = projectConversationOutput('dsh', state, start('s:3', 6, 1));
  state = projectConversationOutput('dsh', state, chunk('Next', 7, 's:3'));
  state = projectConversationOutput('dsh', state, durable('Next', 1));
  assert.equal(state.text, 'Final正文Next');
});

test('DSH abandoned live attempts roll back while durable snapshots retain completed prefixes', () => {
  let state = projectConversationOutput('dsh', 'Prior', start());
  state = projectConversationOutput('dsh', state, chunk('Uncommitted'));
  const original = JSON.stringify(state);
  const abandoned = stream({
    type: 'end',
    attemptId: 's:1',
    revision: 3,
    outcome: { kind: 'abandoned' },
  });
  const next = projectConversationOutput('dsh', state, abandoned);
  assert.equal(next.text, 'Prior');
  assert.equal(JSON.stringify(state), original);
  state = projectConversationOutput('dsh', next, start('s:2', 4));
  state = projectConversationOutput('dsh', state, chunk('Done', 5, 's:2'));
  state = projectConversationOutput('dsh', state, durable('Done'));
  state = projectConversationOutput(
    'dsh',
    state,
    stream({
      type: 'end',
      attemptId: 's:2',
      revision: 6,
      outcome: { kind: 'committed', eventType: 'assistant/message', seq: 4 },
    }),
  );
  assert.equal(state.text, 'PriorDone');
});
