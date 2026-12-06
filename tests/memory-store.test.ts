import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import {
  MEMORY_MAX_ACTIVE_PER_SCOPE,
  MEMORY_MAX_INDEX_CHARS,
  MEMORY_PROMPT_MARKER,
  MEMORY_PROMPT_MAX_CHARS,
  MemoryStore,
  memoryOwnerProcedures,
} from '../packages/coordinator/src/memory-store.ts';
import type { MemoryEntryRecord } from '../packages/coordinator/src/memory-store.ts';

function setupStore(
  t: TestContext,
  options: { withStateDir?: boolean; onChange?: (entry: MemoryEntryRecord) => void } = {},
) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());

  let stateDir: string | null = null;
  if (options.withStateDir) {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossnode-memory-store-'));
    t.after(() => fs.rmSync(stateDir!, { recursive: true, force: true }));
  }

  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 1, 10, 0, ++tick)).toISOString();
  const store = new MemoryStore(db, { stateDir, onChange: options.onChange, now });
  return { db, stateDir, store };
}

function assertCrossnodeError(fn: () => unknown, expectedCode: string): CrossnodeError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof CrossnodeError, `Expected CrossnodeError(${expectedCode}), got ${String(caught)}`);
  assert.equal(caught.code, expectedCode);
  return caught;
}

