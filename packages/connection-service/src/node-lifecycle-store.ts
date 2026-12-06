import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { hash } from '../../p0-host/src/hash.ts';
import { nodeTransportIdentity } from '../../coordinator/src/nodes.ts';
import type { NodeConfig } from '../../coordinator/src/nodes.ts';

export const serverTransportKey = (node: NodeConfig) =>
  'server-' + hash(nodeTransportIdentity(node)).slice(7, 47);
export const lifecycleTable =
  'CREATE TABLE IF NOT EXISTS server_lifecycle(server_key TEXT PRIMARY KEY,node_id TEXT NOT NULL,enabled INTEGER NOT NULL)';
/** Persist the owner's stop before IPC; a daemon crash cannot lose that intent. */
export function persistNodeLifecycle(directory: string, node: NodeConfig, enabled: boolean) {
  const db = new DatabaseSync(path.join(directory, 'transport-pools.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec(lifecycleTable);
    db.prepare(
      'INSERT INTO server_lifecycle VALUES(?,?,?) ON CONFLICT(server_key) DO UPDATE SET node_id=excluded.node_id,enabled=excluded.enabled',
    ).run(serverTransportKey(node), node.id, Number(enabled));
  } finally {
    db.close();
  }
}
