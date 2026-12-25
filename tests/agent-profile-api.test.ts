import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { publicError } from '../packages/contracts/src/index.ts';
import { nodeRuntimeHash, publicNodeConfig } from '../packages/coordinator/src/nodes.ts';

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const active = new Set(['accepted', 'preparing', 'running', 'cancelling']);

test(
  'Owner scheduling API is revisioned and request-idempotent; queue cancellation never launches or retains its grant',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    await f.call('agent_profiles.create', f.profile);
    const status = await f.call('scheduler.status');
    assert.equal(status.max_active_tasks, null);
    await assert.rejects(
      f.call('scheduler.configure', {
        expected_revision: 0,
        policy: { global_limit: 1, node_limit: 1, provider_limit: 1, project_limit: 1 },
      }),
      { code: 'UPGRADE_REQUIRED' },
    );
    const requestId = randomUUID();
    const configured = await f.call(
      'scheduler.limit.set',
      { expected_revision: 0, max_active_tasks: 1 },
      requestId,
    );
    const replay = await f.call(
      'scheduler.limit.set',
      { expected_revision: 0, max_active_tasks: 1 },
      requestId,
    );
    assert.deepEqual(replay, configured);
    await assert.rejects(
      f.call('scheduler.limit.set', { expected_revision: 0, max_active_tasks: 1 }),
      { code: 'VERSION_CONFLICT' },
    );
    const first = await f.request('queue-running', 1, { prompt: 'wait', timeout_ms: null });
    await f.call('sessions.create', first);
    await f.started(first.id);
    const second = await f.request('queue-cancelled', 1, {
      prompt: 'never launch',
      timeout_ms: null,
    });
    await f.call('sessions.create', second);
    const queued = await f.queued(second.id);
    assert.equal(queued.scheduling.state, 'queued');
    assert.equal(queued.scheduling.reason, 'GLOBAL_CAPACITY');
    assert.equal((await f.launches()).filter((r) => r.mode === 'model').length, 1);
    await f.call('sessions.cancel', { session_id: second.id });
    assert.equal((await f.finished(second.id)).status, 'cancelled');
    assert.equal(f.host.store.revoked(second.grant_id), true);
    await f.call('sessions.cancel', { session_id: first.id });
    await f.finished(first.id);
    assert.equal((await f.launches()).filter((r) => r.mode === 'model').length, 1);
  },
);

test(
  'A queued revoked grant is rejected before CLI launch, while another session keeps running',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    await f.call('agent_profiles.create', f.profile);
    // Independent Claude sessions have independent runtime directories.
    // Queue the second session via the single optional max_active_tasks cap.
    const policy = await f.call('scheduler.status');
    await f.call('scheduler.limit.set', {
      expected_revision: policy.revision,
      max_active_tasks: 1,
    });
    const first = await f.request('runtime-running', 1, { prompt: 'wait', timeout_ms: null });
    await f.call('sessions.create', first);
    await f.started(first.id);
    const second = await f.request('runtime-revoked', 1, { timeout_ms: null });
    await f.call('sessions.create', second);
    assert.equal(
      (await f.queued(second.id)).scheduling.reason,
      'GLOBAL_CAPACITY',
    );
    f.host.store.revoke(second.grant_id);
    const finished = await f.finished(second.id);
    assert.equal(finished.status, 'failed');
    assert.equal(finished.result.model_started, false);
    assert.equal((await f.call('sessions.get', { session_id: first.id })).status, 'running');
    assert.equal((await f.launches()).filter((r) => r.mode === 'model').length, 1);
    await f.call('sessions.cancel', { session_id: first.id });
    await f.finished(first.id);
  },
);

test('Disconnecting a parent node cancels a preparing remote session without claiming a model was started', async (t) => {
  const f = await setup(t);
  const node = {
    id: 'preparing-node',
    name: 'Synthetic parent',
    host: 'synthetic.invalid',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_root: '/synthetic',
    remote_claude: '/synthetic/claude',
  };
  await f.call('nodes.register', node);
  await f.call('agent_profiles.create', {
    ...f.profile,
    node_id: node.id,
    executable: node.remote_claude,
    executable_args: [],
  });
  let preparing!: () => void;
  const entered = new Promise<void>(resolve=>{preparing=resolve});
  f.backend.sessions.prepareNode = async (_node, signal) =>
    new Promise((_resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener(
        'abort',
        () => reject(Object.assign(new Error('Synthetic stop'), { code: 'NODE_STOPPED' })),
        { once: true },
      );
      preparing();
    });
  const request = await f.request('preparing-child', 1, { timeout_ms: null });
  await f.call('sessions.create', request);
  await entered;
  f.backend.nodes.disconnect(node.id, true);
  const result = await f.finished(request.id);
  assert.equal(result.status, 'failed');
  assert.equal(result.result.model_started, false);
  assert.equal(f.host.store.revoked(request.grant_id), true);
  assert.deepEqual(await f.launches(), []);
});

test('independent chat checks overlap, admission stays ordered and same-chat sends wait', {timeout:12000}, async t=>{
  const f=await setup(t);
  await f.call('agent_profiles.create',f.profile);
  for (const id of ['a','b']) f.backend.conversations.create({
    id,project_id:f.config.workspace.id,agent_profile_id:f.profile.id,expected_profile_revision:1,
  });
  let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(r=>{enter=r}),hold=new Promise<void>(r=>{release=r});
  const seen:string[]=[];
  t.mock.method(f.backend,'refreshOwnerConversationConfiguration',async({id}:{id:string})=>{
    seen.push(id);
    if(id==='a1'){enter();await hold;}
    throw new Error('Synthetic stop before model launch');
  });
  const send=(id:string)=>assert.rejects(f.call('conversations.send',{id,conversation_id:id[0],
    expected_revision:1,idempotency_key:id,text:'test'}), /Synthetic stop/);
  const first=send('a1');await entered;
  const second=send('a2');
  try {await send('b1');assert.deepEqual(seen,['a1','b1']);}
  finally{release()}
  await Promise.all([first,second]);assert.deepEqual(seen,['a1','b1','a2']);
  assert.deepEqual(await f.launches(),[]);
});

