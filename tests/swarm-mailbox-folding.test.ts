import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  SWARM_COORDINATOR_NAME,
  SwarmBoardRouter,
  SwarmStore,
  buildSelfHandoffPack,
  buildStructuredHandoffPack,
} from '../packages/swarm/src/index.ts';
import type {
  SwarmBoardKind,
  SwarmBoardMessage,
  SwarmOverview,
  SwarmWorkspaceStateSnapshot,
  SwarmWorkstream,
  SwarmWorkstreamStatus,
} from '../packages/swarm/src/index.ts';

function setupSwarm() {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const router = new SwarmBoardRouter(store);
  const created = store.createSwarm({
    swarm_id: 'swarm_phase3_1',
    project_id: 'proj_1',
    host_conversation_id: 'conv_host_1',
    title: 'Phase 3 Context Optimization Swarm',
    goal: 'Keep board deltas and handoffs focused and bounded',
    initial_prompt: 'Initial user goal for epoch 1',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    max_active_workers: 8,
    idempotency_key: 'create_phase3_1',
    coordinator: {
      agent_profile_id: 'prof_claude_main',
      provider: 'claude',
      node_id: 'local',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
      checkout_id: 'primary',
    },
  });
  return { db, store, router, swarmId: created.swarm.id };
}

function makeWorkspaceState(): SwarmWorkspaceStateSnapshot {
  return {
    checkout_id: 'wt_worker',
    is_git: true,
    branch: 'swarm/worker',
    head_oid: '1111111111111111111111111111111111111111',
    tree_oid: '2222222222222222222222222222222222222222',
    dirty_files: [],
  };
}

function makeBoardMessage(overrides: Partial<SwarmBoardMessage> & { seq: number }): SwarmBoardMessage {
  return {
    swarm_id: 'swarm_handoff_1',
    id: `msg_${overrides.seq}`,
    idempotency_key: `idem_${overrides.seq}`,
    request_hash: `sha256:req_${overrides.seq}`,
    epoch: 1,
    sender_name: 'coordinator',
    sender_provider: 'claude',
    sender_depth: 0,
    kind: 'directive',
    priority: 'normal',
    mentions: [],
    reply_to_seq: null,
    body: `Message body ${overrides.seq}`,
    artifact_ids: [],
    attested_evidence: null,
    delivery_receipts: null,
    created_at: `2026-12-01T10:00:${String(overrides.seq % 60).padStart(2, '0')}.000Z`,
    ...overrides,
  };
}

function makeWorkstream(
  index: number,
  status: SwarmWorkstreamStatus,
  idPrefix = 'ws',
): SwarmWorkstream {
  return {
    id: `${idPrefix}-${index}`,
    title: `Workstream ${index}`,
    status,
    owner: 'worker-a',
    summary: `Summary for ${idPrefix}-${index}`,
  };
}

function hasVerbatimPost(xml: string, seq: number): boolean {
  return xml.includes(`<post seq="${seq}" `);
}

function hasFoldedPost(xml: string, seq: number): boolean {
  return xml.includes(`<folded_post seq="${seq}" `);
}

