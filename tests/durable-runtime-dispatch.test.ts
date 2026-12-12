import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

import {testPng,testPngFrame} from './fixtures/png.ts';

async function fixture(t: any, negotiate = false) {
  const commands:any[]=[];
  const {offset_ms,actual_offset_ms,...image}=testPngFrame(testPng(1024*1024));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-durable-dispatch-'));
  await fs.mkdir(path.join(directory, 'capabilities'));
  await fs.writeFile(path.join(directory, 'capabilities', 'grant.token'), 'a'.repeat(64));
  const nodes = { config: () => ({ remote_platform: 'linux', remote_root: '/owned' }) } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes);
  const internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  let launches = 0, closes = 0, publications = 0, sequence = 0;
  const frames: any[] = [], registrations: any[] = [], stages:string[]=[];
  pool.onDurableTurnRegistered = (record, cursor) => { registrations.push(record); return cursor; };
  pool.onDurableFrame = (_id, _cursor, apply) => apply();
  internal.start = async (entry: any) => {
    launches++;
    const receive = internal.receiver(entry);
    if(negotiate)receive('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.ready',
      protocol_version:3,control_lease:entry.lease,image_refs:true,catalog_hint:true})+'\n'));
    else entry.readyResolve();
    return {
      durable: { record: { node_id: 'node', node_runtime_hash: 'fixture', project_id: 'project',
        runtime_directory: '/owned/run', lease_sha256: 'b'.repeat(64), runner: '/owned/worker', mcpScript: '/owned/mcp' },
        cursor: () => ({ seq: sequence, offset: sequence * 100 }) },
      endpoint: '', endpointFile: '/owned/run/endpoint.json', mcpCommand: '/usr/bin/node', mcpScript: '/owned/mcp',
      remove: async () => {}, close: async () => { closes++; },
      prepareTurn: async (_files: any, _command: any, prepared: () => void, publish: () => void) => {
        commands.push(JSON.parse(_command.bytes));
        prepared();
        if (fixtureMode === 'before-publish') throw new Error('File preparation lost');
        publish(); publications++;
        const id = entry.active.id;
        setImmediate(() => {
          for (const frame of [
            { type: 'crossnode.runtime.accepted', id },
            { type: 'crossnode.runtime.event', id, event: { type: 'result', subtype: 'success', session_id: 'native', result: 'done' } },
            { type: 'crossnode.runtime.done', id, ...(negotiate?{image_cache:{session:'native',indices:[0]}}:{}), status: 'completed', reusable: true, model_started: true },
          ]) { sequence++; receive('stdout', Buffer.from(JSON.stringify(frame) + '\n')); }
        });
        // The server accepted the rename. Its SSH response was lost.
        throw Object.assign(new Error('Rename confirmation lost'), { code: 'DISCONNECTED' });
      },
    };
  };
  let fixtureMode = 'after-publish';
  const host = { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() };
  const send = (id: string,withImage=false) => pool.run({ conversationId: 'chat',
    catalogHint:()=>({scope:{},key:'sha256:'+'f'.repeat(64)}),
    ...(withImage&&id!=='first'?{resume:'native'}:{}),
    args: { id, node_id: 'node', provider: 'claude', grant_id: 'grant' }, host,
    profile: { provider: 'claude', runtime_hash: 'profile', runtime: {}, executable: '/fixture/cli' },
    directory: '/owned/run', prompt: 'fixture only', images: withImage?[image]:[], signal: new AbortController().signal,
    confirmedStop: () => false, onDispatch: () => {}, onPreparation:(stage:string)=>stages.push(stage),
    collect: (_stream: string, bytes: Buffer) => frames.push(JSON.parse(bytes.toString())),
  } as any);
  t.after(async () => {
    await pool.close();
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-durable-dispatch-'));
    await fs.rm(directory, { recursive: true });
  });
  return { send, frames, registrations, stages, commands, beforePublish: () => { fixtureMode = 'before-publish'; },
    counts: () => ({ launches, closes, publications }) };
}

for (const negotiated of [false,true]) test('remote image and catalog hints require matching worker capabilities '+negotiated, async t=>{
  const f=await fixture(t,negotiated);
  await f.send('first',true);
  await f.send('second',true);
  const [first,second]=f.commands.map(c=>c.input);
  assert.equal(typeof first.images[0].image_base64,'string');
  assert.equal(!!second.images[0].image_ref,negotiated);
  assert.equal(!!second.images[0].image_base64,!negotiated);
  assert.equal(!!second.catalog_hint,negotiated);
  assert.equal(f.counts().launches,1);
  if (negotiated) t.diagnostic('Controlled commands (1 MiB PNG): '+f.commands.map(c=>Buffer.byteLength(JSON.stringify(c))).join(', '));
});

test('lost publication acknowledgement observes one original turn and keeps the worker warm for the next turn', async t => {
  const f = await fixture(t);
  await f.send('first');
  assert.deepEqual(f.counts(), { launches: 1, closes: 0, publications: 1 });
  assert.equal(f.frames.filter(frame => frame.type === 'crossnode.exit' && frame.exit_code === 0).length, 1);
  await f.send('second');
  assert.deepEqual(f.counts(), { launches: 1, closes: 0, publications: 2 });
  assert.deepEqual(f.registrations.map(record => record.session_id), ['first', 'second']);
  assert.equal(f.stages.filter(stage=>stage==='turn_publication_unconfirmed').length,2);
  assert.ok(!f.stages.includes('turn_files_ready'));
  assert.equal(f.frames.filter(frame => frame.type === 'crossnode.exit' && frame.exit_code === 0).length, 2);
});

test('failure before the publication boundary closes an unused worker instead of waiting for a nonexistent turn', async t => {
  const f = await fixture(t); f.beforePublish();
  await assert.rejects(f.send('never-submitted'), /File preparation lost/);
  assert.deepEqual(f.counts(), { launches: 1, closes: 1, publications: 0 });
  assert.equal(f.frames.some(frame => frame.type === 'crossnode.command_accepted'), false);
});
