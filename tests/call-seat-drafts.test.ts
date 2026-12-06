import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  callSeatDraftKey,
  readCallSeatDrafts,
  writeCallSeatDrafts,
} from '../packages/workbench/src/lib-call-seat-drafts.ts';
import type { CallSeatDraft } from '../packages/workbench/src/ui-agent-call.tsx';
import type { Profile } from '../packages/workbench/src/lib-types.ts';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}
const profile = (id: string, patch: Partial<Profile> = {}) =>
  ({ id, name: id, provider: 'claude', revision: 1, archived_at: null, ...patch }) as unknown as Profile;
const seat = (key: string, patch: Partial<CallSeatDraft> = {}): CallSeatDraft => ({
  key,
  profile: profile('agent-' + key),
  model: 'opus',
  modelProvider: null,
  effort: 'high',
  permissionMode: 'auto',
  text: 'task for ' + key,
  reusesContext: true,
  ...patch,
});

test('capsule drafts round-trip per conversation without live upload state', () => {
  const storage = memoryStorage();
  const key = callSeatDraftKey('p1', 'c1');
  writeCallSeatDrafts(storage, key, [seat('a', { attachmentIds: ['art-1'], attachmentsPending: true }), seat('b')]);
  const saved = JSON.parse(storage.values.get(key)!);
  assert.equal(saved[0].attachmentIds, undefined);
  assert.equal(saved[0].attachmentsPending, undefined);
  const restored = readCallSeatDrafts(storage, key, []);
  assert.deepEqual(restored.map((item) => [item.key, item.text, item.permissionMode, item.effort]), [
    ['a', 'task for a', 'auto', 'high'],
    ['b', 'task for b', 'auto', 'high'],
  ]);
  assert.equal(readCallSeatDrafts(storage, callSeatDraftKey('p1', 'c2'), []).length, 0);
  writeCallSeatDrafts(storage, key, []);
  assert.equal(storage.values.has(key), false);
});

test('restored capsules follow the live profile and drop archived or malformed ones', () => {
  const storage = memoryStorage();
  const key = callSeatDraftKey('p1', 'c1');
  writeCallSeatDrafts(storage, key, [seat('a'), seat('b'), seat('c', { permissionMode: 'bogus' as never })]);
  const values = JSON.parse(storage.values.get(key)!);
  storage.setItem(key, JSON.stringify([...values, { key: 7 }, null]));
  const restored = readCallSeatDrafts(storage, key, [
    profile('agent-a', { revision: 4 }),
    profile('agent-b', { archived_at: '2026-11-16T00:00:00Z' } as Partial<Profile>),
  ]);
  assert.deepEqual(restored.map((item) => item.key), ['a', 'c']);
  assert.equal(restored[0].profile.revision, 4);
  assert.equal(restored[1].permissionMode, 'full_access');
  storage.setItem(key, '{not json');
  assert.deepEqual(readCallSeatDrafts(storage, key, []), []);
});