test('cancel fences both checking and queued sends but allows the next owner intent', {timeout:12000}, async t=>{
  const f=await setup(t);
  await f.call('agent_profiles.create',f.profile);
  f.backend.conversations.create({id:'a',project_id:f.config.workspace.id,
    agent_profile_id:f.profile.id,expected_profile_revision:1});
  let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(r=>{enter=r}),hold=new Promise<void>(r=>{release=r});
  const published:string[]=[];
  t.mock.method(f.backend,'refreshOwnerConversationConfiguration',async({id}:{id:string})=>{
    if(id==='a1'){enter();await hold;}
  });
  t.mock.method(f.backend.conversations,'send',async(p:{id:string})=>{
    published.push(p.id);
    throw new Error('Synthetic stop before model launch');
  });
  const send=(id:string)=>f.call('conversations.send',{id,conversation_id:'a',
    expected_revision:1,idempotency_key:id,text:'test'});
  const first=assert.rejects(send('a1'),{code:'CANCELLED'});
  await entered;
  const second=assert.rejects(send('a2'),{code:'CANCELLED'});
  try {await f.call('conversations.cancel',{conversation_id:'a'});}
  finally {release();}
  await Promise.all([first,second]);
  assert.deepEqual(published,[]);
  assert.equal(f.backend.conversations.get('a').turn_count,0);
  await assert.rejects(send('a3'),/Synthetic stop/);
  assert.deepEqual(published,['a3']);
  assert.deepEqual(await f.launches(),[]);
});

test('Codex network preference is idempotent and leaves history and profile identity unchanged',
  {skip:process.platform!=='win32'},async t=>{
  const f=await setup(t);
  const id='network-policy';
  await f.call('agent_profiles.create',{...f.profile,id,provider:'codex',environment_keys:[]});
  const preview=()=>f.call('agent_profiles.preview',{id});
  const before=await preview();
  const params={id,expected_revision:1,network_revision:0,mode:'system'};
  const key=randomUUID();
  const changed=await f.call('agent_profiles.codex_network.set',params,key);
  assert.equal(changed.effective,'system');
  assert.deepEqual(await f.call('agent_profiles.codex_network.set',params,key),changed);
  assert.deepEqual(await preview(),before);
  assert.equal((await f.call('agent_profiles.get',{id})).revision,1);
  await f.reopen();
  assert.equal((await f.call('agent_profiles.codex_network.get',{id})).mode,'system');
  assert.equal((await preview()).runtime_hash,before.runtime_hash);
  await f.call('agent_profiles.archive',{id,expected_revision:1});
  await assert.rejects(f.call('agent_profiles.codex_network.set',{...params,network_revision:1}),{code:'INVALID_REQUEST'});
});

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-profile-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  let backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service') });
  const fixtureResources = () => {
    const scheduler = backend.sessions.scheduler;
    const sample = scheduler.sample.bind(scheduler);
    // Test admission/ownership, not the developer machine's memory pressure.
    // Resource-pressure policy is covered by execution-scheduler.test.ts.
    scheduler.sample = (nodeId, value) => sample(nodeId, {
      ...value, cpu_percent: 0, available_bytes: 16 * 1024 ** 3,
    });
  };
  fixtureResources();
  t.after(async () => {
    await backend.close();
    await host.close();
    const realDirectory = await fs.realpath(directory);
    assert.equal(realDirectory, path.resolve(directory));
    assert.equal(path.dirname(realDirectory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(realDirectory).startsWith('crossnode-agent-profile-api-'));
    await fs.rm(realDirectory, { recursive: true });
  });
  const fake = path.join(directory, 'profile-fixture-cli.mjs');
  const launchLog = path.join(directory, 'fixture-launches.jsonl');
  const environmentKey = 'TEST_PROFILE_REFERENCE_' + randomUUID().replaceAll('-', '_');
  const unselectedKey = 'TEST_PROFILE_UNSELECTED_' + randomUUID().replaceAll('-', '_');
  await fs.writeFile(
    fake,
    `import fs from 'node:fs';
const argv = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(${JSON.stringify(launchLog)}, JSON.stringify(entry) + '\\n');
if (argv.includes('--version')) {
  log({mode:'version', argv});
  console.log('Synthetic CLI 1.2.3 synthetic-private-version-payload');
  console.error('synthetic-private-stderr-payload');
} else {
  // Claude's native control handshake keeps stdin open. Only actual user frames
  // count as simulated model starts; initialize must not wait for EOF.
  const {createInterface}=await import('node:readline');
  const send=value=>console.log(JSON.stringify(value));
  for await (const line of createInterface({input:process.stdin})) {
    const frame=JSON.parse(line);
    if(frame.type==='control_request') {
      send({type:'control_response',response:{subtype:'success',request_id:frame.request_id,response:{models:[]}}});
      continue;
    }
    if(frame.type!=='user')continue;
    const prompt=(frame.message?.content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\\n');
    log({mode:'model', argv, selected_reference_present:Boolean(process.env[${JSON.stringify(environmentKey)}]), unselected_reference_present:Boolean(process.env[${JSON.stringify(unselectedKey)}])});
    send({type:'system',subtype:'init',session_id:'profile-fixture-native',user_message_uuids:[frame.uuid]});
    if(prompt.split('\\n',1)[0].trim()!=='wait')
      send({type:'result',subtype:'success',session_id:'profile-fixture-native',is_error:false,result:'synthetic protocol result only'});
  }
}
`,
  );
  const call = async (
    method: string,
    params: Record<string, unknown> = {},
    requestId = randomUUID(),
  ) =>
    (
      (await backend.invoke({ api_version: '1', method, params, request_id: requestId })) as {
        data: any;
      }
    ).data;
  const profile = {
    id: 'profile-fixture',
    name: 'Synthetic local Claude profile',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [fake],
    model: 'synthetic-model-a',
    web_search: 'disabled',
  };
  return {
    ...fixture,
    directory,
    host,
    fake,
    profile,
    environmentKey,
    unselectedKey,
    call,
    get backend() {
      return backend;
    },
    async reopen() {
      await backend.close();
      backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service') });
      fixtureResources();
    },
    async launches() {
      try {
        return (await fs.readFile(launchLog, 'utf8'))
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    },
    async request(sessionId: string, expectedRevision: number, extra = {}) {
      const grant = await call('grants.issue', {
        project_id: fixture.config.workspace.id,
        session_id: sessionId,
        modes: ['read'],
      });
      return {
        id: sessionId,
        project_id: fixture.config.workspace.id,
        grant_id: grant.id,
        prompt: 'synthetic',
        agent_profile_id: profile.id,
        expected_profile_revision: expectedRevision,
        idempotency_key: sessionId,
        timeout_ms: 10000,
        ...extra,
      };
    },
    async finished(sessionId: string) {
      for (let attempt = 0; attempt < 250; attempt++) {
        const session = await call('sessions.get', { session_id: sessionId });
        if (!active.has(session.status)) return session;
        await pause(40);
      }
      throw new Error('Synthetic Agent profile session did not reach a terminal state.');
    },
    async queued(sessionId: string) {
      for (let n=0;n<100;n++) {
        const session = await call('sessions.get',{session_id:sessionId});
        if (session.scheduling?.state === 'queued') return session;
        if (!active.has(session.status)) throw new Error('Unexpected terminal state '+session.status);
        await pause(20);
      }
      throw new Error('Session did not enter scheduler queue');
    },
    async started(sessionId: string) {
      for (let attempt = 0; attempt < 250; attempt++) {
        const events = await call('sessions.events', { session_id: sessionId });
        if (events.some((event: { kind: string }) => event.kind === 'session.started'))
          return await call('sessions.get', { session_id: sessionId });
        const session = await call('sessions.get', { session_id: sessionId });
        if (!active.has(session.status))
          throw new Error(
            'Synthetic Agent stopped before its start event: ' + JSON.stringify(session),
          );
        await pause(40);
      }
      const session = await call('sessions.get', { session_id: sessionId });
      throw new Error('Synthetic Agent profile session did not start: ' + JSON.stringify({
        status: session.status, scheduling: session.scheduling,
        event_kinds: (await call('sessions.events', { session_id: sessionId })).map((event: {kind: string}) => event.kind),
      }));
    },
  };
}

function withEnvironment(t: TestContext, name: string, value: string | undefined) {
  const original = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  });
}

