import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {findOwnedLocalPreview, parseMacPreviewObservation, observeMacPreviewListener,
  type LocalPreviewObservation} from '../packages/coordinator/src/local-preview-owner.ts';
import {Commands} from '../packages/p0-host/src/commands.ts';
import {Store} from '../packages/p0-host/src/store.ts';
import type {Host} from '../packages/p0-host/src/host.ts';

const instant = (second: number) => new Date(Date.UTC(2026, 10, 4, 5, 30, second)).toISOString();
function synthetic() {
  const state = {child: {pid: 100, exitCode: null as number | null, signalCode: null as string | null},
    cancelled: false, timedOut: false, done: Promise.resolve()};
  const running = new Map([['owned-operation', state]]);
  const host = {commands: {running}, store: {localGet: () => ({result: {profile_id: 'fixture'}})}} as unknown as Host;
  const observation: LocalPreviewObservation = {execution_uid: 501,
    processes: [{pid: 100, parent_pid: 1, created_at: instant(1), uid: 501, process_group: 100},
      {pid: 101, parent_pid: 100, created_at: instant(2), uid: 501, process_group: 100}],
    listeners: [{pid: 101, address: '127.0.0.1', uid: 501}]};
  return {host, state, running, observation, deps: {platform: 'darwin', inspect: async () => observation}};
}

test('macOS listener observations use numeric metadata and retain foreign sockets for rejection', () => {
  const ps = ' 100 1 501 100 Wed Nov  4 05:30:01 2026\n'
    + '101 100 501 100 Wed Nov  4 05:30:02 2026\n200 1 502 200 Wed Nov  4 05:29:00 2026\n';
  const lsof = 'p101\nu501\nf21\ntIPv4\nn127.0.0.1:45678\nf22\ntIPv6\nn[::1]:45678\n'
    + 'p200\nu502\nf10\ntIPv6\nn*:45678\n';
  const observed = parseMacPreviewObservation(45678, 501, ps, lsof);
  assert.equal(observed.processes.length, 2);
  assert.equal(observed.processes[1].created_at, instant(2));
  assert.deepEqual(observed.listeners, [{pid: 101, uid: 501, address: '127.0.0.1'},
    {pid: 101, uid: 501, address: '::1'}, {pid: 200, uid: 502, address: '::'}]);
  assert.throws(() => parseMacPreviewObservation(45678, 501, ps, 'p101\ntIPv4\nn127.0.0.1:45678\n'));
  assert.throws(() => parseMacPreviewObservation(45678, 501, ps, 'p101\nu501\ntIPv4\nn127.0.0.1:9999\n'));
  assert.throws(() => parseMacPreviewObservation(45678, 501, 'unreadable', ''));
});

test('a same-user macOS command descendant yields a current ownership proof without adopting the listener', async () => {
  const f = synthetic();
  const proof = await findOwnedLocalPreview(f.host, 'http://127.0.0.1:45678/app', f.deps);
  assert.ok(proof); assert.equal(proof.operation_id, 'owned-operation');
  assert.equal(proof.profile_id, 'fixture'); await proof.assertOwned();
  f.state.child.exitCode = 0;
  assert.equal(proof.isCurrent(), false);
  await assert.rejects(proof.assertOwned(), {code: 'SCOPE_DENIED'});
  assert.equal(await findOwnedLocalPreview(f.host, 'http://127.0.0.1:45678/', f.deps), null);
});

test('macOS foreign users, unrelated projects, detached groups and newer reused parents are rejected', async () => {
  for (const mode of ['foreign-user', 'foreign-parent', 'detached-group', 'reused-parent', 'foreign-root-user']) {
    const f = synthetic();
    if (mode === 'foreign-user') f.observation.listeners[0].uid = 502;
    if (mode === 'foreign-parent') f.observation.processes[1].parent_pid = 900;
    if (mode === 'detached-group') f.observation.processes[1].process_group = 101;
    if (mode === 'reused-parent') f.observation.processes[0].created_at = instant(3);
    if (mode === 'foreign-root-user') f.observation.processes[0].uid = 502;
    assert.equal(await findOwnedLocalPreview(f.host, 'http://127.0.0.1:45678/', f.deps), null, mode);
  }
});

