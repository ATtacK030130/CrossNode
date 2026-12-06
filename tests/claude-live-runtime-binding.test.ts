import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { previewAgentProfile, claudeLiveRuntimeHash } from '../packages/coordinator/src/agent-runtime.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-live-settings-owner-'));
  await fs.mkdir(path.join(directory, 'capabilities'));
  const node = { remote_platform: 'linux', remote_root: '/owned', username: 'root', execution_user: 'dev' };
  const nodes = { config: () => node } as any;
  let selected = agentProfileSchema.parse({ id: 'profile', name: 'Fixture', provider: 'claude', node_id: 'remote',
    executable: '/fixture/claude', model: 'opus', reasoning_effort: 'high' });
  const pool = new ConversationRuntimes(nodes), internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  const submitted: any[] = [], dispatches: boolean[] = [], entries: any[] = [];
  let supported = true, closes = 0, successful = true;
  const snapshot = () => previewAgentProfile({ ...selected, revision: 1 } as any, nodes);
  internal.start = async (entry: any) => {
    entries.push(entry); const receive = internal.receiver(entry);
    const emit = (frame: unknown) => receive('stdout', Buffer.from(JSON.stringify(frame) + '\n'));
    emit({ type: 'crossnode.runtime.ready', protocol_version: 3, control_lease: entry.lease, claude_live_settings: supported });
    return { endpoint: 'http://127.0.0.1:1234', mcpCommand: '/usr/bin/node', mcpScript: '/owned/mcp',
      remove: async () => {}, close: async () => { closes++; },
      prepareTurn: async (_files: any, command: any, prepared: () => void, publish: () => void) => {
        prepared(); publish(); const parsed = JSON.parse(command.bytes); submitted.push(parsed);
        emit({ type: 'crossnode.runtime.accepted', id: parsed.id });
        emit({ type: 'crossnode.runtime.event', id: parsed.id, event: { type: 'result', session_id: 'confirmed-native',
          subtype: successful ? 'success' : 'error_during_execution', is_error: !successful } });
        emit({ type: 'crossnode.runtime.done', id: parsed.id, status: successful ? 'completed' : 'failed', reusable: true, model_started: true });
      },
    };
  };
  const send = async (id: string, resume: string | undefined = 'confirmed-native', invalidHash = false) => {
    await fs.writeFile(path.join(directory, 'capabilities', id + '.token'), 'authority-' + id);
    const profile = snapshot(); if (invalidHash) profile.runtime_hash = 'invalid';
    await pool.run({ conversationId: 'chat', args: { id, node_id: 'remote', provider: 'claude', grant_id: id, model: selected.model },
      host: { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() },
      profile, directory: '/owned/runtime', prompt: id, images: [], resume,
      signal: new AbortController().signal, confirmedStop: () => false, collect: () => {}, onDispatch: (value: boolean) => dispatches.push(value),
    } as any);
  };
  t.after(async () => {
    await pool.close(); const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-live-settings-owner-'));
    await fs.rm(resolved, { recursive: true });
  });
  return { pool, internal, node, snapshot, submitted, entries, dispatches, send,
    change: (patch: Partial<typeof selected>) => { selected = agentProfileSchema.parse({ ...selected, ...patch }); },
    supported: (value: boolean) => { supported = value; }, successful: (value: boolean) => { successful = value; },
    get closes() { return closes; } };
}

test('only verified Claude inference choices share a resident key; persisted identity remains exact', async t => {
  const f = await fixture(t), before = f.snapshot(), key = claudeLiveRuntimeHash(before);
  assert.ok(key); f.change({ model: 'sonnet', reasoning_effort: 'low' });
  assert.equal(claudeLiveRuntimeHash(f.snapshot()), key);
  assert.notEqual(f.snapshot().runtime_hash, before.runtime_hash);
  assert.equal(claudeLiveRuntimeHash({ ...before, runtime_hash: 'forged' }), undefined);
  f.change({ native_config: { kind: 'claude', config_dir: '/different' } });
  assert.notEqual(claudeLiveRuntimeHash(f.snapshot()), key);
});

test('negotiated worker receives new model and effort with exact child context and new turn authority', async t => {
  const f = await fixture(t); await f.send('first');
  f.change({ model: 'sonnet', reasoning_effort: 'low' }); await f.send('changed');
  await f.send('again');
  assert.equal(f.entries.length, 1); assert.equal(f.closes, 0);
  assert.deepEqual(f.dispatches, [false, true, true]);
  assert.equal(f.submitted[1].input.model, 'sonnet');
  assert.equal(f.submitted[1].input.runtime.reasoning_effort, 'low');
  assert.equal(f.submitted[1].input.resume, 'confirmed-native');
});

for (const boundary of ['old worker', 'other native context', 'missing context', 'failed prior turn', 'changed config', 'changed execution user', 'unverified hash'] as const) {
  test('hot-settings exception preserves replacement boundary: ' + boundary, async t => {
    const f = await fixture(t);
    if (boundary === 'old worker') f.supported(false);
    if (boundary === 'failed prior turn') f.successful(false);
    await f.send('first'); f.successful(true);
    f.change({ model: 'sonnet', reasoning_effort: 'low' });
    if (boundary === 'changed config') f.change({ native_config: { kind: 'claude', config_dir: '/different' } });
    if (boundary === 'changed execution user') f.node.execution_user = 'another-user';
    await f.send('second', boundary === 'other native context' ? 'other-native' :
      boundary === 'missing context' ? '' : 'confirmed-native', boundary === 'unverified hash');
    assert.equal(f.entries.length, 2); assert.deepEqual(f.dispatches, [false, false]);
    assert.equal(f.submitted.length, 2);
  });
}
