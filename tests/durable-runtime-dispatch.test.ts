import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

async function fixture(t: any) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-durable-dispatch-'));
  await fs.mkdir(path.join(directory, 'capabilities'));
  await fs.writeFile(path.join(directory, 'capabilities', 'grant.token'), 'a'.repeat(64));
  const nodes = { config: () => ({ remote_platform: 'linux', remote_root: '/owned' }) } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes);
  const internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  let launches = 0, closes = 0, publications = 0, sequence = 0;
  const frames: any[] = [], registrations: any[] = [];
  pool.onDurableTurnRegistered = (record, cursor) => { registrations.push(record); return cursor; };
  pool.onDurableFrame = (_id, _cursor, apply) => apply();
  internal.start = async (entry: any) => {
    launches++;
    const receive = internal.receiver(entry);
    entry.readyResolve();
    return {
      durable: { record: { node_id: 'node', node_runtime_hash: 'fixture', project_id: 'project',
        runtime_directory: '/owned/run', lease_sha256: 'b'.repeat(64), runner: '/owned/worker', mcpScript: '/owned/mcp' },
        cursor: () => ({ seq: sequence, offset: sequence * 100 }) },
      endpoint: '', endpointFile: '/owned/run/endpoint.json', mcpCommand: '/usr/bin/node', mcpScript: '/owned/mcp',
      remove: async () => {}, close: async () => { closes++; },
      prepareTurn: async (_files: any, _command: any, prepared: () => void, publish: () => void) => {
        prepared();
        if (fixtureMode === 'before-publish') throw new Error('File preparation lost');
        publish(); publications++;
        const id = entry.active.id;
        setImmediate(() => {
          for (const frame of [
            { type: 'crossnode.runtime.accepted', id },
            { type: 'crossnode.runtime.event', id, event: { type: 'result', subtype: 'success', session_id: 'native', result: 'done' } },
            { type: 'crossnode.runtime.done', id, status: 'completed', reusable: true, model_started: true },
          ]) { sequence++; receive('stdout', Buffer.from(JSON.stringify(frame) + '\n')); }
        });
        // The server accepted the rename. Its SSH response was lost.
        throw Object.assign(new Error('Rename confirmation lost'), { code: 'DISCONNECTED' });
      },
    };
  };
  let fixtureMode = 'after-publish';
  const host = { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() };
  const send = (id: string) => pool.run({ conversationId: 'chat',
    args: { id, node_id: 'node', provider: 'claude', grant_id: 'grant' }, host,
    profile: { provider: 'claude', runtime_hash: 'profile', runtime: {}, executable: '/fixture/cli' },
    directory: '/owned/run', prompt: 'fixture only', images: [], signal: new AbortController().signal,
    confirmedStop: () => false, onDispatch: () => {},
    collect: (_stream: string, bytes: Buffer) => frames.push(JSON.parse(bytes.toString())),
  } as any);
  t.after(async () => {
    await pool.close();
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-durable-dispatch-'));
    await fs.rm(directory, { recursive: true });
  });
  return { send, frames, registrations, beforePublish: () => { fixtureMode = 'before-publish'; },
    counts: () => ({ launches, closes, publications }) };
}

test('lost publication acknowledgement observes one original turn and keeps the worker warm for the next turn', async t => {
  const f = await fixture(t);
  await f.send('first');
  assert.deepEqual(f.counts(), { launches: 1, closes: 0, publications: 1 });
  assert.equal(f.frames.filter(frame => frame.type === 'crossnode.exit' && frame.exit_code === 0).length, 1);
  await f.send('second');
  assert.deepEqual(f.counts(), { launches: 1, closes: 0, publications: 2 });
  assert.deepEqual(f.registrations.map(record => record.session_id), ['first', 'second']);
  assert.equal(f.frames.filter(frame => frame.type === 'crossnode.exit' && frame.exit_code === 0).length, 2);
});

test('failure before the publication boundary closes an unused worker instead of waiting for a nonexistent turn', async t => {
  const f = await fixture(t); f.beforePublish();
  await assert.rejects(f.send('never-submitted'), /File preparation lost/);
  assert.deepEqual(f.counts(), { launches: 1, closes: 1, publications: 0 });
  assert.equal(f.frames.some(frame => frame.type === 'crossnode.command_accepted'), false);
});
