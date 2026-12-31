import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { hash } from '../packages/p0-host/src/hash.ts';

async function concurrentTurns(t: TestContext, canHibernate: (key: string) => boolean) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-concurrent-retirement-'));
  const capabilities = path.join(root, 'capabilities');
  const token = path.join(capabilities, 'fixture.token');
  await fs.mkdir(capabilities);
  await fs.writeFile(token, 'fixture');
  const host = { config: { state_dir: root, workspace: { id: 'project' } }, files: { root }, shutdownHooks: new Set() };
  const pool = new ConversationRuntimes({ live: new Map() } as any, 8);
  const internal = pool as any;
  t.after(async () => {
    await pool.close();
    await fs.unlink(token);
    await fs.rmdir(capabilities);
    await fs.rmdir(root);
  });

  const ids = Array.from({ length: 10 }, (_, i) => 'chat-' + i);
  const ready = new Set<string>();
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const passes: Promise<unknown>[] = [];
  const trim = internal.trimIdleResidents.bind(pool);
  internal.trimIdleResidents = (node: string) => {
    const done = trim(node);
    passes.push(done);
    return done;
  };
  pool.canHibernateRuntime = ({ conversationId }) => ({ allowed: canHibernate(conversationId), reason: 'fixture' });
  internal.bundles = { identity: async () => 'fixture' };
  internal.start = async (entry: any) => {
    const receive = internal.receiver(entry);
    const send = (frame: unknown) => receive('stdout', Buffer.from(JSON.stringify(frame) + '\n'));
    entry.readyResolve();
    return {
      endpoint: 'fixture', mcpCommand: 'fixture', mcpScript: 'fixture', close: async () => {},
      async prepareTurn(_files: unknown, _command: unknown, prepare: () => void, publish: () => void) {
        prepare();
        publish();
        const id = entry.active.id;
        const native = 'native-' + id;
        send({ type: 'crossnode.runtime.accepted', id });
        send({ type: 'crossnode.runtime.event', id, event: { method: 'crossnode/promptAnchor',
          params: { provider: 'codex', native_session_id: native, turn_id: id, prompt_sha256: hash('fixture') } } });
        send({ type: 'crossnode.runtime.event', id, event: { method: 'turn/completed',
          params: { threadId: native, turn: { id, status: 'completed' } } } });
        send({ type: 'crossnode.runtime.done', id, status: 'completed', reusable: true, model_started: true });
      },
      // Complete the last transport cleanup of every turn together. All are
      // idle, but each is still protected by run()'s admission during trim.
      async remove() {
        ready.add(entry.key);
        if (ready.size === ids.length) release();
        await barrier;
      },
    };
  };
  await Promise.all(ids.map(id => pool.run({
    conversationId: id, args: { id, node_id: 'local', provider: 'codex', grant_id: 'fixture' },
    host, directory: path.join(root, id), prompt: 'fixture', images: [],
    profile: { provider: 'codex', runtime_hash: 'fixture', executable: 'fixture', runtime: { environment_keys: [] } },
    signal: new AbortController().signal, confirmedStop: () => false, onDispatch() {}, collect() {},
  } as any)));
  assert.equal(internal.admissions.size, 0);
  assert.equal(internal.entries.size, 10);
  assert([...internal.entries.values()].every(e => e.completedNativeId && !e.active));
  const flush = async () => {
    await nextTick();
    await Promise.all(passes);
    return passes.length;
  };
  return { pool, internal, flush };
}

test('concurrent completions trim idle excess after admission release without another turn', async t => {
  const { internal, flush } = await concurrentTurns(t, () => true);
  const passes = await flush();
  assert.equal(internal.entries.size, 8);
  assert.equal(passes, 11, 'ten initial trims share a single follow-up');
  assert.equal(await flush(), passes, 'no polling after the budget is met');
});

test('late settlement retries only on its node and leaves busy and protected workers alone', async t => {
  let settled = false;
  const { pool, internal, flush } = await concurrentTurns(t, key => settled && key !== 'chat-0');
  const blocked = await flush();
  assert.equal(internal.entries.size, 10);
  assert.equal(await flush(), blocked, 'a business blocker must not start a retry loop');
  settled = true;
  pool.noteTurnSettled('remote');
  assert.equal(await flush(), blocked);
  internal.admissions.add('chat-1');
  internal.entries.get('chat-2').mcpMaintenance = Promise.resolve();
  for (let i = 0; i < 10; i++) pool.noteTurnSettled('local');
  assert.equal(await flush(), blocked + 1);
  assert.equal(internal.entries.size, 8);
  for (const id of ['chat-0', 'chat-1', 'chat-2']) assert(internal.entries.has(id));
  pool.noteTurnSettled('local');
  assert.equal(await flush(), blocked + 1, 'nothing to recheck once the budget is met');
});
