import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  SWARM_COORDINATOR_NAME,
  SWARM_MEMBER_ERROR_ATTR_MAX_CHARS,
  SWARM_MEMBER_ERROR_CODE_MAX_CHARS,
  SWARM_MEMBER_ERROR_MESSAGE_MAX_CHARS,
  SwarmBoardRouter,
  SwarmStore,
  formatSwarmMemberErrorSummary,
  inspectSwarmMemberEvidence,
  sanitizeSwarmMemberError,
  type SwarmEvidenceHostPort,
} from '../packages/swarm/src/index.ts';

function setupSwarm() {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const router = new SwarmBoardRouter(store);
  const created = store.createSwarm({
    swarm_id: 'swarm_last_error',
    project_id: 'proj_1',
    host_conversation_id: 'conv_host_1',
    title: 'Last error swarm',
    goal: 'Surface worker failures to the coordinator',
    initial_prompt: 'Diagnose failures',
    permission_ceiling: 'read_only',
    write_ceiling_confirmed: false,
    max_active_workers: 8,
    idempotency_key: 'create_last_error',
    coordinator: {
      agent_profile_id: 'prof_claude_main',
      provider: 'claude',
      node_id: 'local',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
      checkout_id: 'primary',
    },
  });
  const swarmId = created.swarm.id;
  for (const name of ['worker-a', 'worker-b', 'worker-c', 'worker-d']) {
    store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
      idempotency_key: `sp_${name}`,
      name,
      brief: `Brief for ${name}`,
      permission: 'read_only',
      workspace: 'inherit',
    });
  }
  return { db, store, router, swarmId };
}

function rosterLine(xml: string, name: string): string {
  const line = xml.split('\n').find((l) => l.includes(`<member name="${name}"`));
  assert.ok(line, `roster line for ${name}`);
  return line;
}

test('sanitizeSwarmMemberError keeps only code/message and rejects non-object input', () => {
  assert.equal(sanitizeSwarmMemberError(null), null);
  assert.equal(sanitizeSwarmMemberError('boom'), null);
  assert.equal(sanitizeSwarmMemberError(['x']), null);
  assert.equal(sanitizeSwarmMemberError({}), null);
  assert.equal(sanitizeSwarmMemberError({ code: '  ', message: '\u0000\n' }), null);
  assert.deepEqual(
    sanitizeSwarmMemberError({
      code: 'STATE_UNKNOWN',
      message: 'Turn outcome unknown',
      reason: 'ignored when message exists',
      unreconciled_op_ids: ['op_1'],
      reconciliation_note: 'private note',
    }),
    { code: 'STATE_UNKNOWN', message: 'Turn outcome unknown' },
  );
  assert.deepEqual(sanitizeSwarmMemberError({ code: 'X', reason: 'fallback reason' }), {
    code: 'X',
    message: 'fallback reason',
  });
  assert.deepEqual(sanitizeSwarmMemberError({ message: 'only message' }), {
    code: null,
    message: 'only message',
  });
  assert.deepEqual(sanitizeSwarmMemberError({ code: 'ONLY_CODE', message: 42 }), {
    code: 'ONLY_CODE',
    message: null,
  });
});

test('sanitizeSwarmMemberError strips control/XML-invalid chars, collapses whitespace, and redacts credentials', () => {
  const result = sanitizeSwarmMemberError({
    code: 'E\u0007RR',
    message:
      'line1\r\n\tline2\u0085 ￾ lone\uD800 low\uDC00 ok 😀 ' +
      'Authorization: Bearer abcdefghijklmnop api_key="supersecret" token=abc123def ' +
      'sk-ant-api03-abcdefghijklmnopqrstuv ' + 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123',
  });
  assert.equal(result?.code, 'E RR');
  assert.equal(
    result?.message,
    'line1 line2 lone low ok 😀 Authorization: [redacted] api_key=[redacted] token=[redacted] [redacted] [redacted]',
  );
});

test('sanitizeSwarmMemberError redacts quoted JSON keys, escaped JSON, and prefixed credential keys', () => {
  const message =
    sanitizeSwarmMemberError({
      code: 'UPSTREAM_401',
      message:
        'HTTP 401 {"api_key": "plainvalue123", "client_secret":"cs-value-9", "x-api-key":"xk-value-7"} ' +
        'body={\\"access_token\\":\\"tok-value-5\\"} max_tokens: 4096',
    })?.message ?? '';
  for (const secret of ['plainvalue123', 'cs-value-9', 'xk-value-7', 'tok-value-5']) {
    assert.ok(!message.includes(secret), `${secret} must be redacted: ${message}`);
  }
  assert.match(message, /max_tokens: 4096/, 'non-credential keys ending in "tokens" stay readable');
});

