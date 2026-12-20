import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { truncateSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { filesEqualStreaming, hashFileStreaming } from '../packages/platform/src/stream-hash.ts';
import {
  UpdateCoordinator,
  UpdatePreparationError,
  serializeUpdateError,
  type UpdatePreparationProgress,
} from '../packages/coordinator/src/update-coordinator.ts';
import { NativeUpdateControl } from '../packages/coordinator/src/native-update-control.ts';
import { publicError } from '../packages/contracts/src/index.ts';

test('hashFileStreaming and filesEqualStreaming handle multi-chunk hashing, progress, and cancellation', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-stream-hash-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const payload = Buffer.alloc(180 * 1024);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff;
  const a = path.join(dir, 'a.bin');
  const b = path.join(dir, 'b.bin');
  const c = path.join(dir, 'c.bin');
  await fs.writeFile(a, payload);
  await fs.writeFile(b, payload);
  await fs.writeFile(c, Buffer.concat([payload.subarray(0, 100), Buffer.from([0xaa]), payload.subarray(101)]));

  const expected = createHash('sha256').update(payload).digest('hex');
  const seenProgress: Array<[number, number]> = [];
  const res = await hashFileStreaming(a, {
    chunkSize: 64 * 1024,
    progressIntervalMs: 0,
    verifyRegular: true,
    onProgress(done, total) { seenProgress.push([done, total]); },
  });
  assert.equal(res.sha256, expected);
  assert.equal(res.bytes, payload.length);
  assert.ok(seenProgress.length >= 2);
  assert.deepEqual(seenProgress[seenProgress.length - 1], [payload.length, payload.length]);

  const eq = await filesEqualStreaming(a, b, 64 * 1024);
  assert.equal(eq.equal, true);
  assert.equal(eq.sha256, expected);
  const neq = await filesEqualStreaming(a, c, 64 * 1024);
  assert.equal(neq.equal, false);

  await assert.rejects(filesEqualStreaming(a, path.join(dir, 'missing.bin')), { code: 'ENOENT' });
  await assert.rejects(hashFileStreaming(a, { chunkSize: 0 }), RangeError);
  await assert.rejects(filesEqualStreaming(a, c, 0), RangeError);
  await assert.rejects(hashFileStreaming(b, {
    onProgress(done) { if (done === 0) truncateSync(b, 0); },
  }), { code: 'EIO' });

  let checks = 0;
  await assert.rejects(
    hashFileStreaming(a, {
      chunkSize: 64 * 1024,
      checkCancelled() {
        checks++;
        if (checks >= 2) throw new Error('STOP_NOW');
      },
    }),
    /STOP_NOW/,
  );
});

test('UpdateCoordinator uses .partial staging, cleans up on late blocker/cancel without touching old valid checkpoints, and lists orphans read-only', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-update-43-'));
  const db = new DatabaseSync(path.join(dir, 'catalogue.sqlite'));
  db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, body BLOB);');
  for (let i = 0; i < 4; i++) db.prepare('INSERT INTO items(body) VALUES (?)').run(Buffer.alloc(32 * 1024, i + 1));
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // Seed one valid older checkpoint and one abandoned old checkpoint (simulating pre-fix 0.4.0/0.5.1 leftover)
  const parent = path.join(dir, 'update-checkpoints');
  const validOld = path.join(parent, 'update_valid-old');
  const orphanOld = path.join(parent, 'update_orphan-old');
  await fs.mkdir(validOld, { recursive: true });
  await fs.mkdir(orphanOld, { recursive: true });
  await fs.writeFile(path.join(validOld, 'manifest.json'), JSON.stringify({ format: 1, id: 'update_valid-old' }));
  await fs.writeFile(path.join(orphanOld, 'catalogue.sqlite'), Buffer.alloc(1024, 7));

  let lateBlockers: Array<{ code: string; count: number; message: string }> = [];
  let blockerCalls = 0;
  const updates = new UpdateCoordinator({
    stateDirectory: dir,
    catalogue: db,
    projects: () => [],
    blockers: () => {
      blockerCalls++;
      // Return late blocker only on the third call (after backup+checksum, before publish)
      return blockerCalls === 3 ? lateBlockers : [];
    },
    hashChunkBytes: 32 * 1024,
  });

  // 1) Late blocker cleans up its own .partial staging directory and leaves validOld + orphanOld untouched
  lateBlockers = [{ code: 'ACTIVE_SESSION', count: 1, message: 'busy' }];
  const blocked = await updates.prepare({ version: '0.6.0', schema_version: 1 });
  assert.equal(blocked.ready, false);
  const afterBlockedEntries = (await fs.readdir(parent)).sort();
  assert.deepEqual(afterBlockedEntries, ['update_orphan-old', 'update_valid-old']);

  // 2) Successful prepare streams progress, publishes atomically, and emits valid manifest
  lateBlockers = [];
  blockerCalls = 0;
  const events: UpdatePreparationProgress[] = [];
  const prepared = await updates.prepare(
    { version: '0.6.0', schema_version: 1 },
    { attemptId: 'att-1', onProgress: p => events.push(p) },
  );
  assert.equal(prepared.ready, true);
  assert.ok(events.some(e => e.attempt_id === 'att-1' && e.stage === 'backup'));
  assert.ok(events.some(e => e.attempt_id === 'att-1' && e.stage === 'checksum' && (e.bytes_total ?? 0) > 0));
  assert.ok(events.some(e => e.attempt_id === 'att-1' && e.stage === 'publish'));
  assert.equal(events.find(e => e.stage === 'backup')?.db_index, 0);

  if (prepared.ready) {
    const manifestRaw = await fs.readFile(path.join(parent, prepared.checkpoint_id, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.format, 1);
    assert.equal(manifest.files.length, 1);
    assert.equal(manifest.files[0].file, 'catalogue.sqlite');
    const actualHash = await hashFileStreaming(path.join(parent, prepared.checkpoint_id, 'catalogue.sqlite'));
    assert.equal(manifest.files[0].sha256, actualHash.sha256);
    assert.equal(manifest.files[0].bytes, actualHash.bytes);
  }
  await updates.cancel();

  // 3) Read-only orphan scan reports orphanOld only, never validOld or prepared checkpoint
  const orphans = await updates.listOrphanCheckpoints();
  assert.equal(orphans.length, 1);
  assert.equal(orphans[0].id, 'update_orphan-old');
  assert.equal(orphans[0].reason, 'missing_manifest');
  assert.equal(orphans[0].bytes, 1024);

  // 4) resolveCheckpointPath validates IDs and blocks traversal
  assert.ok(await updates.resolveCheckpointPath('update_orphan-old'));
  assert.equal(await updates.resolveCheckpointPath('../catalogue.sqlite'), null);
  assert.equal(await updates.resolveCheckpointPath('not-a-checkpoint'), null);
});

