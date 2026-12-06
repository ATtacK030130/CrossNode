import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Dashboard } from '../packages/coordinator/src/dashboard.ts';

const at = (second: number) => `2026-11-03T05:00:${String(second).padStart(2, '0')}.000Z`;
function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,node_id TEXT,provider TEXT,status TEXT,native_session_id TEXT,agent_profile_json TEXT,request_json TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)').run('s','p','remote','claude','failed','native',null,'{}');
  const ports = { project: () => {}, conversation: () => { throw Error('unused'); }, teamConversation: () => { throw Error('unused'); }, profile: () => { throw Error('unused'); } };
  new Dashboard(db, ports);
  const quota = { value: { status: 'available', windows: [{ id: 'five_hour', unit: 'percent', used_percent: 100 }] }, observed_at: at(20), received_at: at(20) };
  const damaged = { model: '<synthetic>', native_session_id: 'native', context: { value: { quality: 'reported', used_tokens: 0, window_tokens: 1000000, used_percent: 0 }, observed_at: at(20), received_at: at(20) }, quota };
  db.prepare('INSERT INTO dashboard_sessions VALUES(?,?,?,?,?)').run('s','p',1,JSON.stringify(damaged),at(20));
  const event = (native: object, second: number, kind = 'native.event') => db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)').run('s',kind,JSON.stringify({native:{session_id:'native',...native}}),at(second));
  const normal = (used = 827161, extra = {}) => ({ type:'assistant',message:{model:'claude-opus-5-5',usage:{input_tokens:used,cache_read_input_tokens:0,cache_creation_input_tokens:0}},...extra });
  const error = () => ({type:'assistant',error:'rate_limit',message:{model:'<synthetic>',usage:{input_tokens:0,cache_read_input_tokens:0,cache_creation_input_tokens:0}}});
  const result = () => ({type:'result',modelUsage:{'claude-opus-5-5':{contextWindow:1000000}}});
  const open = () => new Dashboard(db,ports);
  const get = () => open().get({project_id:'p',session_id:'s'});
  return { db, event, normal, error, result, open, get, quota };
}

test('startup repairs synthetic-error snapshots from same-session numeric evidence without rewriting history', t => {
  const f=fixture(t); f.event(f.normal(),18);
  f.event(f.normal(0,{is_error:true}),19);
  f.event(f.error(),20); f.event(f.result(),21,'turn.finished');
  const history=JSON.stringify(f.db.prepare('SELECT * FROM session_events').all());
  const s=f.get();
  assert.equal(s.model,'claude-opus-5-5'); assert.equal(s.context.used_tokens,827161);
  assert.equal(s.context.window_tokens,1000000); assert.equal(s.context.used_percent,82.7161);
  assert.equal(s.context.observed_at,at(18)); assert.equal(s.context.stale,true);
  assert.equal(s.quota.windows[0].used_percent,100); assert.equal(s.speed.tokens_per_second,null);
  assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM session_events').all()),history);
  assert.equal(f.db.prepare('SELECT status FROM agent_sessions WHERE id=?').get('s')?.status,'failed');
  const revision=s.revision; assert.equal(f.get().revision,revision,'repair is idempotent');
});

test('unknown capacity is not inferred from the corrupted snapshot; valid zero remains valid', t => {
  const f=fixture(t); f.event(f.normal(0),18); f.event(f.error(),20);
  const s=f.get(); assert.equal(s.context.used_tokens,0); assert.equal(s.context.window_tokens,null);
  assert.equal(s.context.used_percent,null); assert.equal(s.context.quality,'reported');
});

test('repair never borrows child or other native contexts and stops at compaction', t => {
  const f=fixture(t); f.event(f.normal(),10); f.event({type:'system',subtype:'compact_boundary'},15);
  f.event(f.normal(99,{parent_tool_use_id:'child'}),16);
  f.event(f.normal(88,{session_id:'another-native'}),17); f.event(f.error(),20); f.event(f.result(),21);
  const s=f.get(); assert.equal(s.context.used_tokens,null); assert.notEqual(s.model,'<synthetic>');
});

test('legacy remote synthetic updates are rejected and healthy snapshots are not migrated', t => {
  const f=fixture(t); f.event(f.normal(),18); f.event(f.error(),20); f.event(f.result(),21);
  const d=f.open();
  assert.equal(d.observe('s',{version:1,provider:'claude',model:'<synthetic>',native_session_id:'native',observed_at:at(25),context:{quality:'reported',used_tokens:0,window_tokens:1000000,used_percent:0}},at(25)),false);
  assert.equal(d.get({project_id:'p',session_id:'s'}).context.used_tokens,827161);
  assert.equal(d.observe('s',{version:1,provider:'claude',model:'claude-opus-5-5',native_session_id:'native',observed_at:at(26),context:{quality:'reported',used_tokens:0,window_tokens:1000000,used_percent:0}},at(26)),true);
  assert.equal(f.get().context.used_tokens,0); assert.equal(f.get().context.stale,false);
});