test('sanitizeSwarmMemberError bounds fields by code points without splitting surrogate pairs', () => {
  const emoji = '😀';
  const result = sanitizeSwarmMemberError({
    code: 'C'.repeat(500),
    message: emoji.repeat(1000),
  });
  assert.equal(Array.from(result!.code!).length, SWARM_MEMBER_ERROR_CODE_MAX_CHARS);
  assert.ok(result!.code!.endsWith('…'));
  const messageChars = Array.from(result!.message!);
  assert.equal(messageChars.length, SWARM_MEMBER_ERROR_MESSAGE_MAX_CHARS);
  assert.equal(messageChars.at(-1), '…');
  assert.ok(messageChars.slice(0, -1).every((ch) => ch === emoji));
});

test('formatSwarmMemberErrorSummary renders CODE: message bounded to the roster attribute limit', () => {
  assert.equal(formatSwarmMemberErrorSummary(null), null);
  assert.equal(formatSwarmMemberErrorSummary({ code: 'A', message: 'b' }), 'A: b');
  assert.equal(formatSwarmMemberErrorSummary({ code: 'A', message: null }), 'A');
  assert.equal(formatSwarmMemberErrorSummary({ code: null, message: 'b' }), 'b');
  const long = formatSwarmMemberErrorSummary({ code: 'CODE', message: 'x'.repeat(500) })!;
  assert.equal(Array.from(long).length, SWARM_MEMBER_ERROR_ATTR_MAX_CHARS);
  assert.ok(long.startsWith('CODE: x'));
  assert.ok(long.endsWith('…'));
});

test('<roster> adds an escaped error attribute only for failed/unknown members with a last_error', (t) => {
  const { db, store, router, swarmId } = setupSwarm();
  t.after(() => db.close());

  const before = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, { from_seq: 1 });
  const healthyBefore = rosterLine(before.xml, 'worker-c');

  store.updateMemberState(swarmId, 'worker-a', {
    member_state: 'failed',
    last_error: { code: 'SPAWN_FAILED', message: 'bad <config> & "quote"\nnext' },
  });
  store.updateMemberState(swarmId, 'worker-b', {
    member_state: 'unknown',
    last_error: { code: 'STATE_UNKNOWN', reason: 'lost runtime' },
  });
  // Stale last_error on a recovered member must not leak into the roster.
  store.updateMemberState(swarmId, 'worker-d', {
    member_state: 'waiting',
    last_error: { code: 'OLD', message: 'stale' },
  });

  const after = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, { from_seq: 1 });
  assert.match(
    rosterLine(after.xml, 'worker-a'),
    / state="failed" .* error="SPAWN_FAILED: bad &lt;config&gt; &amp; &quot;quote&quot; next" \/>$/,
  );
  assert.match(
    rosterLine(after.xml, 'worker-b'),
    / state="unknown" .* error="STATE_UNKNOWN: lost runtime" \/>$/,
  );
  assert.ok(!rosterLine(after.xml, 'worker-d').includes('error='));
  assert.ok(!rosterLine(after.xml, SWARM_COORDINATOR_NAME).includes('error='));
  assert.equal(
    rosterLine(after.xml, 'worker-c'),
    healthyBefore,
    'healthy roster line is byte-identical',
  );

  // Failed without a usable last_error: no attribute.
  store.updateMemberState(swarmId, 'worker-a', { last_error: null });
  const cleared = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, { from_seq: 1 });
  assert.ok(!rosterLine(cleared.xml, 'worker-a').includes('error='));
});

test('inspectSwarmMemberEvidence returns sanitized last_error even when no operations exist', async (t) => {
  const { db, store, swarmId } = setupSwarm();
  t.after(() => db.close());
  store.updateMemberState(swarmId, 'worker-a', {
    member_state: 'failed',
    last_error: {
      code: 'AGENT_EXECUTOR_ERROR',
      message: 'cold start failed\u0000 token=abcd1234',
      extra: 1,
    },
  });
  const host: SwarmEvidenceHostPort = {
    getOperation: () => null,
    listOperationsByGrant: () => [],
    readCommandOutput: () => null,
    getCheckoutTree: () => null,
  };

  const failed = await inspectSwarmMemberEvidence({
    host,
    target: store.getMember(swarmId, 'worker-a'),
    targetGrantIds: new Set(),
  });
  assert.deepEqual(failed.operations, []);
  assert.deepEqual(failed.last_error, {
    code: 'AGENT_EXECUTOR_ERROR',
    message: 'cold start failed token=[redacted]',
  });

  const healthy = await inspectSwarmMemberEvidence({
    host,
    target: store.getMember(swarmId, 'worker-b'),
    targetGrantIds: new Set(),
  });
  assert.equal(healthy.last_error, null);
});
