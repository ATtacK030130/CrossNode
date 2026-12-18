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
  return { call, project_id, agent };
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
