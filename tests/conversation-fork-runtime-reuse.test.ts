import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';

const source = '11111111-1111-4111-8111-111111111111';
const child = '22222222-2222-4222-8222-222222222222';
const fork = { source_native_session_id: source, before_message_id: 'message-before-edit' };

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-fork-reuse-'));
  await fs.mkdir(path.join(directory, 'capabilities'));
  const node = { remote_platform: 'linux', remote_root: '/owned', username: 'root', execution_user: 'dev' };
  const pool = new ConversationRuntimes({ config: () => node } as any), internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  const submitted: any[] = [], dispatches: boolean[] = [], grants: string[] = [];
  const projected = new Map<string, string>();
  let launches = 0, closes = 0, profileHash = 'profile';
  let customFrames: ((id: string) => any[]) | undefined;
  let beforeDone: (() => void) | undefined;
  internal.start = async (entry: any) => {
    launches++;
    const receive = internal.receiver(entry);
    entry.readyResolve();
    return { endpoint: 'http://127.0.0.1:1234', mcpCommand: '/usr/bin/node', mcpScript: '/owned/mcp',
      remove: async () => {}, close: async () => { closes++; },
      prepareTurn: async (files: any[], command: any, prepared: () => void, publish: () => void) => {
        prepared(); publish();
        const parsed = JSON.parse(command.bytes), id = parsed.id;
        submitted.push(parsed); grants.push(files.find(file => file.name.endsWith('.token')).bytes.toString());
        const nativeId = parsed.input.fork ? child : parsed.input.resume;
        const frames = customFrames?.(id) ?? [
          { type: 'crossnode.runtime.accepted', id },
          { type: 'crossnode.runtime.event', id, event: { type: 'system', subtype: 'init', session_id: nativeId } },
          { type: 'crossnode.runtime.event', id, event: { type: 'result', subtype: 'success', is_error: false, session_id: nativeId } },
          { type: 'crossnode.runtime.done', id, status: 'completed', reusable: true, model_started: true },
        ];
        for (const frame of frames) {
          if (frame.type === 'crossnode.runtime.done') beforeDone?.();
          receive('stdout', Buffer.from(JSON.stringify(frame) + '\n'));
        }
      },
    };
  };
  const host = { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() };
  const send = async (id: string, options: { fork?: typeof fork; resume?: string; conversationId?: string } = {}) => {
    await fs.writeFile(path.join(directory, 'capabilities', id + '.token'), 'authority-for-' + id);
    return pool.run({ conversationId: options.conversationId ?? 'chat',
      args: { id, node_id: 'remote', provider: 'claude', grant_id: id }, host,
      profile: { provider: 'claude', runtime_hash: profileHash, runtime: {}, executable: '/fixture/claude' },
      directory: '/owned/runtime', prompt: 'new message ' + id, images: [], ...options,
      signal: new AbortController().signal, confirmedStop: () => false,
      onDispatch: (reused: boolean) => { dispatches.push(reused); },
      collect: (_stream: 'stdout' | 'stderr', bytes: Buffer) => {
        const event = JSON.parse(bytes.toString());
        if (event.type === 'system' && event.subtype === 'init' || event.type === 'result')
          if (event.session_id) projected.set(id, event.session_id);
      },
    } as any);
  };
  t.after(async () => {
    await pool.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-fork-reuse-'));
    await fs.rm(directory, { recursive: true });
  });
  return { send, pool, internal, submitted, dispatches, grants, projected, node,
    get launches() { return launches; }, get closes() { return closes; },
    frames(value: typeof customFrames) { customFrames = value; },
    beforeDone(value: typeof beforeDone) { beforeDone = value; },
    changeProfile() { profileHash = 'changed-profile'; },
  };
}

