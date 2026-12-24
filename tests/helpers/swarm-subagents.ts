import type { TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { NativeSubagents } from '../../packages/coordinator/src/native-subagents.ts';

/** The real subagent projection over a database that holds only what it reads. */
export function swarmSubagentFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,status TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);`);
  const conversations = new Map<string, string>();
  const stops: string[] = [];
  const service = new NativeSubagents(db, {
    scope: id => ({ project_id: 'p1', session_id: id, conversation_id: conversations.get(id) ?? null, team_id: null, member_id: null,
      owner_name: 'Claude Code', execution_node: 'local' }),
    canControl: () => true,
    stop: async (session, child) => { stops.push(session + '/' + child); return { status: 'accepted' }; },
  });
  // The Swarm service creates its table after the projection exists.
  db.exec(`CREATE TABLE swarm_member_sessions(session_id TEXT PRIMARY KEY,swarm_id TEXT,member_id TEXT,member_name TEXT,
    conversation_id TEXT,created_at TEXT);`);
  let clock = 0;
  return {
    db, service, stops,
    /** Starts one turn of a member; the coordinator's also belongs to the conversation that hosts the Swarm. */
    turn(session: string, member: string, { swarm = 'sw_1', conversation }: { swarm?: string; conversation?: string } = {}) {
      db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run(session, 'running');
      db.prepare('INSERT INTO swarm_member_sessions VALUES(?,?,?,?,?,?)').run(session, swarm, 'mem_' + member, member,
        (swarm === 'sw_1' ? 'conv_' : swarm + '_conv_') + member, new Date(1e12 + clock++ * 1000).toISOString());
      if (conversation) conversations.set(session, conversation);
    },
  };
}
