import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { backup, DatabaseSync } from 'node:sqlite';
import { CharacterAnimations } from '../packages/coordinator/src/character-animations.ts';
import type {
  CharacterAnimationsOptions,
  AnimationMediaProcessor,
} from '../packages/coordinator/src/character-animations.ts';
import { createAnimationMediaProcessor } from '../packages/coordinator/src/character-media-processor.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';
import type {
  AnimationImport,
  AnimationPackDefinition,
} from '../packages/teams/src/animation-contracts.ts';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBdUAAAAASUVORK5CYII=',
  'base64',
);
const processor: AnimationMediaProcessor = async () => ({
  content: Buffer.from(png),
  mime_type: 'image/png',
  poster: Buffer.from(png),
  compact: Buffer.from(png),
  compact_mime_type: 'image/png',
  width: 1,
  height: 1,
  duration_ms: null,
  animated: false,
});
const request = (id = 'media') => ({
  id,
  label: 'Test image',
  filename: 'image.png',
  mime_type: 'image/png' as const,
  content_base64: png.toString('base64'),
});
const definition = (name: string, mediaId = 'media'): AnimationPackDefinition => ({
  name,
  base: 'standalone',
  builtin_provider: null,
  poster_media_id: mediaId,
  slots: {},
});
async function fixture(t: TestContext, options: Partial<CharacterAnimationsOptions> = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-character-'));
  const db = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
  const events: unknown[] = [],
    checked: string[] = [];
  const store = new CharacterAnimations(db, {
    stateDirectory: directory,
    processor,
    assertProfile: (id) => {
      checked.push(id);
      if (id !== 'profile') throw new Error('Unknown profile');
    },
    onChange: (kind, payload) => events.push({ kind, payload }),
    ...options,
  });
  t.after(async () => {
    await store.close();
    db.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { directory, db, store, events, checked };
}
async function settled(store: CharacterAnimations, id: string) {
  const deadline = Date.now() + 3000;
  let result: AnimationImport;
  do {
    result = store.importStatus(id);
    if (!['queued', 'processing'].includes(result.status)) return result;
    await new Promise((resolve) => setTimeout(resolve, 5));
  } while (Date.now() < deadline);
  assert.fail(`Import did not settle: ${id} (${result.status})`);
}
async function importImage(store: CharacterAnimations, id = 'media') {
  assert.equal(store.importMedia(request(id)).status, 'queued');
  const result = await settled(store, id);
  assert.equal(result.status, 'succeeded', JSON.stringify(result.error));
  return result.media!;
}
function rejected(code: string) {
  return (error: unknown) => {
    assert.equal((error as { code: string }).code, code);
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  };
}

test('bindings resolve profile, provider, global, then built-in and remain pinned to immutable versions', async (t) => {
  const f = await fixture(t);
  await importImage(f.store);
  for (const id of ['global', 'provider', 'profile'])
    f.store.savePack({ id, expected_revision: 0, definition: definition(id) });
  f.store.setBinding({
    scope: 'global',
    target: '*',
    expected_revision: 0,
    pack_id: 'global',
    pack_revision: 1,
  });
  f.store.setBinding({
    scope: 'provider',
    target: 'codex',
    expected_revision: 0,
    pack_id: 'provider',
    pack_revision: 1,
  });
  f.store.setBinding({
    scope: 'profile',
    target: 'profile',
    expected_revision: 0,
    pack_id: 'profile',
    pack_revision: 1,
  });
  assert.equal(f.store.resolve('profile', 'codex').pack?.id, 'profile');
  assert.equal(f.store.resolve('other', 'codex').pack?.id, 'provider');
  assert.equal(f.store.resolve(undefined, 'claude').pack?.id, 'global');
  f.store.savePack({ id: 'provider', expected_revision: 1, definition: definition('updated') });
  assert.equal(f.store.resolve(undefined, 'codex').pack?.revision, 1);
  assert.equal(f.store.resolve(undefined, 'codex').pack?.name, 'provider');
  f.store.savePack({ id: 'provider', expected_revision: 2, definition: definition('third') });
  assert.deepEqual(
    f.store
      .catalogue()
      .pack_versions.filter((pack) => pack.id === 'provider')
      .map((pack) => pack.revision)
      .sort(),
    [1, 3],
  );
  f.store.setBinding({
    scope: 'profile',
    target: 'profile',
    expected_revision: 1,
    pack_id: null,
    pack_revision: null,
  });
  assert.equal(f.store.resolve('profile', 'codex').pack?.id, 'provider');
  f.store.setBinding({
    scope: 'provider',
    target: 'codex',
    expected_revision: 1,
    pack_id: null,
    pack_revision: null,
  });
  assert.equal(f.store.resolve('profile', 'codex').pack?.id, 'global');
  f.store.setBinding({
    scope: 'global',
    target: '*',
    expected_revision: 1,
    pack_id: null,
    pack_revision: null,
  });
  assert.deepEqual(f.store.resolve('profile', 'codex'), { binding: null, pack: null });
  assert.deepEqual(f.checked, ['profile', 'profile']);
  f.store.setBinding({
    scope: 'provider',
    target: 'default',
    expected_revision: 0,
    pack_id: 'global',
    pack_revision: 1,
  });
  assert.equal(f.store.resolve(undefined, 'future-provider').pack?.id, 'global');
});

test('scope, profile, reference, and optimistic-lock failures leave a definitively rejected unchanged database', async (t) => {
  const f = await fixture(t);
  await importImage(f.store);
  f.store.savePack({ id: 'pack', expected_revision: 0, definition: definition('first') });
  const binding = {
    scope: 'global' as const,
    target: '*',
    expected_revision: 0,
    pack_id: 'pack',
    pack_revision: 1,
  };
  assert.throws(
    () => f.store.setBinding({ ...binding, target: 'all' }),
    rejected('INVALID_REQUEST'),
  );
  assert.throws(
    () => f.store.setBinding({ ...binding, scope: 'provider', target: 'arbitrary' }),
    rejected('INVALID_REQUEST'),
  );
  assert.throws(
    () => f.store.setBinding({ ...binding, scope: 'profile', target: 'missing' }),
    (error) => {
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  assert.throws(
    () => f.store.setBinding({ ...binding, pack_revision: null }),
    rejected('INVALID_REQUEST'),
  );
  assert.throws(() => f.store.setBinding({ ...binding, pack_revision: 10 }), rejected('NOT_FOUND'));
  f.store.setBinding(binding);
  assert.throws(() => f.store.setBinding(binding), rejected('VERSION_CONFLICT'));
  assert.throws(
    () => f.store.savePack({ id: 'pack', expected_revision: 0, definition: definition('stale') }),
    rejected('VERSION_CONFLICT'),
  );
  assert.throws(
    () =>
      f.store.savePack({
        id: 'missing-media',
        expected_revision: 0,
        definition: definition('missing', 'absent'),
      }),
    rejected('NOT_FOUND'),
  );
  assert.equal(f.store.getPack('pack').name, 'first');
  assert.equal(f.store.catalogue().packs.length, 1);
  assert.equal(f.store.catalogue().bindings.length, 1);
});

test('historical versions can be restored as a new revision and retain their media references', async (t) => {
  const f = await fixture(t);
  const media = await importImage(f.store);
  const original = f.store.savePack({
    id: 'pack',
    expected_revision: 0,
    definition: definition('original'),
  });
  f.store.savePack({
    id: 'pack',
    expected_revision: 1,
    definition: {
      name: 'partial',
      base: 'builtin',
      builtin_provider: 'codex',
      poster_media_id: null,
      slots: {},
    },
  });
  const { id, revision, created_at, updated_at, archived_at, ...oldDefinition } = original;
  f.store.savePack({ id, expected_revision: 2, definition: oldDefinition });
  assert.equal(f.store.getPack('pack', 1).name, 'original');
  assert.equal(f.store.getPack('pack', 2).name, 'partial');
  assert.equal(f.store.getPack('pack').revision, 3);
  assert.deepEqual(
    f.store.history('pack', 2).map((item) => item.revision),
    [3, 2],
  );
  assert.throws(() => f.store.archiveMedia(media.id, media.hash), rejected('MEDIA_IN_USE'));
  f.store.setBinding({
    scope: 'global',
    target: '*',
    expected_revision: 0,
    pack_id: 'pack',
    pack_revision: 1,
  });
  assert.throws(() => f.store.archivePack('pack', 3), rejected('PACK_IN_USE'));
  f.store.setBinding({
    scope: 'global',
    target: '*',
    expected_revision: 1,
    pack_id: null,
    pack_revision: null,
  });
  assert.equal(f.store.archivePack('pack', 3).revision, 4);
  assert.equal(f.store.getPack('pack', 1).archived_at, null);
  assert.equal(f.store.catalogue().packs.length, 0);
  assert.throws(
    () =>
      f.store.setBinding({
        scope: 'global',
        target: '*',
        expected_revision: 2,
        pack_id: 'pack',
        pack_revision: 1,
      }),
    rejected('PACK_ARCHIVED'),
  );
  assert.throws(() => f.store.archiveMedia(media.id, media.hash), rejected('MEDIA_IN_USE'));
});

test('unreferenced media archive validates content hashes and preserves backup bytes', async (t) => {
  const f = await fixture(t);
  const media = await importImage(f.store);
  assert.throws(
    () => f.store.archiveMedia(media.id, 'sha256:' + '0'.repeat(64)),
    rejected('VERSION_CONFLICT'),
  );
  assert.ok(f.store.archiveMedia(media.id, media.hash).archived_at);
  assert.equal(f.store.catalogue().media.length, 0);
  assert.throws(() => f.store.readMedia(media.id, 'content'), { code: 'NOT_FOUND' });
  assert.equal(
    f.db.prepare('SELECT length(content) AS n FROM character_animation_media').get()!.n,
    png.length,
  );
});

test('import IDs are idempotent, conflict on different data, and never expose source bytes in metadata or events', async (t) => {
  const f = await fixture(t);
  const accepted = f.store.importMedia(request());
  assert.equal(f.store.importMedia(request()).id, accepted.id);
  assert.throws(
    () => f.store.importMedia({ ...request(), label: 'changed' }),
    rejected('IDEMPOTENCY_CONFLICT'),
  );
  const result = await settled(f.store, accepted.id);
  assert.equal(result.status, 'succeeded');
  assert.equal(f.store.importMedia(request()).status, 'succeeded');
  assert.equal(f.store.catalogue().media.length, 1);
  assert.doesNotMatch(JSON.stringify(f.events), /content_base64|iVBOR|data:image/);
  assert.doesNotMatch(
    String(f.db.prepare('SELECT record_json FROM character_animation_imports').get()!.record_json),
    /content_base64|iVBOR/,
  );
});

test('cancel stops an active import and a queued import without allowing late processor bytes to commit', async (t) => {
  let finish!: () => void, entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  const f = await fixture(t, {
    processor: async (input) => {
      calls++;
      await fs.writeFile(path.join(input.stagingDirectory, 'partial'), 'temporary');
      entered();
      await gate;
      return processor(input);
    },
  });
  f.store.importMedia(request('active'));
  f.store.importMedia(request('queued'));
  await ready;
  assert.equal(f.store.cancelImport('active').status, 'cancelled');
  assert.equal(f.store.cancelImport('queued').status, 'cancelled');
  finish();
  await f.store.close();
  assert.equal(calls, 1);
  assert.equal(f.store.catalogue().media.length, 0);
  assert.deepEqual(await fs.readdir(f.store.stagingDirectory), []);
  assert.equal(f.store.importStatus('active').status, 'cancelled');
  assert.equal(f.store.importStatus('queued').status, 'cancelled');
});

test('startup marks queued and processing imports interrupted and removes only owned staging folders', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-character-restart-'));
  const db = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
  let store = new CharacterAnimations(db, {
    stateDirectory: directory,
    processor,
    assertProfile: () => {},
  });
  await store.close();
  const now = new Date().toISOString();
  for (const status of ['queued', 'processing'])
    db.prepare('INSERT INTO character_animation_imports VALUES(?,?,?)').run(
      status,
      'test-hash',
      JSON.stringify({
        id: status,
        status,
        phase: status,
        media: null,
        error: null,
        created_at: now,
        updated_at: now,
      }),
    );
  const leftover = path.join(store.stagingDirectory, 'import-11111111-1111-4111-8111-111111111111');
  await fs.mkdir(leftover);
  await fs.writeFile(path.join(leftover, 'source.png'), png);
  await fs.writeFile(path.join(store.stagingDirectory, 'do-not-touch.txt'), 'unrelated');
  store = new CharacterAnimations(db, {
    stateDirectory: directory,
    processor,
    assertProfile: () => {},
  });
  t.after(async () => {
    await store.close();
    db.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  for (const id of ['queued', 'processing']) {
    assert.equal(store.importStatus(id).status, 'failed');
    assert.equal(store.importStatus(id).error?.code, 'INTERRUPTED');
  }
  assert.deepEqual(await fs.readdir(store.stagingDirectory), ['do-not-touch.txt']);
});

test('SQLite backup restores content, poster, compact, versions and bindings without source files', async (t) => {
  const f = await fixture(t);
  await importImage(f.store);
  f.store.savePack({ id: 'pack', expected_revision: 0, definition: definition('backed up') });
  f.store.setBinding({
    scope: 'global',
    target: '*',
    expected_revision: 0,
    pack_id: 'pack',
    pack_revision: 1,
  });
  const filename = path.join(f.directory, 'backup.sqlite');
  await backup(f.db, filename);
  const restoredDb = new DatabaseSync(filename);
  const restored = new CharacterAnimations(restoredDb, {
    stateDirectory: path.join(f.directory, 'restored'),
    processor,
    assertProfile: () => {},
  });
  try {
    for (const variant of ['content', 'poster', 'compact'] as const)
      assert.deepEqual(restored.readMedia('media', variant), f.store.readMedia('media', variant));
    assert.equal(restored.resolve().pack?.name, 'backed up');
    assert.doesNotMatch(JSON.stringify(restored.catalogue()), /content_base64|iVBOR/);
  } finally {
    await restored.close();
    restoredDb.close();
  }
});

test('format mismatch, unavailable processing, and storage overflow fail with no media BLOBs committed', async (t) => {
  const f = await fixture(t);
  f.store.importMedia({ ...request('mismatch'), mime_type: 'video/mp4' });
  assert.equal((await settled(f.store, 'mismatch')).error?.code, 'MEDIA_TYPE_MISMATCH');
  assert.throws(
    () => f.store.importMedia({ ...request('bad-base64'), content_base64: '!!!!' }),
    rejected('INVALID_REQUEST'),
  );
  const limited = await fixture(t, { storageLimitBytes: png.length * 2 });
  limited.store.importMedia(request());
  assert.equal((await settled(limited.store, 'media')).error?.code, 'MEDIA_STORAGE_LIMIT');
  assert.equal(limited.store.catalogue().media.length, 0);
  const missing = await fixture(t, {
    processor: createAnimationMediaProcessor({
      ffmpeg: path.join(f.directory, 'missing-ffmpeg'),
      ffprobe: path.join(f.directory, 'missing-ffprobe'),
    }),
  });
  missing.store.importMedia(request());
  assert.equal((await settled(missing.store, 'media')).error?.code, 'MEDIA_PROCESSOR_UNAVAILABLE');
  assert.equal(missing.store.catalogue().media.length, 0);
});

test('read verifies each variant hash and incomplete standalone packs cannot fall back to another character', async (t) => {
  const f = await fixture(t);
  await importImage(f.store);
  assert.throws(
    () => f.store.savePack({ id: 'empty', expected_revision: 0, definition: { name: 'empty' } }),
    rejected('INVALID_REQUEST'),
  );
  const pack = f.store.savePack({
    id: 'derived',
    expected_revision: 0,
    definition: { name: 'derive poster', slots: { daily: { media_ids: ['media'] } } },
  });
  assert.equal(pack.poster_media_id, 'media');
  f.db
    .prepare('UPDATE character_animation_media SET poster=? WHERE id=?')
    .run(Buffer.from('changed'), 'media');
  assert.throws(() => f.store.readMedia('media', 'poster'), { code: 'MEDIA_INTEGRITY_FAILED' });
  assert.deepEqual(f.store.readMedia('media', 'content').bytes, png);
});