test('Agent profile API validates CRUD, durable replays, revisions, archive and history', async (t) => {
  const f = await setup(t);
  assert.deepEqual(await f.call('agent_profiles.list'), []);
  const createId = randomUUID();
  const created = await f.call('agent_profiles.create', f.profile, createId);
  assert.equal(created.revision, 1);
  assert.equal(created.archived_at, null);
  assert.deepEqual(await f.call('agent_profiles.create', f.profile, createId), created);
  assert.deepEqual(await f.call('agent_profiles.get', { id: f.profile.id }), created);
  assert.equal((await f.call('agent_profiles.list')).length, 1);
  await assert.rejects(f.call('agent_profiles.create', f.profile), { code: 'VERSION_CONFLICT' });
  await assert.rejects(
    f.call('agent_profiles.create', {
      ...f.profile,
      id: 'rejected-secret',
      api_key: 'not-a-field',
    }),
    (error: unknown) => publicError(error).code === 'INVALID_REQUEST',
  );
  const changed = { ...f.profile, name: 'Owner edited name' };
  const update = { id: f.profile.id, expected_revision: 1, profile: changed };
  const updateId = randomUUID();
  const saved = await f.call('agent_profiles.update', update, updateId);
  assert.equal(saved.revision, 2);
  assert.deepEqual(await f.call('agent_profiles.update', update, updateId), saved);
  await assert.rejects(f.call('agent_profiles.update', update), { code: 'VERSION_CONFLICT' });
  await assert.rejects(
    f.call('agent_profiles.archive', { id: f.profile.id, expected_revision: 1 }),
    { code: 'VERSION_CONFLICT' },
  );
  const archiveId = randomUUID();
  const archive = { id: f.profile.id, expected_revision: 2 };
  const archived = await f.call('agent_profiles.archive', archive, archiveId);
  assert.equal(archived.revision, 3);
  assert.ok(archived.archived_at);
  assert.deepEqual(await f.call('agent_profiles.archive', archive, archiveId), archived);
  assert.deepEqual(await f.call('agent_profiles.list'), []);
  assert.deepEqual(await f.call('agent_profiles.list', { include_archived: true }), [archived]);
  assert.deepEqual(await f.call('agent_profiles.history', { id: f.profile.id }), [
    archived,
    saved,
    created,
  ]);
  assert.deepEqual(await f.call('agent_profiles.history', { id: f.profile.id, limit: 1 }), [
    archived,
  ]);
  await assert.rejects(f.call('agent_profiles.preview', { id: f.profile.id }), {
    code: 'AGENT_PROFILE_ARCHIVED',
  });
  await f.reopen();
  assert.deepEqual(await f.call('agent_profiles.get', { id: f.profile.id }), archived);
  assert.deepEqual(await f.call('agent_profiles.archive', archive, archiveId), archived);
  assert.deepEqual(await f.launches(), []);
});

test('Agent profile delete only removes archived profiles and keeps them resolvable', async (t) => {
  const f = await setup(t);
  const created = await f.call('agent_profiles.create', f.profile);
  await assert.rejects(
    f.call('agent_profiles.delete', { id: f.profile.id, expected_revision: 1 }),
    { code: 'AGENT_PROFILE_NOT_ARCHIVED' },
  );
  const archived = await f.call('agent_profiles.archive', { id: f.profile.id, expected_revision: created.revision });
  await assert.rejects(
    f.call('agent_profiles.delete', { id: f.profile.id, expected_revision: created.revision }),
    { code: 'VERSION_CONFLICT' },
  );
  const remove = { id: f.profile.id, expected_revision: archived.revision };
  const removeId = randomUUID();
  assert.deepEqual(await f.call('agent_profiles.delete', remove, removeId), { id: f.profile.id, deleted: true });
  assert.deepEqual(await f.call('agent_profiles.delete', remove, removeId), { id: f.profile.id, deleted: true });
  assert.deepEqual(await f.call('agent_profiles.list'), []);
  assert.deepEqual(await f.call('agent_profiles.list', { include_archived: true }), []);
  // Historical conversations still resolve the frozen configuration.
  assert.deepEqual(await f.call('agent_profiles.get', { id: f.profile.id }), archived);
  await f.reopen();
  assert.deepEqual(await f.call('agent_profiles.list', { include_archived: true }), []);
  await assert.rejects(f.call('agent_profiles.create', f.profile), { code: 'VERSION_CONFLICT' });
  await assert.rejects(f.call('agent_profiles.delete', { id: 'missing-profile', expected_revision: 1 }), {
    code: 'NOT_FOUND',
  });
});

