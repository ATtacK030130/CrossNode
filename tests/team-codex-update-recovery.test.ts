import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { TeamLaunchContext } from '../packages/coordinator/src/team-scheduler.ts';
import type { AgentProfile } from '../packages/agent-host/src/profile.ts';

const windows = { skip: process.platform !== 'win32', timeout: 30000 };

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-team-codex-update-'));
  const previousData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = directory;
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service') });
  // Drive the real scheduler ports explicitly, without its timer creating unrelated rounds.
  await backend.teamService.scheduler.close();
  t.after(async () => {
    try {
      await backend.close();
      await host.close();
    } finally {
      if (previousData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previousData;
      const resolved = await fs.realpath(directory);
      assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(resolved).startsWith('crossnode-team-codex-update-'));
      await fs.rm(resolved, { recursive: true, force: true });
    }
  });
  const bin = path.join(directory, 'OpenAI', 'Codex', 'bin');
  const old = path.join(bin, '11111111', 'codex.exe');
  const next = path.join(bin, '22222222', 'codex.exe');
  const newest = path.join(bin, '33333333', 'codex.exe');
  const write = async (filename: string) => {
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, Buffer.alloc(2048));
  };
  await write(old);
  const input: AgentProfile = {
    id: 'codex-update', name: 'Codex update', provider: 'codex', node_id: 'local',
    executable: old, executable_args: [], model: 'profile-model', web_search: 'disabled',
    environment_keys: [], native_config: { kind: 'codex', home: path.join(directory, 'native-home') },
  };
  const profile = backend.agentProfiles.create(input);
  const launches: Array<{ executable: string; model: string | null }> = [];
  // Persist the actual session request and effective executable, but never execute the dummy EXE.
  t.mock.method(backend.sessions as any, 'launch', async (args: any, _host: unknown, _state: unknown, runtime: any) => {
    launches.push({ executable: args.local_executable, model: runtime.model });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params }) as { data: any }).data;
  const create = async (legacy = false) => {
    await call('tasks.create', { id: 'upgrade-task', project_id: fixture.config.workspace.id,
      title: 'Codex upgrade fixture', description: 'No real model is launched.' });
    await backend.teamService.ownerInvoke('teams.create', {
      id: 'upgrade-team', project_id: fixture.config.workspace.id, task_id: 'upgrade-task',
      name: 'Upgrade team', goal: 'Validate an executable migration without a real model.',
      supervisor_member_id: 'leader', members: [{ id: 'leader', agent_profile_id: profile.id,
        expected_profile_revision: profile.revision, role: 'reviewer',
        scope: { modes: ['read'], command_profiles: [], approval_tools: [] },
        runtime_options: { model: 'job-model' } }],
    });
    if (legacy) {
      const snapshots = backend.teamStore.get('upgrade-team').profile_snapshots as Record<string, any>;
      delete snapshots.leader.runtime_snapshot;
      backend.db.prepare('UPDATE teams SET profile_snapshots_json=? WHERE id=?')
        .run(JSON.stringify(snapshots), 'upgrade-team');
    }
    return backend.teamStore.get('upgrade-team');
  };
  const queuedContext = (jobId = 'upgrade-job', sessionId = 'upgrade-session'): TeamLaunchContext => {
    let team = backend.teamStore.get('upgrade-team');
    if (team.status === 'draft') backend.teamStore.start(team.definition.id, team.revision);
    team = backend.teamStore.get(team.definition.id);
    const job = backend.teamStore.enqueue(team.definition.id, team.revision, {
      id: jobId, member_id: 'leader', title: 'Upgrade fixture',
      prompt: 'Synthetic prompt. No model.', access: 'read', kind: 'supervisor', depends_on: [],
    }, { type: 'owner' }, jobId);
    team = backend.teamStore.get(team.definition.id);
    return { team, member: team.definition.members[0], job,
      session_id: sessionId, signal: new AbortController().signal };
  };
  const launch = async (context: TeamLaunchContext) => {
    await backend.teamService.scheduler.ports.validate(context);
    const claimed = backend.teamStore.claim(context.team.definition.id, context.job.id, context.session_id);
    assert.ok(claimed);
    context.job = claimed;
    context.team = backend.teamStore.get(context.team.definition.id);
    return backend.teamService.scheduler.ports.launch(context);
  };
  const upgrade = async (from = old, to = next) => {
    await fs.unlink(from);
    await write(to);
  };
  const update = (change: Partial<AgentProfile>) => backend.agentProfiles.update(profile.id,
    backend.agentProfiles.get(profile.id).revision, { ...input, ...change });
  return { directory, host, backend, old, next, newest, input, profile, launches,
    create, queuedContext, launch, upgrade, update };
}

for (const legacy of [true, false]) {
  test(`${legacy ? 'Legacy hash-only' : 'Full snapshot'} team follows a managed Codex upgrade through both launch gates`, windows, async t => {
    const f = await setup(t);
    const team = await f.create(legacy);
    const frozen = JSON.stringify(team.profile_snapshots);
    await f.upgrade();
    // A display-only revision must not prevent recovery from the original frozen profile.
    f.update({ name: 'Renamed Codex' });
    const result = await f.launch(f.queuedContext());
    assert.equal(result.kind, 'started', JSON.stringify(result));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.launches, [{ executable: f.next, model: 'job-model' }]);
    const session = f.backend.sessions.get('upgrade-session');
    assert.equal(session.agent_profile?.executable, f.next);
    assert.equal(session.agent_profile?.runtime.native_config?.kind, 'codex');
    assert.equal(f.backend.agentProfiles.get(f.profile.id).executable, f.old);
    assert.equal(JSON.stringify(f.backend.teamStore.get('upgrade-team').profile_snapshots), frozen);
  });
}

