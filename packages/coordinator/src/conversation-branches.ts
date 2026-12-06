import type { DatabaseSync } from 'node:sqlite';
import { fail } from '../../contracts/src/index.ts';
import { hash } from '../../p0-host/src/hash.ts';

export const originalConversationBranchId = (chat: string) => 'branch-original-'+hash(chat).slice(7,39);

/** The sole original branch may materialize an older implicit path without
 * changing its owner. A real fork, changed path or newer turn is never equivalent. */
export function isOriginalBranchMaterialization(db: DatabaseSync, chat: string, branchId: string, lastTurn: string): boolean {
  if (branchId !== originalConversationBranchId(chat)) return false;
  const branch = db.prepare('SELECT parent_branch_id,source_turn_id,path_json FROM conversation_branches WHERE id=? AND conversation_id=?').get(branchId,chat);
  if (!branch || branch.parent_branch_id !== null || branch.source_turn_id !== null ||
      Number(db.prepare('SELECT COUNT(*) AS n FROM conversation_branches WHERE conversation_id=?').get(chat)!.n) !== 1) return false;
  const implicit = db.prepare('SELECT id FROM conversation_turns WHERE conversation_id=? ORDER BY sequence').all(chat).map(row=>String(row.id));
  return implicit.at(-1) === lastTurn && JSON.stringify(implicit) === JSON.stringify(JSON.parse(String(branch.path_json)));
}

export interface ConversationBranch {
  id: string;
  conversation_id: string;
  parent_branch_id: string | null;
  source_turn_id: string | null;
  created_at: string;
  title: string;
  current: boolean;
  turn_count: number;
}

/** Paths reference immutable turns; a version never copies or erases execution history. */
export class ConversationBranches {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_branches(
      id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,parent_branch_id TEXT,source_turn_id TEXT,
      path_json TEXT NOT NULL,title TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS conversation_branches_chat ON conversation_branches(conversation_id,created_at,id);
      CREATE TABLE IF NOT EXISTS conversation_branch_heads(conversation_id TEXT PRIMARY KEY,branch_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_resends(
      id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,key TEXT NOT NULL,request_hash TEXT NOT NULL,
      request_json TEXT NOT NULL,branch_id TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(conversation_id,key));`);
  }
  currentId(chat: string): string | null {
    const row = this.db.prepare('SELECT branch_id FROM conversation_branch_heads WHERE conversation_id=?').get(chat);
    return row ? String(row.branch_id) : null;
  }
  ids(chat: string): string[] {
    const current = this.currentId(chat);
    return current
      ? JSON.parse(String(this.db.prepare('SELECT path_json FROM conversation_branches WHERE id=? AND conversation_id=?').get(current,chat)!.path_json))
      : this.db.prepare('SELECT id FROM conversation_turns WHERE conversation_id=? ORDER BY sequence').all(chat).map(row => String(row.id));
  }
  list(chat: string): ConversationBranch[] {
    const current = this.currentId(chat);
    return this.db.prepare('SELECT * FROM conversation_branches WHERE conversation_id=? ORDER BY CASE WHEN parent_branch_id IS NULL THEN 0 ELSE 1 END,rowid').all(chat).map(row => ({
      id:String(row.id),conversation_id:chat,parent_branch_id:row.parent_branch_id ? String(row.parent_branch_id):null,
      source_turn_id:row.source_turn_id ? String(row.source_turn_id):null,created_at:String(row.created_at),title:String(row.title),
      current:row.id===current,turn_count:JSON.parse(String(row.path_json)).length,
    }));
  }
  count(chat: string): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM conversation_branches WHERE conversation_id=?').get(chat)!.n);
  }
  ensure(chat: string): string {
    const existing = this.currentId(chat);
    if (existing) return existing;
    const id=originalConversationBranchId(chat), path=this.ids(chat);
    this.db.prepare('INSERT INTO conversation_branches VALUES(?,?,NULL,NULL,?,?,?)')
      .run(id,chat,JSON.stringify(path),'原始版本',new Date().toISOString());
    this.db.prepare('INSERT INTO conversation_branch_heads VALUES(?,?)').run(chat,id);
    return id;
  }
  fork(chat: string, source: string, prefix: string[], attempt: string, title: string): string {
    const parent=this.ensure(chat), id='branch-'+hash(attempt).slice(7,47);
    this.db.prepare('INSERT INTO conversation_branches VALUES(?,?,?,?,?,?,?)')
      .run(id,chat,parent,source,JSON.stringify(prefix),[...title].slice(0,60).join('')||'编辑后的版本',new Date().toISOString());
    this.db.prepare('UPDATE conversation_branch_heads SET branch_id=? WHERE conversation_id=?').run(id,chat);
    return id;
  }
  append(chat: string, turn: string) {
    const current=this.currentId(chat);
    if (!current) return;
    const ids=this.ids(chat);
    if (!ids.includes(turn)) this.db.prepare('UPDATE conversation_branches SET path_json=? WHERE id=?').run(JSON.stringify([...ids,turn]),current);
  }
  select(chat: string, branch: string) {
    if (!this.db.prepare('SELECT 1 FROM conversation_branches WHERE id=? AND conversation_id=?').get(branch,chat))
      fail('SCOPE_DENIED','此版本不属于当前会话。');
    this.db.prepare('UPDATE conversation_branch_heads SET branch_id=? WHERE conversation_id=?').run(branch,chat);
  }
}
