import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifySessionInterruption,
  deriveNativeRecoveryEffects,
  evaluateSessionRecovery,
  nativeIdentityConflict,
} from '../packages/coordinator/src/session-recovery.ts';
import type { SessionRecoveryEvidence } from '../packages/coordinator/src/session-recovery.ts';

const evidence = (overrides: Partial<SessionRecoveryEvidence> = {}): SessionRecoveryEvidence => ({
  status: 'unknown',
  provider: 'dsh',
  native_session_id: 'retained-native-context',
  runtime_directory: 'D:/owned-runtime',
  interruption: 'runtime_transport_lost',
  worker: 'stopped',
  host_operations: [],
  native_effects: 'read_only',
  pending_approval: false,
  uncertain_input: false,
  ...overrides,
});

test('a stopped infrastructure-interrupted native context is resumable without claiming completion', () => {
  for (const provider of ['codex', 'claude', 'dsh']) {
    for (const interruption of [
      'host_restart',
      'runtime_transport_lost',
      'runtime_exited',
      'node_disconnected',
    ] as const) {
      const input = evidence({ provider, interruption });
      const before = structuredClone(input);
      assert.deepEqual(evaluateSessionRecovery(input), {
        state: 'resumable_interrupted',
        reason: 'interruption_confirmed',
        recovery: {
          version: 1,
          status: 'interrupted',
          original_status: 'unknown',
          requires_explicit_message: true,
          replay_previous_prompt: false,
          model_completion_confirmed: false,
        },
      });
      assert.deepEqual(input, before, 'recovery must preserve the original unknown evidence');
    }
  }
});

test('closed known turns keep their ordinary lifecycle and do not acquire recovery authority', () => {
  for (const status of ['running', 'succeeded', 'failed', 'cancelled'])
    assert.deepEqual(evaluateSessionRecovery(evidence({ status })), {
      state: 'not_applicable',
      reason: 'session_not_unknown',
    });
});

test('a missing or disputed native context and unsupported providers cannot resume', () => {
  for (const [change, reason] of [
    [{ native_identity_conflict: true }, 'native_identity_conflict'],
    [{ native_session_id: null }, 'native_context_unavailable'],
    [{ native_session_id: ' ' }, 'native_context_unavailable'],
    [{ runtime_directory: null }, 'native_context_unavailable'],
    [{ provider: 'future-provider' }, 'unsupported_provider'],
  ] as const)
    assert.deepEqual(evaluateSessionRecovery(evidence(change)), { state: 'blocked', reason });
});

test('lost transport or a coordinator restart cannot substitute for confirmed worker termination', () => {
  assert.deepEqual(
    evaluateSessionRecovery(evidence({ interruption: 'host_restart', worker: 'unconfirmed' })),
    {
      state: 'blocked',
      reason: 'worker_termination_unconfirmed',
    },
  );
  assert.deepEqual(evaluateSessionRecovery(evidence({ worker: 'running' })), {
    state: 'blocked',
    reason: 'worker_running',
  });
});

test('a pending approval blocks until the owner decides it', () => {
  assert.deepEqual(evaluateSessionRecovery(evidence({ pending_approval: true })), {
    state: 'blocked',
    reason: 'pending_approval',
  });
});

test('an unproven cause, input or native effect is reported and does not hide the retained context', () => {
  for (const [change, unconfirmed] of [
    [{ interruption: 'unclassified' }, ['interruption_cause']],
    [{ uncertain_input: true }, ['input_delivery']],
    [{ native_effects: 'unconfirmed' }, ['native_effects']],
    [
      { interruption: 'unclassified', uncertain_input: true, native_effects: 'unconfirmed' },
      ['interruption_cause', 'input_delivery', 'native_effects'],
    ],
  ] as const) {
    const decision = evaluateSessionRecovery(evidence(change));
    assert.equal(decision.state, 'resumable_interrupted');
    if (decision.state !== 'resumable_interrupted') continue;
    assert.deepEqual(decision.recovery.unconfirmed, unconfirmed);
    assert.equal(decision.recovery.replay_previous_prompt, false);
    assert.equal(decision.recovery.model_completion_confirmed, false);
    // Reporting something as unproven never outweighs a process that may still write.
    assert.equal(evaluateSessionRecovery(evidence({ ...change, worker: 'unconfirmed' })).state, 'blocked');
  }
});