test('buildWakeDeltaEnvelope filters killed members from <roster> and adds killed_count only when > 0', (t) => {
  const { db, store, router, swarmId } = setupSwarm();
  t.after(() => db.close());

  store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'sp_a',
    name: 'worker-a',
    brief: 'Task A',
    permission: 'read_only',
    workspace: 'inherit',
  });
  store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'sp_b',
    name: 'worker-b',
    brief: 'Task B',
    permission: 'read_only',
    workspace: 'inherit',
  });
  store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'sp_c',
    name: 'worker-c',
    brief: 'Task C',
    permission: 'read_only',
    workspace: 'inherit',
  });

  // No killed members yet -> plain <roster> tag with all 4 members and accurate <capacity>
  const beforeKill = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, { from_seq: 1 });
  assert.ok(beforeKill.xml.includes('    <capacity enrolled_workers="3" max_concurrent_workers="8" soft_roster_limit="16" />\n'));
  assert.ok(!beforeKill.xml.includes('<workspace '));
  assert.ok(beforeKill.xml.includes('    <roster>\n'));
  assert.ok(!beforeKill.xml.includes('killed_count='));
  assert.ok(beforeKill.xml.includes('name="coordinator"'));
  assert.ok(beforeKill.xml.includes('name="worker-a"'));
  assert.ok(beforeKill.xml.includes('name="worker-b"'));
  assert.ok(beforeKill.xml.includes('name="worker-c"'));

  // Optional workspace control metadata renders cleanly inside <control> when provided
  const withWorkspace = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, {
    from_seq: 1,
    workspace: {
      checkout_id: 'primary',
      is_git: false,
      dirty: false,
      worktree_available: false,
    },
  });
  assert.ok(
    withWorkspace.xml.includes(
      '    <workspace checkout_id="primary" is_git="false" dirty="false" worktree_available="false" />\n',
    ),
  );
  const withSetup = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, {
    from_seq: 1,
    workspace: {
      checkout_id: 'primary',
      is_git: true,
      dirty: false,
      worktree_available: true,
      worktree_setup: 'node "setup.mjs"',
    },
  });
  assert.match(withSetup.xml, / worktree_available="true" worktree_setup="node &quot;setup\.mjs&quot;" \/>/);

  // Kill worker-a and worker-b -> <roster killed_count="2">, only coordinator + worker-c listed, enrolled count drops
  store.killMember(swarmId, SWARM_COORDINATOR_NAME, 'worker-a', {
    idempotency_key: 'kill_a',
    worktree_action: 'keep_branch',
  });
  store.killMember(swarmId, SWARM_COORDINATOR_NAME, 'worker-b', {
    idempotency_key: 'kill_b',
    worktree_action: 'keep_branch',
  });

  const afterKill = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, { from_seq: 1 });
  assert.ok(afterKill.xml.includes('    <capacity enrolled_workers="1" max_concurrent_workers="8" soft_roster_limit="16" />\n'));
  assert.ok(afterKill.xml.includes('    <roster killed_count="2">\n'));
  assert.ok(afterKill.xml.includes('name="coordinator"'));
  assert.ok(afterKill.xml.includes('name="worker-c"'));
  assert.ok(!afterKill.xml.includes('<member name="worker-a"'));
  assert.ok(!afterKill.xml.includes('<member name="worker-b"'));
});

