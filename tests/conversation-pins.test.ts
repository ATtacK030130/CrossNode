import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { conversationTree, foldConversationRoots } from '../packages/workbench/src/lib-conversation-tree.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pins-'));
  const f = await createFixture(path.join(directory, 'host'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host, { allowQuotaReads: false, connectionServiceDirectory: path.join(directory, 'service') });
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.ok(path.basename(actual).startsWith('crossnode-pins-'));
    await fs.rm(actual, { recursive: true, force: true });
  });
  t.mock.method(backend.sessions, 'create', () => { throw new Error('Pins must not launch a model'); });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;
  const project_id = f.config.workspace.id;
  await call('agent_profiles.create', { id: 'profile', name: 'Pin fixture', provider: 'claude', node_id: 'local', executable: process.execPath });
  const agent = (id: string) => call('conversations.create', { id, project_id, agent_profile_id: 'profile', expected_profile_revision: 1 });
  return { call, project_id, agent, backend };
}

test('pinning is sidebar metadata: no revision bump, listed independently of pages, hidden when archived', async (t) => {
  const f = await fixture(t);
  const first = await f.agent('first');
  const second = await f.agent('second');

  const pinned = await f.call('conversations.pin', { conversation_id: first.id, pinned: true });
  assert.equal(pinned.conversation_id, first.id);
  assert.ok(pinned.pinned_at);
  // Idempotent: pinning again keeps the original pin time.
  assert.deepEqual(await f.call('conversations.pin', { conversation_id: first.id, pinned: true }), pinned);

  const read = await f.call('conversations.get', { conversation_id: first.id });
  assert.equal(read.revision, first.revision, 'a pin must not bump the revision');
  assert.equal(read.updated_at, first.updated_at, 'a pin must not count as activity');
  assert.equal(read.pinned_at, pinned.pinned_at);

  // The newest conversation fills a one-row page, yet the pinned list still returns the older pin.
  const page = await f.call('conversations.list', { project_id: f.project_id, limit: 1 });
  assert.deepEqual(page.map((item: { id: string }) => item.id), [second.id]);
  assert.equal(page[0].pinned_at, null);
  const list = await f.call('conversations.list_pinned', { project_id: f.project_id });
  assert.deepEqual(list.map((item: { id: string }) => item.id), [first.id]);

  await new Promise((resolve) => setTimeout(resolve, 5));
  await f.call('conversations.pin', { conversation_id: second.id, pinned: true });
  const both = await f.call('conversations.list_pinned', {});
  assert.deepEqual(both.map((item: { id: string }) => item.id), [second.id, first.id], 'newest pin first');

  await f.call('conversations.archive', { conversation_id: first.id, expected_revision: read.revision, archived: true });
  assert.deepEqual(
    (await f.call('conversations.list_pinned', { project_id: f.project_id })).map((item: { id: string }) => item.id),
    [second.id],
  );
  // Archived conversations can be unpinned but not newly pinned.
  await f.call('conversations.pin', { conversation_id: first.id, pinned: false });
  await assert.rejects(() => f.call('conversations.pin', { conversation_id: first.id, pinned: true }), /归档|archived/i);

  assert.deepEqual(await f.call('conversations.pin', { conversation_id: second.id, pinned: false }), {
    conversation_id: second.id,
    pinned_at: null,
  });
  assert.deepEqual(await f.call('conversations.list_pinned', { project_id: f.project_id }), []);
});

const entry = (id: string, created: number) => ({
  id,
  created_at: String(created).padStart(3, '0'),
  kind: 'agent',
  value: { title: id },
});

test('pinned groups lead the folder in pin order and never use the compact limit', () => {
  const entries = Array.from({ length: 9 }, (_, index) => entry('c' + index, index));
  const pins: Record<string, string> = { c0: '2026-01-01', c1: '2026-02-01' };
  const tree = conversationTree(entries, 'created', (item) => pins[item.id] ?? null);
  assert.deepEqual(tree.roots.slice(0, 3).map((root) => root.entry.id), ['c1', 'c0', 'c8']);
  const folded = foldConversationRoots(tree.roots, { limit: 6, expanded: false });
  assert.deepEqual(folded.shown.map((root) => root.entry.id), ['c1', 'c0', 'c8', 'c7', 'c6', 'c5', 'c4', 'c3']);
  assert.equal(folded.hiddenCount, 1);
  // Seven unpinned rows plus pins: only the unpinned count against the limit.
  const few = conversationTree(entries.slice(0, 8), 'created', (item) => pins[item.id] ?? null);
  assert.equal(foldConversationRoots(few.roots, { limit: 6, expanded: false }).hiddenCount, 0);
});

