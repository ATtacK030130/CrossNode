import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { fail, id, publicError } from '../../contracts/src/index.ts';
import { trashProcedures, type TrashClearResult, type TrashItem, type TrashKind } from './trash-contracts.ts';

type Tab = 'archived' | 'deleted';
type Key = { id: string; stamp: string };
const cursorSchema = z.object({
  project_id: id, tab: z.enum(['archived', 'deleted']),
  kind: z.enum(['agent', 'team']), id, stamp: z.string().min(1),
}).strict();

type PurgeHandler = {
  purge: (input: unknown) => { id: string; purged: true } | Promise<{ id: string; purged: true }>;
};

/** Metadata-only archive/trash view. Purge authority remains with each conversation service. */
export class Trash {
  private readonly db: DatabaseSync;
  private readonly conversations: PurgeHandler;
  constructor(
    db: DatabaseSync,
    conversations: PurgeHandler,
  ) {
    this.db = db;
    this.conversations = conversations;
  }

  private keys(projectId: string, tab: Tab, before?: Key) {
    const column = tab === 'archived' ? 'archived_at' : 'deleted_at';
    const values = [projectId];
    let where = `project_id=? AND sidecar_of IS NULL AND ${column} IS NOT NULL`;
    if (tab === 'archived') where += ' AND deleted_at IS NULL';
    if (before) {
      where += ` AND (${column},id)<(?,?)`;
      values.push(before.stamp, before.id);
    }
    return { sql: `SELECT 'agent' AS kind,id,${column} AS stamp FROM conversations WHERE ${where}`, values };
  }

  private cursor(value: string, projectId: string, tab: Tab): Key {
    let decoded: z.infer<typeof cursorSchema>;
    try { decoded = cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))); }
    catch { fail('INVALID_CURSOR', 'Invalid archive/trash cursor. Reload the list.'); }
    if (decoded.project_id !== projectId || decoded.tab !== tab || decoded.kind !== 'agent')
      fail('INVALID_CURSOR', 'This cursor belongs to another project or tab. Reload the list.');
    const column = tab === 'archived' ? 'archived_at' : 'deleted_at';
    const current = this.db.prepare(`SELECT ${column} AS stamp FROM conversations WHERE project_id=? AND id=? AND sidecar_of IS NULL` +
      (tab === 'archived' ? ' AND deleted_at IS NULL' : '')).get(projectId, decoded.id);
    if (!current || current.stamp !== decoded.stamp)
      fail('INVALID_CURSOR', 'This conversation has left or moved within the list. Reload the list.');
    return { id: decoded.id, stamp: decoded.stamp };
  }

  list(input: unknown): { items: TrashItem[]; next_cursor: string | null } {
    const args = trashProcedures['trash.list'].parse(input);
    const before = args.before ? this.cursor(args.before, args.project_id, args.tab) : undefined;
    const keys = this.keys(args.project_id, args.tab, before);
    // Limit the page before joining display metadata; history and grants are never hydrated.
    const rows = this.db.prepare(`WITH page AS MATERIALIZED (
      ${keys.sql} ORDER BY stamp DESC,kind DESC,id DESC LIMIT ?
    ), metadata AS (
      SELECT page.kind,c.id,c.project_id,c.title,
        COALESCE(json_extract(p.config_json,'$.name'),c.agent_profile_id) AS agent_name,
        CASE COALESCE(s.status,t.status,'empty') WHEN 'succeeded' THEN 'idle' ELSE COALESCE(s.status,t.status,'empty') END AS status,
        c.archived_at,c.deleted_at,c.revision,page.stamp
      FROM page JOIN conversations c ON page.kind='agent' AND c.id=page.id
      LEFT JOIN agent_profiles p ON p.id=c.agent_profile_id
      LEFT JOIN conversation_branch_heads h ON h.conversation_id=c.id
      LEFT JOIN conversation_branches b ON b.id=h.branch_id
      LEFT JOIN conversation_turns t ON t.id=CASE WHEN h.branch_id IS NOT NULL
        THEN json_extract(b.path_json,'$[#-1]')
        ELSE (SELECT id FROM conversation_turns WHERE conversation_id=c.id ORDER BY sequence DESC LIMIT 1) END
      LEFT JOIN agent_sessions s ON s.id=t.id
    ) SELECT * FROM metadata ORDER BY stamp DESC,kind DESC,id DESC`).all(...keys.values, args.limit + 1);
    const visible = rows.slice(0, args.limit);
    const items: TrashItem[] = visible.map(row => ({
      kind: row.kind as TrashKind, id: String(row.id), project_id: String(row.project_id),
      title: String(row.title), agent_name: String(row.agent_name ?? ''), status: String(row.status),
      archived_at: row.archived_at === null ? null : String(row.archived_at),
      deleted_at: row.deleted_at === null ? null : String(row.deleted_at), revision: Number(row.revision),
    }));
    const last = visible.at(-1);
    return { items, next_cursor: rows.length > args.limit && last
      ? Buffer.from(JSON.stringify({ project_id: args.project_id, tab: args.tab,
        kind: last.kind, id: last.id, stamp: last.stamp })).toString('base64url') : null };
  }

  count(input: unknown): { archived: number; deleted: number } {
    const args = trashProcedures['trash.count'].parse(input);
    const archived = this.keys(args.project_id, 'archived'), deleted = this.keys(args.project_id, 'deleted');
    const row = this.db.prepare(`SELECT
      (SELECT COUNT(*) FROM (${archived.sql})) AS archived,
      (SELECT COUNT(*) FROM (${deleted.sql})) AS deleted`).get(...archived.values, ...deleted.values)!;
    return { archived: Number(row.archived), deleted: Number(row.deleted) };
  }

  async clear(input: unknown): Promise<TrashClearResult> {
    const args = trashProcedures['trash.clear'].parse(input);
    const result: TrashClearResult = { deleted: 0, remaining: 0, skipped: [] };
    let before: Key | undefined;
    for (;;) {
      const keys = this.keys(args.project_id, 'deleted', before);
      const batch = this.db.prepare(keys.sql + ' ORDER BY stamp DESC,kind DESC,id DESC LIMIT 100').all(...keys.values);
      if (!batch.length) break;
      for (const row of batch) {
        const conversationId = String(row.id);
        before = { id: conversationId, stamp: String(row.stamp) };
        // Reread immediately before each purge: earlier attempts may yield or change another item.
        const current = this.db.prepare(
          'SELECT revision FROM conversations WHERE project_id=? AND id=? AND deleted_at IS NOT NULL AND sidecar_of IS NULL')

          .get(args.project_id, conversationId);
        if (!current) continue;
        try {
          await this.conversations.purge({ conversation_id: conversationId, expected_revision: Number(current.revision) });
          result.deleted++;
        } catch (error) {
          result.skipped.push({ kind: 'agent', conversation_id: conversationId, reason: publicError(error).code });
        }
      }
    }
    result.remaining = this.count({ project_id: args.project_id }).deleted;
    return result;
  }
}
