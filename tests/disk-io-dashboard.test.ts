import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Dashboard, type DashboardPorts } from '../packages/coordinator/src/dashboard.ts';
import { DashboardQuotas } from '../packages/coordinator/src/dashboard-quota.ts';
import { catalogProfileSchema } from '../packages/agent-host/src/model-catalog.ts';
import type { DashboardQuota, DashboardUpdate } from '../packages/contracts/src/dashboard.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

const at = (second: number) => new Date(Date.UTC(2026, 11, 14, 8, 0, second)).toISOString();
const quota = (used_percent: number, account_key = 'account-a', id = 'primary'): DashboardQuota => ({
  status: 'available', account_key, windows: [{ id, unit: 'percent', used_percent }],
});
const update = (second: number, quota: DashboardQuota, provider: DashboardUpdate['provider'] = 'codex'): DashboardUpdate =>
  ({ version: 1, provider, observed_at: at(second), quota });

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,node_id TEXT,provider TEXT,
    status TEXT,native_session_id TEXT,agent_profile_json TEXT,request_json TEXT)`);
  const insert = db.prepare("INSERT INTO agent_sessions VALUES(?,?,?,?,'succeeded',NULL,?,'{}')");
  const add = (session: string, project: string, provider = 'codex', node_id = 'local') =>
    insert.run(session, project, node_id, provider, JSON.stringify({
      provider, node_id, executable: process.execPath, executable_args: [], runtime: {},
    }));
  const unexpected = () => assert.fail('unexpected lookup outside the selected session');
  const ports: DashboardPorts = {
    project: (id) => assert.ok(['p', 'q', 'r', 's'].includes(id)),
    profile: unexpected, conversation: unexpected, teamConversation: unexpected,
  };
  return { db, add, open: () => new Dashboard(db, ports) };
}

test('same-value refresh indexes old bindings, writes only the source and keeps each project cursor durable', t => {
  const { db, add, open } = fixture(t);
  // Simulate a pre-index catalogue. Shared samples have no per-project revision yet.
  db.exec(`CREATE TABLE dashboard_sessions(session_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,
    revision INTEGER NOT NULL,payload_json TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE dashboard_quotas(scope_key TEXT PRIMARY KEY,payload_json TEXT NOT NULL);
    CREATE TABLE dashboard_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,session_id TEXT NOT NULL,created_at TEXT NOT NULL);
    INSERT INTO dashboard_events(project_id,session_id,created_at) VALUES('p','*','old'),('q','*','old')`);
  const key = JSON.stringify(['local', 'codex', 'account-a']);
  const sample = { value: quota(25), observed_at: at(0), received_at: at(0), updated_at: at(0) };
  const payload = JSON.stringify({ quota_key: key, quota: sample });
  db.prepare('INSERT INTO dashboard_quotas VALUES(?,?)').run(key, JSON.stringify(sample));
  const seed = db.prepare('INSERT INTO dashboard_sessions VALUES(?,?,?,?,?)');
  for (let i = 0; i < 200; i++) {
    const project = i % 2 ? 'q' : 'p';
    add('old' + i, project);
    seed.run('old' + i, project, i % 2 + 1, payload, at(0));
  }
  seed.run('broken', 'r', 1, '{', at(0));
  add('source', 'p');
  seed.run('source', 'p', 1, payload, at(0));
  const history = () => db.prepare("SELECT * FROM dashboard_sessions WHERE session_id!='source' ORDER BY session_id").all();
  const before = history();
  const dashboard = open();
  const p = { project_id: 'p', session_id: 'old0' }, q = { project_id: 'q', session_id: 'old1' };
  assert.equal(dashboard.get(q).revision, 2);
  assert.equal(dashboard.get(p, Date.parse(at(125))).quota.stale, true);
  const changes = () => Number(db.prepare('SELECT total_changes() n').get()!.n);
  const previousChanges = changes();
  const prepare = db.prepare.bind(db);
  const statements: string[] = [];
  const tracker = t.mock.method(db, 'prepare', (sql: string) => {
    statements.push(sql);
    return prepare(sql);
  });
  assert.equal(dashboard.observe('source', update(60, quota(25)), at(60)), true);
  tracker.mock.restore();
  assert.equal(changes() - previousChanges, 5, 'source, shared sample, source event and two account events');
  const lookup = statements.find(sql => /SELECT DISTINCT project_id FROM dashboard_sessions/i.test(sql));
  assert.ok(lookup);
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + lookup).all(key);
  assert.match(plan.map(row => row.detail).join(' '), /SEARCH dashboard_sessions USING .*INDEX/i);
  assert.equal(statements.filter(sql => /SELECT .* FROM dashboard_quotas/i.test(sql)).length, 1);
  const pEvents = dashboard.events({ project_id: 'p', after: 1, limit: 10 });
  const qEvents = dashboard.events({ project_id: 'q', after: 2, limit: 10 });
  assert.deepEqual(pEvents.updates.map(u => u.session_id), ['source', null]);
  assert.deepEqual(qEvents.updates.map(u => u.session_id), [null]);
  assert.equal(dashboard.events({ project_id: 'r', after: 0, limit: 10 }).updates.length, 0);
  assert.notEqual(pEvents.next_cursor, qEvents.next_cursor);
  const pNow = dashboard.get(p, Date.parse(at(125)));
  assert.equal(pNow.quota.observed_at, at(60));
  assert.equal(pNow.quota.stale, false);
  assert.equal(pNow.revision, pEvents.next_cursor);
  assert.equal(dashboard.get(q).revision, qEvents.next_cursor);
  assert.equal(dashboard.events({ project_id: 'q', after: qEvents.next_cursor, limit: 10 }).reset, false);
  const writes = changes();
  assert.equal(dashboard.observe('source', update(60, quota(25)), at(60)), false);
  assert.equal(changes(), writes, 'exact replay does not write even the shared sample');
  assert.deepEqual(history(), before);

  db.exec('DELETE FROM dashboard_events');
  const reopened = open();
  assert.equal(reopened.epoch, dashboard.epoch);
  assert.equal(reopened.get(p).revision, pEvents.next_cursor);
  assert.equal(reopened.get(q).revision, qEvents.next_cursor);
  assert.equal(reopened.observe('old1', {
    version: 1, provider: 'codex', observed_at: at(61),
    context: { quality: 'reported', used_tokens: 50, window_tokens: 100, used_percent: 50 },
  }, at(61)), true);
  assert.ok(reopened.get(q).revision > qEvents.next_cursor, 'newer session data has priority');
  assert.equal(reopened.get(p).revision, pEvents.next_cursor);
});

test('new readings, stale failures and recovery follow current account, provider, node and project membership', t => {
  const { db, add, open } = fixture(t);
  const dashboard = open();
  add('source', 'p');
  add('other', 'q');
  add('remote', 'r', 'codex', 'remote');
  add('different', 's', 'dsh');
  dashboard.observe('remote', update(0, quota(9)), at(0));
  dashboard.observe('different', update(0, quota(8), 'dsh'), at(0));
  dashboard.observe('other', update(0, quota(10)), at(0));
  const q = { project_id: 'q', session_id: 'other' };
  const read = () => dashboard.get(q, Date.parse(at(50)));
  const old = read().revision;
  dashboard.observe('source', update(10, quota(70)), at(10));
  assert.equal(read().quota.windows[0].used_percent, 70);
  assert.ok(read().revision > old);
  assert.doesNotMatch(JSON.stringify(read()), /account-a|project_revisions/);
  assert.throws(() => dashboard.get({ ...q, project_id: 'p' }), /another project/);
  const failure: DashboardQuota = { status: 'error', reason: 'read_failed', windows: [] };
  dashboard.observe('source', update(15, failure), at(15));
  const failed = read();
  assert.equal(failed.quota.windows[0].used_percent, 70);
  assert.equal(failed.quota.observed_at, at(10));
  assert.equal(failed.quota.stale, true);
  assert.equal(failed.quota.reason, 'read_failed');
  dashboard.observe('source', update(12, quota(30)), at(12));
  assert.equal(read().revision, failed.revision);
  dashboard.observe('source', update(20, quota(0)), at(20));
  assert.equal(read().quota.stale, false);
  assert.equal(read().quota.windows[0].used_percent, 0);
  assert.equal(read().quota.observed_at, at(20));
  assert.equal(dashboard.get({ project_id: 'r', session_id: 'remote' }).quota.windows[0].used_percent, 9);
  assert.equal(dashboard.get({ project_id: 's', session_id: 'different' }).quota.windows[0].used_percent, 8);
  for (const project_id of ['r', 's']) {
    assert.equal(dashboard.events({ project_id, after: 0, limit: 50 }).updates.length, 2);
  }
  dashboard.observe('other', update(25, { ...failure, account_key: 'account-b' }), at(25));
  const switched = read();
  assert.equal(switched.quota.windows.length, 0);
  dashboard.observe('source', update(30, quota(42)), at(30));
  assert.equal(read().revision, switched.revision);
  assert.equal(dashboard.events({ project_id: 'q', after: switched.revision, limit: 10 }).updates.length, 0);
  dashboard.observe('other', update(35, quota(45)), at(35));
  const lastRevision = read().revision;
  db.prepare('DELETE FROM dashboard_sessions WHERE session_id=?').run('other');
  dashboard.observe('source', update(40, quota(55)), at(40));
  assert.equal(dashboard.events({ project_id: 'q', after: lastRevision, limit: 10 }).updates.length, 0);
});

test('a failed notice rolls back all writes for the observation while preserving the enclosing transaction', t => {
  const { db, add, open } = fixture(t);
  const dashboard = open();
  add('source', 'p');
  add('other', 'q');
  dashboard.observe('other', update(0, quota(20)), at(0));
  const q = { project_id: 'q', session_id: 'other' };
  const previous = dashboard.get(q);
  db.exec(`CREATE TEMP TRIGGER fail_notice BEFORE INSERT ON dashboard_events
    WHEN NEW.project_id='q' AND NEW.session_id='*' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;
    BEGIN`);
  const refresh = () => dashboard.observe('source', update(60, quota(30)), at(60));
  assert.throws(refresh, /fixture failure/);
  assert.equal(db.isTransaction, true);
  assert.equal(dashboard.events({ project_id: 'p', after: 0, limit: 10 }).updates.length, 0);
  assert.equal(dashboard.get({ project_id: 'p', session_id: 'source' }).revision, 0);
  assert.deepEqual(dashboard.get(q), previous);
  db.exec('DROP TRIGGER fail_notice');
  assert.equal(refresh(), true);
  assert.equal(dashboard.get(q).quota.windows[0].used_percent, 30);
  db.exec('ROLLBACK');
  assert.deepEqual(dashboard.get(q), previous);
});

test('live source keeps omitted windows within an account, never after an explicit account switch', async t => {
  const { db, add } = fixture(t);
  add('native', 'p', 'dsh');
  const profile = catalogProfileSchema.parse({ provider: 'dsh', node_id: 'local', executable: process.execPath });
  const service = new DashboardQuotas(db, {} as Nodes, async () => assert.fail('unexpected reader'), () => Date.parse(at(10)));
  t.after(() => service.close());
  const push = (second: number, value: DashboardQuota) =>
    service.observeNative('native', update(second, value, 'dsh'), at(second));
  const current = async () => (await service.peekCachedQuota(profile))!.quota;
  await push(1, { ...quota(21, 'account-a', 'weekly'), provider_label: 'Account A' });
  await push(2, quota(42));
  assert.deepEqual((await current()).windows.map(w => w.used_percent), [42, 21]);
  await push(3, { ...quota(0), account_key: undefined });
  assert.deepEqual((await current()).windows.map(w => w.used_percent), [0, 21]);
  assert.equal((await current()).account_key, 'account-a');
  await push(4, quota(88, 'account-b'));
  const switched = await current();
  assert.equal(switched.account_key, 'account-b');
  assert.deepEqual(switched.windows.map(w => w.used_percent), [88]);
  assert.equal(switched.provider_label, undefined);
  const reopened = new DashboardQuotas(db, {} as Nodes, async () => assert.fail('unexpected reader'));
  t.after(() => reopened.close());
  assert.deepEqual((await reopened.peekCachedQuota(profile))!.quota, quota(88, 'account-b'));
});