test('creates and updates project, profile, and global memory scopes with disk mirrors', (t) => {
  const changes: MemoryEntryRecord[] = [];
  const { stateDir, store } = setupStore(t, {
    withStateDir: true,
    onChange: (entry) => changes.push(entry),
  });

  const projCreated = store.upsert(
    {
      scope_kind: 'project',
      scope_id: 'proj_alpha',
      slug: 'architecture',
      title: 'Core Architecture',
      summary: 'Coordinator uses SQLite with savepoints and MCP bridges.',
      content: '## Overview\n\nAll durable state lives in `catalogue.sqlite`.',
      tags: ['architecture', 'sqlite', 'architecture'],
      source_kind: 'agent_auto',
      source_conversation_id: 'conv_1',
    },
    { actor: 'agent:codex', source_session_id: 'sess_1', reason: 'Captured system layout.' },
  );

  assert.equal(projCreated.created, true);
  assert.equal(projCreated.replayed, false);
  assert.match(projCreated.entry.id, /^mem_[a-f0-9]{16}$/);
  assert.equal(projCreated.entry.current_rev, 1);
  assert.equal(projCreated.entry.status, 'active');
  assert.equal(projCreated.entry.source_kind, 'agent_auto');
  assert.equal(projCreated.entry.source_conversation_id, 'conv_1');
  assert.equal(projCreated.entry.source_session_id, 'sess_1');
  assert.equal(projCreated.entry.updated_by, 'agent:codex');
  assert.deepEqual(projCreated.entry.tags, ['architecture', 'sqlite']);

  const profCreated = store.upsert(
    {
      scope_kind: 'profile',
      scope_id: 'prof_reviewer',
      slug: 'review-style',
      title: 'Review Style',
      summary: 'Focus on correctness, race conditions, and concise feedback.',
      content: 'Always verify transaction boundaries and Windows path edge cases.',
      tags: ['review'],
    },
    { actor: 'owner' },
  );
  assert.equal(profCreated.entry.scope_kind, 'profile');
  assert.equal(profCreated.entry.scope_id, 'prof_reviewer');

  // Global scope always normalizes scope_id to 'owner' even if omitted or custom.
  const globalCreated = store.upsert({
    scope_kind: 'global',
    scope_id: 'ignored_value',
    slug: 'git-policy',
    title: 'Git Policy',
    summary: 'Never force-push main; verify locally before push.',
    content: 'Use clean single commits and local ff-only merges into main.',
    tags: ['git'],
  });
  assert.equal(globalCreated.entry.scope_kind, 'global');
  assert.equal(globalCreated.entry.scope_id, 'owner');

  // Update existing project entry bumps current_rev to 2.
  const projUpdated = store.upsert(
    {
      scope_kind: 'project',
      scope_id: 'proj_alpha',
      slug: 'architecture',
      title: 'Core Architecture v2',
      summary: 'Coordinator uses SQLite savepoints plus Markdown mirrors.',
      content: '## Overview\n\nDurable SQLite + atomic Markdown mirrors on disk.',
      tags: ['architecture', 'memory'],
    },
    { actor: 'owner', reason: 'Documented memory mirror.' },
  );
  assert.equal(projUpdated.created, false);
  assert.equal(projUpdated.entry.id, projCreated.entry.id);
  assert.equal(projUpdated.entry.current_rev, 2);
  assert.equal(changes.length, 4);

  // Verify disk mirrors for all three scopes.
  const projDir = path.join(stateDir!, 'memory', 'projects', 'proj_alpha');
  const profDir = path.join(stateDir!, 'memory', 'profiles', 'prof_reviewer');
  const globalDir = path.join(stateDir!, 'memory', 'global', 'owner');

  const projIndex = fs.readFileSync(path.join(projDir, 'MEMORY.md'), 'utf8');
  assert.match(
    projIndex,
    /- \[architecture\] \*\*Core Architecture v2\*\*: Coordinator uses SQLite savepoints plus Markdown mirrors\./,
  );
  const projTopic = fs.readFileSync(path.join(projDir, 'topics', 'architecture.md'), 'utf8');
  assert.match(projTopic, /current_rev: 2/);
  assert.match(projTopic, /status: active/);
  assert.match(projTopic, /Durable SQLite \+ atomic Markdown mirrors on disk\./);

  const profIndex = fs.readFileSync(path.join(profDir, 'MEMORY.md'), 'utf8');
  assert.match(profIndex, /- \[review-style\] \*\*Review Style\*\*:/);
  assert.ok(fs.existsSync(path.join(profDir, 'topics', 'review-style.md')));

  const globalIndex = fs.readFileSync(path.join(globalDir, 'MEMORY.md'), 'utf8');
  assert.match(globalIndex, /- \[git-policy\] \*\*Git Policy\*\*:/);
  assert.ok(fs.existsSync(path.join(globalDir, 'topics', 'git-policy.md')));

  // Verify list combining project_id + agent_profile_id + global.
  store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_other',
    slug: 'unrelated',
    title: 'Other Project',
    summary: 'Should not appear in proj_alpha context.',
    content: 'Unrelated project note.',
  });

  const combined = store.list({ project_id: 'proj_alpha', agent_profile_id: 'prof_reviewer' });
  assert.deepEqual(
    combined.map((entry) => `${entry.scope_kind}:${entry.scope_id}:${entry.slug}`).sort(),
    [
      'global:owner:git-policy',
      'profile:prof_reviewer:review-style',
      'project:proj_alpha:architecture',
    ],
  );

  // Verify substring query across slug/title/summary/content/tags.
  const queryMatches = store.list({
    project_id: 'proj_alpha',
    agent_profile_id: 'prof_reviewer',
    query: 'ff-only',
  });
  assert.equal(queryMatches.length, 1);
  assert.equal(queryMatches[0]?.slug, 'git-policy');

  // Verify get by id and by (scope_kind, scope_id, slug) including global without scope_id.
  assert.equal(store.get({ id: projCreated.entry.id })?.title, 'Core Architecture v2');
  assert.equal(
    store.get({ scope_kind: 'global', slug: 'git-policy' })?.id,
    globalCreated.entry.id,
  );
  assert.equal(
    store.get({ scope_kind: 'project', scope_id: 'proj_alpha', slug: 'missing' }),
    null,
  );

  // Scope validation and path traversal guard.
  assertCrossnodeError(
    () =>
      store.upsert({
        scope_kind: 'project',
        slug: 'no-id',
        title: 'No ID',
        summary: 'Missing project scope id.',
        content: 'Should fail.',
      }),
    'INVALID_REQUEST',
  );
  assertCrossnodeError(() => store.syncScopeFiles('project', '../escape'), 'INVALID_REQUEST');
  assertCrossnodeError(() => store.syncScopeFiles('profile', 'a/b'), 'INVALID_REQUEST');
  assertCrossnodeError(() => store.syncScopeFiles('project', 'a\\b'), 'INVALID_REQUEST');
});

