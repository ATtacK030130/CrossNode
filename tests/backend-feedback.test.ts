import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { eventEpoch } from '../packages/p0-host/src/event-cursor.ts';
import { hash, canonical } from '../packages/p0-host/src/hash.ts';
import { testPng } from './fixtures/png.ts';
const wait = async <T>(read: () => Promise<T>, ready: (value: T) => boolean) => {
  const end = Date.now() + 12000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await new Promise((r) => setTimeout(r, 30));
  } while (Date.now() < end);
  throw new Error('Fixture outcome not confirmed');
};
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-feedback-'));
  const fixture = await createFixture(path.join(directory, 'fixture')),
    host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host),
    launch = await server.listen(),
    backend = server.backend;
  await backend.teamService.scheduler.close(); // All team state fixtures remain non-dispatching.
  t.after(async () => {
    await server.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(real, path.resolve(directory));
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-feedback-'));
    await fs.rm(real, { recursive: true });
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' }),
    cookie = login.headers.get('set-cookie')!.split(';')[0];
  const headers = {
    cookie,
    origin: launch.endpoint,
    'Content-Type': 'application/json',
    'X-Crossnode-Control': '1',
  };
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
  const profile = await call('agent_profiles.create', {
    id: 'fixture-agent',
    name: 'Synthetic only',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [path.resolve('tests/fixtures/extension-agent.mjs')],
  });
  const team = async (id: string) => {
    await call('tasks.create', {
      id: id + '-task',
      project_id: fixture.config.workspace.id,
      title: 'Synthetic task',
    });
    return backend.teamStore.create({
      id,
      project_id: fixture.config.workspace.id,
      task_id: id + '-task',
      name: id,
      goal: 'Synthetic backend acceptance; no real model',
      supervisor_member_id: 'member',
      members: [
        {
          id: 'member',
          agent_profile_id: profile.id,
          expected_profile_revision: profile.revision,
          role: 'reviewer',
          scope: { modes: ['read', 'execute'], command_profiles: ['probe'] },
        },
      ],
    });
  };
  return {
    directory,
    fixture,
    host,
    server,
    launch,
    backend,
    call,
    team,
    headers,
    profile,
    project_id: fixture.config.workspace.id,
  };
}
test('Scoped operation pagination filters before LIMIT and preserves complete matching history beyond 200 rows', async (t) => {
  const f = await setup(t);
  const grant = await f.call('grants.issue', {
    project_id: f.project_id,
    session_id: 'scoped-session',
    modes: ['read'],
  });
  const first = f.host.store.create(grant.id, 'commands_start', 'old-matching', {
    profile_id: 'probe',
  }).operation;
  for (let i = 0; i < 220; i++)
    f.host.store.create('foreign-grant', 'commands_start', 'noise-' + i, { profile_id: 'probe' });
  const second = f.host.store.create(grant.id, 'commands_start', 'new-matching', {
    profile_id: 'probe',
  }).operation;
  const page = await f.call('operations.page', {
    project_id: f.project_id,
    session_id: 'scoped-session',
    limit: 1,
  });
  assert.deepEqual(
    page.operations.map((op: any) => op.id),
    [second.id],
  );
  assert.ok(page.next_cursor);
  const earlier = await f.call('operations.page', {
    project_id: f.project_id,
    grant_id: grant.id,
    before: page.next_cursor,
    limit: 1,
  });
  assert.deepEqual(
    earlier.operations.map((op: any) => op.id),
    [first.id],
  );
  assert.equal(earlier.next_cursor, null);
  assert.deepEqual(
    (
      await f.call('operations.page', {
        project_id: f.project_id,
        session_id: 'scoped-session',
        grant_id: 'foreign-grant',
      })
    ).operations,
    [],
  );
});
test('Approval lists and details project exact team/job/member IDs and preserve command metadata semantics', async (t) => {
  const f = await setup(t),
    team = await f.team('approval-team');
  f.backend.teamStore.start(team.definition.id, team.revision);
  const current = f.backend.teamStore.get(team.definition.id);
  f.backend.teamStore.enqueue(
    team.definition.id,
    current.revision,
    {
      id: 'approval-job',
      member_id: 'member',
      title: 'Scoped command',
      prompt: 'Synthetic',
      kind: 'work',
      access: 'write',
      depends_on: [],
    },
    { type: 'owner' },
    'approval-job',
  );
  const claimed = f.backend.teamStore.claim(
    team.definition.id,
    'approval-job',
    'synthetic-approval-session',
  )!;
  const grant = await f.call('grants.issue', {
    project_id: f.project_id,
    session_id: claimed.session_id,
    modes: ['read', 'execute'],
    command_profiles: ['probe'],
    approval_tools: ['commands_start'],
  });
  f.backend.teamStore.bindSession(claimed.id, claimed.session_id!, grant.id);
  const args = { profile_id: 'probe', idempotency_key: 'approval-operation' },
    operation = f.host.store.create(
      grant.id,
      'commands_start',
      'approval-operation',
      args,
    ).operation;
  f.host.store.requestApproval(operation.id, 'synthetic-policy-hash');
  const list = await f.call('approvals.list', { project_id: f.project_id });
  assert.equal(list.length, 1);
  assert.equal(list[0].team_id, team.definition.id);
  assert.equal(list[0].job_id, claimed.id);
  assert.equal(list[0].member_id, 'member');
  assert.equal(list[0].task_id, 'approval-team-task');
  assert.equal(list[0].content_redacted, false);
  const detail = await f.call('approvals.get', {
    project_id: f.project_id,
    operation_id: operation.id,
  });
  assert.equal(detail.job_id, claimed.id);
  assert.equal(detail.content_redacted, false);
});
test('Project SSE resets stale generations and future cursors without reopening a retired Team stream', async (t) => {
  const f = await setup(t);
  f.host.store.event('local-owner', null, 'fixture.message', {});
  const state = await f.call('events.state', { source: 'project', project_id: f.project_id });
  const extra = new DatabaseSync(path.join(f.fixture.state, 'operations.sqlite'));
  assert.equal(eventEpoch(extra), state.epoch);
  extra.close();
  await assert.rejects(f.call('events.state', { source: 'team', team_id: 'old' }), { code: 'NOT_FOUND' });
  for (const epoch of ['previous-database', state.epoch]) {
    const response = await fetch(
      f.launch.endpoint + '/api/v1/events?project_id=' + f.project_id + '&after=999999&epoch=' + epoch,
      { headers: f.headers, signal: AbortSignal.timeout(8000) },
    );
    assert.equal(response.headers.get('X-Crossnode-Event-Epoch'), state.epoch);
    const reader = response.body!.getReader();
    let text = '';
    try {
      while (!text.includes('fixture.message')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value);
      }
    } finally {
      await reader.cancel();
    }
    assert.match(text, /event: reset/);
    assert.match(text, /(epoch_changed|cursor_ahead)/);
    assert.match(text, /fixture.message/);
  }
});
test('Character PNG/sprite imports are immutable, validated, owner-authenticated, resolvable and archived without changing Agent runtime', async (t) => {
  const f = await setup(t),
    bytes = testPng(),
    input = {
      id: 'fixture-character',
      label: 'Fixture',
      mime_type: 'image/png',
      image_base64: bytes.toString('base64'),
      clips: {
        idle: { frames: [{ x: 0, y: 0, width: 1, height: 1, duration_ms: 100 }], loop: true },
      },
    };
  const runtime = await f.call('agent_profiles.preview', { id: f.profile.id });
  const asset = await f.call('characters.import', input);
  assert.equal(asset.available, true);
  assert.equal(asset.clips.idle.frames.length, 1);
  assert.equal((await f.call('characters.import', input)).hash, asset.hash);
  await assert.rejects(f.call('characters.import', { ...input, label: 'Changed' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  await assert.rejects(
    f.call('characters.import', {
      ...input,
      id: 'outside-frame',
      clips: { idle: { frames: [{ x: 9999, y: 0, width: 1, height: 1, duration_ms: 100 }] } },
    }),
  );
  await assert.rejects(
    f.call('characters.import', {
      ...input,
      id: 'bad-image',
      image_base64: Buffer.from('<svg onload="alert(1)"/>').toString('base64'),
    }),
  );
  assert.equal((await fetch(f.launch.endpoint + asset.asset_url)).status, 401);
  const served = await fetch(f.launch.endpoint + asset.asset_url, {
    headers: { cookie: f.headers.cookie },
  });
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), bytes);
  await f.call('appearances.set', {
    agent_profile_id: f.profile.id,
    expected_revision: 0,
    appearance: { character_ref: input.id },
  });
  assert.equal((await f.call('appearances.get', { agent_profile_id: f.profile.id })).appearance.character_ref, input.id);
  assert.equal(
    (await f.call('agent_profiles.preview', { id: f.profile.id })).runtime_hash,
    runtime.runtime_hash,
  );
  await assert.rejects(
    f.call('characters.archive', { id: asset.id, expected_hash: 'sha256:' + '0'.repeat(64) }),
    { code: 'VERSION_CONFLICT' },
  );
  await f.call('characters.archive', { id: asset.id, expected_hash: asset.hash });
  assert.equal(
    (await fetch(f.launch.endpoint + asset.asset_url, { headers: { cookie: f.headers.cookie } }))
      .status,
    404,
  );
  assert.equal((await f.call('characters.list')).length, 0);
  assert.equal((await f.call('characters.list', { include_archived: true })).length, 1);
});
test(
  'Known session completion persists activity and session tails',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const f = await setup(t);
    const grant = await f.call('grants.issue', {
      project_id: f.project_id,
      session_id: 'activity-session',
      modes: ['read'],
    });
    await f.call('sessions.create', {
      id: 'activity-session',
      project_id: f.project_id,
      grant_id: grant.id,
      agent_profile_id: f.profile.id,
      expected_profile_revision: f.profile.revision,
      prompt: 'finish synthetic',
      timeout_ms: null,
      idempotency_key: 'activity-session',
    });
    const session = await wait<any>(
      () => f.call('sessions.get', { session_id: 'activity-session' }),
      (value) => value.status === 'succeeded' && !f.backend.sessions.live.has(value.id),
    );
    assert.ok(session.runtime.last_activity_at);
    const events = await f.call('sessions.events', { session_id: session.id }),
      tail = await f.call('sessions.events', { session_id: session.id, latest: true, limit: 2 });
    assert.deepEqual(tail, events.slice(-2));
  },
);
