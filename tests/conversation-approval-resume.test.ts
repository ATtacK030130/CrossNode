import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { fail } from '../packages/contracts/src/index.ts';

async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,native_session_id TEXT,runtime_directory TEXT,provider TEXT,request_json TEXT,result_json TEXT,updated_at TEXT,project_id TEXT DEFAULT 'project',node_id TEXT DEFAULT 'local',grant_id TEXT);
 CREATE TABLE operations(id TEXT,grant_id TEXT,status TEXT,tool TEXT,updated_at TEXT,created_at TEXT,result_json TEXT);
 CREATE TABLE file_changes(operation_id TEXT,status TEXT);
 CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);`);
  const old = new Date(Date.now() - 60000).toISOString(),
    decided = new Date(Date.now() - 30000).toISOString();
  const live = new Map<string, unknown>(),
    outcomes = new Map<string, any[]>(),
    reasons = new Map<string, string>();
  const launches: any[] = [],
    grants: any[] = [];
  const profile = { id: 'agent', revision: 1, archived_at: null, provider: 'claude', name: 'Fake' };
  const sessions = {
    live,
    // Use the production classifier against fixture evidence; an unknown row
    // must not become resumable merely because this harness predates recovery.
    recoveryEligibility: (id: string) => Sessions.prototype.recoveryEligibility.call({ db } as Sessions, id),
    get: (id: string) => {
      const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)! as { [key: string]: unknown; status: string };
      return {
        ...row,
        project_id: 'project',
        node_id: 'local',
        result: row.result_json ? JSON.parse(String(row.result_json)) : null,
      };
    },
    cancel: async () => {},
  };
  const host = {
    closed: false,
    maintenance: false,
    config: { grants, command_profiles: [],node_id:'local',workspace:{root:process.cwd()} },
    checkouts: {list:()=>[{checkout_id:'primary',code_root:process.cwd()}]},
    store: {
      db,
      hasUnresolvedMutations: () => false,
      approvalOutcomes: (id: string) => outcomes.get(id) ?? [],
      revocationReason: (id: string) => reasons.get(id) ?? null,
      approvalEnvelope: () => ({ origin: 'owner_revalidated' }),
    },
    revokeGrant: async (id: string, reason: string) => {
      reasons.set(id, reason);
    },
  };
  const ports = {
    assertProject: () => {},
    host: () => host,
    validate: async () => {},
    issueGrant: async (input: any) => {
      const value = { id: 'grant-' + input.session_id, session_id: input.session_id };
      grants.push(value);
      return value;
    },
    abandonGrant: async () => {},
    launch: (input: any) => {
      launches.push(input);
      db.prepare('INSERT INTO agent_sessions(id,key,status,native_session_id,runtime_directory,provider,request_json,result_json,updated_at,grant_id) VALUES(?,?,?,?,?,?,?,?,?,?)').run(
        input.id,
        input.idempotency_key,
        'succeeded',
        'native-' + input.id,
        'fake-runtime',
        'claude',
        JSON.stringify(input),
        '{}',
        old,
        input.grant_id,
      );
      return sessions.get(input.id);
    },
  };
  let conversations = new Conversations(
    db,
    sessions as any,
    { get: () => profile } as any,
    ports as any,
  );
  conversations.create({
    id: 'chat',
    project_id: 'project',
    agent_profile_id: 'agent',
    expected_profile_revision: 1,
  });
  await conversations.send({
    conversation_id: 'chat',
    id: 'original',
    expected_revision: conversations.get('chat').revision,
    text: 'Original user task',
    idempotency_key: 'original',
  });
  const approve = (state = 'approved', status = 'succeeded') =>
    outcomes.set('grant-original', [
      {
        operation_id: 'op-original',
        approval_state: state,
        operation_status: status,
        decided_at: decided,
        result: { ok: true },
      },
    ]);
  return {
    db,
    sessions,
    host,
    ports,
    profile,
    live,
    outcomes,
    reasons,
    launches,
    grants,
    approve,
    old,
    decided,
    get conversations() {
      return conversations;
    },
    reopen() {
      conversations = new Conversations(
        db,
        sessions as any,
        { get: () => profile } as any,
        ports as any,
      );
    },
    status(status: string, updated = old, result = {}) {
      db.prepare('UPDATE agent_sessions SET status=?,updated_at=?,result_json=? WHERE id=?').run(
        status,
        updated,
        JSON.stringify(result),
        'original',
      );
    },
  };
}

test('single conversation approval after original turn ended creates one system continuation and preserves native resume', async (t) => {
  const f = await fixture(t);
  const originalTitle = f.conversations.get('chat').title;
  f.approve();
  await f.conversations.reconcileApprovals();
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 2);
  assert.equal(f.launches[1].resume_from, 'original');
  const messages = f.conversations.messages({ conversation_id: 'chat', limit: 20 });
  assert.equal(messages[0].approval_resume, false);
  assert.equal(messages[1].approval_resume, true);
  assert.equal(messages[1].approval_source_session_id, 'original');
  assert.match(messages[1].text, /without repeating the same operation/);
  assert.match(messages[1].text, /"operation_id":"op-original","approval_state":"approved"/);
  assert.equal(f.conversations.get('chat').title, originalTitle, 'legacy approval continuation must not replace the native title');
  f.reopen();
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 2);
});
test('single conversation does not duplicate a tool result consumed before a successful turn ended', async (t) => {
  const f = await fixture(t);
  f.approve();
  f.status('succeeded', new Date().toISOString());
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 1);
});
test('live CLI, unsettled operation, and stronger revocation all prevent automatic submission', async (t) => {
  const f = await fixture(t);
  f.approve();
  f.live.set('original', {});
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 1);
  f.live.clear();
  f.approve('approved', 'running');
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 1);
  f.approve();
  f.reasons.set('grant-original', 'permission_changed');
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 1);
});
test('permission mutation barrier prevents an old-scope automatic turn during owner policy updates', async (t) => {
  const f = await fixture(t);
  f.approve();
  f.conversations.canAutoResume = () => false;
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 1);
  f.conversations.canAutoResume = () => true;
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 2);
});
for (const status of ['unknown', 'cancelled'])
  test('single conversation preserves ' + status + ' barrier', async (t) => {
    const f = await fixture(t);
    f.approve();
    f.status(status);
    await f.conversations.reconcileApprovals();
    assert.equal(f.launches.length, 1);
    assert.equal(f.grants.length, 1);
    assert.equal(f.sessions.get('original').status, status, 'approval cannot rewrite uncertain/cancelled history');
    assert.equal(f.conversations.messages({ conversation_id: 'chat' }).length, 1);
    if (status === 'unknown') assert.deepEqual(f.conversations.get('chat').context_recovery,
      { available: true, reason: 'interruption_unclassified' }, 'only a new owner message may continue it');
  });
test('explicit technical shutdown can continue after approval, while owner cancellation cannot', async (t) => {
  const f = await fixture(t);
  f.approve();
  f.status('cancelled', f.old, { stop_reason: 'host_closed' });
  f.reasons.set('grant-original', 'host_closed');
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 2);
});
test('refusal after known failure reaches Agent once as a system decision', async (t) => {
  const f = await fixture(t);
  f.approve('denied', 'denied');
  f.status('failed');
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 2);
  assert.match(f.launches[1].prompt, /after the owner approval decision/);
  assert.match(f.launches[1].prompt, /If an action was denied, adjust the approach/);
  assert.match(f.launches[1].prompt, /"operation_id":"op-original","approval_state":"denied","operation_status":"denied"/);
});
test('newer owner message prevents an older approval from starting a competing turn', async (t) => {
  const f = await fixture(t);
  f.approve();
  await f.conversations.send({
    conversation_id: 'chat',
    id: 'newer',
    expected_revision: f.conversations.get('chat').revision,
    text: 'New owner task',
    idempotency_key: 'newer',
  });
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 2);
  assert.equal(
    f.db.prepare('SELECT COUNT(*) n FROM conversation_approval_continuations').get()!.n,
    0,
  );
});
test('known rejection before automatic send is visible without repeatedly attempting model submission', async (t) => {
  const f = await fixture(t);
  f.approve();
  f.profile.archived_at = 'archived' as any;
  await f.conversations.reconcileApprovals();
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 1);
  assert.equal(f.conversations.get('chat').approval_resume_error?.code, 'AGENT_PROFILE_ARCHIVED');
});
test('a known no-submission busy condition retries its original saved intent once the resource is free', async (t) => {
  const f = await fixture(t);
  f.approve();
  let busy = true;
  const send = f.conversations.send.bind(f.conversations);
  f.conversations.send = async (input) => {
    if (busy) fail('BUSY', 'Synthetic resource busy');
    return send(input);
  };
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 1);
  busy = false;
  await f.conversations.reconcileApprovals();
  assert.equal(f.launches.length, 2);
});