test('a pinned fork pins its whole group', () => {
  const entries = [
    entry('a', 1),
    { ...entry('a-fork', 2), value: { title: 'a-fork', fork_parent_id: 'a', fork_root_id: 'a' } },
    entry('b', 3),
  ];
  const tree = conversationTree(entries, 'updated', (item) => (item.id === 'a-fork' ? '2026-03-01' : null));
  assert.deepEqual(tree.roots.map((root) => root.entry.id), ['a', 'b']);
  assert.equal(tree.roots[0].pinnedAt, '2026-03-01');
});

test('list_pinned includes the live fork family of pinned roots and pinned forks beyond page 1', async (t) => {
  const f = await fixture(t);
  const root = await f.agent('root');
  const fork1 = await f.agent('fork-1');
  const fork2 = await f.agent('fork-2');
  const archivedFork = await f.agent('fork-archived');
  const newer = await f.agent('newer');
  const now = new Date().toISOString();
  for (const childId of [fork1.id, fork2.id, archivedFork.id]) {
    f.backend.db
      .prepare(
        'INSERT INTO conversation_forks(conversation_id,source_conversation_id,source_turn_id,created_at,root_conversation_id) VALUES(?,?,?,?,?)',
      )
      .run(childId, root.id, 'turn-1', now, root.id);
  }
  await f.call('conversations.archive', {
    conversation_id: archivedFork.id,
    expected_revision: archivedFork.revision,
    archived: true,
  });

  // Pinning the root returns the root plus its live unpinned forks (excluding archived ones).
  await f.call('conversations.pin', { conversation_id: root.id, pinned: true });
  const page = await f.call('conversations.list', { project_id: f.project_id, limit: 1 });
  assert.deepEqual(page.map((item: { id: string }) => item.id), [newer.id]);

  const byPinnedRoot = (await f.call('conversations.list_pinned', { project_id: f.project_id })) as Array<{
    id: string;
    pinned_at: string | null;
    fork_root_id?: string | null;
  }>;
  assert.deepEqual(
    new Set(byPinnedRoot.map((item) => item.id)),
    new Set([root.id, fork1.id, fork2.id]),
  );
  assert.ok(byPinnedRoot.find((item) => item.id === root.id)?.pinned_at);
  assert.equal(byPinnedRoot.find((item) => item.id === fork1.id)?.pinned_at, null);
  assert.equal(byPinnedRoot.find((item) => item.id === fork2.id)?.pinned_at, null);
  assert.equal(byPinnedRoot.find((item) => item.id === fork1.id)?.fork_root_id, root.id);

  // Unpin the root and pin one fork instead: list_pinned returns the fork, its live root, and live sibling fork.
  await f.call('conversations.pin', { conversation_id: root.id, pinned: false });
  await f.call('conversations.pin', { conversation_id: fork1.id, pinned: true });
  const byPinnedFork = (await f.call('conversations.list_pinned', { project_id: f.project_id })) as Array<{
    id: string;
    pinned_at: string | null;
  }>;
  assert.deepEqual(
    new Set(byPinnedFork.map((item) => item.id)),
    new Set([fork1.id, root.id, fork2.id]),
  );
  assert.ok(byPinnedFork.find((item) => item.id === fork1.id)?.pinned_at);
  assert.equal(byPinnedFork.find((item) => item.id === root.id)?.pinned_at, null);
  assert.equal(byPinnedFork.find((item) => item.id === fork2.id)?.pinned_at, null);

  // If the root is archived, pinning one surviving fork must not resurrect the archived root or pull in unpinned siblings.
  const latestRoot = await f.call('conversations.get', { conversation_id: root.id });
  await f.call('conversations.archive', {
    conversation_id: root.id,
    expected_revision: latestRoot.revision,
    archived: true,
  });
  const orphanPinnedFork = (await f.call('conversations.list_pinned', { project_id: f.project_id })) as Array<{
    id: string;
  }>;
  assert.deepEqual(orphanPinnedFork.map((item) => item.id), [fork1.id]);
});
