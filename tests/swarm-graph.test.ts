import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exchangesOf, groupSwarmBatches, swarmExchanges } from '../packages/workbench/src/lib-swarm-graph.ts';

const named = (...names: string[]) => names.map((name) => ({ name }));
const edge = (pair_key: string, total_pair_hops: number, paused = false) => ({ pair_key, total_pair_hops, paused });

test('members started together share a batch, in the order they were started', () => {
  const groups = groupSwarmBatches(named('docs', 'review-1', 'review-2', 'impl-ui-1', 'impl-ui-2', 'fix-1', 'notes'));
  assert.deepEqual(
    groups.map((group) => [group.name, group.members.map((member) => member.name)]),
    [
      ['review', ['review-1', 'review-2']],
      ['impl-ui', ['impl-ui-1', 'impl-ui-2']],
      // One numbered member is no batch; it keeps its own name beside the others.
      [null, ['docs', 'fix-1', 'notes']],
    ],
  );
  assert.deepEqual(groupSwarmBatches([]), []);
});

test('exchanges are the pairs that wrote to each other, busiest first', () => {
  const names = new Set(['lead', 'a', 'b', 'c']);
  const exchanges = swarmExchanges(
    [edge('a|b', 2), edge('a|c', 0), edge('b|c', 5), edge('b|lead', 0, true), edge('a|gone', 9), edge('a|a', 3), edge('c|c', 0, true)],
    names,
  );
  assert.deepEqual(exchanges, [
    { a: 'b', b: 'c', count: 5, paused: false },
    { a: 'a', b: 'b', count: 2, paused: false },
    { a: 'b', b: 'lead', count: 0, paused: true },
    { a: 'c', b: 'c', count: 0, paused: true },
  ]);
});

test('the peers of a batch leave out what its members wrote among themselves', () => {
  const exchanges = swarmExchanges([edge('a|b', 2), edge('a|c', 1), edge('b|c', 4, true), edge('a|a', 0, true)], new Set(['a', 'b', 'c']));
  assert.deepEqual([...exchangesOf(new Set(['a', 'b']), exchanges)], [['c', { count: 5, paused: true }]]);
  assert.deepEqual([...exchangesOf(new Set(['a']), exchanges)], [['b', { count: 2, paused: false }], ['c', { count: 1, paused: false }]]);
  assert.equal(exchangesOf(new Set(), exchanges).size, 0);
});
