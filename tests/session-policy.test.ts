import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { sessionSchema } from '../packages/coordinator/src/sessions.ts';
import { hash, canonical } from '../packages/p0-host/src/hash.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-session-policy-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.ok(path.basename(directory).startsWith('crossnode-session-policy-'));
    await fs.rm(directory, { recursive: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  const fake = path.join(directory, 'quiet-cli.mjs');
  await fs.writeFile(
    fake,
    `import {createInterface} from 'node:readline';
const args=process.argv.slice(2),emit=value=>console.log(JSON.stringify(value));
if(args.includes('--version'))console.log('Synthetic session-policy CLI');
else if(args[0]==='auth'&&args[1]==='status')emit({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'fixture@example.test',subscriptionType:'pro'});
else {let started=false;createInterface({input:process.stdin}).on('line',line=>{
 const frame=JSON.parse(line);
 if(frame.type==='control_request'){emit({type:'control_response',response:{subtype:'success',request_id:frame.request_id,response:{}}});return;}
 if(frame.type!=='user'||started)return;started=true;
 emit({type:'system',subtype:'init',session_id:'synthetic-only'});emit({...frame,session_id:'synthetic-only'});
});}`,
  );
  const start = async (id: string, options: Record<string, unknown> = {}) => {
    const grant = await call('grants.issue', {
      project_id: 'p0-workspace',
      session_id: id,
      modes: ['read', 'edit', 'execute'],
      command_profiles: ['slow'],
      approval_tools: ['changes_apply'],
      ttl_seconds: 60,
    });
    const session = await call('sessions.create', {
      id,
      project_id: 'p0-workspace',
      node_id: 'local',
      grant_id: grant.id,
      provider: 'claude',
      prompt: 'synthetic wait only',
      local_executable: process.execPath,
      local_executable_args: [fake],
      idempotency_key: id,
      timeout_ms: null,
      auto_renew_grant: true,
      idle_warning_ms: 1000,
      ...options,
    });
    const bridge = JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8'));
    const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();
    return { grant, session, token };
  };
  await call('commands.register', {
    project_id: 'p0-workspace',
    profile: {
      id: 'slow',
      executable: process.execPath,
      args: ['-e', 'setTimeout(()=>console.log("SYNTHETIC_COMMAND_DONE"),2400)'],
      timeout_ms: 10000,
      max_output_bytes: 4096,
    },
  });
  return { directory, fixture, host, backend, call, start };
}
async function until<T>(read: () => Promise<T>, predicate: (v: T) => boolean, timeout = 7000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(50);
  }
  throw new Error('Session policy condition timed out');
}

test(
  'Long session monitors inactivity without terminating; legacy pending approval and running commands suppress warnings; cancel revokes its lease',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    const { grant, session, token } = await f.start('long-session');
    const read = () => f.call('sessions.get', { session_id: session.id });
    const idle = await until(read, (s) => s.runtime.inactivity_warning);
    assert.equal(idle.status, 'running');
    assert.equal(idle.run_policy.timeout_ms, null);
    assert.equal(idle.run_policy.auto_renew_grant, true);
    assert.equal(f.host.grantLifetime(grant.id).session_managed, true);
    const agent = (tool: string, args: Record<string, unknown>) =>
      f.host.invoke(token, { protocol_version: '0.1', tool, arguments: args }) as Promise<any>;
    const pending = await seedLegacyApproval(f.host, f.host.config.grants.find(item => item.id === grant.id)!, 'changes_apply', {
        idempotency_key: 'long-review',
        files: [{ path: 'never-written.txt', expected_hash: null, content: 'review first' }],
    });
    await until(read, (s) => s.runtime.waiting_for_approval && !s.runtime.inactivity_warning);
    await delay(1400);
    assert.equal((await read()).runtime.inactivity_warning, false);
    await f.call('approvals.decide', {
      project_id: 'p0-workspace',
      operation_id: pending.id,
      approved: false,
      note: 'Synthetic denial',
    });
    const command = (
      await agent('commands_start', { idempotency_key: 'long-command', profile_id: 'slow' })
    ).data;
    await until(read, (s) => s.runtime.active_tool);
    await delay(1100);
    assert.equal((await read()).runtime.inactivity_warning, false);
    await until(
      async () => f.host.store.localGet(command.id),
      (o) => o.status === 'succeeded',
    );
    await until(read, (s) => s.runtime.inactivity_warning);
    const events = await f.call('sessions.events', { session_id: session.id, limit: 200 });
    assert.ok(events.some((e: any) => e.kind === 'session.inactivity_warning'));
    assert.ok(events.some((e: any) => e.kind === 'session.activity_resumed'));
    await f.call('sessions.cancel', { session_id: session.id });
    const cancelled = await until(read, (s) => s.status === 'cancelled');
    assert.equal(cancelled.result.stop_reason, 'cancelled');
    assert.equal(f.host.store.revoked(grant.id), true);
    await assert.rejects(agent('files_read', { paths: ['arithmetic.mjs'] }), {
      code: 'GRANT_REVOKED',
    });
  },
);

test(
  'Explicit session deadline reports timeout separately from user cancellation and revokes the lease',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const f = await setup(t);
    const { grant, session } = await f.start('timed-session', {
      timeout_ms: 1000,
      idle_warning_ms: null,
    });
    const result = await until(
      () => f.call('sessions.get', { session_id: session.id }),
      (s) => s.status === 'failed',
    );
    assert.equal(result.result.stop_reason, 'timeout');
    assert.notEqual(result.result.exit_code, 0);
    assert.equal(f.host.store.revoked(grant.id), true);
    assert.ok(
      (await f.call('sessions.events', { session_id: session.id })).some(
        (e: any) =>
          e.payload.native?.code === 'SESSION_TIMEOUT' ||
          (e.kind === 'session.execution_timeout' && e.payload.approval_wait_excluded === true),
      ),
    );
  },
);

