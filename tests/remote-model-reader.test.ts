import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import type { ClientChannel } from 'ssh2';
import { readRemoteModelCatalog } from '../packages/coordinator/src/remote-model-reader.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { catalogProfileSchema } from '../packages/agent-host/src/model-catalog.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-reader-'));
  const home = path.join(directory, 'home');
  await fs.mkdir(home);
  const cli = path.join(directory, 'cli.mjs');
  await fs.writeFile(
    cli,
    `import {createInterface} from 'node:readline'; for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line); console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{models:[{value:'fixture-model',displayName:'Fixture',supportedEffortLevels:['low','high']}]}}}));}`,
  );
  const sources: string[] = [];
  const children = new Set<ReturnType<typeof spawn>>();
  const channels: EventEmitter[] = [];
  const nodes = {
    config: () => ({
      id: 'fixture',
      remote_node: process.execPath,
      username: 'fixture',
      remote_claude: process.execPath,
    }),
    exec: async (_id: string, command: string) => {
      const encoded = /'--profile-base64' '([^']+)'/.exec(command)?.[1];
      assert.ok(encoded);
      const child = spawn(
        process.execPath,
        ['--input-type=module', '-', '--profile-base64', encoded],
        {
          cwd: directory,
          windowsHide: true,
          env: { ...process.env, HOME: home, USERPROFILE: home },
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      children.add(child);
      const channel = new EventEmitter() as EventEmitter & {
        stderr: PassThrough;
        end: (value: string) => void;
        close: () => void;
      };
      channels.push(channel);
      channel.stderr = new PassThrough();
      child.stderr!.pipe(channel.stderr);
      child.stdout!.on('data', (chunk) => channel.emit('data', chunk));
      child.once('error', (error) => channel.emit('error', error));
      child.once('close', (code) => {
        children.delete(child);
        channel.emit('close', code);
      });
      channel.end = (source) => {
        sources.push(source);
        child.stdin!.end(source);
      };
      channel.close = () => {
        if (child.exitCode === null) child.kill();
      };
      return channel as unknown as ClientChannel;
    },
  } as unknown as Nodes;
  const profile = catalogProfileSchema.parse({
    provider: 'claude',
    node_id: 'fixture',
    executable: process.execPath,
    executable_args: [cli],
  });
  t.after(async () => {
    for (const child of children) child.kill();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-model-reader-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { directory, home, profile, nodes, sources, channels };
}

test(
  'First remote metadata read installs a verified bundle; subsequent reads send only a small bootstrap',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    const first = await readRemoteModelCatalog(f.profile, f.nodes);
    assert.equal(first.models[0]?.id, 'fixture-model');
    assert.equal(first.model_called, false);
    assert.equal((first as any).timings.transport, 'uploaded_runner');
    assert.equal(f.sources.length, 2);
    assert.ok(Buffer.byteLength(f.sources[0]) < 5000);
    const original = await fs.readFile(new URL('../dist/remote/crossnode-agent-models.mjs', import.meta.url));
    assert.ok(Buffer.byteLength(f.sources[1]) < original.length / 2, 'first transfer must compress the reader instead of uploading expanded base64');
    const files = await fs.readdir(path.join(f.home, '.crossnode-model-readers'));
    assert.equal(files.length, 1);
    const bytes = await fs.readFile(path.join(f.home, '.crossnode-model-readers', files[0]));
    assert.deepEqual(bytes, original, 'compression must preserve the exact verified executable');
    assert.equal(files[0], createHash('sha256').update(bytes).digest('hex') + '.mjs');
    const second = await readRemoteModelCatalog(f.profile, f.nodes);
    assert.equal(second.models[0]?.id, 'fixture-model');
    assert.equal((second as any).timings.transport, 'cached_runner');
    assert.equal(f.sources.length, 3);
    assert.ok(Buffer.byteLength(f.sources[2]) < 5000);
    assert.equal((await fs.readdir(path.join(f.home, '.crossnode-model-readers'))).length, 1);
  },
);