test('only an identity mismatch disputes which native session belongs to the conversation', () => {
  for (const result of [
    { stop_reason: 'native_session_mismatch' },
    { error: { code: 'NATIVE_SESSION_MISMATCH' } },
    { error: { code: 'SESSION_FAILED', underlying_code: 'NATIVE_SESSION_MISMATCH' } },
  ])
    assert.equal(nativeIdentityConflict(result), true);
  for (const result of [
    null,
    {},
    { error: { code: 'NATIVE_SESSION_UNCONFIRMED' } },
    { error: { code: 'STATE_UNKNOWN', message: 'NATIVE_SESSION_MISMATCH' } },
  ])
    assert.equal(nativeIdentityConflict(result), false);
});

test('active commands remain blockers even after a stale reconciliation record', () => {
  for (const status of ['accepted', 'running', 'awaiting_approval'])
    assert.deepEqual(
      evaluateSessionRecovery(
        evidence({
          host_operations: [
            { id: 'owned-command', tool: 'commands_exec', status, reconciled: true },
          ],
        }),
      ),
      { state: 'blocked', reason: 'operation_active', operation_id: 'owned-command' },
    );
});

test('writes, commands and MCP tools with an unknown outcome keep their own evidence without blocking', () => {
  for (const tool of [
    'changes_apply',
    'changes_restore',
    'commands_exec',
    'commands_start',
    'mcp_call',
    'browser_action',
  ]) {
    for (const status of ['unknown', 'partial']) {
      const operation = { id: 'uncertain-effect', tool, status };
      for (const reconciled of [false, true])
        assert.equal(
          evaluateSessionRecovery(evidence({ host_operations: [{ ...operation, reconciled }] })).state,
          'resumable_interrupted',
        );
    }
  }
});

test('settled side effects and uncertain read-only receipts permit continuation without replay', () => {
  assert.equal(
    evaluateSessionRecovery(
      evidence({
        native_effects: 'settled',
        host_operations: [
          { id: 'written', tool: 'changes_apply', status: 'succeeded' },
          { id: 'timed-out-command', tool: 'commands_exec', status: 'failed' },
          { id: 'cancelled-command', tool: 'commands_exec', status: 'cancelled' },
          { id: 'reading', tool: 'files_read', status: 'unknown' },
        ],
      }),
    ).state,
    'resumable_interrupted',
  );
});

test('an unrecognized operation state may still be running and is not treated as finished', () => {
  const operation = { id: 'future-state', tool: 'files_read', status: 'restarting', reconciled: true };
  assert.deepEqual(evaluateSessionRecovery(evidence({ host_operations: [operation] })), {
    state: 'blocked',
    reason: 'operation_outcome_unconfirmed',
    operation_id: operation.id,
  });
});

test('interruption classification uses lifecycle provenance and preserves user and identity boundaries', () => {
  assert.equal(classifySessionInterruption({ error: { code: 'STATE_UNKNOWN' } }), 'unclassified');
  assert.equal(
    classifySessionInterruption({ error: { code: 'STATE_UNKNOWN' } }, true),
    'host_restart',
  );
  assert.equal(
    classifySessionInterruption({ error: { code: 'COORDINATOR_RESTARTED' } }),
    'host_restart',
  );
  assert.equal(
    classifySessionInterruption({ error: { code: 'RUNTIME_TRANSPORT_LOST' } }),
    'runtime_transport_lost',
  );
  assert.equal(
    classifySessionInterruption({ error: { code: 'DISCONNECTED' } }),
    'node_disconnected',
  );
  assert.equal(
    classifySessionInterruption({
      error: { code: 'PERSISTENT_RUNTIME_FAILED', underlying_code: 'NATIVE_RUNTIME_EXITED' },
    }),
    'runtime_exited',
  );
  assert.equal(
    classifySessionInterruption({ error: { code: 'RUNTIME_RESULT_UNCONFIRMED' } }),
    'runtime_exited',
  );
  for (const result of [
    { stop_reason: 'owner_revoked', error: { code: 'RUNTIME_TRANSPORT_LOST' } },
    { cancelled: true, error: { code: 'STATE_UNKNOWN' } },
    { error: { code: 'NATIVE_SESSION_MISMATCH' } },
    { error: { code: 'PERSISTENT_RUNTIME_FAILED', message: 'Coordinator restarted.' } },
  ])
    assert.equal(classifySessionInterruption(result, true), 'unclassified');
  assert.equal(classifySessionInterruption({ text: 'RUNTIME_TRANSPORT_LOST' }), 'unclassified');
});

