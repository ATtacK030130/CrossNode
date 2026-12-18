import type { DatabaseSync, StatementSync } from 'node:sqlite';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fail } from '../../contracts/src/index.ts';

let diffModule: typeof import('diff') | undefined;
function loadDiff(): typeof import('diff') {
  return (diffModule ??= createRequire(import.meta.url)('diff') as typeof import('diff'));
}
import { hash } from '../../p0-host/src/hash.ts';
import type { Host } from '../../p0-host/src/host.ts';

type Rec = Record<string, any>;
const rec = (value: unknown): value is Rec => !!value && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const parse = (value: unknown): any => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
};
const toolName = (value: unknown) => str(value).replace(/^mcp__crossnode__|^crossnode__|^crossnode_/, '');

export interface ChangeSession { id: string; member_id?: string }
export interface ConversationChangedFile {
  id: string;
  path: string;
  node_id: string;
  additions: number | null;
  deletions: number | null;
  kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
  session_ids: string[];
  operation_ids: string[];
  restorable: boolean;
  restored?: boolean;
}
export interface ConversationFileChange {
  id: string;
  session_id: string;
  diff: string | null;
  diff_truncated: boolean;
  diff_scope: 'file' | 'fragment';
  operation_id: string | null;
  restorable: boolean;
  restored?: boolean;
  source: 'host' | 'codex' | 'claude' | 'dsh';
  operation_status?: string;
  created_at: string;
}
interface Evidence extends ConversationFileChange {
  path: string;
  node_id: string;
  additions: number | null;
  deletions: number | null;
  kind: ConversationChangedFile['kind'];
}
// Full patches remain in SQLite; the polling cache only needs their counts and identity.
type CachedEvidence = Omit<Evidence, 'diff'> & { hasDiff: boolean };
export interface ConversationChangesSummary {
  additions: number | null;
  deletions: number | null;
  files: ConversationChangedFile[];
  members: Array<{ member_id: string; additions: number | null; deletions: number | null; files: ConversationChangedFile[] }>;
}
export interface ConversationChangeDetail { file: ConversationChangedFile; changes: ConversationFileChange[] }
interface NativeCall { name: string; input: Rec }
interface SessionState {
  projectId: string;
  cursor: number;
  calls: Map<string, NativeCall>;
  results: Map<string, { content: unknown; error: boolean; output: unknown; created_at: string }>;
  changes: Map<string, CachedEvidence>;
  hostVersions: Map<string, string>;
}
const total = (files: Array<{ additions: number | null; deletions: number | null }>, key: 'additions' | 'deletions') =>
  files.some(file => file[key] === null) ? null : files.reduce((sum, file) => sum + file[key]!, 0);