test('macOS revalidation fences port transfers and root identity changes; localhost checks both families', async () => {
  for (const mode of ['foreign-port', 'new-root', 'state-replaced']) {
    const f = synthetic(), proof = await findOwnedLocalPreview(f.host, 'http://127.0.0.1:45678/', f.deps);
    assert.ok(proof);
    if (mode === 'foreign-port') f.observation.listeners[0].pid = 900;
    if (mode === 'new-root') {
      f.observation.processes[0].created_at = instant(10); f.observation.processes[1].created_at = instant(11);
    }
    if (mode === 'state-replaced') f.running.set('owned-operation', {...f.state});
    await assert.rejects(proof.assertOwned(), {code: 'SCOPE_DENIED'}, mode);
  }
  const f = synthetic();
  f.observation.listeners.push({pid: 900, uid: 501, address: '::1'});
  assert.equal(await findOwnedLocalPreview(f.host, 'http://localhost:45678/', f.deps), null);
  assert.ok(await findOwnedLocalPreview(f.host, 'http://127.0.0.1:45678/', f.deps));
});

test('macOS observation failures, unknown execution users and non-loopback targets never yield proof', async () => {
  const f = synthetic(); let queries = 0;
  const inspect = async () => { queries++; throw new Error('lsof unavailable'); };
  assert.equal(await findOwnedLocalPreview(f.host, 'http://127.0.0.1:45678/', {platform: 'darwin', inspect}), null);
  delete f.observation.execution_uid;
  assert.equal(await findOwnedLocalPreview(f.host, 'http://127.0.0.1:45678/', f.deps), null);
  for (const url of ['http://192.168.1.1/', 'http://user:secret@127.0.0.1/', 'file:///tmp/index.html', 'https://example.com/'])
    assert.equal(await findOwnedLocalPreview(f.host, url, {platform: 'darwin', inspect}), null);
  assert.equal(queries, 1);
});

async function actualCommand(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-macos-preview-'));
  const store = new Store(':memory:'), commands = new Commands(store, 'macos-fixture');
  t.after(async () => { await commands.close(); store.close(); await fs.rm(directory, {recursive: true, force: true}); });
  const file = path.join(directory, 'HTTP server 中文.mjs');
  await fs.writeFile(file, "import {createServer} from 'node:http';createServer((_,r)=>r.end('owned Mac preview')).listen(0,'127.0.0.1',function(){console.log(this.address().port)})");
  const operation = store.create('fixture-grant', 'commands_exec', 'start-fixture', {}).operation;
  // A real child server below the owned command root exercises PPID/group traversal.
  commands.start(operation.id, {id: 'preview-command', executable: process.execPath,
    args: ['-e', "require('node:child_process').spawn(process.execPath,[process.argv[1]],{stdio:'inherit'})", file],
    timeout_ms: 45000, max_output_bytes: 4096}, directory);
  let port = 0;
  for (let n = 0; n < 200; n++) {
    port = Number(commands.running.get(operation.id)?.output().stdout.trim());
    if (port > 0) break; await delay(25);
  }
  assert.ok(port > 0, 'The owned HTTP server starts.');
  return {host: {commands, store} as Host, commands, operationId: operation.id, port, url: 'http://127.0.0.1:' + port + '/'};
}

test('real macOS command HTTP descendants are project-scoped and lose recognition after stop',
  {skip: process.platform !== 'darwin', timeout: 45000}, async t => {
    const owned = await actualCommand(t), other = await actualCommand(t);
    assert.equal(await (await fetch(owned.url)).text(), 'owned Mac preview');
    const observed = await observeMacPreviewListener(owned.port);
    assert.ok(observed.listeners.length > 0);
    const proof = await findOwnedLocalPreview(owned.host, owned.url); assert.ok(proof);
    assert.equal(proof.operation_id, owned.operationId); await proof.assertOwned();
    assert.equal(await findOwnedLocalPreview(other.host, owned.url), null, 'Another project cannot adopt the server.');
    const foreign = createServer((_, response) => response.end('foreign server'));
    await new Promise<void>(resolve => foreign.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => foreign.close(() => resolve())));
    assert.equal(await findOwnedLocalPreview(owned.host, 'http://127.0.0.1:' + (foreign.address() as {port: number}).port), null,
      'A same-user server outside the command tree is not authorized.');
    await owned.commands.cancel(owned.operationId); await proof.done;
    assert.equal(proof.isCurrent(), false);
    await assert.rejects(proof.assertOwned(), {code: 'SCOPE_DENIED'});
    assert.equal(await findOwnedLocalPreview(owned.host, owned.url), null);
  });
