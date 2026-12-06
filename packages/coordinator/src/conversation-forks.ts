import type { DatabaseSync } from 'node:sqlite';

export interface MaterializedFork {
  source_session_id: string;
  native_session_id: string;
  runtime_directory: string;
}

type Fork = {
  conversation_id: string;
  source_conversation_id: string;
  source_turn_id?: string | null;
  root_conversation_id: string;
  materialized_native_session_id?: string | null;
  materialized_runtime_directory?: string | null;
  materialized_source_session_id?: string | null;
};

/** Match Claude's source-title suffix convention, including renamed branches. */
export function forkTitle(sourceTitle: string) {
  const match = /^(.*) \(fork(?: (\d+))?\)$/.exec(sourceTitle);
  const suffix = match ? ` (fork ${Number(match[2] ?? '1') + 1})` : ' (fork)';
  return [...(match?.[1] ?? sourceTitle)].slice(0, 200 - suffix.length).join('') + suffix;
}

/** Root grouping is persisted separately from the immediate native-fork lineage. */
export class ConversationForks {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('SAVEPOINT conversation_fork_roots');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(conversation_forks)').all().map(row => row.name));
      if (!columns.has('root_conversation_id'))
        db.exec('ALTER TABLE conversation_forks ADD COLUMN root_conversation_id TEXT');
      if (!columns.has('materialized_native_session_id'))
        db.exec('ALTER TABLE conversation_forks ADD COLUMN materialized_native_session_id TEXT');
      if (!columns.has('materialized_runtime_directory'))
        db.exec('ALTER TABLE conversation_forks ADD COLUMN materialized_runtime_directory TEXT');
      if (!columns.has('materialized_source_session_id'))
        db.exec('ALTER TABLE conversation_forks ADD COLUMN materialized_source_session_id TEXT');
      const pending = db.prepare(`SELECT conversation_id FROM conversation_forks
        WHERE root_conversation_id IS NULL ORDER BY created_at,rowid`).all();
      if (pending.length) {
        // Compare against the old title snapshot before migrating parent and child.
        const titles = new Map(db.prepare('SELECT id,title FROM conversations').all()
          .map(row => [String(row.id), String(row.title)]));
        const parents = new Map(db.prepare('SELECT conversation_id,source_conversation_id FROM conversation_forks').all()
          .map(row => [String(row.conversation_id), String(row.source_conversation_id)]));
        const roots = new Map<string, string>(), migratedTitles = new Map<string, string>();
        const rootFor = (id: string) => {
          const path: string[] = [];
          let current = id;
          while (parents.has(current) && !roots.has(current)) {
            path.push(current);
            current = parents.get(current)!;
          }
          const root = roots.get(current) ?? current;
          for (const ancestor of path.reverse()) {
            roots.set(ancestor, root);
            const title = titles.get(ancestor), parent = parents.get(ancestor)!;
            const parentTitle = titles.get(parent);
            if (title === undefined) continue;
            const oldDefault = parentTitle === undefined ? undefined : [...(parentTitle + ' · 分支')].slice(0, 200).join('');
            migratedTitles.set(ancestor, title === oldDefault
              ? forkTitle(migratedTitles.get(parent) ?? parentTitle!) : title);
          }
          return root;
        };
        for (const row of pending) {
          const id = String(row.conversation_id), root = rootFor(id);
          db.prepare('UPDATE conversation_forks SET root_conversation_id=? WHERE conversation_id=?').run(root, id);
          const title = migratedTitles.get(id);
          if (title !== undefined && title !== titles.get(id))
            db.prepare('UPDATE conversations SET title=?,revision=revision+1 WHERE id=?').run(title, id);
        }
      }
      db.exec(`CREATE INDEX IF NOT EXISTS conversation_forks_root ON conversation_forks(root_conversation_id);
        CREATE INDEX IF NOT EXISTS conversation_forks_parent ON conversation_forks(source_conversation_id);`);
      db.exec('RELEASE conversation_fork_roots');
    } catch (error) {
      db.exec('ROLLBACK TO conversation_fork_roots');
      db.exec('RELEASE conversation_fork_roots');
      throw error;
    }
  }

  get(id: string): Fork | null {
    return this.db.prepare('SELECT * FROM conversation_forks WHERE conversation_id=?').get(id) as Fork | undefined ?? null;
  }

  materialized(id: string): MaterializedFork | null {
    const row = this.get(id);
    if (
      typeof row?.materialized_native_session_id === 'string' &&
      row.materialized_native_session_id.length > 0 &&
      typeof row.materialized_runtime_directory === 'string' &&
      row.materialized_runtime_directory.length > 0 &&
      typeof row.materialized_source_session_id === 'string' &&
      row.materialized_source_session_id.length > 0
    ) {
      return {
        source_session_id: row.materialized_source_session_id,
        native_session_id: row.materialized_native_session_id,
        runtime_directory: row.materialized_runtime_directory,
      };
    }
    return null;
  }

}
