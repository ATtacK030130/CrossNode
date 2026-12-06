import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { PROTOCOL_VERSION } from '../packages/contracts/src/index.ts';

test('Host persists an awaited receipt once before ACK; transport replay keeps its exact identity', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-receipt-observer-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-receipt-observer-'));
    await fs.rm(resolved, {recursive:true});
  });
  const endpoint = await host.listen();
  let release!: () => void;
  const entered = new Promise<void>(resolve => {
    host.onToolReceipt = async (_grant, _tool, _args, _result, context) => {
      calls.push(context.request_id); resolve();
      await new Promise<void>(done => {release = done;});
    };
  });
  const calls: string[] = [], requestId = randomUUID();
  const invoke = () => fetch(endpoint + '/v1/invoke', {
    method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer ' + fixture.token,
      'X-Crossnode-Request-Id':requestId},
    body:JSON.stringify({protocol_version:PROTOCOL_VERSION,tool:'workspace_info',arguments:{}}),
  });
  let acknowledged = false;
  const first = invoke().then(response => {acknowledged=true;return response;});
  await entered;
  assert.equal(acknowledged, false);
  release();
  assert.equal((await first).status, 200);
  assert.equal((await invoke()).status, 200);
  assert.deepEqual(calls, [requestId]);
  host.onToolReceipt = async () => {throw new Error('Synthetic display failure');};
  const result = await host.invoke(fixture.token, {protocol_version:PROTOCOL_VERSION,tool:'workspace_info',arguments:{}});
  assert.ok(result);
});