test('enforces idempotency replay and IDEMPOTENCY_CONFLICT for auto-writes and mutations', (t) => {
  const changes: MemoryEntryRecord[] = [];
  const { store } = setupStore(t, { onChange: (entry) => changes.push(entry) });

  const first = store.upsert(
    {
      scope_kind: 'project',
      scope_id: 'proj_1',
      slug: 'test-plan',
      title: 'Test Plan',
      summary: 'Run node --test locally.',
      content: 'Always run unit tests locally before pushing.',
      source_kind: 'agent_auto',
      idempotency_key: 'idem_upsert_1',
    },
    { caller_key: 'session_A', actor: 'agent:claude' },
  );
  assert.equal(first.created, true);
  assert.equal(first.replayed, false);
  assert.equal(first.entry.current_rev, 1);
  assert.equal(changes.length, 1);

  // Exact replay (even with explicit default tags: []) replays without creating rev 2 or onChange.
  const replay = store.upsert(
    {
      scope_kind: 'project',
      scope_id: 'proj_1',
      slug: 'test-plan',
      title: 'Test Plan',
      summary: 'Run node --test locally.',
      content: 'Always run unit tests locally before pushing.',
      tags: [],
      source_kind: 'agent_auto',
      idempotency_key: 'idem_upsert_1',
    },
    { caller_key: 'session_A', actor: 'agent:claude' },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.created, true);
  assert.equal(replay.entry.id, first.entry.id);
  assert.equal(replay.entry.current_rev, 1);
  assert.equal(changes.length, 1);
  assert.equal(store.revisions(first.entry.id).length, 1);

  // Same key + same caller + different payload -> IDEMPOTENCY_CONFLICT.
  assertCrossnodeError(
    () =>
      store.upsert(
        {
          scope_kind: 'project',
          scope_id: 'proj_1',
          slug: 'test-plan',
          title: 'Test Plan Modified',
          summary: 'Run node --test locally.',
          content: 'Different body.',
          source_kind: 'agent_auto',
          idempotency_key: 'idem_upsert_1',
        },
        { caller_key: 'session_A', actor: 'agent:claude' },
      ),
    'IDEMPOTENCY_CONFLICT',
  );

  // Same key + same caller + different operation -> IDEMPOTENCY_CONFLICT.
  assertCrossnodeError(
    () =>
      store.archive(
        { entry_id: first.entry.id, idempotency_key: 'idem_upsert_1' },
        { caller_key: 'session_A' },
      ),
    'IDEMPOTENCY_CONFLICT',
  );

  // Different caller_key can use the same idempotency_key independently.
  const otherCaller = store.upsert(
    {
      scope_kind: 'project',
      scope_id: 'proj_1',
      slug: 'other-note',
      title: 'Other Note',
      summary: 'Independent caller key.',
      content: 'Body from session_B.',
      idempotency_key: 'idem_upsert_1',
    },
    { caller_key: 'session_B' },
  );
  assert.equal(otherCaller.replayed, false);
  assert.equal(otherCaller.created, true);
});

