import type { DatabaseSync } from 'node:sqlite';
import { fail } from '../../contracts/src/index.ts';
import type { Host } from '../../p0-host/src/host.ts';
import type { Sessions } from './sessions.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
export class Tasks {
  db: DatabaseSync;
  sessions: Sessions;
  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  constructor(db: DatabaseSync, sessions: Sessions) {
    this.db = db;
    this.sessions = sessions;
    db.exec(`CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,title TEXT NOT NULL,description TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS task_sessions(task_id TEXT NOT NULL,session_id TEXT NOT NULL,role TEXT NOT NULL,PRIMARY KEY(task_id,session_id));
    CREATE TABLE IF NOT EXISTS handoffs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,source_session_id TEXT NOT NULL,request_hash TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS task_reviews(task_id TEXT NOT NULL,revision INTEGER NOT NULL,accepted INTEGER NOT NULL,note TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(task_id,revision));`);
  }
  get(id: string) {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
    if (!row) fail('NOT_FOUND', 'Task not found.');
    return {
      id: String(row.id),
      project_id: String(row.project_id),
      title: String(row.title),
      description: String(row.description),
      status: String(row.status),
      revision: Number(row.revision),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      sessions: this.db
        .prepare('SELECT session_id,role FROM task_sessions WHERE task_id=?')
        .all(id),
      handoffs: this.db
        .prepare(
          'SELECT id,payload_json,created_at FROM handoffs WHERE task_id=? ORDER BY created_at',
        )
        .all(id)
        .map((h) => ({
          id: String(h.id),
          payload: JSON.parse(String(h.payload_json)),
          created_at: String(h.created_at),
        })),
    };
  }
  list(projectId: string) {
    return this.db
      .prepare('SELECT id FROM tasks WHERE project_id=? ORDER BY created_at DESC LIMIT 100')
      .all(projectId)
      .map((r) => this.get(String(r.id)));
  }
  create(p: { id: string; project_id: string; title: string; description: string }) {
    if (this.db.prepare('SELECT 1 FROM tasks WHERE id=?').get(p.id))
      fail('VERSION_CONFLICT', 'Task ID already exists.');
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?)')
      .run(p.id, p.project_id, p.title, p.description, 'open', 1, now, now);
    return this.get(p.id);
  }
  link(taskId: string, sessionId: string, role: string) {
    const task = this.get(taskId),
      session = this.sessions.get(sessionId);
    if (task.project_id !== session.project_id)
      fail('SCOPE_DENIED', 'Task and session must share the same project.');
    if (task.status === 'accepted')
      fail('VERSION_CONFLICT', 'An accepted task is closed for new session links.');
    return this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO task_sessions VALUES(?,?,?) ON CONFLICT(task_id,session_id) DO UPDATE SET role=excluded.role',
        )
        .run(taskId, sessionId, role);
      this.touch(taskId, 'in_progress');
      return this.get(taskId);
    });
  }
  submit(
    p: {
      id: string;
      task_id: string;
      source_session_id: string;
      summary: string;
      operation_ids: string[];
      risks: string[];
      code_anchor?: {
        checkout_id: string;
        base_oid?: string;
        candidate_oid?: string;
        candidate_tree_oid?: string;
        verification_ids?: string[];
      };
    },
    host: Host,
  ) {
    const task = this.get(p.task_id),
      session = this.sessions.get(p.source_session_id);
    if (
      task.project_id !== host.config.workspace.id ||
      session.project_id !== task.project_id ||
      !task.sessions.some((s) => s.session_id === p.source_session_id)
    )
      fail('SCOPE_DENIED', 'Handoff must come from a session linked to this task and project.');
    if (p.code_anchor?.checkout_id && p.code_anchor.checkout_id !== 'primary') {
      host.checkouts.get(p.code_anchor.checkout_id);
    }
    if (!['succeeded', 'failed', 'cancelled'].includes(session.status))
      fail('STATE_UNKNOWN', 'Wait for a known session outcome before handing off.');
    const fingerprint = hash(canonical(p)),
      previous = this.db.prepare('SELECT request_hash FROM handoffs WHERE id=?').get(p.id);
    if (previous) {
      if (previous.request_hash !== fingerprint)
        fail('IDEMPOTENCY_CONFLICT', 'Handoff ID belongs to a different submission.');
      return this.get(task.id);
    }
    if (task.status === 'accepted') fail('VERSION_CONFLICT', 'Task is already accepted.');
    const evidence = p.operation_ids.map((id) => host.store.get(id, session.grant_id));
    const payload = {
      ...p,
      evidence,
      source_status: session.status,
      runtime_node_id: session.node_id,
      execution_node_id: host.config.node_id,
      acceptance: 'pending_user_review',
    };
    return this.transaction(() => {
      this.db
        .prepare('INSERT INTO handoffs VALUES(?,?,?,?,?,?)')
        .run(
          p.id,
          p.task_id,
          p.source_session_id,
          fingerprint,
          JSON.stringify(payload),
          new Date().toISOString(),
        );
      this.touch(task.id, 'review_required');
      return this.get(task.id);
    });
  }
  review(taskId: string, revision: number, accepted: boolean, note: string) {
    const task = this.get(taskId);
    if (task.revision !== revision)
      fail('VERSION_CONFLICT', 'Task changed after the reviewed revision.');
    if (task.status !== 'review_required')
      fail('INVALID_REQUEST', 'Only submitted work is ready for review.');
    return this.transaction(() => {
      this.db
        .prepare('INSERT INTO task_reviews VALUES(?,?,?,?,?)')
        .run(taskId, revision, accepted ? 1 : 0, note, new Date().toISOString());
      this.touch(taskId, accepted ? 'accepted' : 'changes_requested');
      return this.get(taskId);
    });
  }
  private touch(id: string, status: string) {
    this.db
      .prepare('UPDATE tasks SET status=?,revision=revision+1,updated_at=? WHERE id=?')
      .run(status, new Date().toISOString(), id);
  }
}
