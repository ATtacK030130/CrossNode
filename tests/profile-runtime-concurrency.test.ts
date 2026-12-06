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
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamScheduler } from '../packages/coordinator/src/team-scheduler.ts';
import { DatabaseSync } from 'node:sqlite';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-profile-concurrency-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  backend.sessions.prepareNode = async () =>
    backend.sessions.scheduler.sample('local', {
      received_at: new Date().toISOString(),
      available_bytes: 8 * 1024 ** 3,
      cpu_percent: 0,
    });
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-profile-concurrency-'));
    await fs.rm(resolved, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  return { backend, call, project: fixture.config.workspace.id };
}

for (const provider of ['codex', 'claude'] as const) {
  test(
    `Two independent ${provider} conversations sharing one profile reach runtime admission together`,
    { skip: process.platform !== 'win32', timeout: 20000 },
    async (t) => {
      const f = await setup(t);
      const admitted: Array<{ conversationId: string; directory: string }> = [];
      t.mock.method(
        f.backend.sessions.conversationRuntimes,
        'run',
        async (options: Parameters<typeof f.backend.sessions.conversationRuntimes.run>[0]) => {
          admitted.push({ conversationId: options.conversationId, directory: options.directory });
          options.onDispatch(false);
          await new Promise<void>((resolve) => {
            if (options.signal.aborted) resolve();
            else options.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          options.collect(
            'stdout',
            Buffer.from(
              JSON.stringify({ type: 'crossnode.exit', exit_code: 1, cancelled: true }) + '\n',
            ),
          );
        },
      );
      await f.call('agent_profiles.create', {
        id: 'shared-profile',
        name: 'Shared synthetic profile',
        provider,
        node_id: 'local',
        executable: process.execPath,
        model: 'synthetic',
        web_search: 'disabled',
      });
      for (const id of ['chat-a', 'chat-b']) {
        const chat = await f.call('conversations.create', {
          id,
          project_id: f.project,
          agent_profile_id: 'shared-profile',
          expected_profile_revision: 1,
        });
        await f.call('conversations.send', {
          conversation_id: id,
          expected_revision: chat.revision,
          id: id + '-turn',
          text: 'wait without invoking a model',
          idempotency_key: id + '-send',
        });
      }
      const deadline = Date.now() + 5000;
      while (admitted.length < 2 && Date.now() < deadline) await delay(10);
      assert.equal(admitted.length, 2, JSON.stringify(f.backend.sessions.scheduler.status()));
      assert.notEqual(admitted[0].directory, admitted[1].directory);
      assert.equal(f.backend.sessions.scheduler.activeCount, 2);
      assert.equal(
        f.backend.teamService.scheduler.ports.profileBusy!('shared-profile'),
        false,
        'team admission may share a profile with independent manual conversations',
      );
      assert.equal(f.backend.teamService.scheduler.ports.exclusiveRuntime!('shared-profile'), null);
      const chat = await f.call('conversations.get', { conversation_id: 'chat-a' });
      await assert.rejects(
        f.call('conversations.send', {
          conversation_id: 'chat-a',
          expected_revision: chat.revision,
          id: 'same-chat-overlap',
          text: 'must remain serialized',
          idempotency_key: 'same-chat-overlap',
        }),
        { code: 'BUSY' },
      );
    },
  );
}

test('Team service retains node-scoped DSH home identity across profiles', async (t) => {
  const f = await setup(t);
  const get = t.mock.method(
    f.backend.teamService.ports.profiles,
    'get',
    (id: string) =>
      ({
        id,
        provider: 'dsh',
        node_id: id === 'remote' ? 'remote' : 'local',
        dsh: {
          home:
            id === 'other'
              ? 'C:\\other-home'
              : id === 'alias'
                ? 'c:\\SHARED-HOME'
                : 'C:\\shared-home',
        },
      }) as any,
  );
  try {
    const key = f.backend.teamService.scheduler.ports.exclusiveRuntime!;
    if (process.platform === 'win32') assert.equal(key('primary'), key('alias'));
    assert.notEqual(key('primary'), key('other'));
    assert.notEqual(key('primary'), key('remote'));
  } finally {
    get.mock.restore();
  }
});

for (const exclusive of [null, 'remote/shared-dsh-home']) {
  test(`Cross-team profile sharing ${exclusive ? 'preserves shared-home exclusion' : 'admits independent processes'}`, async (t) => {
    const db = new DatabaseSync(':memory:');
    const store = new TeamStore(db);
    const sessions = new Map<string, { status: string }>();
    const scheduler = new TeamScheduler(store, {
      availableSlots: () => 4 - sessions.size,
      projectState: () => ({ open: true, fenced: false, write_busy: false }),
      exclusiveRuntime: () => exclusive,
      profileBusy: () => false,
      validate: () => {},
      launch: async (context) => {
        sessions.set(context.session_id, { status: 'running' });
        return {
          kind: 'started',
          session_id: context.session_id,
          grant_id: 'grant-' + context.session_id,
        };
      },
      session: (id) => sessions.get(id) ?? null,
      cancel: async (id) => {
        const session = sessions.get(id);
        if (session) session.status = 'cancelled';
      },
    });
    t.after(async () => {
      await scheduler.close();
      db.close();
    });
    for (const id of ['a', 'b']) {
      const team = store.create({
        id,
        task_id: 'task-' + id,
        project_id: 'project-' + id,
        name: id,
        goal: 'synthetic',
        supervisor_member_id: 'lead',
        members: [
          {
            id: 'lead',
            agent_profile_id: exclusive ? 'dsh-profile-' + id : 'shared-profile',
            expected_profile_revision: 1,
            role: 'builder',
            scope: { modes: ['read'] },
          },
        ],
      });
      store.start(id, team.revision);
    }
    await scheduler.tick();
    const jobs = store.list().flatMap((team) => store.jobs(team.definition.id));
    assert.equal(jobs.filter((job) => job.status === 'running').length, exclusive ? 1 : 2);
    assert.equal(jobs.filter((job) => job.status === 'queued').length, exclusive ? 1 : 0);
  });
}