function stats(diff: string | null) {
  if (diff === null) return { additions: null, deletions: null };
  if (!diff.trim()) return {additions:0,deletions:0};
  try {
    const patches = loadDiff().parsePatch(diff);
    if (!patches.some(patch => patch.hunks.length)) return { additions: null, deletions: null };
    let additions = 0, deletions = 0;
    for (const patch of patches) for (const hunk of patch.hunks) for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++;
      if (line.startsWith('-')) deletions++;
    }
    return { additions, deletions };
  } catch { return { additions: null, deletions: null }; }
}
function structuredDiff(path: string, patches: unknown): string | null {
  if (!Array.isArray(patches) || !patches.length) return null;
  if (!patches.every(patch => rec(patch) && ['oldStart','oldLines','newStart','newLines'].every(key => Number.isInteger(patch[key])) && Array.isArray(patch.lines) && patch.lines.every((line: unknown) => typeof line === 'string'))) return null;
  return `--- ${path}\n+++ ${path}\n` + patches.map(patch =>
    `@@ -${patch.oldStart},${patch.oldLines} +${patch.newStart},${patch.newLines} @@\n${patch.lines.join('\n')}\n`).join('');
}
function nativeEdit(call: NativeCall, rawOutput: unknown): Pick<Evidence, 'path' | 'diff' | 'diff_scope' | 'kind'> | null {
  const output = parse(rawOutput), data: Rec = rec(output) ? output : {};
  if (data.staged === true || data.is_error === true || data.isError === true || data.error) return null;
  const name = call.name.toLowerCase(), input = call.input;
  if (!['edit', 'write', 'multiedit', 'edit_file', 'write_file', 'editfile', 'writefile','str_replace_editor'].includes(name)) return null;
  if(name==='str_replace_editor'&&!['create','str_replace','insert'].includes(input.command))return null;
  const path = str(data.filePath) || str(data.path) || str(input.file_path) || str(input.path);
  if (!path) return null;
  if(Array.isArray(data.diffs)) {
    const patches=data.diffs.filter((part:unknown)=>rec(part)&&typeof part.oldText==='string'&&typeof part.newText==='string');
    if(patches.length===data.diffs.length&&patches.length)
      return {path,diff:patches.map((part:Rec)=>loadDiff().createTwoFilesPatch(path,path,part.oldText,part.newText)).join('\n'),diff_scope:'fragment',kind:data.operation==='create'?'added':'modified'};
    if(data.operation==='create'&&typeof input.content==='string')
      return {path,diff:loadDiff().createTwoFilesPatch(path,path,'',input.content),diff_scope:'file',kind:'added'};
    if(data.operation==='update'&&data.diffs.length===0)return {path,diff:'',diff_scope:'file',kind:'modified'};
  }
  if(name==='str_replace_editor')return {path,diff:null,diff_scope:'fragment',kind:input.command==='create'?'added':'modified'};
  const full = structuredDiff(path, data.structuredPatch) || str(data.diff) || null;
  if (full) return { path, diff: full, diff_scope: 'file', kind: data.type === 'create' ? 'added' : 'modified' };
  if (name.includes('write')) {
    const after = typeof data.content === 'string' ? data.content : input.content;
    if (typeof after === 'string' && (typeof data.originalFile === 'string' || data.type === 'create'))
      return {path, diff:loadDiff().createTwoFilesPatch(path,path,data.type === 'create' ? '' : data.originalFile,after),diff_scope:'file',kind:data.type === 'create'?'added':'modified'};
    return {path,diff:null,diff_scope:'file',kind:'unknown'};
  }
  // An Edit request contains an exact replacement fragment, not the full file.
  // replace_all requires the provider's resulting patch to know its multiplicity.
  if (input.replace_all === true || data.replaceAll === true || name === 'multiedit')
    return {path,diff:null,diff_scope:'fragment',kind:'modified'};
  const before = typeof data.oldString === 'string' ? data.oldString : input.old_string ?? input.old_text;
  const after = typeof data.newString === 'string' ? data.newString : input.new_string ?? input.new_text;
  return {path,diff:typeof before === 'string' && typeof after === 'string' ? loadDiff().createTwoFilesPatch(path,path,before,after) : null,diff_scope:'fragment',kind:'modified'};
}

