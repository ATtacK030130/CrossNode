import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Dashboard } from '../packages/coordinator/src/dashboard.ts';
import { dashboardProcedures } from '../packages/coordinator/src/dashboard-contracts.ts';
import type { InitialConversationContext } from '../packages/coordinator/src/conversation-runtimes.ts';

const time = '2026-10-28T08:00:00.000Z';
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,node_id TEXT,provider TEXT,status TEXT,native_session_id TEXT,agent_profile_json TEXT,request_json TEXT);
    CREATE TABLE team_jobs(team_id TEXT,member_id TEXT,session_id TEXT,status TEXT,created_at TEXT);
    CREATE TABLE conversation_branch_heads(conversation_id TEXT,branch_id TEXT);
    CREATE TABLE conversation_branches(id TEXT,conversation_id TEXT,path_json TEXT);
    CREATE TABLE conversation_turns(id TEXT,conversation_id TEXT,sequence INTEGER,parent_session_id TEXT,context_reset INTEGER,context_json TEXT,kind TEXT);`);
  const profiles: Record<string, any> = { a: { id: 'a', name: 'A', provider: 'codex', model: 'model-a' }, b: { id: 'b', name: 'B', provider: 'codex', model: 'model-a' } };
  const chats: Record<string, any> = { chat: { id: 'chat', project_id: 'p', agent_profile_id: 'a', active_session_id: null, last_session_id: 's1', runtime_options: {}, agent_profile: profiles.a } };
  const team: any = { project_id: 'p', squad_snapshot: { supervisor_member_id: 'm1', members: [{ id: 'm1', agent_profile_id: 'a' }, { id: 'm2', agent_profile_id: 'b' }] }, members: [], run: { team_id: 'team' } };
  const ports = { project: (id: string) => { assert.ok(['p', 'q'].includes(id)); },
    conversation: (id: string) => chats[id], teamConversation: () => team, profile: (id: string) => profiles[id] };
  const service = new Dashboard(db, ports);
  const insert = (id: string, profile = 'a', project = 'p', native = 'native-' + id) => db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)')
    .run(id, project, 'local', 'codex', 'running', native, JSON.stringify({ profile_id: profile }), JSON.stringify({ model: 'model-a' }));
  insert('s1'); insert('s2', 'b'); insert('foreign', 'a', 'q');
  db.prepare('INSERT INTO team_jobs VALUES(?,?,?,?,?)').run('team', 'm1', 's1', 'running', time);
  db.prepare('INSERT INTO team_jobs VALUES(?,?,?,?,?)').run('team', 'm2', 's2', 'running', time);
  const update = (id: string, fields: object, observed_at = time) => service.observe(id, { version: 1, provider: 'codex', native_session_id: 'native-' + id, model: 'model-a', observed_at, ...fields }, observed_at);
  const get = (id = 's1', now = Date.parse(time)) => service.get({ project_id: 'p', session_id: id }, now);
  return { db, service, insert, update, get, chats, ports };
}
const context = (tokens: number) => ({ used_tokens: tokens, window_tokens: 200000, used_percent: tokens / 2000, quality: 'reported' });
const quota = (account_key?: string, used_percent = 25) => ({ status: 'available', ...(account_key ? { account_key } : {}),
  windows: [{ id: 'primary', unit: 'percent', used_percent, window_minutes: 300, resets_at: '2026-10-28T09:00:00.000Z' }] });

test('empty Claude dashboard reads only its selected initialized context without creating session rows',t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.ports.profile('a').provider='claude';f.chats.chat.last_session_id=null;
  let selected:InitialConversationContext|undefined={phase:'initializing',identity:'scope-one'};
  let calls=0;Object.assign(f.ports,{initialContext:(id:string)=>{assert.equal(id,'chat');calls++;return selected;}});
  const get=()=>f.service.get({project_id:'p',conversation_id:'chat'});
  const starting=get();assert.equal(starting.session_id,null);assert.equal(starting.context_phase,'initializing');
  assert.equal(starting.context.used_tokens,null);assert.equal(starting.speed.tokens_per_second,null);
  selected={phase:'initial',identity:'scope-one-native',reading:{context:{...context(5380),quality:'estimated'},observed_at:time,model:'actual-model'}};
  const initialized=get();assert.equal(initialized.context_phase,'initial');assert.equal(initialized.context.used_tokens,5380);
  assert.equal(initialized.context.window_tokens,200000);assert.equal(initialized.model,'actual-model');
  assert.equal(initialized.context.quality,'estimated');assert.equal(initialized.context.observed_at,time);
  selected={phase:'unavailable',identity:'scope-one-expired'};
  const expired=get();assert.equal(expired.context_phase,'unavailable');assert.equal(expired.context.used_tokens,null);
  assert.notEqual(expired.context_continuity,initialized.context_continuity);
  selected=undefined;const absent=get();assert.equal(absent.context_phase,'unavailable');assert.equal(absent.context.used_tokens,null);
  assert.notEqual(absent.context_continuity,initialized.context_continuity);
  assert.equal(calls,4);assert.equal(f.db.prepare('select count(*) n from agent_sessions').get()!.n,3);
  assert.equal(f.db.prepare('select count(*) n from dashboard_sessions').get()!.n,0);
});

test('initial context lookup is never used for an established conversation or another provider',t=>{
  const f=fixture();t.after(()=>f.db.close());
  Object.assign(f.ports,{initialContext:()=>{throw Error('must not query pre-session context');}});
  assert.equal(f.service.get({project_id:'p',conversation_id:'chat'}).context_phase,undefined);
  f.chats.chat.last_session_id=null;
  assert.equal(f.service.get({project_id:'p',conversation_id:'chat'}).context_phase,undefined);
});

test('dashboard scopes selected member, rejects foreign projects and never invents missing values', t => {
  const f = fixture(); t.after(() => f.db.close());
  assert.equal(f.get().context.used_percent, null);
  assert.equal(f.get().speed.tokens_per_second, null);
  f.update('s1', { context: context(10000) }); f.update('s2', { context: context(80000) });
  assert.equal(f.service.get({ project_id: 'p', team_conversation_id: 'teamchat', agent_profile_id: 'b' }).context.used_tokens, 80000);
  assert.equal(f.service.get({ project_id: 'p', team_conversation_id: 'teamchat' }).context.used_tokens, 10000);
  assert.throws(() => f.service.get({ project_id: 'q', conversation_id: 'chat' }), { code: 'SCOPE_DENIED' });
  assert.throws(() => f.get('foreign'), { code: 'SCOPE_DENIED' });
  assert.throws(() => f.service.get({ project_id: 'p', team_conversation_id: 'teamchat', agent_profile_id: 'outside' }), { code: 'SCOPE_DENIED' });
});

test('quotas share only a provider account identity and never add percentages; reset marks stale', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.update('s1', { quota: quota('acct:one', 25) }); f.update('s2', { quota: quota('acct:one', 40) });
  const shared = f.get();
  assert.equal(shared.quota.windows[0].used_percent, 40);
  assert.equal(shared.quota.shared, true);
  assert.equal('account_key' in shared.quota, false);
  assert.equal(f.get('s1', Date.parse(time) + 121000).quota.stale, true);
  assert.equal(f.get('s1', Date.parse('2026-10-28T09:00:00Z')).quota.windows[0].used_percent, 40);
  f.update('s2', { quota: quota('acct:two', 90) }, '2026-10-28T08:00:10.000Z');
  assert.equal(f.get().quota.windows[0].used_percent, 40);
  f.update('s2', { quota: quota(undefined, 5) }, '2026-10-28T08:00:20.000Z');
  assert.equal(f.get().quota.windows[0].used_percent, 40);
  assert.equal(f.get('s2').quota.shared, false);
});

test('compaction can lower context; old events, wrong native sessions, and secret-bearing objects are discarded', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.update('s1', { context: context(100000) });
  f.update('s1', { context: context(10000) }, '2026-10-28T08:00:01.000Z');
  f.update('s1', { context: context(90000) });
  assert.equal(f.get().context.used_tokens, 10000);
  assert.equal(f.service.observe('s1', { version: 1, provider: 'codex', observed_at: time, native_session_id: 'foreign', context: context(190000) }), false);
  assert.equal(f.update('s1', { context: context(50000), api_key: 'must-not-store' }), false);
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM dashboard_sessions').all()), /must-not-store/);
  f.chats.chat.runtime_options.model = 'new-model';
  assert.equal(f.service.get({ project_id: 'p', conversation_id: 'chat' }).context.used_tokens, 10000, 'pending model preferences cannot overwrite an active runtime');
  f.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id='s1'").run();
  assert.equal(f.service.get({ project_id: 'p', conversation_id: 'chat' }).context.reason, 'model_changed');

  // Effort-only updates that leave runtime_options.model unset/null (following profile default)
  // or explicitly select the already-running model must keep context and speed intact.
  f.chats.chat.runtime_options = { model: null, reasoning_effort: 'high' };
  const afterEffortOnly = f.service.get({ project_id: 'p', conversation_id: 'chat' });
  assert.equal(afterEffortOnly.context.used_tokens, 10000);
  assert.notEqual(afterEffortOnly.context.reason, 'model_changed');

  // When a session launched with CLI default (request.model omitted) and reported stored.model,
  // explicitly selecting that same model must not wipe context/speed.
  f.ports.profile('a').model = undefined;
  f.db.prepare("UPDATE agent_sessions SET request_json='{}' WHERE id='s1'").run();
  f.chats.chat.runtime_options = { model: 'model-a', reasoning_effort: 'high' };
  const afterSameModelPick = f.service.get({ project_id: 'p', conversation_id: 'chat' });
  assert.equal(afterSameModelPick.context.used_tokens, 10000);
  assert.notEqual(afterSameModelPick.context.reason, 'model_changed');
});

test('quota read failure preserves old windows as stale; a different account cannot inherit them', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.update('s1', { quota: quota('acct:one') });
  f.update('s2', { quota: quota('acct:one', 50) }, '2026-10-28T08:00:02.000Z');
  f.update('s1', { quota: { status: 'error', account_key: 'acct:one', windows: [], reason: 'read_failed' } }, '2026-10-28T08:00:05.000Z');
  assert.equal(f.get().quota.windows[0].used_percent, 50);
  assert.equal(f.get().quota.observed_at, '2026-10-28T08:00:02.000Z');
  assert.equal(f.get().quota.stale, true);
  f.update('s1', { quota: { status: 'error', account_key: 'acct:other', windows: [], reason: 'read_failed' } }, '2026-10-28T08:00:10.000Z');
  assert.equal(f.get().quota.windows.length, 0);
});

for (const provider of ['codex', 'claude', 'dsh']) {
  test(`${provider} native quota failure without account metadata retains its own confirmed reading`, t => {
    const f = fixture(); t.after(() => f.db.close());
    f.db.prepare("UPDATE agent_sessions SET provider=? WHERE id='s1'").run(provider);
    f.update('s1', { provider, quota: { ...quota('acct:one', 25), provider_label: provider + ' original' } });
    for (const [index, status] of ['error', 'unavailable'].entries()) {
      f.update('s1', { provider, quota: { status, windows: [], reason: 'read_failed' } }, new Date(Date.parse(time) + (index + 1) * 1000).toISOString());
      const reading = f.get().quota;
      assert.equal(reading.windows[0].used_percent, 25);
      assert.equal(reading.provider_label, provider + ' original');
      assert.equal(reading.observed_at, time);
      assert.equal(reading.stale, true);
      assert.equal(reading.shared, true);
    }
    f.update('s1', { provider, quota: { status: 'error', account_key: 'acct:replacement', windows: [], reason: 'read_failed' } }, '2026-10-28T08:00:03.000Z');
    assert.equal(f.get().quota.windows.length, 0, 'an explicitly different account cannot inherit the old windows');
    f.update('s1', { provider, quota: { status: 'unavailable', windows: [], reason: 'not_reported' } }, '2026-10-28T08:00:04.000Z');
    assert.equal(f.get().quota.windows.length, 0, 'later metadata omissions do not resurrect the preceding account');
    f.update('s1', { provider, quota: quota('acct:replacement', 5) }, '2026-10-28T08:00:05.000Z');
    assert.equal(f.get().quota.windows[0].used_percent, 5);
    assert.equal(f.get('s1', Date.parse('2026-10-28T08:00:05Z')).quota.stale, false);
  });
}

test('unreadable Codex native quota never borrows DSH or Claude windows', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.db.prepare("UPDATE agent_sessions SET provider='dsh' WHERE id='s2'").run();
  f.update('s2', { provider: 'dsh', quota: { ...quota('acct:same-text', 80), provider_label: 'DSH' } });
  f.insert('claude', 'b');
  f.db.prepare("UPDATE agent_sessions SET provider='claude' WHERE id='claude'").run();
  f.update('claude', { provider: 'claude', quota: { ...quota('acct:same-text', 70), provider_label: 'Claude' } });
  f.update('s1', { quota: { status: 'unavailable', account_key: 'acct:same-text', windows: [], reason: 'unsupported_auth' } });
  assert.equal(f.get().quota.windows.length, 0);
  assert.equal(f.get().quota.provider_label, undefined);
  assert.equal(f.get('s2').quota.windows[0].used_percent, 80);
  assert.equal(f.get('claude').quota.windows[0].used_percent, 70);
});

test('ended sessions do not keep streaming speed; new conversations never inherit another context', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.update('s1', { context: context(10000), speed: { quality: 'estimated', tokens_per_second: 20, output_tokens: 200, duration_ms: 10000, phase: 'streaming', basis: 'generation' } });
  f.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id='s1'").run();
  assert.equal(f.get().speed.phase, 'idle');
  f.chats.chat.last_session_id = 's2';
  assert.equal(f.service.get({ project_id: 'p', conversation_id: 'chat' }).context.used_tokens, null);
});

test('numeric events are bounded and epoch reset is explicit; snapshots survive service recreation', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.update('s1', { context: context(8000) }); f.update('foreign', { context: context(16000) });
  const events = f.service.events({ project_id: 'p', after: 0, limit: 10 });
  assert.equal(events.updates.length, 1);
  assert.equal(f.service.events({ project_id: 'p', after: 9000, epoch: 'old-db', limit: 10 }).reset, true);
  const reopened = new Dashboard(f.db, f.ports);
  assert.equal(reopened.epoch, f.service.epoch);
  assert.equal(reopened.get({ project_id: 'p', session_id: 's1' }).context.used_tokens, 8000);
  assert.equal(dashboardProcedures['dashboard.get'].safeParse({ project_id: 'p', session_id: 's1', conversation_id: 'chat' }).success, false);
});

test('shared quota updates invalidate every referencing project with a new revision', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.update('s1', { quota: quota('acct:shared', 10) });
  const revision = f.get().revision;
  f.update('foreign', { quota: quota('acct:shared', 60) }, '2026-10-28T08:00:01.000Z');
  assert.equal(f.get().quota.windows[0].used_percent, 60);
  assert.ok(f.get().revision > revision);
  assert.ok(f.service.events({ project_id: 'p', after: revision, limit: 100 }).updates.some(e => e.scope === 'account' && e.session_id === null));
});

test('a remote clock correction cannot freeze current numeric samples', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.service.observe('s1', { version: 1, provider: 'codex', observed_at: '2026-10-29T08:00:00.000Z', context: context(190000) }, time);
  f.service.observe('s1', { version: 1, provider: 'codex', observed_at: '2026-10-28T08:00:01.000Z', context: context(10000) }, '2026-10-28T08:00:01.000Z');
  assert.equal(f.get().context.used_tokens, 10000);
});

test('quotaProfile strips swarm runtime controls from active Swarm session snapshots', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.ports.profile('a').provider = 'antigravity';
  f.ports.profile('a').node_id = 'local';
  f.ports.profile('a').executable = process.execPath;
  f.ports.profile('a').executable_args = [];
  f.chats.chat.active_session_id = 's1';
  f.db.prepare('UPDATE agent_sessions SET provider=?, agent_profile_json=?, request_json=? WHERE id=?').run(
    'antigravity',
    JSON.stringify({
      profile_id: 'a',
      provider: 'antigravity',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [],
      model: 'gemini-4-neon',
      runtime: {
        web_search: 'disabled',
        environment_keys: [],
        native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
        swarm: { role: 'coordinator', disable_native_subagents: true },
      },
    }),
    JSON.stringify({ model: 'gemini-4-neon' }),
    's1',
  );
  const snapshot = f.service.get({ project_id: 'p', conversation_id: 'chat' });
  const resolved = f.service.quotaProfile({ project_id: 'p', conversation_id: 'chat' }, snapshot);
  assert.ok(resolved);
  assert.equal(resolved.provider, 'antigravity');
  assert.equal(resolved.model, 'gemini-4-neon');
  assert.equal('swarm' in resolved, false);
});

test('prompt-cache hit rate comes from the usage ledger along one resumed context and resets at every context break',t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.db.exec(`CREATE TABLE token_usage_entries(session_id TEXT,entry_key TEXT,input_tokens INTEGER,cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,calls INTEGER,observed_at TEXT)`);
  const usage=(id:string,input:number,read:number,write:number,at=time)=>f.db.prepare('INSERT INTO token_usage_entries VALUES(?,?,?,?,?,?,?)')
    .run(id,id+'-'+input,input,read,write,1,at);
  const turn=(id:string,sequence:number,parent:string|null,context:object={},reset=0,kind='message')=>f.db
    .prepare('INSERT INTO conversation_turns VALUES(?,?,?,?,?,?,?)').run(id,'chat',sequence,parent,reset,JSON.stringify(context),kind);
  f.insert('c0','a','p','native-chat');f.insert('c1','a','p','native-chat');f.insert('c2','a','p','native-chat');
  turn('c0',1,null);turn('c1',2,'c0',{resume_from:'c0'});
  usage('c0',100,0,900);usage('c1',50,900,50);
  const read=(id:string)=>{f.chats.chat.last_session_id=id;return f.service.get({project_id:'p',conversation_id:'chat'}).cache!;};
  let cache=read('c1');
  assert.deepEqual(cache.last_turn,{hit_rate_percent:90,cache_read_tokens:900,cache_write_tokens:50,input_tokens:50,calls:1});
  assert.equal(cache.session.hit_rate_percent,45);assert.equal(cache.session.calls,2);assert.equal(cache.stale,false);
  // A resumed turn without calls yet shows the previous turn's rate as stale, still on one context.
  turn('c2',3,'c1',{resume_from:'c1'});
  cache=read('c2');assert.equal(cache.last_turn.hit_rate_percent,90);assert.equal(cache.stale,true);assert.equal(cache.session.calls,2);
  usage('c2',10,990,0);cache=read('c2');assert.equal(cache.last_turn.hit_rate_percent,99);assert.equal(cache.session.calls,3);
  // A compaction ends the cached prefix: its turn and older ones are another context.
  f.db.prepare("UPDATE conversation_turns SET kind='compact' WHERE id='c1'").run();
  cache=read('c2');assert.equal(cache.session.calls,1);
  f.db.prepare("UPDATE conversation_turns SET kind='message' WHERE id='c1'").run();
  // A new context and a fork are hard breaks too.
  f.db.prepare("UPDATE conversation_turns SET context_reset=1 WHERE id='c2'").run();
  assert.equal(read('c2').session.calls,1);
  f.db.prepare("UPDATE conversation_turns SET context_reset=0,context_json=? WHERE id='c2'").run(JSON.stringify({resume_from:'c1',fork_from:'c1'}));
  assert.equal(read('c2').session.calls,1);
  f.db.prepare("UPDATE conversation_turns SET context_json=? WHERE id='c2'").run(JSON.stringify({resume_from:'c1'}));
  assert.equal(read('c2').session.calls,3);
  // Another model on an earlier turn has a different cache.
  f.db.prepare('UPDATE agent_sessions SET request_json=? WHERE id=?').run(JSON.stringify({model:'model-b'}),'c1');
  assert.equal(read('c2').session.calls,1);
  // No ledger rows: no invented rate.
  f.insert('c3','a','p','native-other');cache=read('c3');
  assert.equal(cache.last_turn.hit_rate_percent,null);assert.equal(cache.session.calls,0);assert.equal(cache.observed_at,null);
});
