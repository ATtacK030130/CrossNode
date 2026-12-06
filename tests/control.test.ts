import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
async function setup(t: TestContext) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-control-'));
  const fixture = await createFixture(path.join(parent, 'fixture'));
  const host = await Host.open(fixture.config);
  const server = new WorkbenchServer(host);
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(parent), path.resolve(parent));
    assert.equal(path.dirname(parent), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(parent).startsWith('crossnode-control-'));
    await fs.rm(parent, { recursive: true });
  });
  return { ...fixture, host, server, control: new LocalControl(host) };
}
test('Local reconciliation preserves third-party edits and original unknown result, with durable audit', async (t) => {
  const f = await setup(t),
    before = await fs.readFile(path.join(f.root, 'arithmetic.mjs'));
  const op = f.host.store.create('p0-developer', 'changes_apply', 'uncertain', {}).operation;
  f.host.store.db
    .prepare('INSERT INTO file_changes VALUES(?,?,?,?,?)')
    .run(op.id, 'arithmetic.mjs', before, hash('expected edit'), 'prepared');
  f.host.store.finish(op.id, 'unknown', { error: { code: 'STATE_UNKNOWN' } });
  await fs.writeFile(path.join(f.root, 'arithmetic.mjs'), 'third-party edit\n');
  const inspected = await f.control.inspect(op.id);
  assert.equal(inspected.files[0].matches, 'other');
  assert.equal(f.host.store.reconciliation(op.id), null);
  assert.equal(f.control.snapshot().fenced, false);
  const input = {
    operation_id: op.id,
    inspection_hash: inspected.inspection_hash,
    acknowledge_external_effects: true,
    decision: 'keep_current',
  };
  await assert.rejects(f.control.reconcile({ ...input, acknowledge_external_effects: false }));
  await fs.writeFile(path.join(f.root, 'arithmetic.mjs'), 'newer third-party edit\n');
  await assert.rejects(f.control.reconcile(input), { code: 'VERSION_CONFLICT' });
  assert.equal(f.host.store.reconciliation(op.id), null);
  const fresh = await f.control.inspect(op.id);
  const reconciliation = await f.control.reconcile({ ...input, inspection_hash: fresh.inspection_hash });
  assert.equal(reconciliation.note, '');
  assert.equal(f.host.store.reconciliation(op.id)?.inspection_hash, fresh.inspection_hash);
  assert.equal(f.control.snapshot().fenced, false);
  assert.equal(f.host.store.localGet(op.id).status, 'unknown');
  assert.equal(
    await fs.readFile(path.join(f.root, 'arithmetic.mjs'), 'utf8'),
    'newer third-party edit\n',
  );
  assert.equal(
    f.host.store.localEvents().filter((e) => e.kind === 'operation.reconciled').length,
    1,
  );
  await f.control.reconcile({ ...input, inspection_hash: fresh.inspection_hash });
  assert.equal(
    f.host.store.localEvents().filter((e) => e.kind === 'operation.reconciled').length,
    1,
  );
  const replay = f.host.store.create('p0-developer', 'changes_apply', 'uncertain', {});
  assert.equal(replay.fresh, false);
  assert.equal(replay.operation.status, 'unknown');
});
test('Control plane has independent HttpOnly auth, one-time launch, exact origin, CSRF and no Agent management tools', async (t) => {
  const f = await setup(t),
    launch = await f.server.listen();
  const unauth = await fetch(launch.endpoint + '/api/snapshot', {
    headers: { authorization: 'Bearer ' + f.token, 'X-Crossnode-Control': '1' },
  });
  assert.equal(unauth.status, 401);
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  assert.equal(login.status, 303);
  assert.match(login.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await fetch(launch.launch_url, { redirect: 'manual' })).status, 401);
  assert.equal(
    (await fetch(launch.endpoint + '/api/snapshot', { headers: { cookie } })).status,
    403,
  );
  const headers = { cookie, 'X-Crossnode-Control': '1' };
  assert.equal(
    (
      await fetch(launch.endpoint + '/api/snapshot', {
        headers: { ...headers, origin: 'https://foreign.example' },
      })
    ).status,
    403,
  );
  const response = await fetch(launch.endpoint + '/api/snapshot', { headers });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.ok(!body.includes(f.token));
  assert.ok(!body.includes('token_hash'));
  const request = { protocol_version: '0.1', tool: 'files_list', arguments: {} };
  assert.equal(
    (
      await fetch(launch.endpoint + '/api/invoke', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(request),
      })
    ).status,
    403,
  );
  const read = await fetch(launch.endpoint + '/api/invoke', {
    method: 'POST',
    headers: { ...headers, origin: launch.endpoint, 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  assert.equal(read.status, 200);
  assert.ok((await read.json()).data.entries.length > 0);
  await assert.rejects(
    f.host.invoke(f.token, { protocol_version: '0.1', tool: 'reconcile', arguments: {} }),
  );
  const revoke = await fetch(launch.endpoint + '/api/revoke', {
    method: 'POST',
    headers: { ...headers, origin: launch.endpoint, 'content-type': 'application/json' },
    body: JSON.stringify({ grant_id: 'p0-developer' }),
  });
  assert.equal(revoke.status, 200);
  await assert.rejects(f.host.invoke(f.token, request), { code: 'GRANT_REVOKED' });
  assert.ok(
    ((await f.control.invoke(request)) as { data: { entries: unknown[] } }).data.entries.length > 0,
    'local owner does not borrow revoked Agent grant',
  );
});
test('Local owner can inspect and conditionally restore an Agent operation without changing its ownership', async (t) => {
  const f = await setup(t);
  const before = await f.host.files.read('arithmetic.mjs');
  const result = (await f.host.invoke(f.token, {
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      files: [{ path: 'arithmetic.mjs', expected_hash: before.hash, content: 'reviewed change\n' }],
      idempotency_key: 'agent-edit',
    },
  })) as { data: { id: string } };
  const restored = (await f.control.invoke({
    protocol_version: '0.1',
    tool: 'changes_restore',
    arguments: { operation_id: result.data.id, idempotency_key: 'owner-restore' },
  })) as { data: { status: string; grant_id: string } };
  assert.equal(restored.data.status, 'succeeded');
  assert.equal(restored.data.grant_id, 'local-owner');
  assert.equal(f.host.store.localGet(result.data.id).grant_id, 'p0-developer');
  assert.equal(await fs.readFile(path.join(f.root, 'arithmetic.mjs'), 'utf8'), before.content);
});
