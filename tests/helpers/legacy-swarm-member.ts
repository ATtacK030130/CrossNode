import type { SwarmStore } from '../../packages/swarm/src/index.ts';

/** Workers could spawn depth-2 helpers before only @coordinator could; stored Swarms still contain them. */
export function makeLegacyHelper(store: SwarmStore, swarmId: string, name: string, parent: string): void {
  const { changes } = store.db
    .prepare('UPDATE swarm_members SET depth = 2, spawned_by = ? WHERE swarm_id = ? AND name = ?')
    .run(parent, swarmId, name);
  if (Number(changes) !== 1) throw new Error(`No Swarm member named ${name}`);
}
