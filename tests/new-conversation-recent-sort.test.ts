import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RECENT_CONVERSATION_CHOICES_KEY,
  mergeRecentIds,
  readRecentConversationChoices,
  recordRecentAgentChoice,
  recordRecentId,
  recordRecentSquadChoice,
  sortByRecentSelection,
} from '../packages/workbench/src/lib-recent-conversation-choices.ts';

function withMockLocalStorage(run: (store: Map<string, string>) => void) {
  const store = new Map<string, string>();
  const previous = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    },
  });
  try {
    run(store);
  } finally {
    if (previous === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: previous,
      });
    }
  }
}

test('recordRecentId moves selected id to front, deduplicates, and caps list size', () => {
  assert.deepEqual(recordRecentId(['a', 'b', 'c'], 'b'), ['b', 'a', 'c']);
  assert.deepEqual(recordRecentId(['a', 'b'], 'c'), ['c', 'a', 'b']);
  assert.deepEqual(recordRecentId(['a', 'b', 'c'], 'd', 3), ['d', 'a', 'b']);
  assert.deepEqual(recordRecentId(['a', 'a', 'b'], ''), ['a', 'b']);
});

test('mergeRecentIds preserves priority order without duplicates', () => {
  assert.deepEqual(mergeRecentIds(['c', 'a'], ['a', 'b', 'd'], ['d', 'e']), [
    'c',
    'a',
    'b',
    'd',
    'e',
  ]);
});

test('sortByRecentSelection orders recently selected items first and preserves fallback order', () => {
  const items = [
    { id: 'agent-1', name: 'First' },
    { id: 'agent-2', name: 'Second' },
    { id: 'agent-3', name: 'Third' },
    { id: 'agent-4', name: 'Fourth' },
  ];
  const sorted = sortByRecentSelection(items, (item) => item.id, [
    'agent-missing',
    'agent-3',
    'agent-1',
    'agent-3',
  ]);
  assert.deepEqual(
    sorted.map((item) => item.id),
    ['agent-3', 'agent-1', 'agent-2', 'agent-4'],
  );
  // Input array is never mutated.
  assert.deepEqual(
    items.map((item) => item.id),
    ['agent-1', 'agent-2', 'agent-3', 'agent-4'],
  );
});

test('recent agent and squad choices persist independently and survive malformed storage', () => {
  withMockLocalStorage((store) => {
    store.set(RECENT_CONVERSATION_CHOICES_KEY, '{not-json');
    assert.deepEqual(readRecentConversationChoices(), { agents: [], squads: [] });

    recordRecentAgentChoice('agent-2');
    recordRecentAgentChoice('agent-4');
    recordRecentAgentChoice('agent-2');
    recordRecentSquadChoice('squad-b');
    recordRecentSquadChoice('squad-a');

    assert.deepEqual(readRecentConversationChoices(), {
      agents: ['agent-2', 'agent-4'],
      squads: ['squad-a', 'squad-b'],
    });
  });
});