test('maintains revision history and supports one-click revert, rev 1 undo, and undoing an undo', (t) => {
  const { stateDir, store } = setupStore(t, { withStateDir: true });

  // Part A: rev 1 -> rev 2 -> rev 3 -> revert to rev 2 -> revert to rev 1 -> undo the revert.
  const v1 = store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_rev',
    slug: 'deploy-guide',
    title: 'Deploy v1',
    summary: 'Summary v1',
    content: 'Content v1',
    tags: ['v1'],
  });
  store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_rev',
    slug: 'deploy-guide',
    title: 'Deploy v2',
    summary: 'Summary v2',
    content: 'Content v2',
    tags: ['v2'],
  });
  store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_rev',
    slug: 'deploy-guide',
    title: 'Deploy v3',
    summary: 'Summary v3',
    content: 'Content v3',
    tags: ['v3'],
  });

  // Default revert steps back from rev 3 -> rev 2 (recorded as rev 4).
  const revBack = store.revert(
    { entry_id: v1.entry.id, reason: 'Bad v3 edit', idempotency_key: 'rev_key_1' },
    { actor: 'owner' },
  );
  assert.equal(revBack.reverted_from_rev, 3);
  assert.equal(revBack.reverted_to_rev, 2);
  assert.equal(revBack.archived_by_undo, false);
  assert.equal(revBack.replayed, false);
  assert.equal(revBack.entry.current_rev, 4);
  assert.equal(revBack.entry.title, 'Deploy v2');
  assert.equal(revBack.entry.content, 'Content v2');
  assert.deepEqual(revBack.entry.tags, ['v2']);

  // Idempotent replay of revert.
  const revBackReplay = store.revert(
    { entry_id: v1.entry.id, reason: 'Bad v3 edit', idempotency_key: 'rev_key_1' },
    { actor: 'owner' },
  );
  assert.equal(revBackReplay.replayed, true);
  assert.equal(revBackReplay.entry.current_rev, 4);

  // Explicit target_rev=1 restores v1 at rev 5 (by scope_kind + scope_id + slug).
  const revToV1 = store.revert({
    scope_kind: 'project',
    scope_id: 'proj_rev',
    slug: 'deploy-guide',
    target_rev: 1,
  });
  assert.equal(revToV1.reverted_from_rev, 4);
  assert.equal(revToV1.reverted_to_rev, 1);
  assert.equal(revToV1.entry.current_rev, 5);
  assert.equal(revToV1.entry.title, 'Deploy v1');

  // Undoing that revert (no target_rev -> rev 4 = Deploy v2) creates rev 6.
  const undoRevert = store.revert({ entry_id: v1.entry.id });
  assert.equal(undoRevert.reverted_from_rev, 5);
  assert.equal(undoRevert.reverted_to_rev, 4);
  assert.equal(undoRevert.entry.current_rev, 6);
  assert.equal(undoRevert.entry.title, 'Deploy v2');

  const history = store.revisions(v1.entry.id);
  assert.deepEqual(
    history.map((rev) => [rev.rev, rev.action, rev.title]),
    [
      [6, 'reverted', 'Deploy v2'],
      [5, 'reverted', 'Deploy v1'],
      [4, 'reverted', 'Deploy v2'],
      [3, 'updated', 'Deploy v3'],
      [2, 'updated', 'Deploy v2'],
      [1, 'created', 'Deploy v1'],
    ],
  );

  // Part B: Reverting an initial creation (rev 1) archives it, and reverting again undoes the undo!
  const fresh = store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_rev',
    slug: 'auto-mistake',
    title: 'Accidental Auto Note',
    summary: 'Saved by mistake.',
    content: 'Mistaken content.',
    source_kind: 'agent_auto',
  });
  assert.equal(fresh.entry.current_rev, 1);
  assert.equal(fresh.entry.status, 'active');

  // Passing explicit target_rev on rev 1 is invalid.
  assertCrossnodeError(
    () => store.revert({ entry_id: fresh.entry.id, target_rev: 1 }),
    'INVALID_REQUEST',
  );

  const undoCreate = store.revert({ entry_id: fresh.entry.id, reason: 'Undo accidental save' });
  assert.equal(undoCreate.reverted_from_rev, 1);
  assert.equal(undoCreate.reverted_to_rev, 0);
  assert.equal(undoCreate.archived_by_undo, true);
  assert.equal(undoCreate.entry.status, 'archived');
  assert.equal(undoCreate.entry.current_rev, 2);

  const projIndexAfterUndo = fs.readFileSync(
    path.join(stateDir!, 'memory', 'projects', 'proj_rev', 'MEMORY.md'),
    'utf8',
  );
  assert.doesNotMatch(projIndexAfterUndo, /auto-mistake/);

  // Undo the undo: reverts rev 2 -> rev 1, reactivating the entry at rev 3!
  const redoCreate = store.revert({ entry_id: fresh.entry.id, reason: 'Keep note after all' });
  assert.equal(redoCreate.reverted_from_rev, 2);
  assert.equal(redoCreate.reverted_to_rev, 1);
  assert.equal(redoCreate.archived_by_undo, false);
  assert.equal(redoCreate.entry.status, 'active');
  assert.equal(redoCreate.entry.current_rev, 3);
  assert.equal(redoCreate.entry.title, 'Accidental Auto Note');

  const projIndexAfterRedo = fs.readFileSync(
    path.join(stateDir!, 'memory', 'projects', 'proj_rev', 'MEMORY.md'),
    'utf8',
  );
  assert.match(projIndexAfterRedo, /- \[auto-mistake\] \*\*Accidental Auto Note\*\*:/);

  const freshRevs = store.revisions(fresh.entry.id);
  assert.deepEqual(
    freshRevs.map((rev) => [rev.rev, rev.action, rev.status]),
    [
      [3, 'reverted', 'active'],
      [2, 'reverted_create', 'archived'],
      [1, 'created', 'active'],
    ],
  );
});