test('Agent profile preview is pure and a version-only probe makes no auth, tool or model claim', async (t) => {
  const f = await setup(t);
  await f.call('agent_profiles.create', f.profile);
  const preview = await f.call('agent_profiles.preview', { id: f.profile.id });
  assert.equal(preview.profile_id, f.profile.id);
  assert.equal(preview.profile_revision, 1);
  assert.equal(preview.model, f.profile.model);
  assert.match(preview.runtime_hash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(preview.authentication.status, 'not_checked');
  assert.equal(preview.support.model_verified, false);
  assert.equal(preview.running_sessions_changed, false);
  assert.equal(preview.tool_policy.native_project_shell, false);
  assert.equal(preview.tool_policy.native_project_files, false);
  assert.equal(preview.tool_policy.extra_mcp, false);
  assert.equal(preview.tool_policy.native_skills, false);
  assert.deepEqual(await f.launches(), [], 'A preview must not invoke even --version.');
  const probe = await f.call('agent_profiles.probe', { id: f.profile.id });
  assert.equal(probe.available, true);
  assert.equal(probe.version, '1.2.3');
  assert.equal(probe.reason, null);
  assert.equal(probe.authentication, 'not_checked');
  assert.equal(probe.model_called, false);
  assert.equal(probe.tool_roundtrip_verified, false);
  assert.equal(probe.image_model_verified, false);
  assert.equal(probe.stale, false);
  assert.equal(probe.runtime_hash, preview.runtime_hash);
  assert.ok(!JSON.stringify(probe).includes('synthetic-private'));
  assert.deepEqual(await f.launches(), [{ mode: 'version', argv: ['--version'] }]);
  assert.deepEqual(await f.call('sessions.list'), []);
  const missing = {
    ...f.profile,
    id: 'missing-executable',
    executable: path.join(f.directory, 'missing.exe'),
    executable_args: [],
  };
  await f.call('agent_profiles.create', missing);
  const unavailable = await f.call('agent_profiles.probe', { id: missing.id });
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.version, null);
  assert.equal(unavailable.reason, 'EXECUTABLE_CHECK_FAILED');
  assert.equal(unavailable.model_called, false);
  assert.ok(!JSON.stringify(unavailable).includes('spawn'));
});

test('a version probe finishing after a profile edit is explicitly marked stale', async (t) => {
  const f = await setup(t);
  const startedFile = path.join(f.directory, 'version-started');
  const releaseFile = path.join(f.directory, 'version-release');
  await fs.writeFile(
    f.fake,
    `import fs from 'node:fs';
if (process.argv.length !== 3 || process.argv[2] !== '--version') process.exit(1);
fs.writeFileSync(${JSON.stringify(startedFile)}, 'version only');
while (!fs.existsSync(${JSON.stringify(releaseFile)})) await new Promise(r => setTimeout(r, 20));
console.log('Synthetic CLI 1.2.3');
`,
  );
  await f.call('agent_profiles.create', f.profile);
  const original = await f.call('agent_profiles.preview', { id: f.profile.id });
  const pending = f.call('agent_profiles.probe', { id: f.profile.id });
  // Attach a rejection observer while synchronizing the synthetic process by files.
  void pending.catch(() => {});
  try {
    let started = false;
    for (let attempt = 0; attempt < 150; attempt++) {
      started = await fs.stat(startedFile).then(
        () => true,
        () => false,
      );
      if (started) break;
      await pause(20);
    }
    assert.ok(started, 'The synthetic version process must start before changing its profile.');
    await f.call('agent_profiles.update', {
      id: f.profile.id,
      expected_revision: 1,
      profile: { ...f.profile, model: 'synthetic-model-b' },
    });
    await fs.writeFile(releaseFile, 'release version result');
    const report = await pending;
    assert.equal(report.available, true);
    assert.equal(report.version, '1.2.3');
    assert.equal(report.profile_revision, 1);
    assert.equal(report.runtime_hash, original.runtime_hash);
    assert.equal(report.stale, true);
    assert.equal(report.model_called, false);
    assert.deepEqual(await f.call('sessions.list'), []);
  } finally {
    await fs.writeFile(releaseFile, 'release during cleanup');
    await pending.catch(() => {});
  }
});

test('missing environment references are explicit and never resolved or launched by preview', async (t) => {
  const f = await setup(t);
  withEnvironment(t, f.environmentKey, undefined);
  await f.call('agent_profiles.create', { ...f.profile, environment_keys: [f.environmentKey] });
  const preview = await f.call('agent_profiles.preview', { id: f.profile.id });
  assert.deepEqual(preview.runtime.environment_keys, [f.environmentKey]);
  assert.equal(preview.authentication.status, 'not_checked');
  const probe = await f.call('agent_profiles.probe', { id: f.profile.id });
  assert.equal(probe.available, false);
  assert.equal(probe.reason, 'ENVIRONMENT_UNAVAILABLE');
  assert.equal(probe.version, null);
  assert.deepEqual(probe.missing_environment_keys, [f.environmentKey]);
  assert.equal(probe.model_called, false);
  assert.deepEqual(await f.launches(), []);
  if (process.platform === 'win32') {
    const request = await f.request('missing-environment', 1);
    await assert.rejects(f.call('sessions.create', request), { code: 'ENVIRONMENT_UNAVAILABLE' });
    assert.deepEqual(await f.call('sessions.list'), []);
    assert.deepEqual(await f.launches(), []);
  }
});

