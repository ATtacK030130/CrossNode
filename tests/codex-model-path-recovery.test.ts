import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import {
  catalogProfileSchema,
  emptyModelCatalog,
} from '../packages/agent-host/src/model-catalog.ts';
import {
  closeAgentModelCatalogs,
  modelCatalogKey,
  readAgentModels,
  seedAgentModelCatalog,
} from '../packages/coordinator/src/agent-models.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';

const windowsOnly = { skip: process.platform !== 'win32' };

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-model-recovery-'));
  const previousData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  t.after(async () => {
    await closeAgentModelCatalogs(nodes);
    nodes.close();
    db.close();
    if (previousData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousData;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const binary = (version: string) =>
    path.join(dir, 'OpenAI', 'Codex', 'bin', version, 'codex.exe');
  const writeBinary = async (version: string) => {
    const filename = binary(version);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, Buffer.alloc(2048));
    return filename;
  };
  const old = binary('11111111');
  const profile = catalogProfileSchema.parse({
    provider: 'codex',
    node_id: 'local',
    executable: old,
  });
  return { dir, nodes, old, profile, binary, writeBinary };
}

// Exercise the real metadata protocol while ensuring no executable or model is started.
function mockMetadataSpawn(t: TestContext, unavailable = new Set<string>()) {
  const calls: string[] = [];
  const methods: string[] = [];
  const mocked = t.mock.method(childProcess, 'spawn', (executable: string) => {
    calls.push(executable);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    if (unavailable.has(executable)) queueMicrotask(() => child.emit('error', new Error('ENOENT')));
    else {
      child.stdin.on('data', (data: Buffer) => {
        const request = JSON.parse(data.toString());
        methods.push(request.method);
        assert.ok(
          ['initialize', 'initialized', 'config/read', 'model/list'].includes(request.method),
        );
        if (request.id === undefined) return;
        const result =
          request.method === 'model/list'
            ? { data: [{ model: 'fixture-model', displayName: 'Fixture', isDefault: true }] }
            : request.method === 'config/read'
              ? { config: { model: 'fixture-model' } }
              : {};
        queueMicrotask(() => child.stdout.write(JSON.stringify({ id: request.id, result }) + '\n'));
      });
    }
    return child as unknown as ReturnType<typeof childProcess.spawn>;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
  return { calls, methods };
}

test(
  'model catalog keeps an existing configured Codex binary even when another version exists',
  windowsOnly,
  async (t) => {
    const f = await fixture(t);
    const spawned = mockMetadataSpawn(t);
    await f.writeBinary('11111111');
    const other = await f.writeBinary('22222222');
    const key = await modelCatalogKey(f.profile, f.nodes);
    await fs.appendFile(other, 'updated');
    assert.equal(await modelCatalogKey(f.profile, f.nodes), key);
    const result = await readAgentModels({ profile: f.profile }, f.nodes);
    assert.equal(result.models[0]?.id, 'fixture-model');
    assert.equal(result.model_called, false);
    assert.deepEqual(spawned.calls, [f.old]);
  },
);

test(
  'model catalog recovers a removed managed Codex binary and invalidates cache on binary changes',
  windowsOnly,
  async (t) => {
    const f = await fixture(t);
    const spawned = mockMetadataSpawn(t);
    const current = await f.writeBinary('22222222');
    const key = await modelCatalogKey(f.profile, f.nodes);
    assert.equal(await modelCatalogKey({ ...f.profile, executable: current }, f.nodes), key);
    const first = await readAgentModels({ profile: f.profile }, f.nodes);
    assert.equal(first.models[0]?.id, 'fixture-model');
    assert.equal(first.cache?.status, 'miss');
    assert.equal((await readAgentModels({ profile: f.profile }, f.nodes)).cache?.status, 'hit');
    assert.deepEqual(spawned.calls, [current]);

    await fs.appendFile(current, 'changed binary');
    const changedKey = await modelCatalogKey(f.profile, f.nodes);
    assert.notEqual(changedKey, key);
    assert.equal((await readAgentModels({ profile: f.profile }, f.nodes)).cache?.status, 'miss');

    await fs.unlink(current);
    const next = await f.writeBinary('33333333');
    assert.notEqual(await modelCatalogKey(f.profile, f.nodes), changedKey);
    assert.equal((await readAgentModels({ profile: f.profile }, f.nodes)).cache?.status, 'miss');
    assert.deepEqual(spawned.calls, [current, current, next]);
    assert.equal(f.profile.executable, f.old, 'catalog recovery must not mutate the saved profile');
    assert.equal(spawned.methods.filter((method) => method === 'model/list').length, 3);
  },
);

test(
  'model catalog does not guess replacements for custom paths or wrapper arguments',
  windowsOnly,
  async (t) => {
    const f = await fixture(t);
    const current = await f.writeBinary('22222222');
    const custom = path.join(f.dir, 'custom', 'codex.exe');
    const spawned = mockMetadataSpawn(t, new Set([custom, f.old]));
    for (const profile of [
      { ...f.profile, executable: custom },
      { ...f.profile, executable_args: [path.join(f.dir, 'custom-wrapper.mjs')] },
    ]) {
      assert.notEqual(
        await modelCatalogKey(profile, f.nodes),
        await modelCatalogKey({ ...profile, executable: current }, f.nodes),
      );
      assert.equal((await readAgentModels({ profile }, f.nodes)).reason, 'EXECUTABLE_UNAVAILABLE');
    }
    assert.deepEqual(spawned.calls, [custom, f.old]);
  },
);

test('model catalog leaves ambiguous managed installations unresolved', windowsOnly, async (t) => {
  const f = await fixture(t);
  await f.writeBinary('22222222');
  await f.writeBinary('33333333');
  const spawned = mockMetadataSpawn(t, new Set([f.old]));
  assert.equal(
    (await readAgentModels({ profile: f.profile }, f.nodes)).reason,
    'EXECUTABLE_UNAVAILABLE',
  );
  assert.deepEqual(spawned.calls, [f.old]);
});

test('remote model catalog never uses a local Codex replacement', async (t) => {
  const f = await fixture(t);
  const spawned = mockMetadataSpawn(t);
  const current = await f.writeBinary('22222222');
  f.nodes.register({
    id: 'server',
    name: 'Server',
    host: '127.0.0.1',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_root: '/fixture',
    remote_codex: '/bin/codex',
  });
  const remote = { ...f.profile, node_id: 'server' };
  const key = await modelCatalogKey(remote, f.nodes);
  assert.equal(
    await modelCatalogKey({ ...remote, executable: undefined }, f.nodes),
    await modelCatalogKey({ ...remote, executable: '/bin/codex' }, f.nodes),
  );
  assert.notEqual(await modelCatalogKey({ ...remote, executable: current }, f.nodes), key);
  await fs.appendFile(current, 'local binary change');
  assert.equal(await modelCatalogKey(remote, f.nodes), key);
  await seedAgentModelCatalog(remote, emptyModelCatalog('codex'), f.nodes);
  assert.equal((await readAgentModels({ profile: remote }, f.nodes)).cache?.status, 'hit');
  assert.deepEqual(spawned.calls, []);
  assert.equal(f.nodes.live.size, 0);
});