test('supports archive, restore, delete with cascade, and MEMORY_INDEX_BUDGET_EXCEEDED guard', (t) => {
  const { db, stateDir, store } = setupStore(t, { withStateDir: true });

  // Fill proj_budget near MEMORY_MAX_INDEX_CHARS (3200 chars).
  const createdIds: string[] = [];
  const longSummary = 'S'.repeat(260);
  const longTitle = 'T'.repeat(80);
  for (let i = 1; i <= 8; i += 1) {
    const res = store.upsert({
      scope_kind: 'project',
      scope_id: 'proj_budget',
      slug: `topic-${i}`,
      title: `${longTitle}-${i}`,
      summary: `${longSummary}-${i}`,
      content: `Detailed body ${i}`,
    });
    createdIds.push(res.entry.id);
  }

  // Next large entry pushes rendered MEMORY.md past 3,200 chars -> MEMORY_INDEX_BUDGET_EXCEEDED.
  const budgetErr = assertCrossnodeError(
    () =>
      store.upsert({
        scope_kind: 'project',
        scope_id: 'proj_budget',
        slug: 'topic-overflow',
        title: `${longTitle}-overflow`,
        summary: `${longSummary}-overflow`,
        content: 'Overflow body',
      }),
    'MEMORY_INDEX_BUDGET_EXCEEDED',
  );
  assert.equal(
    budgetErr.message,
    'Memory index budget exceeded; archive or consolidate older entries first.',
  );

  // Archive topic-1 to free index budget.
  const archived = store.archive({ entry_id: createdIds[0]!, reason: 'Consolidating old notes' });
  assert.equal(archived.changed, true);
  assert.equal(archived.entry.status, 'archived');
  assert.equal(archived.entry.current_rev, 2);

  // Archiving again is a clean no-op without adding a bogus revision.
  const archivedAgain = store.archive({ entry_id: createdIds[0]! });
  assert.equal(archivedAgain.changed, false);
  assert.equal(archivedAgain.entry.current_rev, 2);

  // Default list hides archived; include_archived reveals it.
  assert.equal(
    store.list({ scope_kind: 'project', scope_id: 'proj_budget' }).some((e) => e.slug === 'topic-1'),
    false,
  );
  assert.equal(
    store
      .list({ scope_kind: 'project', scope_id: 'proj_budget', include_archived: true })
      .some((e) => e.slug === 'topic-1'),
    true,
  );

  // Now topic-overflow fits into the freed budget.
  const overflowNowFits = store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_budget',
    slug: 'topic-overflow',
    title: `${longTitle}-overflow`,
    summary: `${longSummary}-overflow`,
    content: 'Now fits!',
  });
  assert.equal(overflowNowFits.created, true);

  // Restoring topic-1 while budget is full must fail with MEMORY_INDEX_BUDGET_EXCEEDED.
  assertCrossnodeError(
    () => store.restore({ entry_id: createdIds[0]! }),
    'MEMORY_INDEX_BUDGET_EXCEEDED',
  );

  // Delete topic-overflow permanently (cascades revisions + removes topics/topic-overflow.md).
  const overflowTopicPath = path.join(
    stateDir!,
    'memory',
    'projects',
    'proj_budget',
    'topics',
    'topic-overflow.md',
  );
  assert.ok(fs.existsSync(overflowTopicPath));

  const deleted = store.delete({
    entry_id: overflowNowFits.entry.id,
    idempotency_key: 'del_overflow',
  });
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.replayed, false);
  assert.equal(store.get({ id: overflowNowFits.entry.id }), null);
  assert.equal(store.revisions(overflowNowFits.entry.id).length, 0);
  const revCountRow = db
    .prepare(`SELECT COUNT(*) AS count FROM memory_revisions WHERE entry_id = ?`)
    .get(overflowNowFits.entry.id) as { count: number };
  assert.equal(revCountRow.count, 0);
  assert.equal(fs.existsSync(overflowTopicPath), false);

  // Replaying delete with same idempotency_key succeeds instead of NOT_FOUND.
  const deleteReplay = store.delete({
    entry_id: overflowNowFits.entry.id,
    idempotency_key: 'del_overflow',
  });
  assert.equal(deleteReplay.replayed, true);
  assert.equal(deleteReplay.deleted, true);

  // Now restoring topic-1 succeeds and records a 'restored' revision.
  const restored = store.restore({ entry_id: createdIds[0]!, reason: 'Need topic-1 again' });
  assert.equal(restored.changed, true);
  assert.equal(restored.entry.status, 'active');
  assert.equal(restored.entry.current_rev, 3);
  assert.equal(store.revisions(createdIds[0]!)[0]?.action, 'restored');

  const indexContent = fs.readFileSync(
    path.join(stateDir!, 'memory', 'projects', 'proj_budget', 'MEMORY.md'),
    'utf8',
  );
  assert.ok(indexContent.length <= MEMORY_MAX_INDEX_CHARS);
  assert.match(indexContent, /- \[topic-1\]/);
  assert.doesNotMatch(indexContent, /topic-overflow/);

  // Also verify MEMORY_MAX_ACTIVE_PER_SCOPE (64) cap with tiny entries.
  for (let i = 1; i <= MEMORY_MAX_ACTIVE_PER_SCOPE; i += 1) {
    store.upsert({
      scope_kind: 'project',
      scope_id: 'proj_count_cap',
      slug: `e${i}`,
      title: `t${i}`,
      summary: `s${i}`,
      content: `c${i}`,
    });
  }
  assertCrossnodeError(
    () =>
      store.upsert({
        scope_kind: 'project',
        scope_id: 'proj_count_cap',
        slug: 'e65',
        title: 't65',
        summary: 's65',
        content: 'c65',
      }),
    'MEMORY_ACTIVE_LIMIT_EXCEEDED',
  );
});