test(
  'profile-backed live sessions retain their launch snapshot across edits, archival and request replay',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    const secret = 'synthetic-profile-reference-value-' + randomUUID();
    const unselectedSecret = 'synthetic-unselected-value-' + randomUUID();
    withEnvironment(t, f.environmentKey, secret);
    withEnvironment(t, f.unselectedKey, unselectedSecret);
    const profile = { ...f.profile, environment_keys: [f.environmentKey] };
    await f.call('agent_profiles.create', profile);
    const request = await f.request('live-profile-session', 1, {
      prompt: 'wait',
      timeout_ms: null,
    });
    for (const override of [
      { node_id: 'local' },
      { provider: 'claude' },
      { model: 'attempted-override' },
      { local_executable: process.execPath },
      { local_executable_args: [f.fake] },
    ])
      await assert.rejects(
        f.call('sessions.create', { ...request, ...override }),
        (error: unknown) => publicError(error).code === 'INVALID_REQUEST',
      );
    const accepted = await f.call('sessions.create', request);
    assert.ok(active.has(accepted.status));
    const running = await f.started(request.id);
    assert.equal(running.status, 'running');
    assert.equal(running.run_policy.timeout_ms, null);
    const snapshot = running.agent_profile;
    assert.equal(snapshot.profile_id, profile.id);
    assert.equal(snapshot.profile_revision, 1);
    assert.equal(snapshot.executable, process.execPath);
    assert.equal(snapshot.model, profile.model);
    assert.deepEqual(snapshot.runtime.environment_keys, [f.environmentKey]);
    assert.match(snapshot.runtime_hash, /^sha256:[a-f0-9]{64}$/);
    const modelLaunch = (await f.launches()).filter((entry) => entry.mode === 'model');
    assert.equal(modelLaunch.length, 1);
    assert.equal(modelLaunch[0].selected_reference_present, true);
    assert.equal(modelLaunch[0].unselected_reference_present, false);
    assert.equal(modelLaunch[0].argv[modelLaunch[0].argv.indexOf('--model') + 1], profile.model);
    await f.call('agent_profiles.update', {
      id: profile.id,
      expected_revision: 1,
      profile: { ...profile, model: 'synthetic-model-b', web_search: 'live' },
    });
    const changedPreview = await f.call('agent_profiles.preview', { id: profile.id });
    assert.notEqual(changedPreview.runtime_hash, snapshot.runtime_hash);
    assert.deepEqual(
      (await f.call('sessions.get', { session_id: request.id })).agent_profile,
      snapshot,
    );
    const stale = await f.request('stale-profile-session', 1);
    await assert.rejects(f.call('sessions.create', stale), { code: 'VERSION_CONFLICT' });
    await f.call('agent_profiles.archive', { id: profile.id, expected_revision: 2 });
    assert.equal((await f.call('sessions.get', { session_id: request.id })).status, 'running');
    assert.equal(f.host.store.revoked(request.grant_id), false);
    const denied = await f.request('archived-profile-session', 3);
    await assert.rejects(f.call('sessions.create', denied), { code: 'AGENT_PROFILE_ARCHIVED' });
    const replayed = await f.call('sessions.create', request);
    assert.equal(replayed.id, request.id);
    assert.deepEqual(replayed.agent_profile, snapshot);
    assert.equal((await f.launches()).filter((entry) => entry.mode === 'model').length, 1);
    await f.call('sessions.cancel', { session_id: request.id });
    assert.equal((await f.finished(request.id)).status, 'cancelled');
    const persisted = JSON.stringify([
      f.backend.db.prepare('SELECT * FROM agent_profiles').all(),
      f.backend.db.prepare('SELECT * FROM agent_profile_revisions').all(),
      f.backend.db.prepare('SELECT * FROM agent_sessions').all(),
      f.backend.db.prepare('SELECT * FROM session_events').all(),
      f.backend.db.prepare('SELECT * FROM management_requests').all(),
      await f.call('sessions.get', { session_id: request.id }),
    ]);
    assert.ok(!persisted.includes(secret));
    assert.ok(!persisted.includes(unselectedSecret));
    assert.equal(f.host.store.revoked(request.grant_id), true);
  },
);

test(
  'Conversation model changes reach the next CLI turn without changing the active snapshot or Agent profile',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    await f.call('agent_profiles.create', f.profile);
    const first = await f.request('options-original', 1);
    await f.call('sessions.create', first);
    const ended = await f.finished(first.id),
      snapshot = ended.agent_profile;
    const prefs = await f.call('sessions.options.set', {
      session_id: first.id,
      expected_revision: 0,
      options: { model: 'synthetic-model-next', reasoning_effort: 'high' },
    });
    assert.deepEqual(prefs.agent_profile, snapshot);
    assert.equal(prefs.next_options.revision, 1);
    assert.equal((await f.call('agent_profiles.get', { id: f.profile.id })).model, f.profile.model);
    const next = await f.request('options-next-turn', 1, { resume_from: first.id });
    await f.call('sessions.create', next);
    const completed = await f.finished(next.id);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.agent_profile.model, 'synthetic-model-next');
    assert.equal(completed.agent_profile.runtime.reasoning_effort, 'high');
    const launch = (await f.launches()).filter((r: any) => r.mode === 'model').at(-1);
    assert.equal(launch.argv[launch.argv.indexOf('--model') + 1], 'synthetic-model-next');
    assert.equal(launch.argv[launch.argv.indexOf('--effort') + 1], 'high');
    const replay = await f.call('sessions.create', next);
    assert.equal(replay.id, next.id);
    const third = await f.request('options-inherit-selected-turn', 1, { resume_from: next.id });
    await f.call('sessions.create', third);
    assert.equal((await f.finished(third.id)).agent_profile.model, 'synthetic-model-next');
    const changedProfile = { ...f.profile, web_search: 'live' };
    await f.call('agent_profiles.update', {
      id: f.profile.id,
      expected_revision: 1,
      profile: changedProfile,
    });
    const resumedWebSearch = await f.request('options-allow-web-search-change', 2, {
      resume_from: first.id,
      runtime_options: { model: 'synthetic-model-next', reasoning_effort: 'high' },
    });
    await f.call('sessions.create', resumedWebSearch);
    assert.equal((await f.finished(resumedWebSearch.id)).agent_profile.runtime.web_search, 'live');
    await f.call('agent_profiles.update', {
      id: f.profile.id,
      expected_revision: 2,
      profile: {
        ...changedProfile,
        executable_args: [path.join(path.dirname(f.profile.executable_args[0]), 'other-entry.mjs')],
      },
    });
    const unsafe = await f.request('options-no-policy-bypass', 3, {
      resume_from: first.id,
      runtime_options: { model: 'synthetic-model-next', reasoning_effort: 'high' },
    });
    await assert.rejects(f.call('sessions.create', unsafe), { code: 'AGENT_PROFILE_CHANGED' });
  },
);