/** File attribution uses owned operations and provider receipts, never the project's Git dirt. */
export class ConversationChanges {
  private states = new Map<string, SessionState>();
  private readonly syncedRoots = new Map<string, string>();
  private db: DatabaseSync;
  private host: (projectId: string) => Host;
  private upsertChangeRootStmt?: StatementSync;
  private upsertCheckoutRootStmt?: StatementSync;
  private selectRootStmt?: StatementSync;
  private selectCheckoutRootsStmt?: StatementSync;
  private selectSessionStmt?: StatementSync;
  private selectSavedChangesStmt?: StatementSync;
  private selectEventsStmt?: StatementSync;
  constructor(db: DatabaseSync, host: (projectId: string) => Host) {
    this.db=db;this.host=host;
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_file_changes(session_id TEXT NOT NULL,change_id TEXT NOT NULL,payload_json TEXT NOT NULL,PRIMARY KEY(session_id,change_id));
      CREATE TABLE IF NOT EXISTS conversation_change_roots(project_id TEXT PRIMARY KEY,node_id TEXT NOT NULL,root TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_checkout_roots(project_id TEXT NOT NULL,checkout_id TEXT NOT NULL,node_id TEXT NOT NULL,root TEXT NOT NULL,PRIMARY KEY(project_id,checkout_id));
      CREATE TRIGGER IF NOT EXISTS conversation_file_changes_cleanup AFTER DELETE ON agent_sessions
      BEGIN DELETE FROM conversation_file_changes WHERE session_id=OLD.id; END;`);
  }
  release(projectId?: string) {
    if(!projectId){this.states.clear();this.syncedRoots.clear();}
    else{
      this.syncedRoots.delete(projectId);
      for(const [id,state] of this.states)if(state.projectId===projectId)this.states.delete(id);
    }
  }
  releaseSessions(sessionIds: string[]) {
    for(const id of sessionIds)this.states.delete(id);
  }
  summary(projectId: string, sessions: ChangeSession[], sessionId?: string): ConversationChangesSummary {
    const selected = this.selected(sessions, sessionId);
    const changes = this.collect(projectId, selected);
    const files = this.files(changes);
    const members = [...new Set(selected.flatMap(session => session.member_id ? [session.member_id] : []))].map(member_id => {
      const owned = new Set(selected.filter(session => session.member_id === member_id).map(session => session.id));
      const files = this.files(changes.filter(change => owned.has(change.session_id)));
      return {member_id,additions:total(files,'additions'),deletions:total(files,'deletions'),files};
    });
    return {additions:total(files,'additions'),deletions:total(files,'deletions'),files,members};
  }
  /** Batch per-session summaries in one collect pass for pre-hydrating conversation turn pages. */
  summariesBySession(projectId: string, sessions: ChangeSession[]): Map<string, ConversationChangesSummary> {
    const selected = this.selected(sessions);
    return this.summariesByGroups(
      projectId,
      selected.map((session) => ({ key: session.id, sessions: [session] })),
    );
  }
  /** Batch per-group summaries in one collect pass when a turn aggregates multiple sessions (e.g., Swarm workers). */
  summariesByGroups(
    projectId: string,
    groups: Array<{ key: string; sessions: ChangeSession[] }>,
  ): Map<string, ConversationChangesSummary> {
    const result = new Map<string, ConversationChangesSummary>();
    if (!groups.length) return result;
    const allSessions = this.selected(groups.flatMap((group) => group.sessions));
    const changes = allSessions.length ? this.collect(projectId, allSessions) : [];
    const grouped = new Map<string, CachedEvidence[]>();
    for (const change of changes) {
      const bucket = grouped.get(change.session_id);
      if (bucket) bucket.push(change);
      else grouped.set(change.session_id, [change]);
    }
    for (const group of groups) {
      const uniqueSessions = this.selected(group.sessions);
      const groupChanges = uniqueSessions.flatMap((session) => grouped.get(session.id) ?? []);
      const files = this.files(groupChanges);
      const members = [
        ...new Set(uniqueSessions.flatMap((session) => (session.member_id ? [session.member_id] : []))),
      ].map((member_id) => {
        const owned = new Set(
          uniqueSessions.filter((session) => session.member_id === member_id).map((session) => session.id),
        );
        const memberFiles = this.files(groupChanges.filter((change) => owned.has(change.session_id)));
        return {
          member_id,
          additions: total(memberFiles, 'additions'),
          deletions: total(memberFiles, 'deletions'),
          files: memberFiles,
        };
      });
      result.set(group.key, {
        additions: total(files, 'additions'),
        deletions: total(files, 'deletions'),
        files,
        members,
      });
    }
    return result;
  }
  detail(projectId: string, sessions: ChangeSession[], fileId: string, sessionId?: string): ConversationChangeDetail {
    const changes = this.collect(projectId,this.selected(sessions,sessionId));
    const file = this.files(changes).find(file => file.id === fileId);
    if (!file) fail('NOT_FOUND','This file is not part of the selected conversation changes.');
    const read=this.db.prepare('SELECT payload_json FROM conversation_file_changes WHERE session_id=? AND change_id=?');
    return {file,changes:changes.filter(change => this.fileId(change) === fileId).map(cached => {
      const {path,node_id,additions,deletions,kind,...change}=JSON.parse(String(read.get(cached.session_id,cached.id)!.payload_json)) as Evidence;
      return {...change,restorable:cached.restorable,restored:cached.restored};
    })};
  }
  /** Crossnode writes that can still be undone, newest first, so stacked edits unwind in order. */
  restorableOperations(projectId: string, sessions: ChangeSession[]): string[] {
    const changes = this.collect(projectId, this.selected(sessions)).filter(change => change.restorable && change.operation_id);
    const ordered = [...changes].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    return [...new Set(ordered.map(change => change.operation_id!))];
  }
  private selected(sessions: ChangeSession[], sessionId?: string) {
    if (sessionId && !sessions.some(session => session.id === sessionId)) fail('SCOPE_DENIED','The selected turn does not belong to this conversation.');
    return [...new Map(sessions.filter(session => !sessionId || session.id === sessionId).map(session => [session.id,session])).values()];
  }
  private fileId(change: Pick<Evidence,'node_id'|'path'>) { return 'file-' + hash(JSON.stringify([change.node_id,change.path])).slice(7,47); }
  private files(changes: CachedEvidence[]): ConversationChangedFile[] {
    const grouped = new Map<string,CachedEvidence[]>();
    for (const change of changes) {
      const key=this.fileId(change),existing=grouped.get(key);
      if(existing)existing.push(change);else grouped.set(key,[change]);
    }
    return [...grouped].map(([id,changes]) => ({id,path:changes[0].path,node_id:changes[0].node_id,
      additions:total(changes,'additions'),deletions:total(changes,'deletions'),kind:changes.length===1?changes[0].kind:'modified' as const,
      session_ids:[...new Set(changes.map(change=>change.session_id))],operation_ids:[...new Set(changes.flatMap(change=>change.operation_id?[change.operation_id]:[]))],restorable:changes.some(change=>change.restorable),restored:changes.every(change=>change.restored===true),
    })).sort((a,b)=>a.path.localeCompare(b.path)||a.node_id.localeCompare(b.node_id));
  }
  private collect(projectId: string, sessions: ChangeSession[]): CachedEvidence[] {
    let host: Host | undefined;
    try {host=this.host(projectId);} catch(error) {
      if (!['NOT_FOUND','PROJECT_CLOSED','PROJECT_UNAVAILABLE'].includes(String((error as {code?:string}).code))) throw error;
    }
    const available=host && !host.closed;
    if(host){
      const checkouts = host.checkouts.list();
      const signature = JSON.stringify([
        host.config.node_id,
        host.config.workspace.root,
        checkouts.map((checkout) => [checkout.checkout_id, checkout.code_root]),
      ]);
      if (this.syncedRoots.get(projectId) !== signature) {
        (this.upsertChangeRootStmt ??= this.db.prepare(
          'INSERT INTO conversation_change_roots VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET node_id=excluded.node_id,root=excluded.root WHERE node_id<>excluded.node_id OR root<>excluded.root',
        )).run(projectId,host.config.node_id,host.config.workspace.root);
        const upsertCheckout = (this.upsertCheckoutRootStmt ??= this.db.prepare(
          'INSERT INTO conversation_checkout_roots VALUES(?,?,?,?) ON CONFLICT(project_id,checkout_id) DO UPDATE SET node_id=excluded.node_id,root=excluded.root WHERE node_id<>excluded.node_id OR root<>excluded.root',
        ));
        for (const checkout of checkouts) {
          upsertCheckout.run(projectId,checkout.checkout_id,host.config.node_id,checkout.code_root);
        }
        this.syncedRoots.set(projectId, signature);
      }
    }
    const root=(this.selectRootStmt ??= this.db.prepare('SELECT node_id,root FROM conversation_change_roots WHERE project_id=?')).get(projectId);
    const checkoutRoots=(this.selectCheckoutRootsStmt ??= this.db.prepare('SELECT node_id,root FROM conversation_checkout_roots WHERE project_id=?')).all(projectId)
      .map(entry=>({node_id:String(entry.node_id),root:String(entry.root).replaceAll('\\','/')}))
      .sort((a,b)=>b.root.length-a.root.length);
    const normalizedPath=(change:Pick<Evidence,'path'|'node_id'>)=>{
      const value=change.path.replaceAll('\\','/');
      for (const candidate of checkoutRoots) {
        if (change.node_id !== candidate.node_id) continue;
        const flavor=/^[A-Za-z]:\//.test(candidate.root)||candidate.root.startsWith('//')?path.win32:path.posix;
        if(!flavor.isAbsolute(value))return value;
        const relative=flavor.relative(candidate.root,value).replaceAll('\\','/');
        if(relative&&!relative.startsWith('../')&&relative!=='..'&&!flavor.isAbsolute(relative))return relative;
      }
      if(!root||change.node_id!==root.node_id)return value;
      const rootPath=String(root.root).replaceAll('\\','/');
      const flavor=/^[A-Za-z]:\//.test(rootPath)||rootPath.startsWith('//')?path.win32:path.posix;
      if(!flavor.isAbsolute(value))return value;
      const relative=flavor.relative(rootPath,value).replaceAll('\\','/');
      return relative&&!relative.startsWith('../')&&relative!=='..'&&!flavor.isAbsolute(relative)?relative:value;
    };
    const restored=available&&host?new Set(host.store.db.prepare("SELECT json_extract(result_json,'$.restored_operation_id') id FROM operations WHERE tool='changes_restore' AND status='succeeded'").all().map(row=>String(row.id))):new Set<string>();
    const output: CachedEvidence[]=[];
    const selectSession = (this.selectSessionStmt ??= this.db.prepare('SELECT project_id,grant_id,provider,node_id FROM agent_sessions WHERE id=?'));
    const selectSavedChanges = (this.selectSavedChangesStmt ??= this.db.prepare('SELECT payload_json FROM conversation_file_changes WHERE session_id=?'));
    const selectEvents = (this.selectEventsStmt ??= this.db.prepare("SELECT seq,kind,payload_json,created_at FROM session_events WHERE session_id=? AND seq>? AND kind IN ('native','native.event','host.tool_result','tool.result','tool.call','assistant.message','assistant.tool_use') ORDER BY seq"));
    for (const session of sessions) {
      const row=selectSession.get(session.id);
      if (!row) {this.states.delete(session.id);continue;} // A rejected turn may never create an Agent session.
      if (row.project_id!==projectId) fail('SCOPE_DENIED','Change evidence belongs to a different project.');
      let state=this.states.get(session.id);
      if (!state) {
        state={projectId,cursor:0,calls:new Map(),results:new Map(),changes:new Map(),hostVersions:new Map()};
        for(const saved of selectSavedChanges.iterate(session.id)) {
          const {diff,...change}=JSON.parse(String(saved.payload_json)) as Evidence;
          state.changes.set(change.id,{...change,hasDiff:!!diff});
        }
        this.states.set(session.id,state);
      }
      for(const event of selectEvents.iterate(session.id,state.cursor)) {
        state.cursor=Number(event.seq);
        const payload=parse(event.payload_json);if(!rec(payload))continue;
        const created_at=String(event.created_at);
        if(event.kind==='host.tool_result'||event.kind==='tool.result') {
          const value=parse(payload.result); const data=rec(value?.data)?value.data:value;
          if(toolName(payload.tool)==='changes_apply' && data?.status==='succeeded')
            this.hostEvidence(state,session.id,String(host?.config.node_id??row.node_id),str(data.id)||str(data.operation_id),data.result??data,created_at,false);
        }
        if(payload.native || ['native','native.event'].includes(String(event.kind)))
          this.native(state,session.id,String(row.provider),String(row.node_id),payload.native??payload,created_at,'root');
      }
      if(available && host) {
        const operations=host.store.db.prepare("SELECT id,status,updated_at,created_at FROM operations o WHERE grant_id=? AND tool='changes_apply' AND (status='succeeded' OR EXISTS(SELECT 1 FROM file_changes f WHERE f.operation_id=o.id AND f.status='applied')) ORDER BY created_at,id").all(String(row.grant_id));
        for(const operation of operations) {
          const id=String(operation.id), version=String(operation.updated_at)+':'+String(operation.status);
          if(state.hostVersions.get(id)===version)continue;
          const result=host.store.localGet(id).result;
          const files=rec(result)&&Array.isArray(result.files)?result.files:[];
          const applied=operation.status==='succeeded'?files:host.store.changes(id).filter(file=>file.status==='applied').map(file=>
            files.find((detail:Rec)=>detail.path===file.path)??{path:String(file.path),before_hash:file.before_bytes===null?null:hash(Buffer.from(file.before_bytes as Uint8Array))});
          this.hostEvidence(state,session.id,host.config.node_id,id,{files:applied},String(operation.created_at),operation.status==='succeeded',String(operation.status));
          state.hostVersions.set(id,version);
        }
        const succeeded=new Set(operations.filter(operation=>operation.status==='succeeded').map(operation=>String(operation.id)));
        for(const change of state.changes.values()) if(change.source==='host') {
          const canRestore=!!change.operation_id&&succeeded.has(change.operation_id)&&!restored.has(change.operation_id);
          const wasRestored=!!change.operation_id&&restored.has(change.operation_id);
          if(change.restorable===canRestore&&change.restored===wasRestored)continue;
          change.restorable=canRestore;change.restored=wasRestored;
          this.db.prepare("UPDATE conversation_file_changes SET payload_json=json_set(payload_json,'$.restorable',json(?),'$.restored',json(?)) WHERE session_id=? AND change_id=?")
            .run(JSON.stringify(canRestore),JSON.stringify(wasRestored),session.id,change.id);
        }
      }
      for(const change of state.changes.values()) {
        // Backend opens every execution Host locally with Host.open(config).
        // Agent runtime "local" is the same machine; SSH node IDs remain distinct.
        const attributed={...change,node_id:change.source!=='host'&&change.node_id==='local'&&root?String(root.node_id):change.node_id};
        output.push({...attributed,path:normalizedPath(attributed),restorable:!!available&&change.restorable});
      }
    }
    return output.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
  }
  private saveEvidence(state:SessionState,change:Evidence) {
    const {diff,...metadata}=change;
    state.changes.set(change.id,{...metadata,hasDiff:!!diff});
    this.db.prepare('INSERT INTO conversation_file_changes VALUES(?,?,?) ON CONFLICT(session_id,change_id) DO UPDATE SET payload_json=excluded.payload_json WHERE payload_json<>excluded.payload_json')
      .run(change.session_id,change.id,JSON.stringify(change));
  }
  private hostEvidence(state:SessionState,session_id:string,node_id:string,operation_id:string,result:unknown,created_at:string,restorable:boolean,operation_status='succeeded') {
    if(!operation_id||!rec(result)||!Array.isArray(result.files))return;
    for(const file of result.files) {
      if(!rec(file)||typeof file.path!=='string')continue;
      // A revalidated same-content receipt has no backup to restore.
      if(typeof file.before_hash==='string' && file.before_hash===file.after_hash)continue;
      const id='host-'+hash(JSON.stringify([session_id,operation_id,file.path])).slice(7,47);
      const diff=typeof file.diff==='string'?file.diff:null;
      const counted=stats(diff);
      const count=(key:'additions'|'deletions')=>Number.isSafeInteger(file[key])&&file[key]>=0?file[key]:counted[key];
      const change:Evidence={id,session_id,node_id,path:file.path.replaceAll('\\','/'),operation_id,source:'host',created_at,diff,diff_scope:'file',diff_truncated:file.diff_truncated===true,
        additions:count('additions'),deletions:count('deletions'),kind:file.before_hash===null?'added':(file.deleted===true||file.after_hash===null)?'deleted':'modified',restorable,operation_status};
      const previous=state.changes.get(id);
      if(previous?.hasDiff&&!diff)continue;
      if(previous?.restored) {change.restored=true;change.restorable=false;}
      this.saveEvidence(state,change);
    }
  }
  private native(state:SessionState,session_id:string,provider:string,node_id:string,event:unknown,created_at:string,owner:string) {
    if(!rec(event))return;
    if(event.method==='crossnode/subagentEvent') {
      this.native(state,session_id,provider,node_id,event.params?.event,created_at,owner+'/'+str(event.params?.native_id));return;
    }
    if(provider==='codex') {
      const item=event.method==='item/completed'?event.params?.item:null;
      if(!rec(item)||item.type!=='fileChange'||!['completed','succeeded'].includes(str(item.status))||!Array.isArray(item.changes)||!str(item.id))return;
      for(const file of item.changes) {
        if(!rec(file)||!str(file.path))continue;
        const diff=typeof file.diff==='string'?file.diff:null;
        const id='native-'+hash(JSON.stringify([session_id,owner,item.id,file.path])).slice(7,47);
        const kind=typeof file.kind==='string'?file.kind:str(file.kind?.type);
        this.saveEvidence(state,{id,session_id,node_id,path:file.path.replaceAll('\\','/'),operation_id:null,source:'codex',created_at,diff,diff_scope:'file',diff_truncated:file.diff_truncated===true,
          ...stats(diff),kind:kind==='add'?'added':kind==='delete'?'deleted':file.kind?.move_path?'renamed':'modified',restorable:false});
      }
      return;
    }
    const saveCall=(id:string,name:string,input:unknown)=>{if(id)state.calls.set(owner+'/'+id,{name:toolName(name),input:rec(parse(input))?parse(input):{}});};
    const saveResult=(id:string,content:unknown,error:boolean,output:unknown)=>{if(id)state.results.set(owner+'/'+id,{content,error,output,created_at});};
    if(provider==='claude') {
      const blocks=Array.isArray(event.message?.content)?event.message.content:[];
      for(const block of blocks) {
        if(event.type==='assistant'&&block.type==='tool_use')saveCall(str(block.id),str(block.name),block.input);
        if(event.type==='user'&&block.type==='tool_result')saveResult(str(block.tool_use_id),block.content,block.is_error===true,event.tool_use_result??event.toolUseResult);
      }
    } else if(provider==='dsh') {
      const inner=event.method==='session.event'?event.params?.event:event;
      if(!rec(inner))return;
      if(inner.type==='tool/call')saveCall(str(inner.data?.callId),str(inner.data?.name),inner.data?.arguments);
      if(inner.type==='tool/result') {
        const message=inner.data?.message;
        saveResult(str(message?.toolCallId)||str(message?.source?.callId),message?.content,message?.isError===true,inner.data?.meta??inner.data?.result);
      }
      if(inner.type==='tool/ptc-dispatch') {
        saveCall(str(inner.data?.subCallId),str(inner.data?.name),inner.data?.arguments);
        saveResult(str(inner.data?.subCallId),inner.data?.content,inner.data?.isError===true,inner.data?.meta);
      }
    }
    for(const [key,result] of state.results) {
      const call=state.calls.get(key);if(!call)continue;
      state.results.delete(key);state.calls.delete(key);
      if(result.error)continue;
      const content=Array.isArray(result.content)?result.content.filter(rec).filter(part=>part.type==='text').map(part=>str(part.text)).join('\n'):result.content;
      const edit=nativeEdit(call,result.output??parse(content));if(!edit)continue;
      const id='native-'+hash(JSON.stringify([session_id,key,edit.path])).slice(7,47);
      const counts=stats(edit.diff);
      if(counts.additions===0&&counts.deletions===0&&edit.kind==='modified')continue;
      this.saveEvidence(state,{id,session_id,node_id,...edit,path:edit.path.replaceAll('\\','/'),operation_id:null,source:provider as 'claude'|'dsh',created_at:result.created_at,
        diff_truncated:false,...counts,restorable:false});
    }
  }
}