test('successful fork promotes its exact confirmed child for hot follow-ups without sharing turn authority', async t => {
  const f = await fixture(t);
  f.beforeDone(() => assert.equal(f.projected.get('fork-turn'), child, 'native context is projected before promotion'));
  await f.send('fork-turn', { fork });
  f.beforeDone(undefined);
  await f.send('follow-up', { resume: f.projected.get('fork-turn') });
  await f.send('third', { resume: child });
  assert.equal(f.launches, 1); assert.equal(f.closes, 0);
  assert.deepEqual(f.dispatches, [false, true, true]);
  assert.deepEqual(f.grants, ['authority-for-fork-turn', 'authority-for-follow-up', 'authority-for-third']);
  assert.equal(f.submitted[0].input.resume, undefined);
  assert.deepEqual(f.submitted[0].input.fork, fork);
  assert.deepEqual(f.submitted.slice(1).map(command => [command.input.resume, command.input.fork]), [[child, undefined], [child, undefined]]);
  assert.deepEqual(f.submitted.map(command => command.input.prompt), ['new message fork-turn', 'new message follow-up', 'new message third']);
});

for (const resume of [source, undefined, 'another-native-context']) {
  test('fork residency is not reused when next resume targets ' + String(resume), async t => {
    const f = await fixture(t); await f.send('fork-turn', { fork });
    await f.send('different-context', { resume });
    assert.equal(f.launches, 2); assert.equal(f.closes, 1);
    assert.deepEqual(f.dispatches, [false, false]);
    assert.equal(f.submitted[1].input.resume, resume);
  });
}

for (const mutation of ['new fork', 'profile', 'execution identity', 'separate conversation'] as const) {
  test('confirmed fork reuse preserves replacement boundary: ' + mutation, async t => {
    const f = await fixture(t); await f.send('fork-turn', { fork });
    if (mutation === 'profile') f.changeProfile();
    if (mutation === 'execution identity') f.node.execution_user = 'another-user';
    await f.send('next', mutation === 'new fork' ? { fork } : { resume: child,
      ...(mutation === 'separate conversation' ? { conversationId: 'different-chat' } : {}) });
    assert.equal(f.launches, 2);
    assert.deepEqual(f.dispatches, [false, false]);
    assert.equal(f.closes, mutation === 'separate conversation' ? 0 : 1);
  });
}

for (const scenario of ['no native result', 'source identity', 'conflicting identity', 'failed', 'unknown', 'cancelled', 'not reusable', 'subagent only', 'native error'] as const) {
  test('fork does not promote without successful owned child evidence: ' + scenario, async t => {
    const f = await fixture(t);
    f.frames(id => [
      { type: 'crossnode.runtime.accepted', id },
      { type: 'crossnode.runtime.event', id, event: { type: 'system', subtype: 'init',
        session_id: scenario === 'source identity' ? source : child,
        ...(scenario === 'subagent only' ? { parent_tool_use_id: 'child-agent' } : {}) } },
      ...(scenario === 'no native result' ? [] : [{ type: 'crossnode.runtime.event', id, event: {
        type: 'result', subtype: 'success', is_error: scenario === 'native error',
        session_id: scenario === 'source identity' ? source : scenario === 'conflicting identity' ? 'different-child' : child,
        ...(scenario === 'subagent only' ? { parent_tool_use_id: 'child-agent' } : {}),
      } }]),
      { type: 'crossnode.runtime.done', id,
        status: ['failed', 'unknown', 'cancelled'].includes(scenario) ? scenario : 'completed',
        reusable: scenario !== 'not reusable', model_started: true },
    ]);
    await f.send('unconfirmed-fork', { fork });
    f.frames(undefined);
    await f.send('ordinary-next', { resume: child });
    assert.equal(f.launches, 2); assert.deepEqual(f.dispatches, [false, false]);
    assert.equal(f.submitted.length, 2, 'no automatic prompt replay');
  });
}

test('stale command frames cannot normalize a newer fork binding', async t => {
  const f = await fixture(t);
  f.frames(() => [{ type: 'crossnode.runtime.event', id: 'previous-command', event: {
    type: 'result', subtype: 'success', session_id: child,
  } }]);
  await assert.rejects(f.send('current-fork', { fork }));
  f.frames(undefined);
  await f.send('next', { resume: child });
  assert.equal(f.launches, 2); assert.deepEqual(f.dispatches, [false, false]);
});