test(
  'another profile continues the same native session with its own settings, but not from another account directory',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    // The omitted Claude directory resolves inside this fixture, never the developer's account.
    withEnvironment(t, 'USERPROFILE', f.directory);
    const own = path.join(f.directory, '.claude'), other = path.join(f.directory, 'other-account');
    await fs.mkdir(own);
    await fs.mkdir(other);
    await f.call('agent_profiles.create', f.profile);
    const first = await f.request('first-profile-turn', 1);
    await f.call('sessions.create', first);
    const original = await f.finished(first.id);
    assert.equal(original.native_session_id, 'profile-fixture-native');
    await f.call('sessions.options.set', {
      session_id: first.id, expected_revision: 0,
      options: { model: 'first-profile-choice', reasoning_effort: 'high' },
    });
    await f.call('agent_profiles.archive', { id: f.profile.id, expected_revision: 1 });
    const archived = await f.request('archived-profile-turn', 2, { resume_from: first.id });
    await assert.rejects(f.call('sessions.create', archived), { code: 'AGENT_PROFILE_ARCHIVED' });

    const second = { ...f.profile, id: 'second-profile', name: 'Second profile', model: 'synthetic-model-b',
      native_config: { kind: 'claude', config_dir: own } };
    await f.call('agent_profiles.create', second);
    const next = await f.request('second-profile-turn', 1, { agent_profile_id: second.id, resume_from: first.id });
    await f.call('sessions.create', next);
    const continued = await f.finished(next.id);
    assert.equal(continued.status, 'succeeded');
    assert.equal(continued.native_session_id, original.native_session_id);
    assert.equal(continued.agent_profile.profile_id, second.id);
    assert.equal(continued.agent_profile.model, 'synthetic-model-b');
    assert.notEqual(continued.grant_id, original.grant_id);
    const launch = (await f.launches()).filter((entry) => entry.mode === 'model').at(-1);
    assert.equal(launch.argv[launch.argv.indexOf('--resume') + 1], 'profile-fixture-native');
    assert.equal(launch.argv[launch.argv.indexOf('--model') + 1], 'synthetic-model-b');
    assert.ok(!launch.argv.includes('high'), 'choices saved for the first profile are not carried over');
    assert.deepEqual((await f.call('sessions.get', { session_id: first.id })).agent_profile, original.agent_profile);

    await f.call('agent_profiles.create', { ...second, id: 'other-account', name: 'Other account',
      native_config: { kind: 'claude', config_dir: other } });
    const moved = await f.request('other-account-turn', 1, { agent_profile_id: 'other-account', resume_from: next.id });
    await assert.rejects(f.call('sessions.create', moved), (error: unknown) => {
      const shown = publicError(error);
      assert.equal(shown.code, 'AGENT_PROFILE_CHANGED');
      assert.match(shown.message, /保存在另一个账号目录.*切回原来的.*新上下文/);
      assert.ok(!shown.message.includes(f.directory) && !shown.message.includes('other-account'));
      return true;
    });
    assert.equal((await f.launches()).filter((entry) => entry.mode === 'model').length, 2);
  },
);

test(
  'completed profile sessions persist snapshots and resume only with the same effective runtime',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    await f.call('agent_profiles.create', f.profile);
    const request = await f.request('completed-profile-session', 1);
    await f.call('sessions.create', request);
    const completed = await f.finished(request.id);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.result.model_completion_is_test_evidence, false);
    assert.equal(completed.native_session_id, 'profile-fixture-native');
    const snapshot = completed.agent_profile;
    const renamed = { ...f.profile, name: 'Metadata-only rename' };
    await f.call('agent_profiles.update', {
      id: f.profile.id,
      expected_revision: 1,
      profile: renamed,
    });
    assert.equal(
      (await f.call('agent_profiles.preview', { id: f.profile.id })).runtime_hash,
      snapshot.runtime_hash,
    );
    const resume = await f.request('resumed-profile-session', 2, { resume_from: request.id });
    await f.call('sessions.create', resume);
    const resumed = await f.finished(resume.id);
    assert.equal(resumed.status, 'succeeded');
    assert.equal(resumed.agent_profile.profile_revision, 2);
    assert.equal(resumed.agent_profile.runtime_hash, snapshot.runtime_hash);
    assert.equal(
      f.backend.db
        .prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?')
        .get(request.id)?.runtime_directory,
      f.backend.db.prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?').get(resume.id)
        ?.runtime_directory,
    );
    await f.call('agent_profiles.update', {
      id: f.profile.id,
      expected_revision: 2,
      profile: { ...renamed, model: 'synthetic-model-b', web_search: 'live' },
    });
    const compatibleModelResume = await f.request('compatible-model-resume', 3, {
      resume_from: request.id,
    });
    await f.call('sessions.create', compatibleModelResume);
    const resumedModel = await f.finished(compatibleModelResume.id);
    assert.equal(resumedModel.status, 'succeeded');
    assert.equal(resumedModel.agent_profile.model, 'synthetic-model-b');
    assert.equal(resumedModel.agent_profile.runtime.web_search, 'live');
    await f.call('agent_profiles.update', {
      id: f.profile.id,
      expected_revision: 3,
      profile: {
        ...renamed,
        executable_args: [path.join(path.dirname(f.profile.executable_args[0]), 'different-entry.mjs')],
      },
    });
    const incompatible = await f.request('incompatible-resume', 4, { resume_from: request.id });
    await assert.rejects(f.call('sessions.create', incompatible), {
      code: 'AGENT_PROFILE_CHANGED',
    });
    await f.reopen();
    const reopened = await f.call('sessions.get', { session_id: request.id });
    assert.equal(reopened.status, 'succeeded');
    assert.deepEqual(reopened.agent_profile, snapshot);
    const replayed = await f.call('sessions.create', request);
    assert.equal(replayed.id, request.id);
    assert.deepEqual(replayed.agent_profile, snapshot);
    assert.equal((await f.call('sessions.list')).length, 3);
    assert.equal((await f.launches()).filter((entry) => entry.mode === 'model').length, 3);
  },
);