test('Mailbox-first folding folds peer-to-peer posts under !needsCompaction while keeping direct, @all, self, reply-to-viewer, broadcast, and alerts verbatim', (t) => {
  const { db, store, router, swarmId } = setupSwarm();
  t.after(() => db.close());

  for (const name of ['worker-a', 'worker-b', 'worker-c']) {
    store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
      idempotency_key: `sp_${name}`,
      name,
      brief: `Brief for ${name}`,
      permission: 'read_only',
      workspace: 'inherit',
    });
    store.updateMemberState(swarmId, name, { member_state: 'waiting' });
  }

  // worker-c posts an earlier message BEFORE worker-c's delta window
  const cOrigin = router.routePost(swarmId, 'worker-c', {
    idempotency_key: 'p_c_origin',
    kind: 'result',
    body: 'worker-c initial finding',
    mentions: ['worker-a'],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const deltaStartSeq = cOrigin.seq + 1;

  // 1. Peer-to-peer post addressed solely to worker-b (from worker-a)
  const peerAB = router.routePost(swarmId, 'worker-a', {
    idempotency_key: 'p_a_to_b',
    kind: 'question',
    body: 'Secret peer-to-peer detail between A and B',
    mentions: ['worker-b'],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // 2. Direct mention to worker-c
  const directToC = router.routePost(swarmId, 'worker-b', {
    idempotency_key: 'p_b_to_c',
    kind: 'handoff',
    body: 'Direct handoff payload for worker-c',
    mentions: ['worker-c'],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // 3. Coordinator @all broadcast
  const allBroadcast = router.routePost(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'p_all',
    kind: 'directive',
    body: 'Coordinator broadcast to all members',
    mentions: ['all'],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // 4. Coordinator unaddressed directive
  const unaddressedDir = router.routePost(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'p_unaddressed_dir',
    kind: 'directive',
    body: 'Current-epoch unaddressed coordinator directive',
    mentions: [],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // 5. Blocker alert addressed to coordinator (should remain verbatim for worker-c too!)
  const blockerAlert = router.routePost(swarmId, 'worker-a', {
    idempotency_key: 'p_blocker',
    kind: 'blocker',
    body: 'Build is broken on main branch',
    mentions: [SWARM_COORDINATOR_NAME],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // 6. Reply to worker-c's earlier post (which is OUTSIDE unreadMessages!), mentioning only worker-b
  const replyToCOutsideWindow = router.routePost(swarmId, 'worker-a', {
    idempotency_key: 'p_reply_c_outside',
    kind: 'question',
    body: 'Following up on worker-c finding',
    mentions: ['worker-b'],
    reply_to_seq: cOrigin.seq,
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // 7. Self post by worker-c addressed to worker-b, and a reply to it INSIDE unreadMessages
  const cSelfInWindow = router.routePost(swarmId, 'worker-c', {
    idempotency_key: 'p_c_self',
    kind: 'result',
    body: 'worker-c second finding',
    mentions: ['worker-b'],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const replyToCInsideWindow = router.routePost(swarmId, 'worker-b', {
    idempotency_key: 'p_reply_c_inside',
    kind: 'question',
    body: 'Replying to worker-c second finding',
    mentions: ['worker-a'],
    reply_to_seq: cSelfInWindow.seq,
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // Inspect delta for worker-c (unread count = 8 < 20 -> !needsCompaction)
  const deltaC = router.buildWakeDeltaEnvelope(swarmId, 'worker-c', {
    from_seq: deltaStartSeq,
  });
  assert.equal(deltaC.message_count, 8);
  assert.equal(deltaC.folded_count, 1);
  assert.equal(deltaC.kept_verbatim_count, 7);
  assert.equal(deltaC.compacted, true);

  assert.ok(hasFoldedPost(deltaC.xml, peerAB.seq), 'Peer-to-peer A->B post must be folded for worker-c');
  assert.ok(hasVerbatimPost(deltaC.xml, directToC.seq), 'Direct mention to worker-c must stay verbatim');
  assert.ok(hasVerbatimPost(deltaC.xml, allBroadcast.seq), '@all broadcast must stay verbatim');
  assert.ok(hasVerbatimPost(deltaC.xml, unaddressedDir.seq), 'Current-epoch unaddressed coordinator directive must stay verbatim');
  assert.ok(hasVerbatimPost(deltaC.xml, blockerAlert.seq), 'Current-epoch blocker alert must stay verbatim');
  assert.ok(
    hasVerbatimPost(deltaC.xml, replyToCOutsideWindow.seq),
    'Reply to viewer post prior to delta window must stay verbatim via store lookup',
  );
  assert.ok(hasVerbatimPost(deltaC.xml, cSelfInWindow.seq), 'Self post must stay verbatim');
  assert.ok(
    hasVerbatimPost(deltaC.xml, replyToCInsideWindow.seq),
    'Reply to viewer post inside delta window must stay verbatim',
  );

  // For coordinator: peer-to-peer A->B and B->C are folded, while coordinator's own directives & blocker stay verbatim
  const deltaCoord = router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME, {
    from_seq: deltaStartSeq,
  });
  assert.ok(hasFoldedPost(deltaCoord.xml, peerAB.seq));
  assert.ok(hasFoldedPost(deltaCoord.xml, directToC.seq));
  assert.ok(hasVerbatimPost(deltaCoord.xml, allBroadcast.seq));
  assert.ok(hasVerbatimPost(deltaCoord.xml, unaddressedDir.seq));
  assert.ok(hasVerbatimPost(deltaCoord.xml, blockerAlert.seq));

  // For worker-a (sender of peerAB) and worker-b (recipient of peerAB): peerAB stays verbatim!
  const deltaA = router.buildWakeDeltaEnvelope(swarmId, 'worker-a', { from_seq: deltaStartSeq });
  const deltaB = router.buildWakeDeltaEnvelope(swarmId, 'worker-b', { from_seq: deltaStartSeq });
  assert.ok(hasVerbatimPost(deltaA.xml, peerAB.seq));
  assert.ok(hasVerbatimPost(deltaB.xml, peerAB.seq));

  // mailbox_first: false preserves legacy all-verbatim behavior when !needsCompaction
  const legacyC = router.buildWakeDeltaEnvelope(swarmId, 'worker-c', {
    from_seq: deltaStartSeq,
    mailbox_first: false,
  });
  assert.equal(legacyC.folded_count, 0);
  assert.equal(legacyC.kept_verbatim_count, 8);
  assert.equal(legacyC.compacted, false);
  assert.ok(hasVerbatimPost(legacyC.xml, peerAB.seq));
});

test('Cross-epoch folding folds prior-epoch directives/system chatter under both !needsCompaction and needsCompaction', (t) => {
  const { db, store, router, swarmId } = setupSwarm();
  t.after(() => db.close());

  for (const name of ['worker-a', 'worker-b', 'worker-c']) {
    store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
      idempotency_key: `sp_${name}`,
      name,
      brief: `Brief for ${name}`,
      permission: 'read_only',
      workspace: 'inherit',
    });
    store.updateMemberState(swarmId, name, { member_state: 'waiting' });
  }

  // Epoch 1 messages
  const ep1CoordDirective = router.routePost(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'ep1_dir',
    kind: 'directive',
    body: 'Epoch 1 phase directive (becomes stale in epoch 2)',
    mentions: [],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const ep1SystemNotice = store.appendBoardMessage(swarmId, null, {
    idempotency_key: 'ep1_sys',
    kind: 'system_notice',
    body: 'Epoch 1 system notice',
    mentions: [],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const ep1Blocker = router.routePost(swarmId, 'worker-a', {
    idempotency_key: 'ep1_blocker',
    kind: 'blocker',
    body: 'Epoch 1 blocker for coordinator',
    mentions: [SWARM_COORDINATOR_NAME],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const ep1DirectToC = router.routePost(swarmId, 'worker-a', {
    idempotency_key: 'ep1_direct_c',
    kind: 'question',
    body: 'Epoch 1 direct question to worker-c',
    mentions: ['worker-c'],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const ep1SelfC = router.routePost(swarmId, 'worker-c', {
    idempotency_key: 'ep1_self_c',
    kind: 'status_update',
    body: 'Epoch 1 self status by worker-c',
    mentions: [],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const ep1ReplyToC = router.routePost(swarmId, 'worker-b', {
    idempotency_key: 'ep1_reply_c',
    kind: 'question',
    body: 'Epoch 1 reply to worker-c',
    mentions: ['worker-a'],
    reply_to_seq: ep1SelfC.seq,
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // Move swarm to Epoch 2
  store.openNewEpoch(swarmId);

  const ep2CoordDirective = router.routePost(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'ep2_dir',
    kind: 'directive',
    body: 'Epoch 2 active phase directive',
    mentions: [],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const ep2SystemNotice = store.appendBoardMessage(swarmId, null, {
    idempotency_key: 'ep2_sys',
    kind: 'system_notice',
    body: 'Epoch 2 system alert',
    mentions: [],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  // 1) Under !needsCompaction (max_posts = 50):
  // Prior-epoch non-personal messages (including epoch-1 directive, system_notice, blocker) are folded!
  const nonCompacted = router.buildWakeDeltaEnvelope(swarmId, 'worker-c', {
    from_seq: ep1CoordDirective.seq,
    max_posts: 50,
  });
  assert.ok(hasFoldedPost(nonCompacted.xml, ep1CoordDirective.seq), 'Old-epoch directive must fold');
  assert.ok(hasFoldedPost(nonCompacted.xml, ep1SystemNotice.seq), 'Old-epoch system_notice must fold');
  assert.ok(hasFoldedPost(nonCompacted.xml, ep1Blocker.seq), 'Old-epoch blocker not mentioning viewer must fold');
  assert.ok(hasVerbatimPost(nonCompacted.xml, ep1DirectToC.seq), 'Old-epoch direct mention stays verbatim');
  assert.ok(hasVerbatimPost(nonCompacted.xml, ep1SelfC.seq), 'Old-epoch self post stays verbatim under !needsCompaction');
  assert.ok(hasVerbatimPost(nonCompacted.xml, ep1ReplyToC.seq), 'Old-epoch reply to viewer stays verbatim');
  assert.ok(hasVerbatimPost(nonCompacted.xml, ep2CoordDirective.seq), 'Current-epoch directive stays verbatim');
  assert.ok(hasVerbatimPost(nonCompacted.xml, ep2SystemNotice.seq), 'Current-epoch system_notice stays verbatim');

  // 2) Add extra Epoch 2 posts to trigger needsCompaction (with max_posts = 6)
  // including an old-ish unaddressed epoch-2 post, a newest unaddressed post, and a newest A->B peer post
  const ep2OldUnaddressed = router.routePost(swarmId, 'worker-a', {
    idempotency_key: 'ep2_old_unaddressed',
    kind: 'status_update',
    body: 'Epoch 2 middle unaddressed update',
    mentions: [],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const ep2NewestUnaddressed: SwarmBoardMessage[] = [];
  for (let i = 1; i <= 4; i += 1) {
    ep2NewestUnaddressed.push(
      router.routePost(swarmId, 'worker-a', {
        idempotency_key: `ep2_recent_unaddr_${i}`,
        kind: 'status_update',
        body: `Epoch 2 recent unaddressed #${i}`,
        mentions: [],
        priority: 'normal',
        artifact_ids: [],
        evidence_op_ids: [],
      }).message,
    );
  }
  // Very last post is peer-to-peer A -> B (must STILL fold for worker-c even though it is isNewest!)
  const ep2NewestPeerAB = router.routePost(swarmId, 'worker-a', {
    idempotency_key: 'ep2_newest_ab',
    kind: 'question',
    body: 'Newest post addressed solely to worker-b',
    mentions: ['worker-b'],
    priority: 'normal',
    artifact_ids: [],
    evidence_op_ids: [],
  }).message;

  const compacted = router.buildWakeDeltaEnvelope(swarmId, 'worker-c', {
    from_seq: ep1CoordDirective.seq,
    max_posts: 6,
  });
  assert.equal(compacted.compacted, true);

  // Old-epoch directive & system_notice MUST NOT bypass compaction
  assert.ok(hasFoldedPost(compacted.xml, ep1CoordDirective.seq), 'Old-epoch directive must stay folded under compaction');
  assert.ok(hasFoldedPost(compacted.xml, ep1SystemNotice.seq), 'Old-epoch system_notice must stay folded under compaction');
  assert.ok(hasFoldedPost(compacted.xml, ep1Blocker.seq), 'Old-epoch blocker must stay folded under compaction');
  assert.ok(hasFoldedPost(compacted.xml, ep2OldUnaddressed.seq), 'Non-recent unaddressed status_update folds under compaction');
  assert.ok(
    hasFoldedPost(compacted.xml, ep2NewestPeerAB.seq),
    'Newest post addressed solely to others must stay folded even inside newest window',
  );

  // Kept verbatim under compaction:
  assert.ok(hasVerbatimPost(compacted.xml, ep1DirectToC.seq), 'Direct mention stays verbatim under compaction');
  assert.ok(hasVerbatimPost(compacted.xml, ep1ReplyToC.seq), 'Reply to viewer stays verbatim under compaction');
  assert.ok(hasVerbatimPost(compacted.xml, ep2CoordDirective.seq), 'Current-epoch coordinator directive stays verbatim');
  assert.ok(hasVerbatimPost(compacted.xml, ep2SystemNotice.seq), 'Current-epoch system_notice stays verbatim');
  for (const msg of ep2NewestUnaddressed) {
    assert.ok(
      hasVerbatimPost(compacted.xml, msg.seq),
      `Newest unaddressed epoch-2 post seq=${msg.seq} stays verbatim under compaction`,
    );
  }
});

test('Handoff overview prioritizes active workstreams ahead of terminal ones and caps at 16 with omitted_completed_workstreams', () => {
  // 1) <= 16 workstreams: active come before terminal, no omitted_completed_workstreams attribute
  const smallOverview: SwarmOverview = {
    goal: 'Prioritize active workstreams',
    workstreams: [
      makeWorkstream(1, 'landed'),
      makeWorkstream(2, 'verified'),
      makeWorkstream(3, 'in_progress'),
      makeWorkstream(4, 'cancelled'),
      makeWorkstream(5, 'blocked'),
      makeWorkstream(6, 'pending'),
      makeWorkstream(7, 'review'),
    ],
    decisions: ['Use mailbox-first folding'],
  };

  const smallPack = buildStructuredHandoffPack({
    swarm_id: 'swarm_h_1',
    overview: smallOverview,
    caller_name: SWARM_COORDINATOR_NAME,
    target_name: 'worker-new',
    target_permission: 'workspace_full',
    target_workspace: 'worktree',
    brief: 'Implement feature',
    workspace_state: makeWorkspaceState(),
    board_messages: [],
    spawn_board_seq: 0,
    degrade_reason: 'cross_vendor',
  });

  assert.ok(smallPack.text.includes('<workstreams count="7">'));
  assert.ok(!smallPack.text.includes('omitted_completed_workstreams'));

  const idxInProgress = smallPack.text.indexOf('id="ws-3"');
  const idxBlocked = smallPack.text.indexOf('id="ws-5"');
  const idxPending = smallPack.text.indexOf('id="ws-6"');
  const idxReview = smallPack.text.indexOf('id="ws-7"');
  const idxLanded = smallPack.text.indexOf('id="ws-1"');
  const idxVerified = smallPack.text.indexOf('id="ws-2"');
  const idxCancelled = smallPack.text.indexOf('id="ws-4"');
  assert.ok(idxInProgress > 0 && idxBlocked > idxInProgress && idxPending > idxBlocked && idxReview > idxPending);
  assert.ok(idxLanded > idxReview && idxVerified > idxLanded && idxCancelled > idxVerified);

  // 2) > 16 workstreams: 4 active + 18 terminal = 22 total -> keep all 4 active + newest 12 terminal, omit 6 oldest terminal
  const manyWorkstreams: SwarmWorkstream[] = [];
  for (let i = 1; i <= 18; i += 1) {
    const status: SwarmWorkstreamStatus =
      i % 3 === 0 ? 'cancelled' : i % 2 === 0 ? 'verified' : 'landed';
    manyWorkstreams.push(makeWorkstream(i, status, 'done'));
  }
  manyWorkstreams.push(
    makeWorkstream(1, 'pending', 'act'),
    makeWorkstream(2, 'in_progress', 'act'),
    makeWorkstream(3, 'review', 'act'),
    makeWorkstream(4, 'blocked', 'act'),
  );

  const largePack = buildStructuredHandoffPack({
    swarm_id: 'swarm_h_2',
    overview: { goal: 'Long running swarm', workstreams: manyWorkstreams, decisions: [] },
    caller_name: SWARM_COORDINATOR_NAME,
    target_name: 'worker-new',
    target_permission: 'workspace_full',
    target_workspace: 'worktree',
    brief: 'Continue active workstreams',
    workspace_state: makeWorkspaceState(),
    board_messages: [],
    spawn_board_seq: 0,
    degrade_reason: 'cross_vendor',
  });

  assert.ok(largePack.text.includes('count="22"'));
  assert.ok(largePack.text.includes('omitted_completed_workstreams="6"'));
  // All 4 active workstreams present and ahead of terminal ones
  for (let i = 1; i <= 4; i += 1) {
    assert.ok(largePack.text.includes(`id="act-${i}"`), `Active workstream act-${i} must be included`);
  }
  // Oldest 6 terminal workstreams (done-1..done-6) omitted
  for (let i = 1; i <= 6; i += 1) {
    assert.ok(!largePack.text.includes(`id="done-${i}"`), `Old terminal workstream done-${i} must be omitted`);
  }
  // Newest 12 terminal workstreams (done-7..done-18) included after active workstreams
  const lastActiveIdx = largePack.text.indexOf('id="act-4"');
  for (let i = 7; i <= 18; i += 1) {
    const pos = largePack.text.indexOf(`id="done-${i}"`);
    assert.ok(pos > lastActiveIdx, `Recent terminal workstream done-${i} must appear after active workstreams`);
  }

  // 3) > 16 active workstreams (17 active + 3 terminal = 20): all 17 active kept, 0 terminal kept, omitted=3
  const allActiveHeavy: SwarmWorkstream[] = [
    ...Array.from({ length: 3 }, (_, idx) => makeWorkstream(idx + 1, 'landed', 'term')),
    ...Array.from({ length: 17 }, (_, idx) => makeWorkstream(idx + 1, 'in_progress', 'live')),
  ];
  const selfPack = buildSelfHandoffPack({
    swarm_id: 'swarm_h_3',
    overview: { goal: 'Active heavy swarm', workstreams: allActiveHeavy, decisions: [] },
    member_name: 'worker-a',
    old_model: 'model-old',
    new_model: 'model-new',
    member_epoch: 2,
    reason: 'upgrade',
    original_brief: 'Keep working',
    workspace_state: makeWorkspaceState(),
    board_messages: [],
    delivered_seq: 0,
  });
  assert.ok(selfPack.text.includes('omitted_completed_workstreams="3"'));
  for (let i = 1; i <= 17; i += 1) {
    assert.ok(selfPack.text.includes(`id="live-${i}"`));
  }
  assert.ok(!selfPack.text.includes('id="term-1"'));
});

test('Handoff board window prioritizes current_epoch posts ahead of prior-epoch high-signal posts and injects persistent_memory_index', () => {
  const longPayload = 'X'.repeat(420);
  const messages: SwarmBoardMessage[] = [
    // Epoch 1 high-signal posts (stale tasks from previous epoch)
    makeBoardMessage({
      seq: 1,
      epoch: 1,
      kind: 'directive',
      body: `EPOCH1_DIR_1 ${longPayload}`,
    }),
    makeBoardMessage({
      seq: 2,
      epoch: 1,
      kind: 'result',
      sender_name: 'worker-a',
      sender_depth: 1,
      body: `EPOCH1_RESULT_2 ${longPayload}`,
    }),
    makeBoardMessage({
      seq: 3,
      epoch: 1,
      kind: 'handoff',
      sender_name: 'worker-a',
      sender_depth: 1,
      body: `EPOCH1_HANDOFF_3 ${longPayload}`,
    }),
    // Epoch 2 posts: substantive question + high-signal directive & result
    makeBoardMessage({
      seq: 4,
      epoch: 2,
      kind: 'question' as SwarmBoardKind,
      sender_name: 'worker-b',
      sender_depth: 1,
      body: `EPOCH2_QUESTION_4 ${longPayload}`,
    }),
    makeBoardMessage({
      seq: 5,
      epoch: 2,
      kind: 'directive',
      body: `EPOCH2_DIR_5 ${longPayload}`,
    }),
    makeBoardMessage({
      seq: 6,
      epoch: 2,
      kind: 'result',
      sender_name: 'worker-b',
      sender_depth: 1,
      body: `EPOCH2_RESULT_6 ${longPayload}`,
    }),
  ];

  // Tight max_chars budget (~2200 chars fits ~3 posts plus wrapper):
  // Without current_epoch, priority kinds (seq 6, 5, 3, 2, 1) outrank epoch 2 question (seq 4).
  // With current_epoch: 2, all 3 epoch-2 posts (seq 6, 5, 4) win over stale epoch-1 posts (seq 3, 2, 1)!
  const withoutEpoch = buildStructuredHandoffPack({
    swarm_id: 'swarm_ep_1',
    overview: { goal: 'Epoch focus', workstreams: [], decisions: [] },
    caller_name: SWARM_COORDINATOR_NAME,
    target_name: 'worker-new',
    target_permission: 'read_only',
    target_workspace: 'inherit',
    brief: 'Focus on epoch 2',
    workspace_state: makeWorkspaceState(),
    board_messages: messages,
    spawn_board_seq: 6,
    degrade_reason: 'cross_vendor',
    max_chars: 2300,
    recent_posts_count: 6,
  });
  assert.ok(withoutEpoch.included_seqs.includes(3), 'Without current_epoch, epoch-1 handoff outranks epoch-2 question');
  assert.ok(!withoutEpoch.included_seqs.includes(4));

  const withEpochStructured = buildStructuredHandoffPack({
    swarm_id: 'swarm_ep_1',
    overview: { goal: 'Epoch focus', workstreams: [], decisions: [] },
    caller_name: SWARM_COORDINATOR_NAME,
    target_name: 'worker-new',
    target_permission: 'read_only',
    target_workspace: 'inherit',
    brief: 'Focus on epoch 2',
    workspace_state: makeWorkspaceState(),
    board_messages: messages,
    spawn_board_seq: 6,
    degrade_reason: 'cross_vendor',
    max_chars: 2300,
    recent_posts_count: 6,
    current_epoch: 2,
    memory_index: '# Memory Index\n- Auth uses <JWT> & refresh tokens',
  });
  assert.deepEqual(
    withEpochStructured.included_seqs,
    [4, 5, 6],
    'With current_epoch=2, current-epoch posts must be selected ahead of prior-epoch high-signal posts',
  );
  assert.ok(
    withEpochStructured.text.includes(
      '  <persistent_memory_index>\n# Memory Index\n- Auth uses &lt;JWT&gt; &amp; refresh tokens\n  </persistent_memory_index>',
    ),
  );

  // Verify buildSelfHandoffPack supports both current_epoch and memory_index, and omits empty memory_index
  const withEpochSelf = buildSelfHandoffPack({
    swarm_id: 'swarm_ep_1',
    overview: { goal: 'Epoch focus', workstreams: [], decisions: [] },
    member_name: 'worker-b',
    old_model: 'model-a',
    new_model: 'model-b',
    member_epoch: 2,
    reason: 'model switch',
    original_brief: 'Focus on epoch 2',
    workspace_state: makeWorkspaceState(),
    board_messages: messages,
    delivered_seq: 6,
    max_chars: 2300,
    recent_posts_count: 6,
    current_epoch: 2,
    memory_index: '- Key decision: keep A < B',
  });
  assert.deepEqual(withEpochSelf.included_seqs, [4, 5, 6]);
  assert.ok(
    withEpochSelf.text.includes(
      '  <persistent_memory_index>\n- Key decision: keep A &lt; B\n  </persistent_memory_index>',
    ),
  );

  const blankMemorySelf = buildSelfHandoffPack({
    swarm_id: 'swarm_ep_1',
    overview: { goal: 'Epoch focus', workstreams: [], decisions: [] },
    member_name: 'worker-b',
    old_model: 'model-a',
    new_model: 'model-b',
    member_epoch: 2,
    reason: 'model switch',
    original_brief: 'Focus on epoch 2',
    workspace_state: makeWorkspaceState(),
    board_messages: [],
    delivered_seq: 0,
    memory_index: '   \n  ',
  });
  assert.ok(!blankMemorySelf.text.includes('<persistent_memory_index>'));
});
