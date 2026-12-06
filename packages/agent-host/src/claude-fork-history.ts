import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

export type ForkHistoryMessage = {
  type: string;
  uuid: string;
  parent_tool_use_id?: string | null;
  message: { role?: string; content?: string | Array<{ type: string }> };
};

/** SDK message reads omit old compaction epochs. Recover exact UUID boundaries
 * from the original transcript; SDK forkSession still owns copying/remapping it.
 * Keep only boundary metadata, not tool output, images or prompt text in memory.
 */
export async function findClaudeHistoryFile(sessionId: string, configurationDirectory?:string): Promise<string | undefined> {
  if (!/^[a-f0-9-]{36}$/i.test(sessionId)) return;
  const projects = path.join(configurationDirectory ?? (process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')), 'projects');
  const files: string[] = [];
  for (const entry of await fs.readdir(projects, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(projects, entry.name, sessionId + '.jsonl');
    try { if ((await fs.lstat(file)).isFile()) files.push(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  // Never choose between two different transcripts with the same session ID.
  return files.length === 1 ? files[0] : undefined;
}

export async function claudeHistoryAtMessage(sessionId: string, messageId: string, boundary?: 'after'): Promise<ForkHistoryMessage[]> {
  const file=await findClaudeHistoryFile(sessionId);
  if(!file)return [];
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const rows:unknown[]=[];
  try { for await(const line of lines){ if(line.trim()){
    const entry=JSON.parse(line),content=entry.message?.content;
    rows.push({type:entry.type,uuid:entry.uuid,parentUuid:entry.parentUuid,sessionId:entry.sessionId,isMeta:entry.isMeta,
      isSidechain:entry.isSidechain,teamName:entry.teamName,parent_tool_use_id:entry.parent_tool_use_id,
      message:{role:entry.message?.role,content:typeof content==='string'?'':Array.isArray(content)?content.map(block=>({type:block?.type})):undefined}});
  }if(rows.length>100000)throw new Error('Unavailable history'); } }
  finally {lines.close();stream.destroy();}
  return claudeHistoryFromEntries(sessionId,messageId,rows,boundary);
}

/** The fork store has already parsed these entries once. Reuse its immutable
 * objects for old exact anchors instead of reading the entire transcript again. */
export function claudeHistoryFromEntries(sessionId:string,messageId:string,rows:Iterable<unknown>,boundary?:'after'):ForkHistoryMessage[]{
  type Entry = { uuid: string; parent: string | null; visible?: ForkHistoryMessage; input: boolean };
  const entries = new Map<string, Entry>();
  let count = 0;
  for (const raw of rows) {
      if (++count > 100000) throw new Error('Unavailable history');
      if(!raw||typeof raw!=='object')continue;
      const entry = raw as Record<string,any>;
      if (entry.isSidechain || entry.teamName || typeof entry.uuid !== 'string'
        || entry.sessionId && entry.sessionId !== sessionId) continue;
      if (entries.has(entry.uuid)) throw new Error('Ambiguous message');
      const content = entry.message?.content;
      const visible: ForkHistoryMessage | undefined = !entry.isMeta && ['user', 'assistant', 'system'].includes(entry.type)
        ? { type: entry.type, uuid: entry.uuid, parent_tool_use_id: entry.parent_tool_use_id,
        message: { role: entry.message?.role, content: typeof content === 'string' ? ''
          : Array.isArray(content) ? content.map(block => ({ type: block?.type })) : undefined } } : undefined;
      entries.set(entry.uuid, { uuid: entry.uuid, parent: entry.parentUuid ?? null, visible,
        input: !!visible && entry.type === 'user' && entry.parent_tool_use_id == null && entry.message?.role === 'user'
          && (typeof content === 'string' || Array.isArray(content) && content.some(block => block?.type !== 'tool_result')) });
  }
  const anchor = entries.get(messageId);
  if (!anchor?.input) return [];
  let endpoint = anchor;
  if (boundary === 'after') {
    const children = new Map<string, Entry[]>();
    for (const entry of entries.values()) if (entry.parent) {
      const siblings = children.get(entry.parent) ?? [];
      siblings.push(entry); children.set(entry.parent, siblings);
    }
    const candidates = new Map<string, Entry>();
    const pending = [{ entry: anchor, retained: anchor }], seen = new Set<string>();
    while (pending.length) {
      const { entry, retained } = pending.pop()!;
      if (seen.has(entry.uuid)) throw new Error('Cyclic history');
      seen.add(entry.uuid);
      const next = children.get(entry.uuid) ?? [];
      if (!next.length) candidates.set(retained.uuid, retained);
      for (const child of next) {
        // A new independent input belongs to the next turn. Its parent is the
        // exact end of this turn, even when unrelated branches appear nearby.
        if (child.input) candidates.set(retained.uuid, retained);
        else pending.push({ entry: child, retained: child.visible ? child : retained });
      }
    }
    if (candidates.size !== 1) return [];
    endpoint = [...candidates.values()][0];
  }
  const chain: ForkHistoryMessage[] = [], visited = new Set<string>();
  let entry: Entry | undefined = endpoint;
  while (entry) {
    if (visited.has(entry.uuid)) throw new Error('Cyclic history');
    visited.add(entry.uuid);
    if (entry.visible) chain.push(entry.visible);
    if (!entry.parent) break;
    entry = entries.get(entry.parent);
    if (!entry) return [];
  }
  return chain.reverse();
}
