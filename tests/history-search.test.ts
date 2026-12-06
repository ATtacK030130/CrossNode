import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { openSqliteDatabase } from '../packages/platform/src/sqlite.ts';
import {
  HistorySearch,
  historyOwnerProcedures,
  sanitizeHistoryBody,
} from '../packages/coordinator/src/history-search.ts';

function createMainSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      agent_profile_id TEXT NOT NULL DEFAULT 'profile_1',
      expected_profile_revision INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL,
      title_source TEXT NOT NULL DEFAULT 'manual',
      revision INTEGER NOT NULL DEFAULT 1,
      runtime_options_json TEXT NOT NULL DEFAULT '{}',
      settings_json TEXT NOT NULL DEFAULT '{}',
      create_hash TEXT NOT NULL DEFAULT 'h',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      archived_at TEXT,
      sidecar_of TEXT
    );

    CREATE TABLE conversation_turns (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      conversation_id TEXT NOT NULL,
      key TEXT NOT NULL,
      request_hash TEXT NOT NULL DEFAULT 'rh',
      text TEXT NOT NULL,
      assistant_text TEXT NOT NULL DEFAULT '',
      projection_json TEXT,
      status TEXT NOT NULL DEFAULT 'succeeded',
      error_json TEXT,
      grant_id TEXT,
      parent_session_id TEXT,
      context_reset INTEGER NOT NULL DEFAULT 0,
      output_truncated INTEGER NOT NULL DEFAULT 0,
      native_title TEXT,
      native_title_session_id TEXT,
      native_title_source TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(conversation_id, key)
    );

    CREATE TABLE swarms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      host_conversation_id TEXT NOT NULL,
      title TEXT,
      goal TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      attention_reason TEXT,
      permission_ceiling TEXT NOT NULL DEFAULT 'auto',
      write_ceiling_confirmed INTEGER NOT NULL DEFAULT 0,
      base_oid TEXT,
      base_mode TEXT NOT NULL DEFAULT 'head',
      epoch INTEGER NOT NULL DEFAULT 1,
      epoch_wake_count INTEGER NOT NULL DEFAULT 0,
      epoch_wake_limit INTEGER NOT NULL DEFAULT 20,
      max_active_workers INTEGER NOT NULL DEFAULT 6,
      overview_json TEXT NOT NULL,
      board_head_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE swarm_board_messages (
      swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      id TEXT NOT NULL UNIQUE,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT NOT NULL DEFAULT 'rh',
      epoch INTEGER NOT NULL DEFAULT 1,
      sender_name TEXT,
      sender_provider TEXT,
      sender_depth INTEGER,
      kind TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'normal',
      mentions_json TEXT NOT NULL DEFAULT '[]',
      reply_to_seq INTEGER,
      body TEXT NOT NULL,
      artifact_ids_json TEXT NOT NULL DEFAULT '[]',
      attested_evidence_json TEXT,
      delivery_receipts_json TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, seq)
    );
  `);
}

function insertConversation(
  db: DatabaseSync,
  input: {
    id: string;
    project_id: string;
    title: string;
    created_at?: string;
    updated_at?: string;
    archived_at?: string | null;
    deleted_at?: string | null;
    sidecar_of?: string | null;
  },
): void {
  const created = input.created_at ?? '2026-06-01T10:00:00.000Z';
  const updated = input.updated_at ?? created;
  db.prepare(
    `INSERT INTO conversations (id, project_id, title, created_at, updated_at, archived_at, deleted_at, sidecar_of)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.project_id,
    input.title,
    created,
    updated,
    input.archived_at ?? null,
    input.deleted_at ?? null,
    input.sidecar_of ?? null,
  );
}