test('promotes swarm decisions with provenance, markdown bullets, and idempotency', (t) => {
  const { stateDir, store } = setupStore(t, { withStateDir: true });

  const promoted = store.promoteSwarmDecisions(
    {
      project_id: 'proj_swarm',
      swarm_id: 'Swarm_2026_Auth_Refactor',
      swarm_title: 'Auth Refactor Swarm',
      decisions: [
        'Use short-lived scoped tokens for agent MCP sessions.',
        'Persist memory snapshots in SQLite and mirror Markdown files to stateDir.',
      ],
      idempotency_key: 'promote_1',
    },
    { actor: 'coordinator', source_conversation_id: 'conv_swarm_host' },
  );

  assert.equal(promoted.created, true);
  assert.equal(promoted.replayed, false);
  assert.equal(promoted.decision_count, 2);
  assert.equal(promoted.entry.scope_kind, 'project');
  assert.equal(promoted.entry.scope_id, 'proj_swarm');
  assert.equal(promoted.entry.slug, 'swarm-swarm_2026_auth_refactor');
  assert.equal(promoted.entry.source_kind, 'swarm_decision');
  assert.equal(promoted.entry.source_swarm_id, 'Swarm_2026_Auth_Refactor');
  assert.equal(promoted.entry.source_conversation_id, 'conv_swarm_host');
  assert.deepEqual(promoted.entry.tags, ['swarm', 'decisions']);
  assert.match(promoted.entry.title, /Auth Refactor Swarm/);
  assert.match(promoted.entry.content, /- Use short-lived scoped tokens/);
  assert.match(promoted.entry.content, /- Persist memory snapshots in SQLite/);

  // Disk mirror contains source_swarm_id provenance.
  const topicMd = fs.readFileSync(
    path.join(
      stateDir!,
      'memory',
      'projects',
      'proj_swarm',
      'topics',
      'swarm-swarm_2026_auth_refactor.md',
    ),
    'utf8',
  );
  assert.match(topicMd, /source_kind: swarm_decision/);
  assert.match(topicMd, /source_swarm_id: Swarm_2026_Auth_Refactor/);

  // Idempotent replay.
  const replayed = store.promoteSwarmDecisions(
    {
      project_id: 'proj_swarm',
      swarm_id: 'Swarm_2026_Auth_Refactor',
      swarm_title: 'Auth Refactor Swarm',
      decisions: [
        'Use short-lived scoped tokens for agent MCP sessions.',
        'Persist memory snapshots in SQLite and mirror Markdown files to stateDir.',
      ],
      idempotency_key: 'promote_1',
    },
    { actor: 'coordinator', source_conversation_id: 'conv_swarm_host' },
  );
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.entry.current_rev, 1);

  // Conflicting payload with same key fails.
  assertCrossnodeError(
    () =>
      store.promoteSwarmDecisions(
        {
          project_id: 'proj_swarm',
          swarm_id: 'Swarm_2026_Auth_Refactor',
          decisions: ['Different decision'],
          idempotency_key: 'promote_1',
        },
        { actor: 'coordinator' },
      ),
    'IDEMPOTENCY_CONFLICT',
  );
});