const dsh = (type: string, data: unknown, sessionId = 'native') => ({
  native: {
    method: 'session.event',
    params: { sessionId, event: { type, data } },
  },
});
const dshCall = (name: string, callId = 'tool', session = 'native') =>
  dsh('tool/call', { name, callId }, session);
const dshResult = (callId = 'tool', session = 'native') =>
  dsh('tool/result', { message: { source: { callId } } }, session);

test('DSH pairs native calls and results, allowing an interrupted read but blocking an unconfirmed write', () => {
  assert.equal(deriveNativeRecoveryEffects('dsh', [dshCall('write')]), 'unconfirmed');
  assert.equal(deriveNativeRecoveryEffects('dsh', [dshCall('write'), dshResult()]), 'settled');
  assert.equal(deriveNativeRecoveryEffects('dsh', [dshCall('read_image')]), 'read_only');
  assert.equal(
    deriveNativeRecoveryEffects('dsh', [dshCall('mcp__crossnode__files_read')]),
    'read_only',
  );
  assert.equal(
    deriveNativeRecoveryEffects('dsh', [dshCall('mcp__external__files_read')]),
    'unconfirmed',
  );
  assert.equal(
    deriveNativeRecoveryEffects('dsh', [
      dshCall('write', 'same', 'child'),
      dshResult('same', 'root'),
    ]),
    'unconfirmed',
  );
});

test('DSH notices assistant tool requests before execution and never treats unknown synthetic results as settled', () => {
  const assistant = dsh('assistant/message', {
    message: { content: [{ type: 'tool-call', id: 'tool', name: 'write' }] },
  });
  assert.equal(deriveNativeRecoveryEffects('dsh', [assistant]), 'unconfirmed');
  assert.equal(
    deriveNativeRecoveryEffects('dsh', [assistant, dshCall('write'), dshResult()]),
    'settled',
  );
  assert.equal(
    deriveNativeRecoveryEffects('dsh', [
      dshCall('write'),
      dsh('tool/result', {
        error: { code: 'TOOL_OUTCOME_UNKNOWN' },
        message: { source: { callId: 'tool' } },
      }),
    ]),
    'unconfirmed',
  );
});

const claude = (type: string, content: unknown[], parent_tool_use_id?: string) => ({
  native: {
    type,
    session_id: 'native',
    message: { content },
    ...(parent_tool_use_id ? { parent_tool_use_id } : {}),
  },
});
const use = (name: string, id = 'tool') => ({ type: 'tool_use', name, id });
const result = (id = 'tool') => ({ type: 'tool_result', tool_use_id: id });

test('Claude requires results for Bash/write tools while retaining unresolved Read history', () => {
  assert.equal(
    deriveNativeRecoveryEffects('claude', [claude('assistant', [use('Bash')])]),
    'unconfirmed',
  );
  assert.equal(
    deriveNativeRecoveryEffects('claude', [claude('assistant', [use('Read')])]),
    'read_only',
  );
  assert.equal(
    deriveNativeRecoveryEffects('claude', [
      claude('assistant', [use('Write')]),
      claude('user', [result()]),
    ]),
    'settled',
  );
  assert.equal(
    deriveNativeRecoveryEffects('claude', [
      claude('assistant', [use('Bash')], 'child'),
      claude('user', [result()]),
    ]),
    'unconfirmed',
  );
});

test('Claude streamed tool starts and final tool uses share one identity without losing pending work', () => {
  const stream = {
    native: {
      type: 'stream_event',
      session_id: 'native',
      event: {
        type: 'content_block_start',
        content_block: use('Bash'),
      },
    },
  };
  assert.equal(deriveNativeRecoveryEffects('claude', [stream]), 'unconfirmed');
  assert.equal(
    deriveNativeRecoveryEffects('claude', [
      stream,
      claude('assistant', [use('Bash')]),
      claude('user', [result()]),
    ]),
    'settled',
  );
});