test('serializeUpdateError preserves structured details while global publicError stays narrow, and NativeUpdateControl forwards progress/orphans', async t => {
  const err = new UpdatePreparationError('UPDATE_CHECKPOINT_VERIFY_FAILED', 'Checksum failed.', {
    stage: 'checksum',
    cause_code: 'ENOSPC',
    checkpoint_id: 'update_abc.partial',
    database_kind: 'catalogue',
    retryable: true,
    retry_hint: 'free_disk_space',
    cleanup: { status: 'removed' },
  });
  const serialized = serializeUpdateError(err);
  assert.equal(serialized.code, 'UPDATE_CHECKPOINT_VERIFY_FAILED');
  assert.equal(serialized.details?.cause_code, 'ENOSPC');
  assert.equal(serialized.details?.cleanup?.status, 'removed');

  // Global publicError does NOT widen to arbitrary details
  const pub = publicError(err) as Record<string, unknown>;
  assert.equal(pub.code, 'UPDATE_CHECKPOINT_VERIFY_FAILED');
  assert.equal(pub.details, undefined);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-update-pipe-'));
  const db = new DatabaseSync(path.join(dir, 'catalogue.sqlite'));
  db.exec('CREATE TABLE t(x); INSERT INTO t VALUES (1);');
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const updates = new UpdateCoordinator({
    stateDirectory: dir,
    catalogue: db,
    projects: () => [],
    blockers: () => [],
  });
  const frames: Record<string, unknown>[] = [];
  let finish!: () => void;
  const prepared = new Promise<void>(resolve => { finish = resolve; });
  const control = new NativeUpdateControl({
    updates,
    installed: true,
    closing: () => false,
    send: frame => {
      frames.push(frame);
      if (frame.type === 'response' && frame.id === 'p1') finish();
    },
  });

  control.handle({ native_update: 1, type: 'request', id: 's1', method: 'status', params: {} });
  await new Promise(r => setImmediate(r));
  const statusFrame = frames.find(f => f.type === 'response' && f.id === 's1') as any;
  assert.equal(statusFrame.ok, true);
  assert.equal(statusFrame.result.capabilities.cancel_prepare, true);
  assert.equal(statusFrame.result.capabilities.reveal_checkpoint, true);
  assert.equal(statusFrame.result.capabilities.list_orphans, true);

  control.handle({ native_update: 1, type: 'request', id: 'p1', method: 'prepare', params: { version: '0.6.0', schema_version: 1 } });
  await prepared;
  assert.ok(frames.some(f => f.type === 'progress' && f.id === 'p1'));
  const prepFrame = frames.find(f => f.type === 'response' && f.id === 'p1') as any;
  assert.equal(prepFrame.ok, true);
  assert.equal(prepFrame.result.ready, true);
  control.handle({ native_update: 1, type: 'request', id: 'late', method: 'cancel', params: { attempt_id: 'old' } });
  await new Promise(r => setImmediate(r));
  assert.equal(updates.status().phase, 'prepared');
  control.handle({ native_update: 1, type: 'request', id: 'cancel', method: 'cancel', params: { attempt_id: 'p1' } });
  await new Promise(r => setImmediate(r));
  assert.equal(updates.status().phase, 'idle');
});

test('cancellation at publish removes staging before either rename; a retry owns a new generation', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-update-publish-'));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t(x)');
  let releases = 0;
  const updates = new UpdateCoordinator({ stateDirectory: dir, catalogue: db, projects: () => [], blockers: () => [],
    releaseExternal: async () => { releases++; } });
  t.after(async () => { await updates.close(); db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const target = { version: '0.6.0', schema_version: 1 };
  let cancelled: Promise<unknown> | undefined;
  await assert.rejects(updates.prepare(target, {
    onProgress(p) { if (p.stage === 'publish') cancelled = updates.cancel(); },
  }), { code: 'UPDATE_CANCELLED' });
  await cancelled;
  assert.deepEqual(await fs.readdir(path.join(dir, 'update-checkpoints')), []);
  await assert.rejects(fs.stat(path.join(dir, 'update-schema.json')), { code: 'ENOENT' });
  assert.equal(releases, 1);
  assert.equal((await updates.prepare(target)).ready, true);
});