test('buildPromptContext returns empty string when empty, respects 2500-char budget, has zero Han guidance, and adapts for workers', (t) => {
  const { store } = setupStore(t);

  // Zero active entries -> zero token overhead ('').
  assert.equal(
    store.buildPromptContext({
      project_id: 'proj_empty',
      agent_profile_id: 'prof_empty',
    }),
    '',
  );

  // Archived-only entries also produce '' (zero token overhead).
  const archivedOnly = store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_empty',
    slug: 'old-note',
    title: 'Old Note',
    summary: 'Archived note.',
    content: 'Archived body.',
  });
  store.archive({ entry_id: archivedOnly.entry.id });
  assert.equal(
    store.buildPromptContext({
      project_id: 'proj_empty',
      agent_profile_id: 'prof_empty',
    }),
    '',
  );

  // Populate project, profile, and global entries.
  store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_ctx',
    slug: 'build-cmd',
    title: 'Build Command',
    summary: 'Use npm run check and node --test for local verification.',
    content: 'Detailed build instructions.',
  });
  store.upsert({
    scope_kind: 'profile',
    scope_id: 'prof_ctx',
    slug: 'coding-style',
    title: 'Coding Style',
    summary: 'Use verbatimModuleSyntax and explicit .ts extensions.',
    content: 'Detailed style guide.',
  });
  store.upsert({
    scope_kind: 'global',
    slug: 'release-guard',
    title: 'Release Guard',
    summary: 'Verify locally before pushing.',
    content: 'Detailed release guard.',
  });

  // Writable default / coordinator mode.
  const writablePrompt = store.buildPromptContext({
    project_id: 'proj_ctx',
    agent_profile_id: 'prof_ctx',
    swarm_role: 'coordinator',
  });
  assert.ok(writablePrompt.startsWith(`\n\n${MEMORY_PROMPT_MARKER}\n`));
  assert.ok(writablePrompt.length <= MEMORY_PROMPT_MAX_CHARS);
  assert.doesNotMatch(writablePrompt, /\p{Script=Han}/u);
  assert.match(writablePrompt, /"scope":"project","slug":"build-cmd"/);
  assert.match(writablePrompt, /"scope":"profile","slug":"coding-style"/);
  assert.match(writablePrompt, /"scope":"global","slug":"release-guard"/);
  assert.match(
    writablePrompt,
    /Use memory_read\(scope_kind, slug\) to inspect full topic details on demand\. Durable project conventions, architectural decisions, or profile preferences can be saved automatically via memory_upsert \(revisioned and undoable via memory_revert\)\./,
  );

  // Read-only wording for Swarm worker.
  const workerPrompt = store.buildPromptContext({
    project_id: 'proj_ctx',
    agent_profile_id: 'prof_ctx',
    swarm_role: 'worker',
  });
  assert.ok(workerPrompt.startsWith(`\n\n${MEMORY_PROMPT_MARKER}\n`));
  assert.ok(workerPrompt.length <= MEMORY_PROMPT_MAX_CHARS);
  assert.doesNotMatch(workerPrompt, /\p{Script=Han}/u);
  assert.match(
    workerPrompt,
    /Use memory_read\(scope_kind, slug\) to inspect full details when relevant\. Memory is read-only in this turn; report durable lessons to @coordinator\./,
  );
  assert.doesNotMatch(workerPrompt, /memory_upsert/);

  // Explicit read_only flag also uses read-only guidance.
  const readOnlyPrompt = store.buildPromptContext({
    project_id: 'proj_ctx',
    read_only: true,
    swarm_role: 'none',
  });
  assert.match(readOnlyPrompt, /Memory is read-only in this turn; report durable lessons to @coordinator\./);
  assert.doesNotMatch(readOnlyPrompt, /\p{Script=Han}/u);

  // Budget enforcement when many long entries exist across scopes.
  for (let i = 1; i <= 7; i += 1) {
    store.upsert({
      scope_kind: 'project',
      scope_id: 'proj_big',
      slug: `p-entry-${i}`,
      title: `Project Entry ${i} ${'A'.repeat(60)}`,
      summary: `Project Summary ${i} ${'B'.repeat(240)}`,
      content: `Body ${i}`,
    });
  }
  for (let i = 1; i <= 7; i += 1) {
    store.upsert({
      scope_kind: 'profile',
      scope_id: 'prof_big',
      slug: `f-entry-${i}`,
      title: `Profile Entry ${i} ${'C'.repeat(60)}`,
      summary: `Profile Summary ${i} ${'D'.repeat(240)}`,
      content: `Body ${i}`,
    });
  }

  const bigPrompt = store.buildPromptContext({
    project_id: 'proj_big',
    agent_profile_id: 'prof_big',
  });
  assert.ok(bigPrompt.startsWith(`\n\n${MEMORY_PROMPT_MARKER}\n`));
  assert.ok(
    bigPrompt.length <= MEMORY_PROMPT_MAX_CHARS,
    `Expected prompt length <= ${MEMORY_PROMPT_MAX_CHARS}, got ${bigPrompt.length}`,
  );
  assert.doesNotMatch(bigPrompt, /\p{Script=Han}/u);
  assert.match(bigPrompt, /more entr(?:y|ies); use memory_list to browse/);
  assert.match(bigPrompt, /memory_upsert/);

  // Custom smaller max_chars is strictly respected.
  const tinyPrompt = store.buildPromptContext({
    project_id: 'proj_big',
    agent_profile_id: 'prof_big',
    max_chars: 450,
  });
  assert.ok(tinyPrompt.length <= 450, `Expected <= 450, got ${tinyPrompt.length}`);
  assert.doesNotMatch(tinyPrompt, /\p{Script=Han}/u);
});