test('A team created after one recovery follows another upgrade from its resolved snapshot', windows, async t => {
  const f = await setup(t);
  await f.upgrade();
  const team = await f.create();
  const frozen = team.profile_snapshots.leader as any;
  assert.equal(frozen.runtime_snapshot.executable, f.next);
  await f.upgrade(f.next, f.newest);
  const result = await f.launch(f.queuedContext());
  assert.equal(result.kind, 'started', JSON.stringify(result));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.launches, [{ executable: f.newest, model: 'job-model' }]);
  assert.equal((f.backend.teamStore.get('upgrade-team').profile_snapshots.leader as any)
    .runtime_snapshot.executable, f.next, 'authorization history is not rewritten');
});

test('A legacy team frozen after an earlier recovery reconstructs its base binding from its own session path', windows, async t => {
  const f = await setup(t);
  await f.upgrade();
  const team = await f.create(true);
  const frozen = JSON.stringify(team.profile_snapshots);
  const first = await f.launch(f.queuedContext());
  assert.equal(first.kind, 'started', JSON.stringify(first));
  if (first.kind !== 'started') assert.fail('Expected the original synthetic session');
  await new Promise(resolve => setImmediate(resolve));
  const previous = f.backend.sessions.get('upgrade-session').agent_profile!;
  assert.equal(previous.model, 'job-model');
  assert.notEqual(previous.runtime_hash, (team.profile_snapshots.leader as any).runtime_hash,
    'the member inference override is not the frozen base profile');
  f.backend.teamStore.bindSession('upgrade-job', first.session_id, first.grant_id);
  f.backend.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id=?").run(first.session_id);
  f.backend.teamStore.finishJob('upgrade-job', 'succeeded');
  await f.upgrade(f.next, f.newest);
  const second = await f.launch(f.queuedContext('next-job', 'next-session'));
  assert.equal(second.kind, 'started', JSON.stringify(second));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.launches, [
    { executable: f.next, model: 'job-model' },
    { executable: f.newest, model: 'job-model' },
  ]);
  assert.equal(JSON.stringify(f.backend.teamStore.get('upgrade-team').profile_snapshots), frozen);
  assert.equal(f.backend.sessions.get('upgrade-session').agent_profile?.executable, f.next);
});

for (const field of ['native_config', 'environment_keys', 'executable_args', 'model'] as const) {
  test(`A recovered Codex path cannot hide a changed ${field} in a team`, windows, async t => {
    const f = await setup(t);
    await f.create(true);
    await f.upgrade();
    const changes: Partial<AgentProfile> = field === 'native_config'
      ? { native_config: { kind: 'codex', home: path.join(f.directory, 'different-account') } }
      : field === 'environment_keys' ? { environment_keys: ['OTHER_ACCOUNT_KEY'] }
      : field === 'executable_args' ? { executable_args: [path.join(f.directory, 'different-wrapper.mjs')] }
      : { model: 'different-profile-model' };
    f.update(changes);
    const context = f.queuedContext();
    await assert.rejects(async () => f.backend.teamService.scheduler.ports.validate(context), { code: 'TEAM_PROFILE_CHANGED' });
    assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()?.n, 0);
    assert.deepEqual(f.launches, []);
  });
}

test('A team rechecks actual configuration changes after asynchronous grant issuance', windows, async t => {
  const f = await setup(t);
  await f.create();
  await f.upgrade();
  const issue = f.backend.teamService.ports.issueGrant;
  let issued: string | undefined;
  f.backend.teamService.ports.issueGrant = async input => {
    const grant = await issue(input);
    issued = grant.id;
    f.update({ native_config: { kind: 'codex', home: path.join(f.directory, 'changed-during-grant') } });
    return grant;
  };
  const result = await f.launch(f.queuedContext());
  assert.equal(result.kind, 'rejected', JSON.stringify(result));
  if (result.kind !== 'rejected') assert.fail('Expected a proven non-launch rejection');
  assert.equal(result.error.code, 'TEAM_PROFILE_CHANGED');
  assert.ok(issued);
  assert.equal(f.host.store.revoked(issued), true);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()?.n, 0);
  assert.deepEqual(f.launches, []);
});

test('A further managed upgrade during grant issuance is accepted by the final team launch gate', windows, async t => {
  const f = await setup(t);
  await f.create();
  await f.upgrade();
  const issue = f.backend.teamService.ports.issueGrant;
  f.backend.teamService.ports.issueGrant = async input => {
    const grant = await issue(input);
    await f.upgrade(f.next, f.newest);
    return grant;
  };
  const result = await f.launch(f.queuedContext());
  assert.equal(result.kind, 'started', JSON.stringify(result));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.launches, [{ executable: f.newest, model: 'job-model' }]);
});

test('An unprovable legacy runtime hash is not silently replaced during Codex recovery', windows, async t => {
  const f = await setup(t);
  const team = await f.create(true);
  const snapshots = team.profile_snapshots as Record<string, any>;
  snapshots.leader.runtime_hash = 'sha256:' + '0'.repeat(64);
  f.backend.db.prepare('UPDATE teams SET profile_snapshots_json=? WHERE id=?')
    .run(JSON.stringify(snapshots), team.definition.id);
  await f.upgrade();
  await assert.rejects(async () => f.backend.teamService.scheduler.ports.validate(f.queuedContext()), { code: 'TEAM_PROFILE_CHANGED' });
  assert.deepEqual(f.launches, []);
});