test(
  'Historical pending approval excludes elapsed time from a bounded session deadline',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const f = await setup(t);
    const { session, grant } = await f.start('approval-clock-session', {
      timeout_ms: 1000,
      idle_warning_ms: null,
    });
    const pending = await seedLegacyApproval(f.host, f.host.config.grants.find(item => item.id === grant.id)!, 'changes_apply', {
          idempotency_key: 'approval-clock-write',
          files: [
            { path: 'approval-clock.txt', expected_hash: null, content: 'exact approved write' },
          ],
    });
    await until(
      () => f.call('sessions.get', { session_id: session.id }),
      (s) => s.runtime.waiting_for_approval === true,
    );
    await delay(2200);
    const waiting = await f.call('sessions.get', { session_id: session.id });
    assert.ok(['preparing', 'running'].includes(waiting.status));
    assert.equal(waiting.runtime.waiting_for_approval, true);
    await f.host.decideApproval(pending.id, true, 'Approved this test change');
    const timed = await until(
      () => f.call('sessions.get', { session_id: session.id }),
      (s) => s.status === 'failed',
    );
    assert.equal(timed.result.stop_reason, 'timeout');
  },
);

test(
  'A pending user answer pauses the session deadline and idle warning, then real execution times out normally',
  { skip: process.platform !== 'win32', timeout: 20000 },
  async t => {
    const f = await setup(t);
    const {session, token} = await f.start('question-clock-session', {timeout_ms:1000,idle_warning_ms:1000});
    const pending = ((await f.host.invoke(token,{
      protocol_version:'0.1',tool:'agent_user_input',arguments:{
        idempotency_key:'question-clock',provider:'claude',native_tool:'AskUserQuestion',execution_node:'local',
        questions:[{id:'choice',question:'Which option?',options:[{label:'Continue'}]}],
      },
    })) as any).data;
    const read = () => f.call('sessions.get',{session_id:session.id});
    const waiting = await until(read,s => s.runtime.waiting_for_input && s.status==='running');
    assert.equal(waiting.runtime.waiting_for_approval,false);
    assert.equal(waiting.runtime.active_tool,false);
    assert.equal(waiting.runtime.activity.phase,'waiting_input');
    assert.equal(waiting.run_policy.timeout_ms,1000);
    await delay(2300);
    const stillWaiting = await read();
    assert.equal(stillWaiting.status,'running');
    assert.equal(stillWaiting.runtime.waiting_for_input,true);
    assert.equal(stillWaiting.runtime.inactivity_warning,false);
    assert.equal(stillWaiting.run_policy.timeout_ms,1000);
    await f.call('questions.answer',{
      project_id:'p0-workspace',question_id:pending.id,answers:[{id:'choice',selected:['Continue']}],
    });
    await until(read,s => !s.runtime.waiting_for_input);
    const timed = await until(read,s => s.status==='failed');
    assert.equal(timed.result.stop_reason,'timeout');
    assert.equal(timed.runtime.waiting_for_input,false);
    assert.ok((await f.call('sessions.events',{session_id:session.id})).some(
      (event:any) => event.kind==='session.execution_timeout' && event.payload.user_input_wait_excluded===true,
    ));
  },
);

test('Historical session requests retain normalized defaults and idempotency hashes', async (t) => {
  const f = await setup(t);
  const args = sessionSchema.parse({
    id: 'legacy-request',
    project_id: 'p0-workspace',
    node_id: 'local',
    grant_id: 'legacy-grant',
    provider: 'claude',
    prompt: 'legacy request',
    local_executable: process.execPath,
    idempotency_key: 'legacy-request',
  });
  assert.equal(args.timeout_ms, 600000);
  const { auto_renew_grant, idle_warning_ms, ...legacy } = args;
  const now = new Date().toISOString();
  f.backend.db
    .prepare(
      'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      args.id,
      args.project_id,
      args.node_id,
      args.grant_id,
      args.provider,
      args.idempotency_key,
      hash(canonical(legacy)),
      JSON.stringify(legacy),
      'succeeded',
      now,
      now,
    );
  const same = await f.call('sessions.create', legacy);
  assert.equal(same.id, args.id);
  assert.equal(same.status, 'succeeded');
  assert.equal(same.run_policy.auto_renew_grant, false);
  await assert.rejects(f.call('sessions.create', { ...legacy, timeout_ms: null }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  await assert.rejects(f.call('sessions.create', { ...legacy, auto_renew_grant: true }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
});

test(
  'Host shutdown ends an unlimited owned session rather than leaving an orphan process',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async (t) => {
    const f = await setup(t);
    const { session } = await f.start('host-shutdown', { idle_warning_ms: null });
    await until(
      () => f.call('sessions.events', { session_id: session.id }),
      (events) => events.some((e: any) => e.kind === 'session.started'),
    );
    await f.host.close();
    const result = await f.call('sessions.get', { session_id: session.id });
    assert.equal(result.status, 'cancelled');
    assert.equal(result.result.stop_reason, 'host_closed');
    assert.equal(f.backend.sessions.live.size, 0);
  },
);
