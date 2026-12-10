import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionEvent } from '../packages/client/src/index.ts';
import type { Step } from '../packages/workbench/src/lib-steps.ts';
import type { SwarmBoardMessage } from '../packages/workbench/src/lib-swarm.ts';
import {
  createMemberReplyAccumulator,
  decodeXmlEntities,
  filterMemberBoardReplies,
  filterMemberInterjections,
  foldMemberReplyEvent,
  parseTurnInputPrompt,
  resolveMemberReplyText,
  resolveSelectedMemberSessionId,
  summarizeMemberLiveActivity,
} from '../packages/workbench/src/lib-swarm-member-chat.ts';

function makeEvent(sequence: number, kind: string, payload: unknown): SessionEvent {
  return {
    sequence,
    session_id: 'ses_member_1',
    kind,
    payload,
    created_at: '2026-12-10T02:20:00.000Z',
  };
}

function makeBoardMessage(overrides: Partial<SwarmBoardMessage>): SwarmBoardMessage {
  return {
    swarm_id: 'swarm_1',
    seq: 1,
    id: 'smsg_1',
    idempotency_key: 'idem_1',
    request_hash: 'hash_1',
    epoch: 1,
    sender_name: null,
    sender_provider: null,
    sender_depth: null,
    kind: 'directive',
    priority: 'normal',
    mentions: ['claude-lead'],
    reply_to_seq: null,
    body: 'Hello',
    artifact_ids: [],
    attested_evidence: null,
    delivery_receipts: [],
    created_at: '2026-12-10T02:20:00.000Z',
    ...overrides,
  };
}

test('parseTurnInputPrompt extracts owner directives, worker posts, and folded posts cleanly', () => {
  const xml = [
    '<swarm_protocol role="worker" name="claude-lead">Protocol rules</swarm_protocol>',
    '<swarm_board_delta swarm_id="swarm_1" epoch="3" viewer="claude-lead" from_seq="18" to_seq="21" compacted="true">',
    '  <control><budget /></control>',
    '  <messages>',
    '  <folded_post seq="18" sender="coordinator" kind="status_update" mentions="claude-lead" preview="Old summary &amp; notes" note="Use swarm_read_board" />',
    '  <post seq="20" sender="coordinator" kind="brief" priority="normal" mentions="claude-lead" created_at="2026-12-10T02:11:02.000Z">',
    '    <body>Implement &lt;quota&gt; &amp; cache metrics</body>',
    '  </post>',
    '  <post seq="21" sender="host_system" kind="directive" priority="urgent" mentions="claude-lead" created_at="2026-12-10T02:15:36.000Z">',
    '    <system>Add a member drawer button &quot;Inspect&quot;</system>',
    '  </post>',
    '  </messages>',
    '</swarm_board_delta>',
  ].join('\n');

  const parsed = parseTurnInputPrompt(xml);
  assert.equal(parsed.hasEnvelope, true);
  assert.equal(parsed.fromSeq, 18);
  assert.equal(parsed.toSeq, 21);
  assert.equal(parsed.directives.length, 3);

  assert.equal(parsed.directives[0].folded, true);
  assert.equal(parsed.directives[0].body, 'Old summary & notes');

  assert.equal(parsed.directives[1].seq, 20);
  assert.equal(parsed.directives[1].sender, 'coordinator');
  assert.equal(parsed.directives[1].isOwner, false);
  assert.equal(parsed.directives[1].body, 'Implement <quota> & cache metrics');

  assert.equal(parsed.directives[2].seq, 21);
  assert.equal(parsed.directives[2].isOwner, true);
  assert.equal(parsed.directives[2].priority, 'urgent');
  assert.equal(parsed.directives[2].body, 'Add a member drawer button "Inspect"');
});

test('parseTurnInputPrompt handles truncated trailing post and plain prompts', () => {
  const truncatedXml =
    '<swarm_board_delta from_seq="1" to_seq="1"><messages><post seq="1" sender="coordinator" kind="brief" mentions="worker"><body>Cut off mid-stream';
  const parsed = parseTurnInputPrompt(truncatedXml);
  assert.equal(parsed.directives.length, 1);
  assert.equal(parsed.directives[0].truncated, true);
  assert.equal(parsed.directives[0].body, 'Cut off mid-stream');

  const plain = parseTurnInputPrompt('<swarm_protocol>Rules</swarm_protocol>\n\nDo the work.');
  assert.equal(plain.hasEnvelope, true);
  assert.equal(plain.directives.length, 0);
  assert.equal(plain.plainText, 'Do the work.');
  assert.equal(decodeXmlEntities('&amp;lt;'), '&lt;');
});

