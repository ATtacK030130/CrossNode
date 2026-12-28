/** Pure helpers of the Swarm graph: who was started together, and who wrote to whom. */

export interface SwarmBatch<M> {
  /** The name its members share, or null for the ones started under a name of their own. */
  name: string | null;
  members: M[];
}

const BATCH_MEMBER = /^(.+)-\d+$/;

/**
 * Members started together are named `<name>-1`, `<name>-2`… (`SwarmStore.spawnMembers`), so the
 * names are enough to put a batch back together. Batches keep the order they were started in, so
 * nobody moves when a state changes; members with a name of their own come last, as one group.
 */
export function groupSwarmBatches<M extends { name: string }>(members: readonly M[]): SwarmBatch<M>[] {
  const batches = new Map<string, M[]>();
  for (const member of members) {
    const name = BATCH_MEMBER.exec(member.name)?.[1];
    if (name) batches.set(name, [...(batches.get(name) ?? []), member]);
  }
  const groups: SwarmBatch<M>[] = [];
  const grouped = new Set<M>();
  for (const [name, own] of batches) {
    if (own.length < 2) continue;
    groups.push({ name, members: own });
    for (const member of own) grouped.add(member);
  }
  const others = members.filter((member) => !grouped.has(member));
  if (others.length) groups.push({ name: null, members: others });
  return groups;
}

export interface SwarmExchange {
  a: string;
  /** The same as `a` for a member the loop breaker stopped on its own. */
  b: string;
  /** How often one of the two wrote to the other this round. */
  count: number;
  /** The loop breaker stopped the two from waking each other. */
  paused: boolean;
}

/** The pairs that wrote to each other this round, busiest first. */
export function swarmExchanges(
  edges: ReadonlyArray<{ pair_key: string; total_pair_hops: number; paused: boolean }>,
  names: ReadonlySet<string>,
): SwarmExchange[] {
  const exchanges: SwarmExchange[] = [];
  for (const edge of edges) {
    const [a, b] = edge.pair_key.split('|');
    if (!a || !b || !names.has(a) || !names.has(b)) continue;
    if (edge.paused || (edge.total_pair_hops > 0 && a !== b)) {
      exchanges.push({ a, b, count: edge.total_pair_hops, paused: edge.paused });
    }
  }
  return exchanges.sort((x, y) => y.count - x.count);
}

/** Everybody these members exchanged messages with outside their own circle, and how often. */
export function exchangesOf(names: ReadonlySet<string>, exchanges: readonly SwarmExchange[]) {
  const peers = new Map<string, { count: number; paused: boolean }>();
  for (const { a, b, count, paused } of exchanges) {
    if (names.has(a) === names.has(b)) continue;
    const name = names.has(a) ? b : a;
    const peer = peers.get(name);
    peers.set(name, { count: (peer?.count ?? 0) + count, paused: paused || !!peer?.paused });
  }
  return peers;
}