test('remote node identity edits change effective profile binding without rewriting old session evidence', async (t) => {
  const f = await setup(t);
  const node = {
    id: 'profile-remote-node',
    name: 'Synthetic disconnected remote node',
    host: 'old.invalid',
    username: 'synthetic',
    host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    remote_root: '/synthetic/crossnode',
    remote_node: '/usr/bin/node',
    remote_claude: '/synthetic/bin/claude',
  };
  await f.call('nodes.register', node);
  const profile = {
    ...f.profile,
    node_id: node.id,
    executable: node.remote_claude,
    executable_args: [],
  };
  await f.call('agent_profiles.create', profile);
  const original = await f.call('agent_profiles.preview', { id: profile.id });
  const config = f.backend.nodes.config(node.id);
  assert.equal(original.node_runtime_hash, nodeRuntimeHash(config));
  const oldGrant = await f.call('grants.issue', {
    project_id: f.config.workspace.id,
    session_id: 'old-remote-profile-session',
    modes: ['read'],
  });
  const now = new Date().toISOString();
  // A completed synthetic row exercises migration/resume gates without starting any remote process.
  f.backend.db
    .prepare(
      `INSERT INTO agent_sessions(
        id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
        native_session_id,created_at,updated_at,runtime_directory,node_runtime_hash,
        node_snapshot_json,agent_profile_json)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      'old-remote-profile-session',
      f.config.workspace.id,
      node.id,
      oldGrant.id,
      'claude',
      'old-remote-profile-session',
      'synthetic-hash-only',
      '{}',
      'succeeded',
      'old-synthetic-native',
      now,
      now,
      '/synthetic/crossnode/historical-session',
      nodeRuntimeHash(config),
      JSON.stringify(publicNodeConfig(config)),
      JSON.stringify(original),
    );
  const initial = await f.call('sessions.get', { session_id: 'old-remote-profile-session' });
  const { id, ...fields } = node;
  await f.call('nodes.update', {
    ...fields,
    node_id: id,
    expected_revision: 1,
    confirm_identity_change: true,
    host: 'new.invalid',
    host_key_sha256: 'SHA256:' + 'B'.repeat(43),
    remote_root: '/synthetic/new-crossnode',
  });
  const current = await f.call('agent_profiles.preview', { id: profile.id });
  assert.equal(current.profile_revision, original.profile_revision);
  assert.notEqual(current.node_runtime_hash, original.node_runtime_hash);
  assert.notEqual(current.runtime_hash, original.runtime_hash);
  assert.equal(f.host.store.revoked(oldGrant.id), true);
  const afterEdit = await f.call('sessions.get', { session_id: 'old-remote-profile-session' });
  assert.deepEqual(afterEdit.agent_profile, initial.agent_profile);
  assert.deepEqual(afterEdit.node_snapshot, initial.node_snapshot);
  const resume = await f.request('changed-node-profile-resume', 1, {
    resume_from: 'old-remote-profile-session',
  });
  const originalExec = f.backend.nodes.exec;
  let remoteCalls = 0;
  f.backend.nodes.exec = async () => {
    remoteCalls++;
    throw new Error('A synthetic resume gate must never execute a remote command.');
  };
  // Satisfy only the connection-presence gate; no SSH client or channel is created.
  f.backend.nodes.live.set(node.id, {} as never);
  try {
    await assert.rejects(f.call('sessions.create', resume), { code: 'AGENT_PROFILE_CHANGED' });
  } finally {
    f.backend.nodes.live.delete(node.id);
    f.backend.nodes.exec = originalExec;
  }
  assert.equal(remoteCalls, 0);
  assert.equal((await f.call('sessions.list')).length, 1);
  await f.reopen();
  const reopened = await f.call('sessions.get', { session_id: 'old-remote-profile-session' });
  assert.deepEqual(reopened.agent_profile, initial.agent_profile);
  assert.deepEqual(reopened.node_snapshot, initial.node_snapshot);
  assert.deepEqual(await f.launches(), []);
});

test('DSH private homes cannot overlap projects through ordinary paths or junction ancestors', async (t) => {
  const f = await setup(t);
  const dshProfile = (home: string, id = f.profile.id) => ({
    ...f.profile,
    id,
    provider: 'dsh',
    model: 'fixture-model',
    dsh: { home, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
  });
  const unsafeHomes = [f.root, path.join(f.root, 'private-agent-home'), f.base];
  for (const [index, home] of unsafeHomes.entries())
    await assert.rejects(
      f.call('agent_profiles.create', dshProfile(home, `unsafe-home-${index}`)),
      {
        code: 'SCOPE_DENIED',
      },
    );
  const safe = dshProfile(path.join(f.directory, 'private-agent-home'));
  await f.call('agent_profiles.create', safe);
  await assert.rejects(
    f.call('agent_profiles.update', {
      id: safe.id,
      expected_revision: 1,
      profile: dshProfile(path.join(f.root, 'new-private-home')),
    }),
    { code: 'SCOPE_DENIED' },
  );
  assert.equal((await f.call('agent_profiles.get', { id: safe.id })).revision, 1);
  const alias = path.join(f.directory, 'workspace-alias');
  try {
    await fs.symlink(f.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.diagnostic(
        'This host does not permit a directory-link fixture; ordinary overlap checks ran.',
      );
      return;
    }
    throw error;
  }
  const nonexistentLinkedHome = path.join(alias, 'not-created-yet', 'private-agent-home');
  await assert.rejects(
    f.call('agent_profiles.create', dshProfile(nonexistentLinkedHome, 'linked-home')),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(fs.access(nonexistentLinkedHome), { code: 'ENOENT' });
  const replaceable = path.join(f.directory, 'replaceable-parent');
  await fs.mkdir(replaceable);
  // A private runtime home is not a new Agent connection. Give this independent
  // installation its own synthetic entry so registration does not reuse `safe`.
  const redirectedEntry = path.join(f.directory, 'redirected-fixture-cli.mjs');
  await fs.copyFile(f.fake, redirectedEntry);
  const redirected = {
    ...dshProfile(path.join(replaceable, 'agent-home'), 'redirected-home'),
    executable_args: [redirectedEntry],
  };
  const registered = await f.call('agent_profiles.create', redirected);
  assert.equal(registered.id, redirected.id);
  assert.equal(registered.dsh.home, redirected.dsh.home);
  await fs.rename(replaceable, path.join(f.directory, 'original-empty-parent'));
  await fs.symlink(f.root, replaceable, process.platform === 'win32' ? 'junction' : 'dir');
  const request = await f.request('redirected-home-session', 1, {
    agent_profile_id: redirected.id,
  });
  await assert.rejects(f.call('sessions.create', request), { code: 'SCOPE_DENIED' });
  assert.deepEqual(await f.call('sessions.list'), []);
  assert.deepEqual(await f.launches(), []);
});

test('ZCode keeps only its .zcode folder private, so projects may share the user home with it', async (t) => {
  const f = await setup(t);
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const saved = { [homeKey]: process.env[homeKey], ZCODE_DATA_BASE_DIR: process.env.ZCODE_DATA_BASE_DIR };
  const restore = () => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  };
  t.after(restore);
  delete process.env.ZCODE_DATA_BASE_DIR;
  const zcode = (id: string, data_dir?: string) => ({
    ...f.profile,
    id,
    provider: 'zcode',
    native_config: { kind: 'zcode', ...(data_dir ? { data_dir } : {}) },
  });
  const register = (id: string, root: string) => f.call('projects.register', { id, name: id, root });

  // The registered project lies inside the user home, beside .zcode.
  process.env[homeKey] = f.directory;
  assert.ok(!path.relative(f.directory, f.root).startsWith('..'), 'the fixture project is inside this home');
  await f.call('agent_profiles.create', zcode('zcode-home'));
  const beside = path.join(f.directory, 'beside');
  await fs.mkdir(beside);
  await register('beside', beside);

  // Its own folder stays closed, from either side.
  const inner = path.join(f.directory, '.zcode', 'v2');
  await fs.mkdir(inner, { recursive: true });
  for (const [index, root] of [path.dirname(inner), inner].entries())
    await assert.rejects(register(`exposed-zcode-${index}`, root), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.call('agent_profiles.create', zcode('zcode-in-project', f.root)), { code: 'SCOPE_DENIED' });

  // Sessions stay in the home's .zcode when the credentials are kept elsewhere.
  const elsewhere = path.join(f.directory, 'elsewhere');
  await fs.mkdir(elsewhere);
  process.env[homeKey] = f.root;
  await assert.rejects(f.call('agent_profiles.create', zcode('zcode-split', elsewhere)), { code: 'SCOPE_DENIED' });
});

test('registering a project cannot expose current, archived or historical DSH homes', async (t) => {
  const f = await setup(t);
  const oldHomeParent = path.join(f.directory, 'retired-agent-state');
  const oldHome = path.join(oldHomeParent, 'old-home');
  const currentHome = path.join(f.directory, 'current-agent-state');
  const profile = {
    ...f.profile,
    provider: 'dsh',
    model: 'fixture-model',
    dsh: { home: oldHome, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
  };
  await f.call('agent_profiles.create', profile);
  await f.call('agent_profiles.update', {
    id: profile.id,
    expected_revision: 1,
    profile: { ...profile, dsh: { ...profile.dsh, home: currentHome } },
  });
  await fs.mkdir(path.join(oldHome, 'sub-project'), { recursive: true });
  await fs.mkdir(currentHome);
  for (const [index, root] of [
    oldHome,
    oldHomeParent,
    path.join(oldHome, 'sub-project'),
    currentHome,
  ].entries())
    await assert.rejects(
      f.call('projects.register', {
        id: `exposed-agent-home-${index}`,
        name: 'Must be rejected',
        root,
      }),
      { code: 'SCOPE_DENIED' },
    );
  await f.call('agent_profiles.archive', { id: profile.id, expected_revision: 2 });
  await assert.rejects(
    f.call('projects.register', {
      id: 'exposed-archived-home',
      name: 'Must be rejected',
      root: currentHome,
    }),
    { code: 'SCOPE_DENIED' },
  );
  await f.reopen();
  await assert.rejects(
    f.call('projects.register', {
      id: 'exposed-history-after-reopen',
      name: 'Must be rejected',
      root: oldHome,
    }),
    { code: 'SCOPE_DENIED' },
  );
  assert.equal((await f.call('projects.list')).length, 1);
  assert.deepEqual(await f.launches(), []);
});

test(
  'Windows DSH cancellation releases only its own lease after the job exits and permits reuse',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    await fs.writeFile(
      f.fake,
      `import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
const profile = process.argv[process.argv.indexOf('--profile') + 1];
const directory = path.join(process.env.DSH_HOME, 'profiles', profile);
const rows = JSON.parse(await fs.readFile(path.join(directory, 'cordis.patch.yml'), 'utf8'))[0].insert;
assert.ok(rows.find(row => row.id === 'sdk-jsonrpc-server').inject.includes('crossnodeGuard'));
const send = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...value}) + '\\n');
let guard;
const guardModule = await import(pathToFileURL(path.join(directory, 'guard.mjs')).href);
guardModule.apply({
  get: name => name === 'tools' ? {guard: callback => {guard=callback}, schemas: () => [{name:'mcp__crossnode__workspace_info'}]} : name === 'loader' ? {await:async()=>{}} : undefined,
  on(){}, provide(){}
});
assert.equal(guard({name:'mcp__crossnode__workspace_info'}), undefined);
assert.equal(typeof guard({name:'bash'}), 'string');
createInterface({input:process.stdin}).on('line', line => {
  const request=JSON.parse(line);
  if(request.method==='initialize') send({id:request.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'0.0.1'}}});
  else if(request.method==='session/prompt') {
    const sessionId=request.params.sessionId;
    send({id:request.id,result:{messageId:'lease-test-prompt'}});
    send({method:'session.event',params:{sessionId,event:{type:'agent/inbox/spliced',data:{inserted:[{id:'lease-test-prompt'}]}}}});
  } else if(request.method==='session/wait') {
    // Stay live until the real Windows Job Object receives cancellation.
  } else if(request.method==='shutdown') {
    send({id:request.id,result:{}});process.exit(0);
  }
});
`,
    );
    const home = path.join(f.directory, 'controlled-dsh-home');
    const lock = path.join(home, '.crossnode-running');
    await f.call('agent_profiles.create', {
      ...f.profile,
      provider: 'dsh',
      model: 'fixture-model',
      reasoning_effort: 'high',
      dsh: { home, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    });
    const first = await f.request('dsh-lease-first', 1, { prompt: 'wait', timeout_ms: null });
    await f.call('sessions.create', first);
    await f.started(first.id);
    const firstLease = await fs.readFile(lock, 'utf8');
    assert.ok(firstLease);
    await f.call('sessions.cancel', { session_id: first.id });
    assert.equal((await f.finished(first.id)).status, 'cancelled');
    await assert.rejects(fs.access(lock), { code: 'ENOENT' });
    const second = await f.request('dsh-lease-second', 1, { prompt: 'wait', timeout_ms: null });
    await f.call('sessions.create', second);
    await f.started(second.id);
    const secondLease = await fs.readFile(lock, 'utf8');
    assert.ok(secondLease);
    assert.notEqual(secondLease, firstLease);
    const unrelatedLease = 'different-owner-' + randomUUID();
    await fs.writeFile(lock, unrelatedLease);
    await f.call('sessions.cancel', { session_id: second.id });
    assert.equal((await f.finished(second.id)).status, 'cancelled');
    assert.equal(await fs.readFile(lock, 'utf8'), unrelatedLease);
    assert.equal(f.host.store.revoked(first.grant_id), true);
    assert.equal(f.host.store.revoked(second.grant_id), true);
  },
);