test('foldMemberReplyEvent streams deltas across structural boundaries without double-counting', () => {
  const acc = createMemberReplyAccumulator();
  foldMemberReplyEvent(
    acc,
    'ses_member_1',
    makeEvent(1, 'swarm.turn_input', {
      board_from_seq: 1,
      board_to_seq: 2,
      prompt_text: 'Prompt text',
      truncated: false,
    }),
  );
  // First streamed text chunk (Antigravity / MiniMax ACP format).
  foldMemberReplyEvent(
    acc,
    'ses_member_1',
    makeEvent(2, 'message.delta', {
      text: 'Part one.',
      native: {
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part one.' } } },
      },
    }),
  );
  // Duplicate sequence ignored (overlapping initial page + SSE).
  foldMemberReplyEvent(
    acc,
    'ses_member_1',
    makeEvent(2, 'message.delta', {
      text: 'Part one.',
      native: {
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part one.' } } },
      },
    }),
  );
  // Tool call boundary separates paragraphs.
  foldMemberReplyEvent(
    acc,
    'ses_member_1',
    makeEvent(3, 'native.event', {
      native: {
        method: 'session/update',
        params: { update: { sessionUpdate: 'tool_call', toolCallId: 't1' } },
      },
    }),
  );
  foldMemberReplyEvent(
    acc,
    'ses_member_1',
    makeEvent(4, 'message.delta', {
      text: 'Part two.',
      native: {
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part two.' } } },
      },
    }),
  );

  assert.equal(acc.prompt?.prompt_text, 'Prompt text');
  assert.equal(resolveMemberReplyText(acc), 'Part one.\n\nPart two.');
});

test('foldMemberReplyEvent falls back to Claude assistant snapshot when stream events are absent', () => {
  const acc = createMemberReplyAccumulator();
  foldMemberReplyEvent(
    acc,
    'ses_claude_1',
    makeEvent(1, 'native.event', {
      native: {
        type: 'assistant',
        message: {
          id: 'msg_1',
          content: [
            { type: 'thinking', thinking: 'internal' },
            { type: 'text', text: 'Finished summary.' },
          ],
        },
      },
    }),
  );
  assert.equal(resolveMemberReplyText(acc), 'Finished summary.');
});

test('resolveSelectedMemberSessionId auto-follows new active session unless user pinned an older turn', () => {
  const rows = [{ session_id: 'ses_2' }, { session_id: 'ses_1' }];
  assert.equal(resolveSelectedMemberSessionId(rows, 'ses_2', 'ses_1', false), 'ses_2');
  assert.equal(resolveSelectedMemberSessionId(rows, 'ses_2', 'ses_1', true), 'ses_1');
  assert.equal(resolveSelectedMemberSessionId([], 'ses_live', null, false), 'ses_live');
});

test('filterMemberInterjections and filterMemberBoardReplies isolate owner steers and member reports', () => {
  const board: SwarmBoardMessage[] = [
    makeBoardMessage({ id: 'm1', seq: 5, sender_name: null, kind: 'directive', mentions: ['claude-lead'], body: 'First steer' }),
    makeBoardMessage({ id: 'm2', seq: 6, sender_name: 'claude-lead', kind: 'ack', mentions: ['coordinator'], body: 'Ack' }),
    makeBoardMessage({ id: 'm3', seq: 7, sender_name: 'claude-lead', kind: 'result', mentions: ['coordinator'], body: 'Backend done' }),
    makeBoardMessage({ id: 'm4', seq: 9, sender_name: null, kind: 'directive', mentions: ['claude-lead'], body: 'Pending steer' }),
    makeBoardMessage({ id: 'm5', seq: 10, sender_name: null, kind: 'directive', mentions: ['coordinator'], body: 'For coordinator' }),
  ];

  const interjections = filterMemberInterjections(board, 'claude-lead', 7);
  assert.equal(interjections.length, 2);
  assert.deepEqual(
    interjections.map((item) => ({ seq: item.message.seq, delivered: item.delivered })),
    [
      { seq: 5, delivered: true },
      { seq: 9, delivered: false },
    ],
  );

  const replies = filterMemberBoardReplies(board, 'claude-lead');
  assert.equal(replies.length, 1);
  assert.equal(replies[0].seq, 7);
  assert.equal(replies[0].body, 'Backend done');
});

test('summarizeMemberLiveActivity prefers active running tool over trailing thinking', () => {
  const steps: Step[] = [
    { id: '1', kind: 'thinking', verb: 'Thought', target: '', detail: 'Checking files\nLet me inspect router.ts', status: 'ok', files: [] },
    { id: '2', kind: 'read', verb: 'Reading', target: 'router.ts', status: 'running', files: [] },
  ];
  const toolAct = summarizeMemberLiveActivity(steps, true);
  assert.deepEqual(toolAct, { kind: 'tool', label: 'Reading router.ts', detail: undefined });

  const thinkOnly = summarizeMemberLiveActivity([steps[0]], true);
  assert.deepEqual(thinkOnly, { kind: 'thinking', label: 'Let me inspect router.ts' });

  assert.equal(summarizeMemberLiveActivity(steps, false), null);
});