function insertTurn(
  db: DatabaseSync,
  input: {
    id: string;
    conversation_id: string;
    key?: string;
    text: string;
    assistant_text?: string;
    created_at?: string;
    updated_at?: string;
  },
): void {
  const created = input.created_at ?? '2026-06-01T10:01:00.000Z';
  const updated = input.updated_at ?? created;
  db.prepare(
    `INSERT INTO conversation_turns (id, conversation_id, key, text, assistant_text, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.conversation_id,
    input.key ?? `key_${input.id}`,
    input.text,
    input.assistant_text ?? '',
    created,
    updated,
  );
}

function insertSwarm(
  db: DatabaseSync,
  input: {
    id: string;
    project_id: string;
    host_conversation_id: string;
    title?: string | null;
    goal?: string | null;
    decisions?: string[];
    created_at?: string;
    updated_at?: string;
  },
): void {
  const created = input.created_at ?? '2026-06-01T11:00:00.000Z';
  const updated = input.updated_at ?? created;
  const overviewJson = JSON.stringify({
    goal: input.goal ?? '',
    workstreams: [],
    decisions: input.decisions ?? [],
  });
  db.prepare(
    `INSERT INTO swarms (id, project_id, host_conversation_id, title, goal, overview_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.project_id,
    input.host_conversation_id,
    input.title ?? null,
    input.goal ?? null,
    overviewJson,
    created,
    updated,
  );
}

function insertSwarmPost(
  db: DatabaseSync,
  input: {
    swarm_id: string;
    seq: number;
    id?: string;
    sender_name?: string | null;
    kind: string;
    body: string;
    created_at?: string;
  },
): void {
  const created = input.created_at ?? '2026-06-01T11:05:00.000Z';
  db.prepare(
    `INSERT INTO swarm_board_messages (swarm_id, seq, id, idempotency_key, sender_name, kind, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.swarm_id,
    input.seq,
    input.id ?? `msg_${input.swarm_id}_${input.seq}`,
    `idem_${input.swarm_id}_${input.seq}`,
    input.sender_name === undefined ? 'worker_1' : input.sender_name,
    input.kind,
    input.body,
    created,
  );
}

test('historyOwnerProcedures validates history.search and history.get strictly with defaults', () => {
  const parsedSearch = historyOwnerProcedures['history.search'].parse({
    project_id: 'proj_1',
    query: '  支付状态机  ',
  });
  assert.deepEqual(parsedSearch, {
    project_id: 'proj_1',
    query: '支付状态机',
    include_archived: true,
    limit: 20,
    offset: 0,
  });

  const parsedGet = historyOwnerProcedures['history.get'].parse({
    project_id: 'proj_1',
    doc_id: 'turn:turn_1',
  });
  assert.deepEqual(parsedGet, {
    project_id: 'proj_1',
    doc_id: 'turn:turn_1',
    offset: 0,
    limit: 8192,
  });

  assert.throws(() =>
    historyOwnerProcedures['history.search'].parse({
      project_id: 'proj_1',
      query: '   ',
    }),
  );
  assert.throws(() =>
    historyOwnerProcedures['history.search'].parse({
      project_id: 'proj_1',
      query: 'valid',
      extra_field: true,
    }),
  );
  assert.throws(() =>
    historyOwnerProcedures['history.search'].parse({
      project_id: 'proj_1',
      query: 'valid',
      limit: 51,
    }),
  );
  assert.throws(() =>
    historyOwnerProcedures['history.get'].parse({
      project_id: 'proj_1',
      doc_id: 'turn:1',
      limit: 40000,
    }),
  );
});

test('sanitizeHistoryBody strips Crossnode context, redacts base64 data URIs, collapses lines, and truncates safely', () => {
  const b64 = 'A'.repeat(120);
  const raw = [
    '排查支付回调超时',
    '',
    '',
    '',
    `截图: data:image/png;base64,${b64} 结束`,
    '',
    '[Crossnode current-turn authorization]',
    '{"permission_mode":"full_access","secret_token":"should_not_index"}',
  ].join('\n');

  const cleaned = sanitizeHistoryBody(raw);
  assert.equal(cleaned, '排查支付回调超时\n\n截图: [embedded-media] 结束');
  assert.equal(cleaned.includes('Crossnode'), false);
  assert.equal(cleaned.includes('should_not_index'), false);

  // Clean truncation must not leave a dangling high surrogate.
  const withEmoji = 'ab🧪cd'; // 'a'(0) 'b'(1) high(2) low(3) 'c'(4) 'd'(5)
  assert.equal(sanitizeHistoryBody(withEmoji, 3), 'ab');
  assert.equal(sanitizeHistoryBody(withEmoji, 4), 'ab🧪');
});

test('Chinese 3+ char trigram search, 1-2 char LIKE fallback, and English code identifiers work accurately', () => {
  const mainDb = openSqliteDatabase(':memory:', { profile: 'catalogue' });
  createMainSchema(mainDb);

  insertConversation(mainDb, {
    id: 'conv_zh',
    project_id: 'proj_a',
    title: '支付模块重构',
    created_at: '2026-06-01T10:00:00.000Z',
  });
  insertTurn(mainDb, {
    id: 'turn_zh_1',
    conversation_id: 'conv_zh',
    text: '我们需要重新设计支付状态机，避免重复扣款。\n\n[Crossnode current-turn authorization]\n{"hidden":"secret_should_not_match"}',
    assistant_text: '建议引入幂等键与分布式锁，在支付状态机迁移前校验订单版本。',
    created_at: '2026-06-01T10:01:00.000Z',
  });

  insertConversation(mainDb, {
    id: 'conv_code',
    project_id: 'proj_a',
    title: 'Swarm landing verification',
    created_at: '2026-06-01T10:02:00.000Z',
  });
  insertTurn(mainDb, {
    id: 'turn_code_1',
    conversation_id: 'conv_code',
    text: 'Why did verify_tree_oid return SCOPE_DENIED on branch landing?',
    assistant_text: 'Because verify_tree_oid requires matching checkout scope; otherwise it fails with SCOPE_DENIED (10% edge case on a_b).',
    created_at: '2026-06-01T10:03:00.000Z',
  });

  const search = new HistorySearch(mainDb, { indexPath: ':memory:' });
  try {
    const counts = search.backfillSync();
    assert.deepEqual(counts, { turns: 2, swarm_posts: 0, swarm_decisions: 0 });

    // 1) Chinese 3+ char trigram FTS5 search
    const zhLong = search.search({ project_id: 'proj_a', query: '支付状态机' });
    assert.equal(zhLong.total_returned, 1);
    assert.equal(zhLong.next_offset, null);
    assert.equal(zhLong.hits[0]?.doc_id, 'turn:turn_zh_1');
    assert.equal(zhLong.hits[0]?.source_kind, 'conversation_turn');
    assert.equal(zhLong.hits[0]?.turn_id, 'turn_zh_1');
    assert.equal(zhLong.hits[0]?.conversation_id, 'conv_zh');
    assert.match(zhLong.hits[0]?.snippet ?? '', /\[\[.*支付.*\]\]/u);

    // Ensure stripped Crossnode injected context is NOT indexed
    const leaked = search.search({ project_id: 'proj_a', query: 'secret_should_not_match' });
    assert.equal(leaked.total_returned, 0);

    // 2) Chinese 2-char short query fallback (`支付`)
    const zhTwo = search.search({ project_id: 'proj_a', query: '支付' });
    assert.equal(zhTwo.total_returned, 1);
    assert.equal(zhTwo.hits[0]?.doc_id, 'turn:turn_zh_1');
    assert.ok(zhTwo.hits[0]?.snippet.includes('[[支付]]'));

    // 3) Chinese 1-char short query fallback (`锁`)
    const zhOne = search.search({ project_id: 'proj_a', query: '锁' });
    assert.equal(zhOne.total_returned, 1);
    assert.equal(zhOne.hits[0]?.doc_id, 'turn:turn_zh_1');
    assert.ok(zhOne.hits[0]?.snippet.includes('[[锁]]'));

    // 4) Mixed short + long multi-term query falls back to LIKE for all terms
    const zhMixed = search.search({ project_id: 'proj_a', query: '支付 锁' });
    assert.equal(zhMixed.total_returned, 1);
    assert.ok(zhMixed.hits[0]?.snippet.includes('[[支付]]'));

    // 5) English code identifiers (`verify_tree_oid`, `SCOPE_DENIED`)
    const idHit = search.search({ project_id: 'proj_a', query: 'verify_tree_oid' });
    assert.equal(idHit.total_returned, 1);
    assert.equal(idHit.hits[0]?.doc_id, 'turn:turn_code_1');
    assert.ok(idHit.hits[0]?.snippet.includes('verify_tree_oid'));

    const errHit = search.search({ project_id: 'proj_a', query: 'SCOPE_DENIED' });
    assert.equal(errHit.total_returned, 1);
    assert.equal(errHit.hits[0]?.doc_id, 'turn:turn_code_1');

    // Case-insensitive match
    const lowerHit = search.search({ project_id: 'proj_a', query: 'scope_denied' });
    assert.equal(lowerHit.total_returned, 1);
    assert.equal(lowerHit.hits[0]?.doc_id, 'turn:turn_code_1');

    // 6) LIKE wildcard characters (`%` and `_`) are escaped literally in short queries
    const pctHit = search.search({ project_id: 'proj_a', query: '%' });
    assert.equal(pctHit.total_returned, 1);
    assert.equal(pctHit.hits[0]?.doc_id, 'turn:turn_code_1');

    const underscoreNonMatch = search.search({ project_id: 'proj_a', query: 'aXb' });
    assert.equal(underscoreNonMatch.total_returned, 0);
    const underscoreShortNonMatch = search.search({ project_id: 'proj_a', query: 'z_' });
    assert.equal(underscoreShortNonMatch.total_returned, 0);
  } finally {
    search.close();
    mainDb.close();
  }
});

test('strict project isolation blocks cross-project search hits and throws NOT_FOUND on readDocument', () => {
  const mainDb = openSqliteDatabase(':memory:', { profile: 'catalogue' });
  createMainSchema(mainDb);

  insertConversation(mainDb, { id: 'conv_a', project_id: 'proj_a', title: 'Alpha secret' });
  insertTurn(mainDb, {
    id: 'turn_a',
    conversation_id: 'conv_a',
    text: '讨论支付状态机与全局锁策略 in project A',
    assistant_text: 'Alpha answer for verify_tree_oid',
  });

  insertConversation(mainDb, { id: 'conv_b', project_id: 'proj_b', title: 'Beta secret' });
  insertTurn(mainDb, {
    id: 'turn_b',
    conversation_id: 'conv_b',
    text: '讨论支付状态机与全局锁策略 in project B',
    assistant_text: 'Beta answer for verify_tree_oid',
  });

  const search = new HistorySearch(mainDb, { indexPath: ':memory:' });
  try {
    search.backfillSync();

    // FTS5 trigram path isolation
    const ftsA = search.search({ project_id: 'proj_a', query: '支付状态机' });
    assert.deepEqual(
      ftsA.hits.map((h) => h.doc_id),
      ['turn:turn_a'],
    );
    const ftsB = search.search({ project_id: 'proj_b', query: 'verify_tree_oid' });
    assert.deepEqual(
      ftsB.hits.map((h) => h.doc_id),
      ['turn:turn_b'],
    );

    // Short LIKE fallback path isolation
    const likeA = search.search({ project_id: 'proj_a', query: '锁' });
    assert.deepEqual(
      likeA.hits.map((h) => h.doc_id),
      ['turn:turn_a'],
    );

    // readDocument succeeds within own project
    const ownDoc = search.readDocument({ project_id: 'proj_a', doc_id: 'turn:turn_a' });
    assert.equal(ownDoc.project_id, 'proj_a');

    // readDocument across projects throws NOT_FOUND when project_id is explicitly specified
    assert.throws(
      () => search.readDocument({ project_id: 'proj_a', doc_id: 'turn:turn_b' }),
      (error: unknown) => error instanceof CrossnodeError && error.code === 'NOT_FOUND',
    );
    assert.throws(
      () => search.readDocument({ project_id: 'proj_b', doc_id: 'turn:turn_a' }),
      (error: unknown) => error instanceof CrossnodeError && error.code === 'NOT_FOUND',
    );

    // Omitting project_id enables cross-project search and readDocument
    const ftsAll = search.search({ query: '支付状态机' });
    assert.equal(ftsAll.project_id, null);
    assert.deepEqual(
      ftsAll.hits.map((h) => h.doc_id).sort(),
      ['turn:turn_a', 'turn:turn_b'],
    );
    const likeAll = search.search({ query: '锁' });
    assert.deepEqual(
      likeAll.hits.map((h) => h.doc_id).sort(),
      ['turn:turn_a', 'turn:turn_b'],
    );
    const listAll = search.search({});
    assert.deepEqual(
      listAll.hits.map((h) => h.conversation_id).sort(),
      ['conv_a', 'conv_b'],
    );
    const crossTurn = search.readDocument({ doc_id: 'turn:turn_b' });
    assert.equal(crossTurn.project_id, 'proj_b');
    const crossConv = search.readDocument({ conversation_id: 'conv_b' });
    assert.equal(crossConv.project_id, 'proj_b');
    assert.match(crossConv.text, /in project B/);
  } finally {
    search.close();
    mainDb.close();
  }
});

test('conversations archive/delete/purge/rename lifecycle sync and sidecar exclusion', () => {
  const mainDb = openSqliteDatabase(':memory:', { profile: 'catalogue' });
  createMainSchema(mainDb);

  insertConversation(mainDb, {
    id: 'conv_main',
    project_id: 'proj_1',
    title: 'InitialTitleAlpha',
    created_at: '2026-06-01T10:00:00.000Z',
  });
  insertTurn(mainDb, {
    id: 'turn_main_1',
    conversation_id: 'conv_main',
    text: 'Check lifecycleTokenOne in conversation turn',
    assistant_text: 'Lifecycle acknowledged',
    created_at: '2026-06-01T10:01:00.000Z',
  });

  // Sidecar conversation must never be indexed
  insertConversation(mainDb, {
    id: 'conv_sidecar',
    project_id: 'proj_1',
    title: 'Sidecar Call',
    sidecar_of: 'conv_main',
    created_at: '2026-06-01T10:02:00.000Z',
  });
  insertTurn(mainDb, {
    id: 'turn_sidecar_1',
    conversation_id: 'conv_sidecar',
    text: 'sidecarPrivateToken should never appear in history search',
    assistant_text: 'Sidecar reply',
    created_at: '2026-06-01T10:03:00.000Z',
  });

  const search = new HistorySearch(mainDb, { indexPath: ':memory:' });
  try {
    const counts = search.backfillSync();
    assert.equal(counts.turns, 1);

    // Sidecar is excluded both by backfill and direct indexConversationTurn
    search.indexConversationTurn('turn_sidecar_1');
    assert.equal(search.search({ project_id: 'proj_1', query: 'sidecarPrivateToken' }).total_returned, 0);

    // 1) Rename updates title and FTS5 index (old title gone, new title found)
    mainDb
      .prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?')
      .run('RenamedTitleOmega', '2026-06-01T10:10:00.000Z', 'conv_main');
    search.syncConversationMetadata('conv_main');

    assert.equal(search.search({ project_id: 'proj_1', query: 'InitialTitleAlpha' }).total_returned, 0);
    const renamedHits = search.search({ project_id: 'proj_1', query: 'RenamedTitleOmega' });
    assert.equal(renamedHits.total_returned, 1);
    assert.equal(renamedHits.hits[0]?.title, 'RenamedTitleOmega');
    assert.ok(renamedHits.hits[0]?.snippet.includes('[[RenamedTitleOmega]]'));

    // 2) Archive toggles archived flag and obeys include_archived
    mainDb
      .prepare('UPDATE conversations SET archived_at = ?, updated_at = ? WHERE id = ?')
      .run('2026-06-01T10:20:00.000Z', '2026-06-01T10:20:00.000Z', 'conv_main');
    search.syncConversationMetadata('conv_main');

    const withArchived = search.search({
      project_id: 'proj_1',
      query: 'lifecycleTokenOne',
      include_archived: true,
    });
    assert.equal(withArchived.total_returned, 1);
    assert.equal(withArchived.hits[0]?.archived, true);

    const withoutArchived = search.search({
      project_id: 'proj_1',
      query: 'lifecycleTokenOne',
      include_archived: false,
    });
    assert.equal(withoutArchived.total_returned, 0);

    // 3) Soft-delete hides from search and blocks readDocument with NOT_FOUND
    mainDb
      .prepare('UPDATE conversations SET deleted_at = ?, updated_at = ? WHERE id = ?')
      .run('2026-06-01T10:30:00.000Z', '2026-06-01T10:30:00.000Z', 'conv_main');
    search.syncConversationMetadata('conv_main');

    assert.equal(search.search({ project_id: 'proj_1', query: 'lifecycleTokenOne' }).total_returned, 0);
    assert.throws(
      () => search.readDocument({ project_id: 'proj_1', doc_id: 'turn:turn_main_1' }),
      (error: unknown) => error instanceof CrossnodeError && error.code === 'NOT_FOUND',
    );

    // Restore from trash brings it back
    mainDb
      .prepare('UPDATE conversations SET deleted_at = NULL, updated_at = ? WHERE id = ?')
      .run('2026-06-01T10:35:00.000Z', 'conv_main');
    search.syncConversationMetadata('conv_main');
    assert.equal(search.search({ project_id: 'proj_1', query: 'lifecycleTokenOne' }).total_returned, 1);

    // 4) Purge permanently removes docs and FTS entries
    search.purgeConversation('conv_main');
    assert.equal(search.search({ project_id: 'proj_1', query: 'lifecycleTokenOne' }).total_returned, 0);
    assert.throws(
      () => search.readDocument({ project_id: 'proj_1', doc_id: 'turn:turn_main_1' }),
      (error: unknown) => error instanceof CrossnodeError && error.code === 'NOT_FOUND',
    );
  } finally {
    search.close();
    mainDb.close();
  }
});

test('swarm board posts (skipping ack/status_update), swarm overview decisions, and shrinking updates', () => {
  const mainDb = openSqliteDatabase(':memory:', { profile: 'catalogue' });
  createMainSchema(mainDb);

  insertConversation(mainDb, {
    id: 'conv_host',
    project_id: 'proj_sw',
    title: 'Host Conversation',
  });
  insertSwarm(mainDb, {
    id: 'swarm_1',
    project_id: 'proj_sw',
    host_conversation_id: 'conv_host',
    title: 'Checkout Cache Redesign',
    decisions: [
      'DecisionZero: use separate cache.sqlite index',
      'DecisionOne: enforce project_id isolation on every query',
      'DecisionTwo: legacy temporary fallback rule',
    ],
    created_at: '2026-06-01T11:00:00.000Z',
    updated_at: '2026-06-01T11:00:00.000Z',
  });
  insertSwarmPost(mainDb, {
    swarm_id: 'swarm_1',
    seq: 1,
    sender_name: 'coordinator',
    kind: 'brief',
    body: 'Implement trigram FTS5 index with verify_tree_oid support',
    created_at: '2026-06-01T11:01:00.000Z',
  });
  insertSwarmPost(mainDb, {
    swarm_id: 'swarm_1',
    seq: 2,
    sender_name: 'worker_1',
    kind: 'ack',
    body: 'ackNoiseToken acknowledged',
    created_at: '2026-06-01T11:02:00.000Z',
  });
  insertSwarmPost(mainDb, {
    swarm_id: 'swarm_1',
    seq: 3,
    sender_name: 'worker_1',
    kind: 'status_update',
    body: 'statusNoiseToken still compiling',
    created_at: '2026-06-01T11:03:00.000Z',
  });
  insertSwarmPost(mainDb, {
    swarm_id: 'swarm_1',
    seq: 4,
    sender_name: null,
    kind: 'system_notice',
    body: 'SystemLandingNotice: branch merged cleanly',
    created_at: '2026-06-01T11:04:00.000Z',
  });

  const search = new HistorySearch(mainDb, { indexPath: ':memory:' });
  try {
    const counts = search.backfillSync();
    assert.deepEqual(counts, { turns: 0, swarm_posts: 2, swarm_decisions: 3 });

    // ack and status_update are NOT indexed
    assert.equal(search.search({ project_id: 'proj_sw', query: 'ackNoiseToken' }).total_returned, 0);
    assert.equal(search.search({ project_id: 'proj_sw', query: 'statusNoiseToken' }).total_returned, 0);

    // Meaningful board posts are indexed with correct metadata & authoritative formatting
    const boardHits = search.search({
      project_id: 'proj_sw',
      query: 'verify_tree_oid',
      kinds: ['swarm_board'],
    });
    assert.equal(boardHits.total_returned, 1);
    assert.equal(boardHits.hits[0]?.doc_id, 'swarm_post:swarm_1:1');
    assert.equal(boardHits.hits[0]?.swarm_id, 'swarm_1');
    assert.equal(boardHits.hits[0]?.conversation_id, 'conv_host');
    assert.equal(boardHits.hits[0]?.board_seq, 1);
    assert.equal(boardHits.hits[0]?.author, 'coordinator');

    const postDoc = search.readDocument({
      project_id: 'proj_sw',
      doc_id: 'swarm_post:swarm_1:1',
    });
    assert.equal(
      postDoc.text,
      '[#1 @coordinator (brief)]\nImplement trigram FTS5 index with verify_tree_oid support',
    );
    assert.equal(postDoc.notice, 'historical_record_verify_against_current_code');

    // System post (null sender_name) formats as @system
    const sysDoc = search.readDocument({
      project_id: 'proj_sw',
      doc_id: 'swarm_post:swarm_1:4',
    });
    assert.equal(sysDoc.author, null);
    assert.equal(sysDoc.text, '[#4 @system (system_notice)]\nSystemLandingNotice: branch merged cleanly');

    // Decisions indexed and filterable by kind
    const decHits = search.search({
      project_id: 'proj_sw',
      query: 'DecisionTwo',
      kinds: ['swarm_decision'],
    });
    assert.equal(decHits.total_returned, 1);
    assert.equal(decHits.hits[0]?.doc_id, 'swarm_decision:swarm_1:2');

    const decDoc = search.readDocument({
      project_id: 'proj_sw',
      doc_id: 'swarm_decision:swarm_1:1',
    });
    assert.equal(decDoc.text, 'DecisionOne: enforce project_id isolation on every query');

    // Exclude swarm filter works
    assert.equal(
      search.search({
        project_id: 'proj_sw',
        query: 'verify_tree_oid',
        exclude_swarm_id: 'swarm_1',
      }).total_returned,
      0,
    );

    // Shrink decisions from 3 down to 1 -> stale indices 1 and 2 must be removed!
    const shrunkOverview = JSON.stringify({
      goal: 'Checkout Cache Redesign',
      workstreams: [],
      decisions: ['DecisionZeroUpdated: single consolidated architecture decision'],
    });
    mainDb
      .prepare('UPDATE swarms SET overview_json = ?, updated_at = ? WHERE id = ?')
      .run(shrunkOverview, '2026-06-01T12:00:00.000Z', 'swarm_1');
    search.indexSwarmOverview('swarm_1');

    assert.equal(search.search({ project_id: 'proj_sw', query: 'DecisionOne' }).total_returned, 0);
    assert.equal(search.search({ project_id: 'proj_sw', query: 'DecisionTwo' }).total_returned, 0);
    assert.throws(
      () => search.readDocument({ project_id: 'proj_sw', doc_id: 'swarm_decision:swarm_1:2' }),
      (error: unknown) => error instanceof CrossnodeError && error.code === 'NOT_FOUND',
    );
    const updatedDec = search.search({
      project_id: 'proj_sw',
      query: 'DecisionZeroUpdated',
    });
    assert.equal(updatedDec.total_returned, 1);
    assert.equal(updatedDec.hits[0]?.doc_id, 'swarm_decision:swarm_1:0');
  } finally {
    search.close();
    mainDb.close();
  }
});

test('readDocument authoritative formatting and UTF-16 cursor pagination reconstruct full text cleanly', () => {
  const mainDb = openSqliteDatabase(':memory:', { profile: 'catalogue' });
  createMainSchema(mainDb);

  const userPrompt = '请详细说明分页游标设计🧪\n\n[Crossnode current-turn authorization]\n{"scope":"read"}';
  const longAssistant = Array.from(
    { length: 40 },
    (_, i) => `段落${i}: 支付状态机检查点 checkpoint_${i} 🚀`,
  ).join('\n');

  insertConversation(mainDb, {
    id: 'conv_page',
    project_id: 'proj_page',
    title: 'Pagination Test',
  });
  insertTurn(mainDb, {
    id: 'turn_page_1',
    conversation_id: 'conv_page',
    text: userPrompt,
    assistant_text: longAssistant,
  });

  const search = new HistorySearch(mainDb, { indexPath: ':memory:' });
  try {
    search.indexConversationTurn('turn_page_1');

    const expectedFull = `User:\n请详细说明分页游标设计🧪\n\nAssistant:\n${longAssistant}`;
    let assembled = '';
    let offset = 0;
    let pages = 0;

    while (true) {
      const page = search.readDocument({
        project_id: 'proj_page',
        doc_id: 'turn:turn_page_1',
        offset,
        limit: 120,
      });
      pages += 1;
      assert.equal(page.notice, 'historical_record_verify_against_current_code');
      assert.equal(page.total_chars, expectedFull.length);
      assert.equal(page.offset, offset);
      assembled += page.text;
      if (!page.truncated) {
        assert.equal(page.next_offset, null);
        break;
      }
      assert.equal(page.next_offset, offset + page.text.length);
      offset = page.next_offset;
      assert.ok(pages < 100, 'pagination loop must terminate');
    }

    assert.ok(pages > 3);
    assert.equal(assembled, expectedFull);

    // Offset past end returns empty slice cleanly
    const pastEnd = search.readDocument({
      project_id: 'proj_page',
      doc_id: 'turn:turn_page_1',
      offset: expectedFull.length + 500,
      limit: 100,
    });
    assert.equal(pastEnd.text, '');
    assert.equal(pastEnd.truncated, false);
    assert.equal(pastEnd.next_offset, null);
    assert.equal(pastEnd.offset, expectedFull.length);
  } finally {
    search.close();
    mainDb.close();
  }
});

test('incremental backfill, restart/delete-and-rebuild from main DB, and FTS5 integrity check', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossnode-history-search-'));
  const mainDbPath = path.join(tempDir, 'catalogue.sqlite');
  const indexPath = path.join(tempDir, 'nested', 'history-search.sqlite');

  const mainDb = openSqliteDatabase(mainDbPath, { profile: 'catalogue' });
  createMainSchema(mainDb);

  try {
    insertConversation(mainDb, {
      id: 'conv_1',
      project_id: 'proj_inc',
      title: 'First Thread',
      created_at: '2026-06-01T10:00:00.000Z',
    });
    insertTurn(mainDb, {
      id: 'turn_1',
      conversation_id: 'conv_1',
      text: 'First backfill turn alphaRecord',
      assistant_text: 'Answer 1',
      created_at: '2026-06-01T10:01:00.000Z',
    });
    insertSwarm(mainDb, {
      id: 'swarm_inc',
      project_id: 'proj_inc',
      host_conversation_id: 'conv_1',
      title: 'Swarm Incremental',
      decisions: ['InitialDecisionToken'],
      created_at: '2026-06-01T10:02:00.000Z',
      updated_at: '2026-06-01T10:02:00.000Z',
    });
    insertSwarmPost(mainDb, {
      swarm_id: 'swarm_inc',
      seq: 1,
      kind: 'result',
      body: 'First swarm post betaRecord',
      created_at: '2026-06-01T10:03:00.000Z',
    });

    // Initial backfill populates index on disk (creating nested parent dir)
    const search1 = new HistorySearch(mainDb, { indexPath, batchSize: 1 });
    assert.equal(fs.existsSync(indexPath), true);
    assert.deepEqual(search1.backfillSync(), { turns: 1, swarm_posts: 1, swarm_decisions: 1 });

    // Second backfill with no new rows does zero work
    assert.deepEqual(search1.backfillSync(), { turns: 0, swarm_posts: 0, swarm_decisions: 0 });

    // Add newer rows and run incremental backfill
    insertTurn(mainDb, {
      id: 'turn_2',
      conversation_id: 'conv_1',
      text: 'Second backfill turn gammaRecord',
      assistant_text: 'Answer 2',
      created_at: '2026-06-01T10:05:00.000Z',
    });
    insertSwarmPost(mainDb, {
      swarm_id: 'swarm_inc',
      seq: 2,
      kind: 'handoff',
      body: 'Second swarm post deltaRecord',
      created_at: '2026-06-01T10:06:00.000Z',
    });
    mainDb
      .prepare('UPDATE swarms SET overview_json = ?, updated_at = ? WHERE id = ?')
      .run(
        JSON.stringify({
          goal: '',
          workstreams: [],
          decisions: ['InitialDecisionToken', 'SecondDecisionToken'],
        }),
        '2026-06-01T10:07:00.000Z',
        'swarm_inc',
      );

    assert.deepEqual(search1.backfillSync(), { turns: 1, swarm_posts: 1, swarm_decisions: 2 });
    assert.equal(search1.search({ project_id: 'proj_inc', query: 'gammaRecord' }).total_returned, 1);
    assert.equal(search1.search({ project_id: 'proj_inc', query: 'deltaRecord' }).total_returned, 1);
    assert.equal(
      search1.search({ project_id: 'proj_inc', query: 'SecondDecisionToken' }).total_returned,
      1,
    );
    search1.close();

    // Restart with existing index file: persists data and does not re-backfill old rows
    const search2 = new HistorySearch(mainDb, { indexPath });
    assert.deepEqual(search2.backfillSync(), { turns: 0, swarm_posts: 0, swarm_decisions: 0 });
    assert.equal(search2.search({ project_id: 'proj_inc', query: 'alphaRecord' }).total_returned, 1);
    assert.equal(search2.search({ project_id: 'proj_inc', query: 'gammaRecord' }).total_returned, 1);
    search2.close();

    // Verify SQLite FTS5 internal integrity check passes on persisted index
    const rawIndexDb = openSqliteDatabase(indexPath, { profile: 'cache' });
    rawIndexDb.exec("INSERT INTO history_docs_fts(history_docs_fts) VALUES('integrity-check');");
    rawIndexDb.close();

    // Delete index DB (and WAL/SHM sidecars) and rebuild completely from mainDb
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${indexPath}${suffix}`, { force: true });
    }
    assert.equal(fs.existsSync(indexPath), false);

    const search3 = new HistorySearch(mainDb, { indexPath, batchSize: 2 });
    assert.deepEqual(search3.backfillSync(), { turns: 2, swarm_posts: 2, swarm_decisions: 2 });
    assert.equal(search3.search({ project_id: 'proj_inc', query: 'alphaRecord' }).total_returned, 1);
    assert.equal(search3.search({ project_id: 'proj_inc', query: 'betaRecord' }).total_returned, 1);
    assert.equal(search3.search({ project_id: 'proj_inc', query: 'gammaRecord' }).total_returned, 1);
    assert.equal(search3.search({ project_id: 'proj_inc', query: 'deltaRecord' }).total_returned, 1);
    assert.equal(
      search3.search({ project_id: 'proj_inc', query: 'SecondDecisionToken' }).total_returned,
      1,
    );
    search3.close();
  } finally {
    mainDb.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('debounced async queue, background chunked backfill, search pagination, and minimal DB tolerance', async () => {
  // 1) Minimal mainDb with ONLY conversations + conversation_turns (no swarms tables)
  const minimalDb = openSqliteDatabase(':memory:', { profile: 'catalogue' });
  minimalDb.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE conversation_turns (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      conversation_id TEXT NOT NULL,
      text TEXT NOT NULL,
      assistant_text TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  minimalDb
    .prepare('INSERT INTO conversations(id, project_id, title, created_at, updated_at) VALUES(?,?,?,?,?)')
    .run('c_min', 'proj_min', 'Minimal Thread', '2026-06-01T09:00:00.000Z', '2026-06-01T09:00:00.000Z');
  for (let i = 1; i <= 5; i += 1) {
    minimalDb
      .prepare(
        'INSERT INTO conversation_turns(id, conversation_id, text, assistant_text, created_at, updated_at) VALUES(?,?,?,?,?,?)',
      )
      .run(
        `t_min_${i}`,
        'c_min',
        `SharedKeywordSearch item ${i}`,
        `Reply ${i}`,
        `2026-06-01T09:0${i}:00.000Z`,
        `2026-06-01T09:0${i}:00.000Z`,
      );
  }

  const search = new HistorySearch(minimalDb, {
    indexPath: ':memory:',
    debounceMs: 15,
    batchSize: 2,
  });

  try {
    // Background chunked backfill runs across multiple 2-row ticks without error despite missing swarms table
    search.startBackgroundBackfill();
    await new Promise((resolve) => setTimeout(resolve, 120));

    // Pagination over 5 hits with limit=2
    const page1 = search.search({ project_id: 'proj_min', query: 'SharedKeywordSearch', limit: 2, offset: 0 });
    assert.equal(page1.total_returned, 2);
    assert.equal(page1.next_offset, 2);

    const page2 = search.search({ project_id: 'proj_min', query: 'SharedKeywordSearch', limit: 2, offset: 2 });
    assert.equal(page2.total_returned, 2);
    assert.equal(page2.next_offset, 4);

    const page3 = search.search({ project_id: 'proj_min', query: 'SharedKeywordSearch', limit: 2, offset: 4 });
    assert.equal(page3.total_returned, 1);
    assert.equal(page3.next_offset, null);

    // exclude_conversation_id filter
    const excluded = search.search({
      project_id: 'proj_min',
      query: 'SharedKeywordSearch',
      exclude_conversation_id: 'c_min',
    });
    assert.equal(excluded.total_returned, 0);

    // Debounced enqueue + automatic timer flush
    minimalDb
      .prepare(
        'INSERT INTO conversation_turns(id, conversation_id, text, assistant_text, created_at, updated_at) VALUES(?,?,?,?,?,?)',
      )
      .run(
        't_min_6',
        'c_min',
        'DebouncedAutoFlushToken arrives asynchronously',
        'Async reply',
        '2026-06-01T09:06:00.000Z',
        '2026-06-01T09:06:00.000Z',
      );
    search.enqueueTurn('t_min_6');
    assert.equal(search.search({ project_id: 'proj_min', query: 'DebouncedAutoFlushToken' }).total_returned, 0);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(search.search({ project_id: 'proj_min', query: 'DebouncedAutoFlushToken' }).total_returned, 1);

    // Enqueue purge + synchronous flush()
    search.enqueuePurgeConversation('c_min');
    search.flush();
    assert.equal(search.search({ project_id: 'proj_min', query: 'SharedKeywordSearch' }).total_returned, 0);
  } finally {
    search.close();
    minimalDb.close();
  }
});