test('memoryOwnerProcedures enforces strict schemas and key refinements', () => {
  // memory.get accepts id or (scope_kind, scope_id, slug) or global + slug, rejects incomplete/extra.
  assert.equal(memoryOwnerProcedures['memory.get'].safeParse({ id: 'mem_123' }).success, true);
  assert.equal(
    memoryOwnerProcedures['memory.get'].safeParse({
      scope_kind: 'project',
      scope_id: 'proj_1',
      slug: 'arch',
    }).success,
    true,
  );
  assert.equal(
    memoryOwnerProcedures['memory.get'].safeParse({
      scope_kind: 'global',
      slug: 'rules',
    }).success,
    true,
  );
  assert.equal(memoryOwnerProcedures['memory.get'].safeParse({}).success, false);
  assert.equal(
    memoryOwnerProcedures['memory.get'].safeParse({ scope_kind: 'project', slug: 'arch' }).success,
    false,
  );
  assert.equal(
    memoryOwnerProcedures['memory.get'].safeParse({ id: 'mem_123', extra_field: true }).success,
    false,
  );

  // memory.revert enforces strict schema and identifier refinement.
  assert.equal(memoryOwnerProcedures['memory.revert'].safeParse({ entry_id: 'mem_123' }).success, true);
  assert.equal(
    memoryOwnerProcedures['memory.revert'].safeParse({
      scope_kind: 'profile',
      scope_id: 'prof_1',
      slug: 'style',
      target_rev: 2,
    }).success,
    true,
  );
  assert.equal(memoryOwnerProcedures['memory.revert'].safeParse({ target_rev: 1 }).success, false);
  assert.equal(
    memoryOwnerProcedures['memory.revert'].safeParse({ entry_id: 'mem_123', unknown: 1 }).success,
    false,
  );

  // memory.upsert validates slug pattern and strictness.
  assert.equal(
    memoryOwnerProcedures['memory.upsert'].safeParse({
      scope_kind: 'project',
      scope_id: 'proj_1',
      slug: 'Invalid_Upper',
      title: 'Title',
      summary: 'Summary',
      content: 'Content',
    }).success,
    false,
  );

  // Every procedure schema serializes cleanly via Zod JSON Schema export.
  for (const [name, schema] of Object.entries(memoryOwnerProcedures)) {
    const jsonSchema = z.toJSONSchema(schema);
    assert.equal(jsonSchema.type, 'object', `Expected object schema for ${name}`);
  }
});

test('syncScopeFiles reconciles missing topic mirrors and cleans up stale topic files', (t) => {
  const { stateDir, store } = setupStore(t, { withStateDir: true });

  store.upsert({
    scope_kind: 'project',
    scope_id: 'proj_sync',
    slug: 'kept-note',
    title: 'Kept Note',
    summary: 'Stays synced.',
    content: 'Authoritative SQLite body.',
  });

  const topicsDir = path.join(stateDir!, 'memory', 'projects', 'proj_sync', 'topics');
  const keptPath = path.join(topicsDir, 'kept-note.md');
  const stalePath = path.join(topicsDir, 'stale-orphan.md');
  fs.rmSync(keptPath, { force: true });
  fs.writeFileSync(stalePath, 'stale', 'utf8');
  assert.equal(fs.existsSync(keptPath), false);
  assert.equal(fs.existsSync(stalePath), true);

  store.syncScopeFiles('project', 'proj_sync');
  assert.equal(fs.existsSync(keptPath), true);
  assert.equal(fs.existsSync(stalePath), false);
  assert.match(fs.readFileSync(keptPath, 'utf8'), /Authoritative SQLite body\./);
});
