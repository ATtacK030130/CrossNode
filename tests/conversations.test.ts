import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend, requestErrorOutcome } from '../packages/coordinator/src/backend.ts';
import { fail, publicError } from '../packages/contracts/src/index.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import { conversationProcedures } from '../packages/coordinator/src/conversation-contracts.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';

const active = new Set(['accepted', 'preparing', 'running', 'cancelling']);
const execution = { skip: process.platform !== 'win32', timeout: 30000 };

test('Conversation deletion is durable, revision checked and filtered before pagination without erasing metadata', async t => {
  const f = await setup(t);
  await f.create('delete-chat-a');
  await f.create('delete-chat-b');
  await f.create('delete-chat-c');
  // Reopening an older catalogue adds the nullable tombstone column without
  // converting existing conversations into deletions.
  await f.reopen(db => db.exec('DROP INDEX IF EXISTS conversations_project_deleted; DROP INDEX IF EXISTS conversations_deleted; ALTER TABLE conversations DROP COLUMN deleted_at'));
  const first = (await f.call('conversations.list', { project_id: f.config.workspace.id, limit: 1 }))[0];
  assert.equal(first.deleted, false);
  assert.equal(first.deleted_at, null);
  await assert.rejects(f.call('conversations.delete', { conversation_id: first.id, expected_revision: first.revision + 7 }), error => {
    assert.equal(publicError(error).code, 'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });
  const request = { conversation_id: first.id, expected_revision: first.revision };
  const requestId = randomUUID();
  const deleted = await f.call('conversations.delete', request, requestId);
  assert.equal(deleted.deleted, true);
  assert.ok(deleted.deleted_at);
  assert.equal(deleted.revision, first.revision + 1);
  assert.deepEqual(await f.call('conversations.delete', request, requestId), deleted);
  assert.equal((await f.call('conversations.delete', request)).revision, deleted.revision);
  const next = await f.call('conversations.list', { project_id: f.config.workspace.id, limit: 1 });
  assert.equal(next.length, 1);
  assert.notEqual(next[0].id, first.id);
  const afterDeletedCursor = await f.call('conversations.list', { project_id: f.config.workspace.id, before: first.id, limit: 1 });
  assert.equal(afterDeletedCursor[0].id, next[0].id, 'deleted cursors remain usable for old in-flight pages');
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversations').get()!.n, 3);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
  assert.equal((await f.create(first.id)).deleted, true, 'creation replay cannot resurrect the ID');
  await assert.rejects(f.call('conversations.update', { conversation_id: first.id, expected_revision: deleted.revision, title: 'Do not revive' }), { code: 'CONVERSATION_DELETED' });
  await assert.rejects(f.call('conversations.cancel', { conversation_id: first.id }), { code: 'CONVERSATION_DELETED' });
  await assert.rejects(f.send(first.id, 'do-not-launch-deleted'), { code: 'CONVERSATION_DELETED' });
  assert.throws(() => f.backend.taskBrowsers.assertTarget(f.host, { kind: 'conversation', id: first.id }), { code: 'CONVERSATION_DELETED' });
  await f.reopen();
  assert.equal((await f.get(first.id)).deleted, true);
  assert.equal((await f.call('conversations.list', { project_id: f.config.workspace.id })).length, 2);
  assert.equal(f.backend.db.prepare('SELECT status FROM management_requests WHERE request_id=?').get(requestId)!.status, 'completed');
});

test('Conversation trash accepts running and unknown history, and stops pending sends', async t => {
  const f = await setup(t);
  const now = new Date().toISOString();
  for (const status of ['preparing', 'accepted', 'running', 'cancelling', 'unknown']) {
    const conversation=await f.create('delete-'+status),turn='turn-'+status;
    f.backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(turn,conversation.id,turn,'fixture','Historical outcome',status,now,now);
    assert.equal((await f.call('conversations.delete',{conversation_id:conversation.id,expected_revision:conversation.revision})).deleted,true);
    assert.equal(f.backend.db.prepare('SELECT status FROM conversation_turns WHERE id=?').get(turn)!.status,status);
  }
  const conversation=await f.create('delete-pending');
  f.backend.conversations.pending.set(conversation.id, { cancelled: false, project_id: conversation.project_id });
  assert.equal((await f.call('conversations.delete',{conversation_id:conversation.id,expected_revision:conversation.revision})).deleted,true);
  assert.equal(f.backend.conversations.pending.get(conversation.id)!.cancelled, true);
  f.backend.conversations.pending.delete(conversation.id);
});

test('moving a live reply to trash stops only its owned runtime and restore never replays it',execution,async t=>{
 const f=await setup(t),chat=await f.create('trash-owned-live');
 const sent=await f.send(chat.id,'trash-running-turn','wait synthetic');await f.started(sent.turn.session_id);
 const current=await f.get(chat.id);
 const trashed=await f.call('conversations.delete',{conversation_id:chat.id,expected_revision:current.revision});
 assert.equal(trashed.deleted,true);
 const stopped=await f.finished(sent.turn.session_id);
 assert.equal(stopped.status,'cancelled');assert.equal(f.host.store.revoked(stopped.grant_id),true);
 const restored=await f.call('conversations.restore',{conversation_id:chat.id,expected_revision:trashed.revision});
 assert.equal(restored.deleted,false);assert.equal((await f.launches()).length,1);
 await f.backend.conversations.reconcileApprovals();
 assert.equal((await f.launches()).length,1);
 assert.equal((await f.call('conversations.messages',{conversation_id:chat.id})).length,1);
});

test('trash does not wait for pending grant issuance and prevents a late model launch',{timeout:15000},async t=>{
 const f=await setup(t),chat=await f.create('trash-during-grant');
 const service=f.backend.conversations as any,issue=service.ports.issueGrant.bind(service.ports);
 let release!:()=>void,issued=false;const gate=new Promise<void>(resolve=>{release=resolve});
 service.ports.issueGrant=async(input:any)=>{const grant=await issue(input);issued=true;await gate;return grant;};
 const sending=f.send(chat.id,'trash-pending-grant');
 try{
  await until(async()=>issued,Boolean,'grant issued');
  const current=await f.get(chat.id);
  const deleted=await Promise.race([f.call('conversations.delete',{conversation_id:chat.id,expected_revision:current.revision}),delay(2000).then(()=>{throw Error('Trash waited behind pending send')})]);
  assert.equal(deleted.deleted,true);release();await sending;
  assert.deepEqual(await f.launches(),[]);
 }finally{release();await sending.catch(()=>{});}
});

test('Trash preserves unresolved operations and unrelated task records without requiring reconciliation', async t => {
  const f = await setup(t), conversation = await f.create('delete-scoped-chat');
  const now = new Date().toISOString(), grant = 'scoped-lifecycle-grant';
  f.backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run('scoped-turn', conversation.id, 'scoped-turn', 'fixture', 'Historical reply', 'failed', grant, now, now);
  const op = f.host.store.create(grant, 'changes_apply', 'scoped-op', {}).operation;
  for (const status of ['accepted', 'running', 'awaiting_approval', 'unknown', 'partial']) {
    f.host.store.finish(op.id, status, { fixture: true });
    const current=await f.get(conversation.id);
    const trashed=await f.call('conversations.delete',{conversation_id:conversation.id,expected_revision:current.revision});
    assert.equal(trashed.deleted,true);
    assert.equal(f.host.store.localGet(op.id).status,status);
    await f.call('conversations.restore',{conversation_id:conversation.id,expected_revision:trashed.revision});
  }
  f.host.store.reconcile(op.id, hash('read-only-fixture-inspection'), 'Fixture result reviewed; keep current state.', {});
  const other = f.host.store.create('unrelated-grant', 'changes_apply', 'unrelated-op', {}).operation;
  f.host.store.finish(other.id, 'unknown', {});
  await f.call('tasks.create', { id: 'unrelated-task', project_id: conversation.project_id, title: 'Historical task', description: 'Retained audit record' });
  const deleted = await f.call('conversations.delete', { conversation_id: conversation.id, expected_revision: (await f.get(conversation.id)).revision });
  assert.equal(deleted.deleted, true);
  assert.equal(f.host.store.localGet(op.id).status, 'partial');
  assert.ok(f.host.store.reconciliation(op.id));
  assert.equal(f.host.store.localGet(other.id).status, 'unknown');
  assert.equal((await f.call('tasks.get', { task_id: 'unrelated-task' })).title, 'Historical task');
  assert.equal((await f.call('conversations.messages', { conversation_id: conversation.id })).length, 1);
});

test('Deleting a completed conversation keeps its replies and executions, releases its idle CLI and never resumes it', execution, async t => {
  const f = await setup(t), conversation = await f.create('delete-finished-chat');
  const sent = await f.send(conversation.id, 'delete-finished-turn');
  await f.finished(sent.turn.id);
  const before = (await f.call('conversations.messages', { conversation_id: conversation.id }))[0];
  assert.match(before.assistant_text, /Synthetic response only/);
  const events = await f.call('sessions.events', { session_id: sent.turn.id });
  const pool = f.backend.sessions.conversationRuntimes;
  const release = pool.closeConversation.bind(pool);
  let released = false;
  pool.closeConversation = async id => { await release(id); released = true; };
  const current = await f.get(conversation.id);
  const deleted = await f.call('conversations.delete', { conversation_id: conversation.id, expected_revision: current.revision });
  assert.equal(deleted.deleted, true);
  await until(async () => released, Boolean, 'idle conversation CLI release');
  assert.equal((await f.call('sessions.get', { session_id: sent.turn.id })).status, 'succeeded');
  const retained = (await f.call('conversations.messages', { conversation_id: conversation.id }))[0];
  assert.equal(retained.assistant_text, before.assistant_text);
  assert.deepEqual(retained.assistant_output, before.assistant_output);
  assert.equal((await f.call('sessions.events', { session_id: sent.turn.id })).length, events.length);
  await f.backend.conversations.reconcileApprovals();
  assert.equal((await f.launches()).length, 1);
  assert.equal((await f.call('conversations.list', { project_id: conversation.project_id })).length, 0);
});

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const value = await read();
    if (ready(value)) return value;
    await delay(35);
  }
  throw new Error('Synthetic conversation condition timed out: ' + label);
}

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-conversation-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backendOptions = { connectionServiceDirectory: path.join(directory, 'service') };
  let backend = new Backend(host, backendOptions);
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(resolved, path.resolve(directory));
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-conversation-'));
    await fs.rm(resolved, { recursive: true });
  });
  const launchLog = path.join(directory, 'synthetic-launches.jsonl');
  const fake = path.join(directory, 'conversation-cli.mjs');
  await fs.writeFile(
    fake,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const argv = process.argv.slice(2);
const emit = (value) => console.log(JSON.stringify(value));
const run = (prompt, uuid) => {
 fs.appendFileSync(${JSON.stringify(launchLog)}, JSON.stringify({argv,prompt,pid:process.pid}) + '\\n');
 emit({type:'system',subtype:'init',session_id:'synthetic-conversation-native'});
 if (uuid) emit({type:'user',uuid,session_id:'synthetic-conversation-native',message:{role:'user',content:[{type:'text',text:prompt}]}});
 if (prompt.startsWith('wait')) return;
  emit({type:'assistant',message:{content:[{type:'text',text:'Synthetic response only.'}]}});
  emit({type:'result',subtype:'success',session_id:'synthetic-conversation-native',uuid:uuid?'result-'+uuid:undefined,is_error:false,result:'Synthetic response only.'});
};
if (argv.includes('--input-format')) {
 createInterface({input:process.stdin}).on('line', line => {
  const input=JSON.parse(line);
  if(input.type==='control_request'){
   emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});
   return;
  }
  if(input.type!=='user') return;
  const content=input.message?.content;
  run(typeof content==='string'?content:(content??[]).filter(block=>block.type==='text').map(block=>block.text).join(''),input.uuid);
 });
} else {
 let prompt='';
 for await (const chunk of process.stdin) prompt+=chunk;
 run(prompt);
}
`,
  );
  const call = async (
    method: string,
    params: Record<string, unknown> = {},
    requestId = randomUUID(),
  ) =>
    (
      (await backend.invoke({ api_version: '1', request_id: requestId, method, params })) as {
        data: any;
      }
    ).data;
  const profile = {
    id: 'conversation-agent',
    name: 'Synthetic conversation Agent',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [fake],
    model: 'synthetic-model-a',
    web_search: 'disabled',
  };
  await call('agent_profiles.create', profile);
  const get = (id: string) => call('conversations.get', { conversation_id: id });
  return {
    ...fixture,
    directory,
    host,
    profile,
    call,
    get,
    get backend() {
      return backend;
    },
    async create(id: string, extra: Record<string, unknown> = {}) {
      return call('conversations.create', {
        id,
        project_id: fixture.config.workspace.id,
        agent_profile_id: profile.id,
        expected_profile_revision: 1,
        ...extra,
      });
    },
    async send(conversationId: string, id: string, text = 'finish synthetic', extra = {}) {
      return call('conversations.send', {
        conversation_id: conversationId,
        id,
        expected_revision: (await get(conversationId)).revision,
        text,
        idempotency_key: id + '-once',
        ...extra,
      });
    },
    async launches() {
      const text = await fs.readFile(launchLog, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    async finished(id: string) {
      return until(
        () => call('sessions.get', { session_id: id }),
        (session) => !active.has(session.status) && !backend.sessions.live.has(id),
        'terminal turn and owned-runtime cleanup',
      );
    },
    async started(id: string) {
      return until(
        () => call('sessions.events', { session_id: id }),
        (events) => events.some((event: any) => event.kind === 'session.started'),
        'synthetic CLI startup',
      );
    },
    async reopen(mutate?: (db: DatabaseSync) => void) {
      await backend.close();
      if (mutate) {
        const db = new DatabaseSync(path.join(fixture.state, 'catalogue.sqlite'));
        try {
          mutate(db);
        } finally {
          db.close();
        }
      }
      backend = new Backend(host, backendOptions);
    },
  };
}

test('every turn announces its end once, after which the conversation accepts the next message', execution, async t => {
  const f = await setup(t), chat = await f.create('chat-turn-end');
  const project_id = f.config.workspace.id;
  const ends = () => f.backend.managementEvents(0, 200).filter((event) => event.kind === 'conversation.turn_finished').map((event) => event.payload as any);
  const end = (id: string): Promise<any> => until(async () => ends().find((payload) => payload.session_id === id), Boolean, 'end of ' + id);

  await f.send(chat.id, 'turn-ends-well');
  assert.deepEqual(await end('turn-ends-well'), { project_id, conversation_id: chat.id, session_id: 'turn-ends-well', status: 'succeeded' });
  // Whoever waited for the event can go on at once.
  await f.send(chat.id, 'turn-is-stopped', 'wait synthetic');
  await f.started('turn-is-stopped');
  await f.call('conversations.cancel', { conversation_id: chat.id });
  assert.equal((await end('turn-is-stopped')).status, 'cancelled');
  await f.finished('turn-is-stopped');

  // Fails before there is a session to report anything.
  const service = f.backend.conversations as any, issue = service.ports.issueGrant;
  service.ports.issueGrant = async () => fail('INVALID_REQUEST', 'no grant');
  await f.send(chat.id, 'turn-never-starts');
  service.ports.issueGrant = issue;
  assert.equal((await end('turn-never-starts')).status, 'failed');

  await delay(300);
  assert.deepEqual(ends().map((payload) => payload.session_id), ['turn-ends-well', 'turn-is-stopped', 'turn-never-starts']);
  assert.equal(f.host.store.localEvents(0, 200).some((event) => event.kind === 'conversation.turn_finished'), false);
});

test(
  'Completed response is visible and timed before slow owned-turn cleanup; sending stays blocked until release',
  execution,
  async (t) => {
    const f = await setup(t);
    // Keep this lifecycle boundary deterministic when the native process stays resident.
    // The model result has arrived, but this turn's owner has not released its gate yet.
    const runtimes = f.backend.sessions.conversationRuntimes;
    const run = runtimes.run.bind(runtimes);
    runtimes.run = async (options) => {
      await run(options);
      await delay(900);
    };
    const conversation = await f.create('chat-cleanup');
    const sent = await f.send(conversation.id, 'turn-cleanup', 'cleanup synthetic response');
    const completed = await until(
      () => f.call('conversations.messages', { conversation_id: conversation.id }),
      (messages) => messages[0]?.timing.response_completed_at && messages[0].timing.cleanup_pending,
      'model terminal event before runtime cleanup',
    );
    assert.equal(completed[0].assistant_text, 'Synthetic response only.');
    assert.equal(completed[0].status, 'running');
    assert.equal(completed[0].timing.response_status, 'completed');
    assert.equal((await f.get(conversation.id)).cleanup_pending, true);
    assert.equal(
      (await f.get(conversation.id)).response_completed_at,
      completed[0].timing.response_completed_at,
    );
    assert.ok(completed[0].timing.first_response_at);
    const frozen = completed[0].timing.elapsed_ms;
    await assert.rejects(f.send(conversation.id, 'turn-too-soon'), { code: 'BUSY' });
    assert.equal((await f.call('conversations.delete', {
      conversation_id: conversation.id, expected_revision: (await f.get(conversation.id)).revision,
    })).deleted,true);
    await delay(60);
    const refreshed = await f.call('conversations.messages', { conversation_id: conversation.id });
    assert.equal(refreshed[0].timing.elapsed_ms, frozen);
    await f.finished(sent.turn.id);
    const released = await f.call('conversations.messages', { conversation_id: conversation.id });
    assert.equal(released[0].timing.cleanup_pending, false);
    assert.ok(released[0].timing.finished_at >= released[0].timing.response_completed_at);
    assert.equal((await f.get(conversation.id)).active_session_id, null);
    assert.equal((await f.get(conversation.id)).cleanup_pending, false);
    await f.reopen();
    const historical = await f.call('conversations.messages', { conversation_id: conversation.id });
    assert.deepEqual(historical[0].timing, released[0].timing);
  },
);

test('Empty conversations persist metadata with safe defaults and no grant, execution or CLI side effects', async (t) => {
  const f = await setup(t);
  const grantsBefore = f.host.config.grants.length;
  const created = await f.create('chat-empty');
  assert.equal(created.id, 'chat-empty');
  assert.equal(created.project_id, f.config.workspace.id);
  assert.equal(created.agent_profile_id, f.profile.id);
  assert.equal(created.revision, 1);
  assert.equal(created.turn_count, 0);
  assert.equal(created.active_session_id, null);
  assert.equal(created.last_session_id, null);
  assert.deepEqual(created.settings.authorization.modes, ['read']);
  assert.deepEqual(created.settings.authorization.command_profiles, []);
  assert.deepEqual(created.settings.authorization.browser_ids, []);
  assert.deepEqual(created.settings.authorization.artifact_ids, []);
  assert.deepEqual(created.settings.authorization.visual_origins, []);
  assert.deepEqual(created.settings.authorization.approval_tools, [
    'changes_apply',
    'changes_restore',
    'commands_start',
    'browser_action',
    'browser_navigate',
  ]);
  assert.equal(created.settings.authorization.ttl_seconds, 3600);
  assert.equal(created.settings.timeout_ms, null);
  assert.equal(created.settings.auto_renew_grant, true);
  assert.equal(created.settings.idle_warning_ms, 900000);
  assert.deepEqual(await f.call('conversations.messages', { conversation_id: created.id }), []);
  assert.equal(f.host.config.grants.length, grantsBefore);
  assert.equal((await f.call('sessions.list')).length, 0);
  assert.deepEqual(await f.launches(), []);
  assert.equal(f.backend.sessions.live.size, 0);
  assert.deepEqual(await f.call('conversations.list', { project_id: created.project_id }), [
    created,
  ]);
  await f.reopen();
  assert.deepEqual(await f.get(created.id), created);
  assert.equal(f.host.config.grants.length, grantsBefore);
  assert.deepEqual(await f.launches(), []);
});

test('Creating conversation metadata rejects stale or unavailable Agent references without issuing execution authority', async (t) => {
  const f = await setup(t);
  await assert.rejects(f.create('chat-missing-agent', { agent_profile_id: 'not-an-agent' }), {
    code: 'NOT_FOUND',
  });
  await assert.rejects(f.create('chat-stale-agent', { expected_profile_revision: 2 }), {
    code: 'VERSION_CONFLICT',
  });
  await assert.rejects(
    f.create('chat-unknown-field', { node_id: 'arbitrary-runtime-override' }),
    (error: unknown) => publicError(error).code === 'INVALID_REQUEST',
  );
  const archived = await f.call('agent_profiles.archive', {
    id: f.profile.id,
    expected_revision: 1,
  });
  await assert.rejects(
    f.create('chat-archived-agent', { expected_profile_revision: archived.revision }),
    { code: 'AGENT_PROFILE_ARCHIVED' },
  );
  assert.deepEqual(await f.call('conversations.list'), []);
  assert.equal(f.host.config.grants.length, 1);
  assert.deepEqual(await f.call('sessions.list'), []);
  assert.deepEqual(await f.launches(), []);
});

test('conversation creation rejects stale profile revisions before writing and retries once with the same conversation ID', async t => {
  const f = await setup(t);
  const updated = await f.call('agent_profiles.update', {
    id: f.profile.id,
    expected_revision: 1,
    profile: { ...f.profile, model: 'synthetic-model-b' },
  });
  const params = {
    id: 'chat-refreshed-profile',
    project_id: f.config.workspace.id,
    agent_profile_id: f.profile.id,
    expected_profile_revision: 1,
  };
  const rejectedId = randomUUID();
  const rejected = (error: unknown) => {
    assert.equal(publicError(error).code, 'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  };
  await assert.rejects(f.call('conversations.create', params, rejectedId), rejected);
  const receipt = f.backend.db.prepare('SELECT status,result_json FROM management_requests WHERE request_id=?').get(rejectedId)!;
  assert.equal(receipt.status, 'rejected');
  assert.equal(JSON.parse(String(receipt.result_json)).outcome, 'rejected');
  assert.equal(f.backend.db.prepare('SELECT 1 FROM conversations WHERE id=?').get(params.id), undefined);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversation_reads').get()!.n, 0);
  await assert.rejects(f.call('conversations.create', params, rejectedId), rejected);

  const current = await f.call('agent_profiles.get', { id: f.profile.id });
  assert.equal(current.revision, updated.revision);
  const refreshed = { ...params, expected_profile_revision: current.revision };
  const retryId = randomUUID();
  const created = await f.call('conversations.create', refreshed, retryId);
  assert.equal(created.id, params.id);
  assert.equal(created.expected_profile_revision, current.revision);
  assert.deepEqual(await f.call('conversations.create', refreshed, retryId), created);

  await f.call('agent_profiles.update', {
    id: f.profile.id,
    expected_revision: current.revision,
    profile: { ...f.profile, model: 'synthetic-model-c' },
  });
  assert.equal((await f.call('conversations.create', refreshed)).id, created.id,
    'a successful creation replay is not invalidated by later profile changes');
  await assert.rejects(f.call('conversations.create', { ...refreshed, expected_profile_revision: current.revision + 1 }), error => {
    assert.equal(publicError(error).code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversations').get()!.n, 1);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
  assert.deepEqual(await f.launches(), []);
});

test('a conversation creation failure after insertion remains unknown and never replays the write', async t => {
  const f = await setup(t);
  const params = {
    id: 'chat-created-before-projection-failed',
    project_id: f.config.workspace.id,
    agent_profile_id: f.profile.id,
    expected_profile_revision: 1,
  };
  const original = f.backend.conversations.get.bind(f.backend.conversations);
  let projections = 0;
  t.mock.method(f.backend.conversations, 'get', (id: string) => {
    if (id === params.id) {
      projections++;
      fail('VERSION_CONFLICT', 'Synthetic projection failure after inserting the conversation.');
    }
    return original(id);
  });
  const requestId = randomUUID();
  await assert.rejects(f.call('conversations.create', params, requestId), error => {
    assert.equal(publicError(error).code, 'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'unknown');
    return true;
  });
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversations WHERE id=?').get(params.id)!.n, 1);
  const receipt = f.backend.db.prepare('SELECT status,result_json FROM management_requests WHERE request_id=?').get(requestId)!;
  assert.equal(receipt.status, 'accepted');
  assert.equal(receipt.result_json, null);
  await assert.rejects(f.call('conversations.create', params, requestId), error => {
    assert.equal(publicError(error).code, 'STATE_UNKNOWN');
    assert.equal(requestErrorOutcome(error), 'unknown');
    return true;
  });
  assert.equal(projections, 1);
  await assert.rejects(f.call('conversations.create', params), error => {
    assert.equal(publicError(error).code, 'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'unknown');
    return true;
  });
  assert.equal(projections, 2, 'an existing creation is projected without entering no-effect validation');
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversations').get()!.n, 1);
});

test('A message interrupted before launch stays unknown until the owner sends again and is never submitted itself', async (t) => {
  const f = await setup(t);
  const conversation = await f.create('chat-unaccepted-recovery');
  const request = {
    conversation_id: conversation.id,
    id: 'conversation-unconfirmed-preparing',
    expected_revision: conversation.revision,
    text: 'Synthetic interrupted send with no model submission evidence.',
    idempotency_key: 'conversation-unconfirmed-once',
  };
  const fingerprint = hash(canonical(conversationProcedures['conversations.send'].parse(request)));
  await f.reopen((db) => {
    // Only a persisted intent exists: no CLI, remote connection or execution row.
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      request.id,
      conversation.id,
      request.idempotency_key,
      fingerprint,
      request.text,
      'preparing',
      now,
      now,
    );
  });
  // Guard the fixture even if the recovery gate regresses; this test must never
  // proceed from synthetic metadata into an actual Agent execution.
  (f.backend as any).conversations.ports.launch = () =>
    fail('STATE_UNKNOWN', 'Synthetic recovery fixture forbids model submission.');
  const recovered = await f.get(conversation.id);
  assert.equal(recovered.status, 'unknown');
  assert.equal(recovered.active_session_id, null);
  const grantsBefore = f.host.config.grants.length;
  const replay = await f.call('conversations.send', request);
  assert.equal(replay.turn.status, 'unknown');
  assert.deepEqual(recovered.context_recovery, { available: true, reason: 'interruption_unclassified' });
  (f.backend as any).conversations.ports.validate = async () =>
    fail('INVALID_CONFIG', 'Synthetic stop after recovery and before a grant.');
  const next = await f.send(conversation.id, 'conversation-after-unlaunched');
  assert.equal(next.turn.error.code, 'INVALID_CONFIG');
  const turns = await f.call('conversations.messages', { conversation_id: conversation.id });
  const interrupted = turns.find((turn: any) => turn.id === request.id);
  assert.equal(interrupted.status, 'failed');
  assert.equal(interrupted.error.code, 'SESSION_INTERRUPTED_RECOVERED');
  assert.equal(f.host.config.grants.length, grantsBefore);
  assert.equal(f.backend.sessions.live.size, 0);
  assert.deepEqual(await f.call('sessions.list'), []);
  assert.deepEqual(await f.launches(), []);
});

test(
  'A failed explicit context reset preserves an older unknown barrier until a new reset is actually accepted',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-reset-unknown-barrier');
    await f.reopen((db) => {
      const now = new Date().toISOString();
      // No execution row and no restart record: whether an Agent ever ran is undecidable.
      db.prepare(
        'INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        'conversation-old-unknown',
        conversation.id,
        'conversation-old-unknown-once',
        'synthetic-interrupted-intent',
        'An old interrupted message.',
        'unknown',
        now,
        now,
      );
    });
    const service = f.backend.conversations;
    const originalValidate = service.ports.validate;
    service.ports.validate = async () =>
      fail('INVALID_CONFIG', 'Synthetic reset failed before a grant could be issued.');
    const grantsBefore = f.host.config.grants.length;
    const failedReset = await f.send(
      conversation.id,
      'conversation-reset-before-grant-failed',
      'Explicit new context, interrupted during validation.',
      { new_context: true },
    );
    assert.equal(failedReset.turn.context_reset, true);
    assert.equal(failedReset.turn.status, 'failed');
    assert.equal(failedReset.turn.error.code, 'INVALID_CONFIG');
    assert.equal(failedReset.turn.session, null);
    assert.equal(f.host.config.grants.length, grantsBefore);
    await assert.rejects(f.send(conversation.id, 'conversation-no-reset-failure-bypass'), {
      code: 'SESSION_RECOVERY_REQUIRES_REVIEW',
    });
    assert.equal(f.host.config.grants.length, grantsBefore);
    assert.deepEqual(await f.launches(), []);
    service.ports.validate = originalValidate;
    const acceptedReset = await f.send(
      conversation.id,
      'conversation-reset-accepted',
      'Owner retries an explicit new native context.',
      { new_context: true },
    );
    assert.equal(acceptedReset.turn.context_reset, true);
    assert.equal((await f.finished(acceptedReset.turn.session_id)).status, 'succeeded');
    const resetRequest = f.backend.db
      .prepare('SELECT request_json FROM agent_sessions WHERE id=?')
      .get(acceptedReset.turn.session_id)!;
    assert.equal(JSON.parse(String(resetRequest.request_json)).resume_from, undefined);
    const next = await f.send(conversation.id, 'conversation-after-accepted-reset');
    assert.equal((await f.finished(next.turn.session_id)).status, 'succeeded');
    const nextRequest = f.backend.db
      .prepare('SELECT request_json FROM agent_sessions WHERE id=?')
      .get(next.turn.session_id)!;
    assert.equal(
      JSON.parse(String(nextRequest.request_json)).resume_from,
      acceptedReset.turn.session_id,
    );
    const turns = await f.call('conversations.messages', { conversation_id: conversation.id });
    assert.equal(
      turns.find((turn: any) => turn.id === 'conversation-old-unknown').status,
      'unknown',
    );
    assert.equal((await f.launches()).length, 2);
  },
);

test('Conversation metadata uses optimistic revisions, manual titles and project-scoped pagination', async (t) => {
  const f = await setup(t);
  const first = await f.create('chat-metadata-a');
  const second = await f.create('chat-metadata-b');
  const requestId = randomUUID();
  const update = {
    conversation_id: first.id,
    expected_revision: first.revision,
    title: 'Owner chosen title',
    runtime_options: { model: 'synthetic-next-model', reasoning_effort: 'high' },
  };
  const edited = await f.call('conversations.update', update, requestId);
  assert.equal(edited.title, update.title);
  assert.equal(edited.title_source, 'manual');
  assert.equal(edited.revision, first.revision + 1);
  assert.deepEqual(await f.call('conversations.update', update, requestId), edited);
  await assert.rejects(f.call('conversations.update', update), { code: 'VERSION_CONFLICT' });
  assert.equal((await f.call('agent_profiles.get', { id: f.profile.id })).model, f.profile.model);
  const page = await f.call('conversations.list', { project_id: f.config.workspace.id, limit: 1 });
  assert.equal(page.length, 1);
  const previous = await f.call('conversations.list', {
    project_id: f.config.workspace.id,
    limit: 1,
    before: page[0].id,
  });
  assert.equal(previous.length, 1);
  assert.deepEqual(new Set([page[0].id, previous[0].id]), new Set([first.id, second.id]));
  await assert.rejects(
    f.call('conversations.list', { project_id: 'missing-project', before: first.id }),
    (error: unknown) => ['INVALID_REQUEST', 'NOT_FOUND'].includes(publicError(error).code),
  );
  assert.equal(f.host.config.grants.length, 1);
  assert.deepEqual(await f.launches(), []);
});

test(
  'Two messages share one conversation and native runtime, with idempotent replay before archived-Agent validation',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-two-turns');
    const firstRequest = {
      conversation_id: conversation.id,
      id: 'conversation-first-turn',
      expected_revision: conversation.revision,
      text: 'First synthetic message',
      idempotency_key: 'conversation-first-once',
    };
    const first = await f.call('conversations.send', firstRequest);
    assert.equal(first.conversation.id, conversation.id);
    assert.equal(first.turn.session_id, firstRequest.id);
    assert.equal((await f.finished(firstRequest.id)).status, 'succeeded');
    const second = await f.send(
      conversation.id,
      'conversation-second-turn',
      'Second synthetic message',
    );
    assert.equal(second.turn.session_id, 'conversation-second-turn');
    const completed = await f.finished(second.turn.session_id);
    assert.equal(completed.status, 'succeeded');
    const firstSession = await f.call('sessions.get', { session_id: firstRequest.id });
    assert.notEqual(firstSession.grant_id, completed.grant_id);
    assert.equal(firstSession.native_session_id, completed.native_session_id);
    const request = f.backend.db
      .prepare('SELECT request_json,runtime_directory FROM agent_sessions WHERE id=?')
      .get(completed.id)!;
    assert.equal(JSON.parse(String(request.request_json)).resume_from, firstRequest.id);
    assert.equal(
      request.runtime_directory,
      f.backend.db
        .prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?')
        .get(firstRequest.id)?.runtime_directory,
    );
    assert.equal(f.host.store.revoked(firstSession.grant_id), true);
    assert.equal(f.host.store.revoked(completed.grant_id), true);
    const current = await f.get(conversation.id);
    assert.equal(current.turn_count, 2);
    assert.equal(current.active_session_id, null);
    assert.equal(current.last_session_id, completed.id);
    const turns = await f.call('conversations.messages', { conversation_id: conversation.id });
    assert.deepEqual(
      new Set(turns.map((turn: any) => turn.session_id)),
      new Set([firstRequest.id, completed.id]),
    );
    assert.deepEqual(
      turns.map((turn: any) => turn.text),
      [firstRequest.text, 'Second synthetic message'],
    );
    assert.deepEqual(
      turns.map((turn: any) => turn.assistant_text),
      ['Synthetic response only.', 'Synthetic response only.'],
    );
    for (const turn of turns) {
      assert.equal(turn.assistant_output.version, 1);
      assert.equal(turn.assistant_output.status, 'completed');
      assert.equal(turn.assistant_output.messages.find((message: any) =>
        message.id === turn.assistant_output.final_message_id)?.text, 'Synthetic response only.');
    }
    const older = await f.call('conversations.messages', {
      conversation_id: conversation.id,
      before: completed.id,
      limit: 1,
    });
    assert.deepEqual(
      older.map((turn: any) => turn.session_id),
      [firstRequest.id],
    );
    const separate = await f.create('chat-separate-history');
    await assert.rejects(
      f.call('conversations.messages', {
        conversation_id: separate.id,
        before: firstRequest.id,
      }),
      { code: 'SCOPE_DENIED' },
    );
    await f.call('agent_profiles.archive', { id: f.profile.id, expected_revision: 1 });
    const grantsBefore = f.host.config.grants.length;
    const replay = await f.call('conversations.send', firstRequest);
    assert.equal(replay.turn.session_id, firstRequest.id);
    assert.equal(replay.conversation.id, conversation.id);
    await assert.rejects(
      f.call('conversations.send', { ...firstRequest, text: 'Different intent' }),
      { code: 'IDEMPOTENCY_CONFLICT' },
    );
    await assert.rejects(f.send(conversation.id, 'conversation-archived-turn'), {
      code: 'AGENT_PROFILE_ARCHIVED',
    });
    assert.equal(f.host.config.grants.length, grantsBefore);
    assert.equal((await f.launches()).length, 2);
    await f.reopen();
    assert.deepEqual(
      await f.call('conversations.messages', { conversation_id: conversation.id }),
      turns,
    );
    assert.equal(
      (await f.call('conversations.send', firstRequest)).turn.session_id,
      firstRequest.id,
    );
    assert.equal((await f.launches()).length, 2);
  },
);

test(
  'A team ownership gate reached after grant issuance rejects the message and cleans the unaccepted grant',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-gated');
    const originalGate = f.backend.teamService.assertManualSessionAllowed.bind(
      f.backend.teamService,
    );
    let observedGrant: string | undefined;
    f.backend.teamService.assertManualSessionAllowed = (projectId, grantId) => {
      originalGate(projectId, grantId);
      const grant = f.host.config.grants.find((entry) => entry.id === grantId);
      if (grant?.session_id === 'conversation-gated-turn') {
        observedGrant = grant.id;
        fail('BUSY', 'Synthetic task-team writer acquired this project during grant issuance.');
      }
    };
    const rejected = await f.send(conversation.id, 'conversation-gated-turn', 'Never submit', {
      settings: { authorization: { modes: ['read', 'edit'] } },
    });
    assert.equal(rejected.turn.status, 'failed');
    assert.equal(rejected.turn.error.code, 'BUSY');
    assert.ok(observedGrant, 'The final ownership gate must run against the newly issued grant.');
    assert.equal(f.host.store.revoked(observedGrant), true);
    for (const suffix of ['.token', '.bridge.json'])
      await assert.rejects(fs.access(path.join(f.state, 'capabilities', observedGrant + suffix)), {
        code: 'ENOENT',
      });
    assert.equal(
      f.backend.db
        .prepare('SELECT 1 FROM agent_sessions WHERE id=?')
        .get('conversation-gated-turn'),
      undefined,
    );
    assert.equal((await f.get(conversation.id)).active_session_id, null);
    assert.deepEqual(await f.launches(), []);
  },
);

test(
  'A session rejection after grant issuance revokes authority without claiming an execution was accepted',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-rejected-launch');
    const originalCreate = f.backend.sessions.create.bind(f.backend.sessions);
    f.backend.sessions.create = (input, host) => {
      if ((input as { id?: string }).id === 'conversation-rejected-turn')
        fail('VERSION_CONFLICT', 'Synthetic runtime changed immediately before acceptance.');
      return originalCreate(input, host);
    };
    const rejected = await f.send(conversation.id, 'conversation-rejected-turn');
    assert.equal(rejected.turn.status, 'failed');
    assert.equal(rejected.turn.error.code, 'VERSION_CONFLICT');
    const grant = f.host.config.grants.find(
      (entry) => entry.session_id === 'conversation-rejected-turn',
    );
    assert.ok(grant);
    assert.equal(f.host.store.revoked(grant.id), true);
    await assert.rejects(fs.access(path.join(f.state, 'capabilities', grant.id + '.token')), {
      code: 'ENOENT',
    });
    assert.equal(
      f.backend.db
        .prepare('SELECT 1 FROM agent_sessions WHERE id=?')
        .get('conversation-rejected-turn'),
      undefined,
    );
    assert.equal((await f.get(conversation.id)).active_session_id, null);
    assert.deepEqual(await f.launches(), []);
  },
);

test("A grant issuer that saves authority and then throws still cleans only this send's newly issued grant", async (t) => {
  const f = await setup(t);
  const conversation = await f.create('chat-grant-result-lost');
  const sessionId = 'conversation-grant-result-lost-turn';
  const historical = await f.call('grants.issue', {
    project_id: f.config.workspace.id,
    session_id: sessionId,
    modes: ['read'],
  });
  const service = f.backend.conversations;
  const originalIssue = service.ports.issueGrant;
  let newlyIssued: string | undefined;
  service.ports.issueGrant = async (input) => {
    const grant = await originalIssue(input);
    newlyIssued = grant.id;
    fail(
      'INVALID_CONFIG',
      'Synthetic failure after the grant was saved but before its result returned.',
    );
  };
  const rejected = await f.send(conversation.id, sessionId);
  assert.equal(rejected.turn.status, 'failed');
  assert.equal(rejected.turn.error.code, 'INVALID_CONFIG');
  assert.ok(newlyIssued);
  assert.notEqual(newlyIssued, historical.id);
  assert.equal(f.host.store.revoked(newlyIssued), true);
  assert.equal(f.host.store.revoked(historical.id), false);
  for (const suffix of ['.token', '.bridge.json']) {
    await assert.rejects(fs.access(path.join(f.state, 'capabilities', newlyIssued + suffix)), {
      code: 'ENOENT',
    });
    await fs.access(path.join(f.state, 'capabilities', historical.id + suffix));
  }
  assert.equal(
    f.backend.db.prepare('SELECT 1 FROM agent_sessions WHERE id=?').get(sessionId),
    undefined,
  );
  assert.equal(f.backend.conversations.pending.size, 0);
  assert.deepEqual(await f.launches(), []);
});

test(
  'A preparing turn that never starts preserves its earlier known native context for the next message',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-preparing-context');
    const first = await f.send(conversation.id, 'conversation-context-known');
    const known = await f.finished(first.turn.session_id);
    assert.equal(known.status, 'succeeded');
    const prepare = f.backend.sessions.prepareNode;
    f.backend.sessions.prepareNode = async () =>
      fail('BUSY', 'Synthetic preparation failed before the native process could start.');
    const second = await f.send(conversation.id, 'conversation-context-preparing-failed');
    const failed = await f.finished(second.turn.session_id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.result.model_started, false);
    assert.equal(failed.native_session_id, null);
    assert.equal((await f.launches()).length, 1);
    f.backend.sessions.prepareNode = prepare;
    const third = await f.send(conversation.id, 'conversation-context-preserved');
    const resumed = await f.finished(third.turn.session_id);
    assert.equal(resumed.status, 'succeeded');
    const saved = f.backend.db
      .prepare('SELECT request_json,runtime_directory FROM agent_sessions WHERE id=?')
      .get(third.turn.session_id)!;
    assert.equal(JSON.parse(String(saved.request_json)).resume_from, known.id);
    assert.equal(
      saved.runtime_directory,
      f.backend.db.prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?').get(known.id)
        ?.runtime_directory,
    );
    const launches = await f.launches();
    assert.equal(launches.length, 2);
    assert.equal(launches[1].pid, launches[0].pid);
    assert.equal(launches[1].argv.includes('--resume'), false);
  },
);

test(
  'Backup restoration retains conversation history but requires explicit new context before further native execution',
  execution,
  async (t) => {
    const f = await setup(t);
    // This case measures restore isolation. Background title reads own and
    // remove transient control files independently of the restored Host.
    t.mock.method(f.backend.conversations.ports as any, 'nativeMetadata', async () => null);
    const conversation = await f.create('chat-backup-context');
    const first = await f.send(conversation.id, 'conversation-backup-known');
    await f.finished(first.turn.session_id);
    const originalRuntime = String(
      f.backend.db
        .prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?')
        .get(first.turn.session_id)!.runtime_directory,
    );
    const originalFiles = (await fs.readdir(originalRuntime)).sort();
    const backup = await f.call('backups.create');
    const restored = await f.call('backups.restore', {
      backup_id: backup.id,
      destination: path.join(f.directory, 'restored'),
    });
    const config = JSON.parse(await fs.readFile(restored.host_config, 'utf8'));
    const recoveredHost = await Host.open(config);
    await recoveredHost.listen();
    const recovered = new Backend(recoveredHost, {
      connectionServiceDirectory: path.join(f.directory, 'recovered-service'),
    });
    const call = async (method: string, params: Record<string, unknown> = {}) =>
      (
        (await recovered.invoke({
          api_version: '1',
          request_id: randomUUID(),
          method,
          params,
        })) as { data: any }
      ).data;
    try {
      const chat = await call('conversations.get', { conversation_id: conversation.id });
      assert.equal(chat.id, conversation.id);
      assert.equal(chat.turn_count, 1);
      const history = await call('conversations.messages', { conversation_id: conversation.id });
      assert.equal(history[0].text, 'finish synthetic');
      assert.equal(history[0].assistant_text, 'Synthetic response only.');
      assert.equal(
        recovered.db
          .prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?')
          .get(first.turn.session_id)?.runtime_directory,
        null,
      );
      const grantsBefore = recoveredHost.config.grants.length;
      await assert.rejects(
        call('conversations.send', {
          conversation_id: conversation.id,
          id: 'conversation-restored-must-not-resume',
          expected_revision: chat.revision,
          text: 'Must not touch the source runtime.',
          idempotency_key: 'conversation-restored-must-not-resume-once',
        }),
        { code: 'CONVERSATION_CONTEXT_UNAVAILABLE' },
      );
      assert.equal(recoveredHost.config.grants.length, grantsBefore);
      assert.equal((await f.launches()).length, 1);
      assert.deepEqual((await fs.readdir(originalRuntime)).sort(), originalFiles);
      const reset = await call('conversations.send', {
        conversation_id: conversation.id,
        id: 'conversation-restored-new-context',
        expected_revision: chat.revision,
        text: 'The owner explicitly starts a new native context.',
        new_context: true,
        idempotency_key: 'conversation-restored-new-context-once',
      });
      const ended = await until(
        () => call('sessions.get', { session_id: reset.turn.session_id }),
        (session) => !active.has(session.status) && !recovered.sessions.live.has(session.id),
        'restored conversation explicit new-context completion',
      );
      assert.equal(ended.status, 'succeeded');
      const request = recovered.db
        .prepare('SELECT request_json,runtime_directory FROM agent_sessions WHERE id=?')
        .get(ended.id)!;
      assert.equal(JSON.parse(String(request.request_json)).resume_from, undefined);
      assert.equal(
        path.dirname(String(request.runtime_directory)),
        path.join(config.state_dir, 'agent-runs'),
      );
      assert.notEqual(request.runtime_directory, originalRuntime);
      assert.deepEqual((await fs.readdir(originalRuntime)).sort(), originalFiles);
      assert.equal(
        (await call('conversations.get', { conversation_id: conversation.id })).turn_count,
        2,
      );
      assert.equal((await f.launches()).length, 2);
    } finally {
      await recovered.close();
      await recoveredHost.close();
    }
  },
);

test(
  'Concurrent messages cannot acquire the same conversation and cancellation stops the owned active turn',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-concurrent');
    const first = await f.send(conversation.id, 'conversation-running-turn', 'wait synthetic');
    await f.started(first.turn.session_id);
    const grantsBefore = f.host.config.grants.length;
    await assert.rejects(f.send(conversation.id, 'conversation-overlap-turn'), { code: 'BUSY' });
    assert.equal(f.host.config.grants.length, grantsBefore);
    assert.equal((await f.get(conversation.id)).active_session_id, first.turn.session_id);
    await f.call('conversations.cancel', { conversation_id: conversation.id });
    const cancelled = await f.finished(first.turn.session_id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(f.host.store.revoked(cancelled.grant_id), true);
    assert.equal((await f.get(conversation.id)).active_session_id, null);
    assert.equal((await f.launches()).length, 1);
  },
);

test(
  'Cancelling a preparing conversation aborts only synthetic preparation and never starts a model',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-preparing');
    let preparationAborted = false;
    f.backend.sessions.prepareNode = async (_nodeId, signal) =>
      new Promise<void>((_resolve, reject) => {
        const abort = () => {
          preparationAborted = true;
          reject(
            Object.assign(new Error('Synthetic preparation cancelled.'), { code: 'CANCELLED' }),
          );
        };
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      });
    const accepted = await f.send(conversation.id, 'conversation-preparing-turn');
    await f.call('conversations.cancel', { conversation_id: conversation.id });
    const cancelled = await f.finished(accepted.turn.session_id);
    assert.equal(preparationAborted, true);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.result.model_started, false);
    assert.equal(f.host.store.revoked(cancelled.grant_id), true);
    assert.deepEqual(await f.launches(), []);
  },
);

test(
  'Cancellation remains responsive while grant issuance is pending and prevents session acceptance',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-grant-preparing');
    const service = (f.backend as any).conversations;
    const originalIssue = service.ports.issueGrant.bind(service.ports);
    let issuedGrant: string | undefined;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    service.ports.issueGrant = async (input: Record<string, unknown>) => {
      const grant = await originalIssue(input);
      issuedGrant = grant.id;
      await hold;
      return grant;
    };
    const sending = f.send(conversation.id, 'conversation-grant-preparing-turn');
    try {
      await until(
        async () => issuedGrant,
        (id) => Boolean(id),
        'new grant waiting before session acceptance',
      );
      await Promise.race([
        f.call('conversations.cancel', { conversation_id: conversation.id }),
        delay(3000).then(() => {
          throw new Error('Conversation cancellation waited behind its own pending send.');
        }),
      ]);
      release();
      const cancelled = await sending;
      assert.equal(cancelled.turn.status, 'cancelled');
      assert.equal(cancelled.turn.error.code, 'CANCELLED');
      assert.ok(issuedGrant);
      assert.equal(f.host.store.revoked(issuedGrant), true);
      assert.equal(
        f.backend.db
          .prepare('SELECT 1 FROM agent_sessions WHERE id=?')
          .get('conversation-grant-preparing-turn'),
        undefined,
      );
      await assert.rejects(fs.access(path.join(f.state, 'capabilities', issuedGrant + '.token')), {
        code: 'ENOENT',
      });
      assert.deepEqual(await f.launches(), []);
    } finally {
      release();
      await sending.catch(() => {});
    }
  },
);

test(
  'An unknown turn without runtime ownership evidence is never replayed or skipped for an earlier success',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-recovery');
    const first = await f.send(conversation.id, 'conversation-known-turn');
    await f.finished(first.turn.session_id);
    const second = await f.send(conversation.id, 'conversation-interrupted-turn');
    await f.finished(second.turn.session_id);
    await f.reopen((db) => {
      // Recovery fixture only: a missing ownership record cannot prove termination.
      db.prepare("UPDATE agent_sessions SET status='running',result_json=NULL,runtime_directory=runtime_directory||'-unverifiable-fixture' WHERE id=?").run(
        second.turn.session_id,
      );
    });
    assert.equal(
      (await f.call('sessions.get', { session_id: second.turn.session_id })).status,
      'unknown',
    );
    const recovered = await f.get(conversation.id);
    assert.equal(recovered.last_session_id, second.turn.session_id);
    assert.equal(recovered.active_session_id, null);
    const grantsBefore = f.host.config.grants.length;
    await assert.rejects(
      f.send(conversation.id, 'conversation-must-not-skip-unknown'),
      (error: unknown) =>
        ['STATE_UNKNOWN', 'CONVERSATION_RESULT_UNKNOWN', 'SCOPE_DENIED', 'SESSION_RECOVERY_PENDING', 'SESSION_RECOVERY_REQUIRES_REVIEW'].includes(
          publicError(error).code,
        ),
    );
    await delay(100);
    assert.equal(f.backend.sessions.live.size, 0);
    assert.equal(f.host.config.grants.length, grantsBefore);
    assert.equal((await f.launches()).length, 2);
    assert.equal((await f.call('sessions.list')).length, 2);
    const reviewed = await f.send(
      conversation.id,
      'conversation-reviewed-new-context',
      'The owner explicitly selected a new native context.',
      { new_context: true },
    );
    assert.equal(reviewed.conversation.id, conversation.id);
    assert.equal(reviewed.turn.context_reset, true);
    assert.equal((await f.finished(reviewed.turn.session_id)).status, 'succeeded');
    const request = f.backend.db
      .prepare('SELECT request_json FROM agent_sessions WHERE id=?')
      .get(reviewed.turn.session_id)!;
    assert.equal(JSON.parse(String(request.request_json)).resume_from, undefined);
    assert.equal((await f.launches()).length, 3);
  },
);

test(
  'Conversation inference and settings changes are rejected while a turn is running (title-only allowed) and apply on the next native turn once idle',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-options');
    const first = await f.send(conversation.id, 'conversation-options-first', 'wait synthetic');
    await f.started(first.turn.session_id);
    const before = await f.call('sessions.get', { session_id: first.turn.session_id });
    const current = await f.get(conversation.id);
    const busyRequestId = randomUUID();
    await assert.rejects(
      f.call(
        'conversations.update',
        {
          conversation_id: conversation.id,
          expected_revision: current.revision,
          runtime_options: { model: 'synthetic-model-b', reasoning_effort: 'high' },
        },
        busyRequestId,
      ),
      (error: unknown) => {
        assert.equal(publicError(error).code, 'CONVERSATION_BUSY');
        assert.equal(requestErrorOutcome(error), 'rejected');
        return true;
      },
    );
    await assert.rejects(
      f.call('conversations.update', {
        conversation_id: conversation.id,
        expected_revision: current.revision,
        settings: {
          ...current.settings,
          authorization: {
            ...current.settings.authorization,
            ttl_seconds: current.settings.authorization.ttl_seconds - 60,
          },
        },
      }),
      { code: 'CONVERSATION_BUSY' },
    );
    const renamed = await f.call('conversations.update', {
      conversation_id: conversation.id,
      expected_revision: current.revision,
      title: 'Renamed while running',
    });
    assert.equal(renamed.title, 'Renamed while running');
    assert.deepEqual(
      (await f.call('sessions.get', { session_id: first.turn.session_id })).agent_profile,
      before.agent_profile,
    );
    assert.equal(
      (await f.call('agent_profiles.get', { id: f.profile.id })).model,
      'synthetic-model-a',
    );
    await f.call('conversations.cancel', { conversation_id: conversation.id });
    await f.finished(first.turn.session_id);
    const idle = await f.get(conversation.id);
    await f.call('conversations.update', {
      conversation_id: conversation.id,
      expected_revision: idle.revision,
      runtime_options: { model: 'synthetic-model-b', reasoning_effort: 'high' },
    });
    assert.equal(
      (await f.call('agent_profiles.get', { id: f.profile.id })).model,
      'synthetic-model-a',
    );
    const second = await f.send(conversation.id, 'conversation-options-second');
    const finished = await f.finished(second.turn.session_id);
    assert.equal(finished.status, 'succeeded');
    assert.equal(finished.agent_profile.model, 'synthetic-model-b');
    assert.equal(finished.agent_profile.runtime.reasoning_effort, 'high');
    const launch = (await f.launches()).at(-1);
    assert.equal(launch.argv[launch.argv.indexOf('--model') + 1], 'synthetic-model-b');
    assert.equal(launch.argv[launch.argv.indexOf('--effort') + 1], 'high');
    assert.equal(launch.argv[launch.argv.indexOf('--resume') + 1], 'synthetic-conversation-native');
  },
);

test('only ordinary user turns of unnamed root Codex conversations request an in-turn thread name', execution, async t => {
  const f = await setup(t);
  await f.call('agent_profiles.create', { ...f.profile, id: 'codex-title', name: 'Codex title fixture', provider: 'codex' });
  t.mock.method(f.backend.conversations.ports, 'validate', async () => {});
  t.mock.method(f.backend.sessions.scheduler, 'acquire', async () => () => {});
  const requests: (true | undefined)[] = [];
  t.mock.method(f.backend.sessions.conversationRuntimes, 'run', async (options: any) => {
    requests.push(options.args.request_thread_title);
    options.onDispatch(false);
    const emit = (frame: unknown) => options.collect('stdout', Buffer.from(JSON.stringify(frame) + '\n'));
    emit({ method: 'thread/started', params: { thread: { id: 'native-title-test' } } });
    emit({ method: 'turn/started', params: { threadId: 'native-title-test', turn: { id: options.args.id, status: 'inProgress' } } });
    emit({ method: 'turn/completed', params: { threadId: 'native-title-test', turn: { id: options.args.id, status: 'completed' } } });
    emit({ type: 'crossnode.exit', exit_code: 0, model_started: true });
  });

  const chat = await f.create('chat-codex-title', { agent_profile_id: 'codex-title' });
  const submit = async (turn: string, origin: 'user' | 'system' = 'user') => {
    await f.backend.conversations.send({
      conversation_id: chat.id, id: turn, expected_revision: (await f.get(chat.id)).revision,
      text: 'Example', idempotency_key: turn,
    }, undefined, origin);
    await f.finished(turn);
  };
  await submit('codex-title-1');
  await submit('codex-title-continuation', 'system');
  await submit('codex-title-existing');
  const current = await f.get(chat.id);
  await f.call('conversations.update', { conversation_id: chat.id, expected_revision: current.revision, title: 'Manual' });
  await submit('codex-title-manual');
  assert.deepEqual(requests, [true, undefined, true, undefined]);
  assert.equal((await f.get(chat.id)).title, 'Manual');
});

test(
  'New conversations keep a placeholder until a native title arrives and preserve owner titles',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-title');
    const first = await f.send(
      conversation.id,
      'conversation-title-first',
      'A short first message title',
    );
    await f.finished(first.turn.session_id);
    const fallback = await f.get(conversation.id);
    assert.equal(fallback.title, conversation.title);
    assert.equal(fallback.title_source, 'default');
    const named = await f.call('conversations.update', {
      conversation_id: conversation.id,
      expected_revision: fallback.revision,
      title: 'Owner title stays authoritative',
    });
    assert.equal(named.title_source, 'manual');
    const second = await f.send(
      conversation.id,
      'conversation-title-second',
      'A different second message',
    );
    await f.finished(second.turn.session_id);
    assert.equal((await f.get(conversation.id)).title, named.title);
    assert.equal((await f.get(conversation.id)).title_source, 'manual');
  },
);

test(
  'Normalized native title events require the current native context and preserve manual title authority',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('chat-native-title');
    const first = await f.send(
      conversation.id,
      'conversation-native-title-first',
      'First title fallback',
    );
    const firstSession = await f.finished(first.turn.session_id);
    const observe = (sessionId: string, nativeId: string, title: string) => {
      // Feed the confirmed Codex notification through its real normalizer into the
      // same title projection used by execution events. No provider is contacted.
      const event = normalizeCodexEvent({
        method: 'thread/name/updated',
        params: { threadId: nativeId, threadName: title },
      });
      (f.backend as any).conversations.observe(sessionId, event.kind, event);
    };
    observe(firstSession.id, 'foreign-native-thread', 'Must not replace the fallback');
    assert.equal((await f.get(conversation.id)).title_source, 'default');
    observe(firstSession.id, firstSession.native_session_id, 'Provider supplied title');
    const native = await f.get(conversation.id);
    assert.equal(native.title, 'Provider supplied title');
    assert.equal(native.title_source, 'native');
    const second = await f.send(conversation.id, 'conversation-native-title-second');
    const secondSession = await f.finished(second.turn.session_id);
    observe(firstSession.id, firstSession.native_session_id, 'Late title from the older turn');
    assert.equal((await f.get(conversation.id)).title, native.title);
    const current = await f.get(conversation.id);
    const manual = await f.call('conversations.update', {
      conversation_id: conversation.id,
      expected_revision: current.revision,
      title: 'Owner title takes precedence',
    });
    observe(secondSession.id, secondSession.native_session_id, 'Latest provider title');
    assert.equal((await f.get(conversation.id)).title, manual.title);
    assert.equal((await f.get(conversation.id)).title_source, 'manual');
    const released = await f.call('conversations.update', {
      conversation_id: conversation.id,
      expected_revision: (await f.get(conversation.id)).revision,
      title: null,
    });
    assert.equal(released.title, 'Latest provider title');
    assert.equal(released.title_source, 'native');
  },
);

test('native title reads after resident done even while completed Host cleanup still owns the turn',execution,async t=>{
 const f=await setup(t);
 const pool=f.backend.sessions.conversationRuntimes;
 let reads=0;
 t.mock.method(pool,'readNativeMetadata',async(conversationId:string,sessionId:string,nativeId:string,title:boolean)=>{
   reads++;
   const entry=(pool as any).entries.get(conversationId);
   assert.equal(entry.active,undefined,'worker done has been consumed before title read');
   assert.equal(entry.completedNativeId,nativeId);
   assert.equal(f.backend.sessions.get(sessionId).status,'succeeded');
   assert.equal(f.backend.sessions.live.has(sessionId),true,'Host cleanup is still pending');
   assert.equal(title,true);
   assert.equal(await f.call('conversations.metadata',{conversation_id:conversationId}),null,'public endpoint stays unavailable during cleanup');
   return {native_session_id:nativeId,source:'resident_initialize' as const,title:{value:'Native verified title',source:'provider' as const}};
 });
 const chat=await f.create('native-title-completion-timing');
 const sent=await f.send(chat.id,'native-title-completion-turn');
 await f.finished(sent.turn.id);
 await until(()=>f.get(chat.id),value=>value.title==='Native verified title','native title projection');
 assert.equal(reads,1);
 assert.equal((await f.launches()).length,1,'native title avoids separate model work');
 const event=f.backend.db.prepare("SELECT payload_json FROM management_events WHERE kind='conversation.title_observation' ORDER BY rowid DESC LIMIT 1").get();
 const observation=JSON.parse(String(event?.payload_json));
 assert.equal(observation.native_source,'provider');assert.equal(observation.outcome,'native_applied');
 assert.equal(observation.generated_task_started,false);assert.equal(typeof observation.native_read_ms,'number');
 assert(!String(event?.payload_json).includes('Native verified title'));
});

test('explicit empty-chat preparation is idempotent and history polling never requests a CLI',async t=>{
 const f=await setup(t),calls:string[]=[];
 t.mock.method(f.backend as any,'prepareFreshClaudeConversation',async(_chat:any,trigger='created')=>{calls.push(trigger);});
 const chat=await f.create('chat-preparation-selection');
 assert.deepEqual(calls,['created']);
 for(let i=0;i<3;i++)await f.get(chat.id);
 assert.deepEqual(calls,['created']);
 const params={conversation_id:chat.id,expected_revision:chat.revision};
 const requestId=randomUUID();
 assert.equal((await f.call('conversations.prepare',params,requestId)).status,'requested');
 await f.call('conversations.prepare',params,requestId);
 assert.deepEqual(calls,['created','selected']);
 assert.equal((await f.call('conversations.prepare',{...params,expected_revision:chat.revision+1})).status,'stale');
 assert.deepEqual(calls,['created','selected']);
 assert.equal((await f.get(chat.id)).turn_count,0);assert.deepEqual(await f.launches(),[]);
});

test('conversations.update preserves fresh prewarm on non-runtime edits and re-prepares when model, effort, or native controls change', async t => {
 const f = await setup(t);
 const prepares: Array<{ trigger: string; effort?: string | null; mode?: string }> = [];
 const discards: string[] = [];
 t.mock.method(f.backend as any, 'prepareFreshClaudeConversation', async (chat: any, trigger = 'created') => {
  prepares.push({ trigger, effort: chat.runtime_options?.reasoning_effort, mode: chat.settings?.native_controls?.permission_mode });
 });
 t.mock.method(f.backend.sessions.conversationRuntimes, 'discardFreshPreparation', async (id: string) => {
  discards.push(id);
 });
 const chat = await f.create('chat-prewarm-update');
 assert.deepEqual(prepares.map(p => p.trigger), ['created']);
 assert.deepEqual(discards, []);

 // Failed revision check must not discard or re-prepare.
 await assert.rejects(
  f.call('conversations.update', {
   conversation_id: chat.id,
   expected_revision: chat.revision + 99,
   runtime_options: { reasoning_effort: 'medium' },
  }),
  /VERSION_CONFLICT|changed/i,
 );
 assert.deepEqual(discards, []);
 assert.equal(prepares.length, 1);

 // Title-only and non-runtime settings edits (e.g. work_mode / disabled_extension_ids) preserve the ready spare.
 const renamed = await f.call('conversations.update', {
  conversation_id: chat.id,
  expected_revision: chat.revision,
  title: 'Manual Title',
 });
 assert.deepEqual(discards, []);
 assert.equal(prepares.length, 1);

 const nonRuntimeUpdated = await f.call('conversations.update', {
  conversation_id: chat.id,
  expected_revision: renamed.revision,
  settings: {
   ...renamed.settings,
   work_mode: 'plan',
   auto_renew_grant: false,
  },
 });
 assert.deepEqual(discards, []);
 assert.equal(prepares.length, 1);

 // Changing reasoning_effort discards the stale spare and re-prepares with the new effort.
 const effortUpdated = await f.call('conversations.update', {
  conversation_id: chat.id,
  expected_revision: nonRuntimeUpdated.revision,
  runtime_options: { ...nonRuntimeUpdated.runtime_options, reasoning_effort: 'medium' },
 });
 assert.deepEqual(discards, [chat.id]);
 assert.equal(prepares.length, 2);
 assert.deepEqual(prepares[1], { trigger: 'updated', effort: 'medium', mode: nonRuntimeUpdated.settings.native_controls?.permission_mode });

 // Changing authorization.permission_mode to full_access promotes native_controls to bypassPermissions, discarding and re-preparing.
 const authUpdated = await f.call('conversations.update', {
  conversation_id: chat.id,
  expected_revision: effortUpdated.revision,
  settings: {
   ...effortUpdated.settings,
   authorization: { ...effortUpdated.settings.authorization, permission_mode: 'full_access', full_access_confirmed: true },
  },
 });
 assert.deepEqual(discards, [chat.id, chat.id]);
 assert.equal(prepares.length, 3);
 assert.deepEqual(prepares[2], { trigger: 'updated', effort: 'medium', mode: 'bypassPermissions' });
 assert.equal(authUpdated.settings.native_controls?.permission_mode, 'bypassPermissions');

 // Explicit native_controls permission_mode change discards again and re-prepares with the new mode.
 const modeUpdated = await f.call('conversations.update', {
  conversation_id: chat.id,
  expected_revision: authUpdated.revision,
  settings: {
   ...authUpdated.settings,
   native_controls: { provider: 'claude', permission_mode: 'acceptEdits' },
  },
 });
 assert.deepEqual(discards, [chat.id, chat.id, chat.id]);
 assert.equal(prepares.length, 4);
 assert.deepEqual(prepares[3], { trigger: 'updated', effort: 'medium', mode: 'acceptEdits' });
 assert.equal(modeUpdated.settings.native_controls?.permission_mode, 'acceptEdits');

 // A resumed Claude spare switches model and effort itself; any other choice still replaces it.
 t.mock.method(f.backend.sessions.conversationRuntimes, 'sparesInferenceChange', () => true);
 const kept = await f.call('conversations.update', {
  conversation_id: chat.id,
  expected_revision: modeUpdated.revision,
  runtime_options: { ...modeUpdated.runtime_options, model: 'sonnet', reasoning_effort: 'high' },
 });
 assert.equal(kept.runtime_options.reasoning_effort, 'high');
 assert.equal(discards.length, 3);
 assert.equal(prepares.length, 4);
 await f.call('conversations.update', {
  conversation_id: chat.id,
  expected_revision: kept.revision,
  runtime_options: { ...kept.runtime_options, reasoning_effort: 'low', web_search: 'live' },
 });
 assert.equal(discards.length, 4);
 assert.equal(prepares.length, 5);
});

test('conversations.update marks pre-commit rejections as rejected and keeps committed updates succeeded when prewarm discard throws', async t => {
  const f = await setup(t);
  const chat = await f.create('chat-update-outcomes');

  // Stale revision must be recorded as a confirmed rejection (never outcome: 'unknown').
  const staleId = randomUUID();
  await assert.rejects(
    f.call(
      'conversations.update',
      {
        conversation_id: chat.id,
        expected_revision: chat.revision + 5,
        runtime_options: { reasoning_effort: 'high' },
      },
      staleId,
    ),
    (error: unknown) => {
      assert.equal(publicError(error).code, 'VERSION_CONFLICT');
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  const staleReceipt = f.backend.db
    .prepare('SELECT status,result_json FROM management_requests WHERE request_id=?')
    .get(staleId)!;
  assert.equal(staleReceipt.status, 'rejected');
  assert.equal(JSON.parse(String(staleReceipt.result_json)).outcome, 'rejected');

  // Pre-commit validation error inside persistedSettings must also be marked rejected.
  const invalidId = randomUUID();
  await assert.rejects(
    f.call(
      'conversations.update',
      {
        conversation_id: chat.id,
        expected_revision: chat.revision,
        settings: {
          ...chat.settings,
          native_controls: { provider: 'claude', permission_mode: 'crossnode_read_only', fast_mode: true },
        },
      },
      invalidId,
    ),
    (error: unknown) => {
      assert.equal(publicError(error).code, 'NATIVE_PERMISSION_SELECTION_REQUIRED');
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  const invalidReceipt = f.backend.db
    .prepare('SELECT status,result_json FROM management_requests WHERE request_id=?')
    .get(invalidId)!;
  assert.equal(invalidReceipt.status, 'rejected');
  assert.equal(JSON.parse(String(invalidReceipt.result_json)).outcome, 'rejected');

  // If speculative prewarm teardown fails after SQLite commit, the committed update still succeeds.
  t.mock.method(f.backend.sessions.conversationRuntimes, 'discardFreshPreparation', async () => {
    throw new Error('Synthetic prewarm discard failure');
  });
  const saved = await f.call('conversations.update', {
    conversation_id: chat.id,
    expected_revision: chat.revision,
    runtime_options: { ...chat.runtime_options, reasoning_effort: 'high' },
  });
  assert.equal(saved.runtime_options.reasoning_effort, 'high');
  assert.equal((await f.get(chat.id)).runtime_options.reasoning_effort, 'high');

  // Switching model or effort must not block on slow remote prewarm teardown.
  let releaseDiscard!: () => void;
  const discardGate = new Promise<void>((resolve) => {
    releaseDiscard = resolve;
  });
  let discardStarted = false;
  t.mock.method(f.backend.sessions.conversationRuntimes, 'discardFreshPreparation', async () => {
    discardStarted = true;
    await discardGate;
  });
  const fastUpdate = await Promise.race([
    f.call('conversations.update', {
      conversation_id: chat.id,
      expected_revision: saved.revision,
      runtime_options: { ...saved.runtime_options, model: 'sonnet', reasoning_effort: 'max' },
    }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('conversations.update blocked on prewarm discard')), 1000),
    ),
  ]);
  assert.equal(discardStarted, true);
  assert.equal(fastUpdate.runtime_options.model, 'sonnet');
  assert.equal(fastUpdate.runtime_options.reasoning_effort, 'max');
  releaseDiscard();
});