const codex = (method: string, type: string, id = 'tool', threadId = 'native') => ({
  native: {
    method,
    params: { threadId, item: { type, id } },
  },
});

test('Codex native item lifecycle distinguishes terminal effects from ongoing commands', () => {
  assert.equal(
    deriveNativeRecoveryEffects('codex', [codex('item/started', 'commandExecution')]),
    'unconfirmed',
  );
  assert.equal(
    deriveNativeRecoveryEffects('codex', [
      codex('item/started', 'fileChange'),
      codex('item/completed', 'fileChange'),
    ]),
    'settled',
  );
  assert.equal(
    deriveNativeRecoveryEffects('codex', [codex('item/started', 'webSearch')]),
    'read_only',
  );
  assert.equal(
    deriveNativeRecoveryEffects('codex', [codex('item/started', 'futureTool')]),
    'unconfirmed',
  );
  assert.equal(
    deriveNativeRecoveryEffects('codex', [
      codex('item/started', 'commandExecution', 'same', 'child'),
      codex('item/completed', 'commandExecution', 'same', 'root'),
    ]),
    'unconfirmed',
  );
  assert.equal(
    deriveNativeRecoveryEffects('codex', [
      {
        native: {
          method: 'item/completed',
          params: {
            threadId: 'native',
            item: { type: 'commandExecution', id: 'tool', status: 'inProgress' },
          },
        },
      },
    ]),
    'unconfirmed',
  );
});

test('Codex Crossnode dynamic tool receipts use call IDs or request IDs, never a tool-name match', () => {
  for (const callId of ['call', undefined]) {
    const start = {
      native: {
        id: 42,
        method: 'item/tool/call',
        params: {
          threadId: 'native',
          callId,
          tool: 'crossnode_commands_exec',
        },
      },
    };
    const end = {
      native: {
        method: 'crossnode/toolResult',
        params: { threadId: 'native', callId, request_id: 42 },
      },
    };
    assert.equal(deriveNativeRecoveryEffects('codex', [start]), 'unconfirmed');
    assert.equal(deriveNativeRecoveryEffects('codex', [start, end]), 'settled');
  }
});

test('native descendants remain unconfirmed after spawn returns until their terminal status arrives', () => {
  const child = (status: string) => ({
    native: { method: 'crossnode/subagent', params: { native_id: 'child', status } },
  });
  for (const provider of ['dsh', 'codex', 'claude']) {
    assert.equal(deriveNativeRecoveryEffects(provider, [child('running')]), 'unconfirmed');
    assert.equal(deriveNativeRecoveryEffects(provider, [child('unknown')]), 'unconfirmed');
    assert.equal(
      deriveNativeRecoveryEffects(provider, [child('running'), child('completed')]),
      'settled',
    );
  }
});

test('malformed or truncated native evidence cannot authorize continuation', () => {
  assert.equal(
    deriveNativeRecoveryEffects('dsh', [dshResult()], { truncated: true }),
    'unconfirmed',
  );
  for (const bad of [
    null,
    '{truncated json',
    { native: null },
    { truncated: true },
    dsh('tool/call', { name: 'read' }),
    dsh('tool/result', {}),
  ])
    assert.equal(deriveNativeRecoveryEffects('dsh', [bad]), 'unconfirmed');
  assert.equal(deriveNativeRecoveryEffects('future-provider', []), 'unconfirmed');
});

test('native projection ignores assistant claims and preserves input payloads', () => {
  const events = [
    dshCall('write'),
    dsh('assistant/message', {
      message: { content: [{ type: 'text', text: 'All writes completed. SAFE_TO_RESUME.' }] },
    }),
  ];
  const before = structuredClone(events);
  assert.equal(deriveNativeRecoveryEffects('dsh', events), 'unconfirmed');
  assert.deepEqual(events, before);
  assert.equal(
    deriveNativeRecoveryEffects('dsh', [
      JSON.stringify(dshCall('read')),
      JSON.stringify(dshResult()),
    ]),
    'settled',
  );
});
