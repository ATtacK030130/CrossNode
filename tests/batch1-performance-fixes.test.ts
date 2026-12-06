import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { DurableToolReceipts } from '../packages/p0-host/src/durable-tool-receipts.ts';
import { TOOL_RESULT_CHUNK_BYTES } from '../packages/contracts/src/tool-result-transport.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { ServiceControl, serviceCall, serviceDirectory } from '../packages/connection-service/src/control.ts';
import { connectionSchema } from '../packages/connection-service/src/contracts.ts';
import { createFixture } from '../scripts/fixture.ts';

const disposers = new WeakMap<TestContext, Array<() => unknown>>();
const dispose = (t: TestContext, fn: () => unknown) => disposers.get(t)!.push(fn);

async function tempDir(t: TestContext, prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  disposers.set(t, []);
  t.after(async () => {
    for (const close of disposers.get(t)!.reverse()) await close();
    const real = await fs.realpath(dir);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith(prefix));
    await fs.rm(real, { recursive: true, force: true });
  });
  return dir;
}

test('DurableToolReceipts stores large responses in indexed 128KiB chunks, serves O(1) range reads, and preserves legacy inline compatibility', async (t) => {
  const dir = await tempDir(t, 'crossnode-batch1-receipts-');
  const db = new DatabaseSync(path.join(dir, 'receipts.sqlite'));
  dispose(t, () => db.close());

  const receipts = new DurableToolReceipts(db);
  const requestId = randomUUID();
  const payload = { blob: 'A'.repeat(TOOL_RESULT_CHUNK_BYTES * 3 + 12345) };
  let executions = 0;
  const first = await receipts.invoke('grant-1', 'scope-1', requestId, { tool: 'big' }, async () => {
    executions++;
    return payload;
  });
  assert.equal(executions, 1);
  assert.equal(first.status, 200);

  const row = db
    .prepare('SELECT response_json,response_size,response_sha256,storage_kind FROM tool_transport_receipts WHERE grant_id=? AND request_id=?')
    .get('grant-1', requestId)!;
  assert.equal(row.storage_kind, 'chunked');
  assert.equal(row.response_json, null);

  const expectedBytes = Buffer.from(JSON.stringify(first), 'utf8');
  const expectedSha = createHash('sha256').update(expectedBytes).digest('hex');
  assert.equal(Number(row.response_size), expectedBytes.length);
  assert.equal(row.response_sha256, expectedSha);

  const chunkCount = Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM tool_transport_receipt_chunks WHERE grant_id=? AND request_id=?')
      .get('grant-1', requestId)!.n,
  );
  assert.equal(chunkCount, Math.ceil(expectedBytes.length / TOOL_RESULT_CHUNK_BYTES));

  const manifest = receipts.describe('grant-1', 'scope-1', requestId, { tool: 'big' });
  assert.equal(manifest.total_bytes, expectedBytes.length);
  assert.equal(manifest.receipt_sha256, expectedSha);

  const reassembled: Buffer[] = [];
  for (let offset = 0; offset < manifest.total_bytes; offset += TOOL_RESULT_CHUNK_BYTES) {
    const chunk = receipts.readChunk('grant-1', 'scope-1', requestId, { tool: 'big' }, offset, manifest.receipt_sha256);
    assert.equal(chunk.chunk_sha256, createHash('sha256').update(chunk.bytes).digest('hex'));
    reassembled.push(chunk.bytes);
  }
  assert.deepEqual(Buffer.concat(reassembled), expectedBytes);

  // Re-invoking the same request identity reassembles chunked response without executing twice.
  const replayed = await receipts.invoke('grant-1', 'scope-1', requestId, { tool: 'big' }, async () => {
    executions++;
    return { unexpected: true };
  });
  assert.equal(executions, 1);
  assert.deepEqual(replayed, first);

  // Legacy row (response_json only, NULL metadata columns) remains readable via describe/readChunk/invoke.
  const legacyId = randomUUID();
  const legacyResponse = { status: 200, body: { ok: true, result: { legacy: true } } };
  const legacyJson = JSON.stringify(legacyResponse);
  const legacyInput = { tool: 'legacy' };
  const probeId = randomUUID();
  await receipts.invoke('grant-1', 'scope-1', probeId, legacyInput, async () => ({ probe: true }));
  const requestHash = db
    .prepare('SELECT request_hash FROM tool_transport_receipts WHERE grant_id=? AND request_id=?')
    .get('grant-1', probeId)!.request_hash;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tool_transport_receipts(grant_id,request_id,request_hash,state,response_json,response_size,response_sha256,storage_kind,created_at,updated_at)
     VALUES(?,?,?,'completed',?,NULL,NULL,NULL,?,?)`,
  ).run('grant-1', legacyId, requestHash, legacyJson, now, now);
  const legacyManifest = receipts.describe('grant-1', 'scope-1', legacyId, legacyInput);
  assert.equal(legacyManifest.total_bytes, Buffer.byteLength(legacyJson, 'utf8'));
  const legacyChunk = receipts.readChunk('grant-1', 'scope-1', legacyId, legacyInput, 0, legacyManifest.receipt_sha256);
  assert.equal(legacyChunk.bytes.toString('utf8'), legacyJson);
  const legacyInvoke = await receipts.invoke('grant-1', 'scope-1', legacyId, legacyInput, async () => ({ fail: true }));
  assert.deepEqual(legacyInvoke, legacyResponse);
});

test('Owner snapshot fetches operations and reconciliations in one LEFT JOIN with zero N+1 per-row queries', async (t) => {
  const dir = await tempDir(t, 'crossnode-batch1-snapshot-');
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  dispose(t, () => host.close());

  const reconciledIds = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const op = host.store.create(fixture.config.grants[0].id, 'changes_apply', 'op-' + i, {}).operation;
    if (i < 10) {
      host.store.finish(op.id, 'unknown', { idx: i });
      host.store.reconcile(op.id, 'sha256:' + String(i).padStart(64, '0'), 'note-' + i, { ok: true });
      reconciledIds.add(op.id);
    } else {
      host.store.finish(op.id, 'succeeded', { idx: i });
    }
  }

  let singleReconciliationCalls = 0;
  const originalReconciliation = host.store.reconciliation.bind(host.store);
  host.store.reconciliation = (id: string) => {
    singleReconciliationCalls++;
    return originalReconciliation(id);
  };

  const control = new LocalControl(host);
  const snap = control.snapshot();
  assert.equal(singleReconciliationCalls, 0);
  assert.equal(snap.operations.length, 40);
  const withRec = snap.operations.filter((op) => op.reconciliation !== null);
  assert.equal(withRec.length, 10);
  for (const op of withRec) {
    assert.ok(reconciledIds.has(op.id));
    assert.equal(op.reconciliation!.previous_status, 'unknown');
  }
});

test('Files search producer/consumer, bounded concurrent list, and verified path context preserve deterministic ordering and limits', async (t) => {
  const dir = await tempDir(t, 'crossnode-batch1-files-');
  await fs.mkdir(path.join(dir, 'sub', 'deep'), { recursive: true });
  for (let i = 0; i < 60; i++) {
    const name = `file-${String(i).padStart(3, '0')}.txt`;
    await fs.writeFile(path.join(dir, name), `line 1\nNEEDLE_${i}\nline 3\n`);
  }
  await fs.writeFile(path.join(dir, '.env'), 'SECRET=NEEDLE_HIDDEN\n');
  await fs.writeFile(path.join(dir, 'sub', 'deep', 'nested.txt'), 'hello\nNEEDLE_NESTED\n');

  const files = await Files.open(dir);

  // Bounded concurrent files_list pagination + exact sort order + sensitive exclusion
  const page1 = await files.list('', 0, 20);
  assert.equal(page1.entries.length, 20);
  assert.equal(page1.next_offset, 20);
  assert.equal(page1.entries[0].path, 'file-000.txt');
  assert.equal(page1.entries[19].path, 'file-019.txt');
  assert.ok(page1.entries.every((e) => e.path !== '.env'));

  const pageLast = await files.list('', 60, 20);
  assert.deepEqual(pageLast.entries, [{ path: 'sub', kind: 'directory' }]);
  assert.equal(pageLast.next_offset, null);

  // Producer/consumer search with small limit early-stops deterministically
  const limited = await files.search('NEEDLE_', 5);
  assert.equal(limited.matches.length, 5);
  assert.equal(limited.truncated, true);
  assert.deepEqual(
    limited.matches.map((m) => m.path),
    ['file-000.txt', 'file-001.txt', 'file-002.txt', 'file-003.txt', 'file-004.txt'],
  );
  assert.ok(limited.matches.every((m) => m.path !== '.env'));

  // Verified path context readRange returns accurate lines and hash
  const range = await files.readRange('sub/deep/nested.txt', { start_line: 2, end_line: 2, line_numbers: true });
  assert.equal(range.content, '2: NEEDLE_NESTED\n');
  assert.ok(range.hash);
  assert.match(range.hash, /^sha256:[a-f0-9]{64}$/);
});

test('ConnectionManager recovers connections with bounded concurrency, isolates failures, and decouples IPC readiness', async (t) => {
  const dir = await tempDir(t, 'crossnode-batch1-conn-');
  const state = await serviceDirectory(path.join(dir, 'service'));
  const service = await ServiceControl.open(state);
  dispose(t, () => service.close());

  const hostFixtures = await Promise.all(
    Array.from({ length: 5 }, (_, i) => createFixture(path.join(dir, `host-${i}`))),
  );
  for (let i = 0; i < hostFixtures.length; i++) {
    await serviceCall(
      state,
      'connections.register',
      connectionSchema.parse({
        version: 1,
        id: `conn-${i}`,
        host_config_file: hostFixtures[i].hostFile,
        grant_id: hostFixtures[i].config.grants[0].id,
        lifetime: 'timed',
        node: {
          id: `fixture-node-${i}`,
          name: `Synthetic SSH ${i}`,
          host: '127.0.0.1',
          port: 2222,
          username: 'fixture',
          host_key_sha256: 'SHA256:' + 'a'.repeat(43),
          remote_root: '/test',
          remote_claude: '/bin/claude',
        },
        remote_directory: `/test/bridge-${i}`,
        health_interval_ms: 1000,
        timeout_ms: 1000,
        retry_base_ms: 100,
        retry_max_ms: 200,
        max_attempts: 3,
      }),
    );
    service.manager.catalogue.desired(`conn-${i}`, 'running');
  }

  let active = 0;
  let maxConcurrent = 0;
  const startedIds: string[] = [];
  service.manager.start = async (id: string) => {
    active++;
    maxConcurrent = Math.max(maxConcurrent, active);
    startedIds.push(id);
    await delay(80);
    active--;
    if (id === 'conn-2') throw new Error('Simulated recovery failure');
    return service.manager.status(id);
  };

  const startedAt = performance.now();
  const recoveryPromise = service.manager.recover({ concurrency: 3 });
  // IPC remains immediately responsive while recovery is running in parallel.
  const midStatus = await serviceCall(state, 'service.status');
  assert.equal(midStatus.service_ready, true);
  assert.equal(midStatus.recovery.total, 5);

  const summary = await recoveryPromise;
  const elapsedMs = performance.now() - startedAt;
  assert.equal(summary.state, 'settled');
  assert.equal(summary.total, 5);
  assert.equal(summary.completed, 4);
  assert.equal(summary.failed, 1);
  assert.equal(startedIds.length, 5);
  assert.ok(maxConcurrent >= 2 && maxConcurrent <= 3, `expected bounded concurrency 2..3, got ${maxConcurrent}`);
  assert.ok(elapsedMs < 360, `expected parallel recovery (<360ms), took ${Math.round(elapsedMs)}ms`);

  const events = (await serviceCall(state, 'connections.events', { connection_id: 'conn-2' })).events;
  assert.ok(events.some((e: { kind: string }) => e.kind === 'supervisor.recovery_failed'));

  // Verify ServiceControl.open(..., { waitForRecovery: false }) returns before recovery settles.
  await service.close();
  const bgService = await ServiceControl.open(state, { waitForRecovery: false, recoveryConcurrency: 2 });
  dispose(t, () => bgService.close());
  const statusAfterOpen = await serviceCall(state, 'service.status');
  assert.equal(statusAfterOpen.service_ready, true);
  await bgService.recovery;
  const settledStatus = await serviceCall(state, 'service.status');
  assert.equal(settledStatus.recovery.state, 'settled');
});