test(
  'A corrupt cached bundle is never executed and is atomically replaced by the reviewed bundle',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    await readRemoteModelCatalog(f.profile, f.nodes);
    const cache = path.join(f.home, '.crossnode-model-readers');
    const file = path.join(cache, (await fs.readdir(cache))[0]);
    const sentinel = path.join(f.directory, 'MUST-NOT-EXECUTE');
    await fs.writeFile(
      file,
      `await (await import('node:fs/promises')).writeFile(${JSON.stringify(sentinel)},'bad');`,
    );
    const reply = await readRemoteModelCatalog(f.profile, f.nodes);
    assert.equal(reply.models[0]?.id, 'fixture-model');
    assert.equal((reply as any).timings.transport, 'uploaded_runner');
    await assert.rejects(fs.access(sentinel), { code: 'ENOENT' });
    assert.equal((await fs.readdir(cache)).length, 1);
  },
);

test(
  'An unsafe cache location falls back to reviewed stdin code without executing or replacing it',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    const blocked = path.join(f.home, '.crossnode-model-readers');
    await fs.writeFile(blocked, 'not a directory');
    const reply = await readRemoteModelCatalog(f.profile, f.nodes);
    assert.equal(reply.models[0]?.id, 'fixture-model');
    assert.equal((reply as any).timings.transport, 'stdin');
    assert.equal(await fs.readFile(blocked, 'utf8'), 'not a directory');
    assert.equal(f.sources.length, 2);
  },
);

test(
  'A previous reader version is not executed as the current content-addressed reader',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    const cache = path.join(f.home, '.crossnode-model-readers');
    await fs.mkdir(cache, { mode: 0o700 });
    const sentinel = path.join(f.directory, 'MUST-NOT-EXECUTE');
    await fs.writeFile(
      path.join(cache, '0'.repeat(64) + '.mjs'),
      `await (await import('node:fs/promises')).writeFile(${JSON.stringify(sentinel)},'bad');`,
      { mode: 0o600 },
    );
    const reply = await readRemoteModelCatalog(f.profile, f.nodes);
    assert.equal(reply.models[0]?.id, 'fixture-model');
    assert.equal((reply as any).timings.transport, 'uploaded_runner');
    await assert.rejects(fs.access(sentinel), { code: 'ENOENT' });
  },
);

test(
  'A multiply-linked reader is rejected and left untouched while stdin remains available',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    await readRemoteModelCatalog(f.profile, f.nodes);
    const cache = path.join(f.home, '.crossnode-model-readers');
    const file = path.join(cache, (await fs.readdir(cache))[0]);
    const other = path.join(f.directory, 'linked-reader.mjs');
    await fs.link(file, other);
    const before = await fs.readFile(other);
    const reply = await readRemoteModelCatalog(f.profile, f.nodes);
    assert.equal(reply.models[0]?.id, 'fixture-model');
    assert.equal((reply as any).timings.transport, 'stdin');
    assert.deepEqual(await fs.readFile(other), before);
    assert.equal((await fs.stat(other)).nlink, 2);
  },
);

test(
  'Cancellation during channel acquisition settles promptly and closes a late owned channel',
  { timeout: 5000 },
  async () => {
    const abort = new AbortController();
    let release!: (value: ClientChannel) => void;
    let closed = false;
    const nodes = {
      config: () => ({
        id: 'fixture',
        remote_node: '/bin/node',
        username: 'fixture',
        remote_claude: '/bin/claude',
      }),
      exec: () =>
        new Promise<ClientChannel>((resolve) => {
          release = resolve;
        }),
    } as unknown as Nodes;
    const profile = catalogProfileSchema.parse({ provider: 'claude', node_id: 'fixture' });
    const pending = readRemoteModelCatalog(profile, nodes, abort.signal);
    while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
    abort.abort();
    assert.equal((await pending).reason, 'CANCELLED');
    release({
      close: () => {
        closed = true;
      },
    } as unknown as ClientChannel);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closed, true);
  },
);
