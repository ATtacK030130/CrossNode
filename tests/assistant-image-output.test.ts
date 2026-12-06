import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { AssistantOutputImage } from '../packages/contracts/src/assistant-output.ts';
import { assistantOutputView, projectAssistantOutput } from '../packages/coordinator/src/assistant-output.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';

const at = '2026-10-30T12:00:00.000Z';
const asset = {
  artifact_id: 'artifact_image',
  asset_url: '/api/v1/attachments/artifact_image?project_id=project%20one',
  mime_type: 'image/png' as const,
  bytes: 256,
  width: 64,
  height: 64,
};
function image(status: AssistantOutputImage['status'] = 'generating', id = 'image-one'): AssistantOutputImage {
  return { id, status, started_at: at, updated_at: at,
    ...(status === 'completed' ? { asset } : {}) };
}
const update = (value: unknown, event_seq?: number) => ({ kind: 'image.updated', image: value, event_seq });
const finish = {
  kind: 'turn.finished', status: 'completed', native: {
    method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } },
  },
};
const text = {
  kind: 'native.event', native: { method: 'item/completed', params: {
    threadId: 'thread', turnId: 'turn',
    item: { type: 'agentMessage', id: 'answer', text: 'Here is the image.', phase: 'final_answer' },
  } },
};

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s', 'codex');
  const store = new AssistantOutputStore(db);
  const emit = (kind: string, payload: unknown) => db.prepare(
    'INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)',
  ).run('s', kind, JSON.stringify(payload));
  return { db, store, emit };
}

test('image-only output remains visible without manufacturing text or task success', () => {
  for (const provider of ['claude', 'codex', 'dsh'] as const) {
    const state = projectAssistantOutput(provider, undefined, update(image('completed')));
    const view = assistantOutputView(state);
    assert.deepEqual(view.messages, []);
    assert.equal(view.final_message_id, null);
    assert.equal(view.status, 'streaming');
    assert.deepEqual(view.images, [image('completed')]);
  }
  assert.equal('images' in assistantOutputView(projectAssistantOutput('codex', undefined, {})), false);
});

test('a saved image arriving after the final text updates independently of terminated text projection', () => {
  let state = projectAssistantOutput('codex', undefined, update({ ...image(), preview: asset }, 1));
  state = projectAssistantOutput('codex', state, { ...text, event_seq: 2 });
  state = projectAssistantOutput('codex', state, { ...finish, event_seq: 3 });
  assert.equal(state.terminated, true);
  assert.equal(state.images?.[0].status, 'generating');
  const before = assistantOutputView(state);
  state = projectAssistantOutput('codex', state, update(image('completed'), 4));
  const after = assistantOutputView(state);
  assert.equal(after.images?.[0].status, 'completed');
  assert.deepEqual(after.images?.[0].preview, asset);
  assert.deepEqual(after.messages, before.messages);
  assert.equal(after.final_message_id, 'codex:answer');
  assert.equal(after.status, 'completed');
});

test('session cancellation, failure and lost sessions settle only unfinished images', () => {
  for (const [kind, expected] of [
    ['session.cancelled', 'cancelled'], ['session.failed', 'failed'], ['session.unknown', 'unavailable'],
  ]) {
    let state = projectAssistantOutput('codex', undefined, update(image()));
    state = projectAssistantOutput('codex', state, update(image('completed', 'ready')));
    state = projectAssistantOutput('codex', state, { kind });
    assert.equal(state.images?.[0].status, expected);
    assert.ok(state.images?.[0].error?.code);
    assert.deepEqual(state.images?.[1], image('completed', 'ready'));
    state = projectAssistantOutput('codex', JSON.parse(JSON.stringify(state)), update(image()));
    assert.equal(state.images?.[0].status, expected, 'late starts cannot resurrect settled images');
    state = projectAssistantOutput('codex', state, update(image('generating', 'late')));
    assert.equal(state.images?.[2].status, expected, 'unknown late starts also settle');
  }
});

test('ordered image replay is idempotent and completed artifacts survive duplicate or stale lifecycle events', () => {
  const events = [update(image(), 1), update(image('completed'), 2), { kind: 'session.failed', event_seq: 3 }];
  let state = projectAssistantOutput('codex', undefined, {});
  for (const event of events) state = projectAssistantOutput('codex', state, event);
  const saved = JSON.stringify(state);
  for (const event of events) state = projectAssistantOutput('codex', JSON.parse(JSON.stringify(state)), event);
  assert.equal(JSON.stringify(state), saved);
  for (const status of ['generating', 'failed', 'cancelled', 'unavailable'] as const) {
    state = projectAssistantOutput('codex', state, update(image(status)));
    assert.equal(state.images?.length, 1);
    assert.deepEqual(state.images?.[0], image('completed'));
  }
});

test('image metadata is a cloned whitelist in both events and restored caches', () => {
  const secret = 'PRIVATE_IMAGE_BYTES';
  const untrusted = {
    ...image('completed'), image_base64: secret, native: { secret },
    asset: { ...asset, data: secret, path: 'C:/private/image.png' },
    preview: { ...asset, image_base64: secret },
    error: { code: 'example', message: 'Public message', stack: secret },
  };
  const state = projectAssistantOutput('codex', undefined, update(untrusted));
  const output = assistantOutputView(state);
  assert.doesNotMatch(JSON.stringify(state), /PRIVATE_IMAGE_BYTES|C:\/private|image_base64/);
  untrusted.asset.bytes = 1;
  assert.equal(output.images?.[0].asset?.bytes, 256);
  output.images![0].asset!.bytes = 2;
  assert.equal(state.images?.[0].asset?.bytes, 256);
  const restored = projectAssistantOutput('codex', { ...state, images: [untrusted] }, {});
  assert.doesNotMatch(JSON.stringify(restored), /PRIVATE_IMAGE_BYTES|image_base64/);
});

test('unsafe URLs, mismatched artifact IDs, invalid bytes and nonimage metadata never enter the projection', () => {
  const badAssets = [
    ...['https://evil.test/image.png', '//evil.test/a', 'data:image/png;base64,AAAA',
      '/api/v1/attachments/artifact_image?project_id=p&redirect=https://evil.test',
      '/api/v1/attachments/artifact_other?project_id=p',
      '/api/v1/attachments/artifact_image?project_id=%00',
      '/api/v1/attachments/artifact_image?project_id=%XX',
      '/api/v1/attachments/artifact_image?project_id=p#fragment',
      '/api/v1/attachments/artifact_image/../secret?project_id=p',
      '/api/v1/attachments/artifact_image',
    ].map((asset_url) => ({ ...asset, asset_url })),
    ...[0, -1, 1.5, Number.NaN, Infinity, 20 * 1024 * 1024 + 1, '256'].map((bytes) => ({ ...asset, bytes })),
    { ...asset, mime_type: 'image/svg+xml' }, { ...asset, width: -1 }, { ...asset, height: 0 },
  ];
  for (const badAsset of badAssets) {
    const badImage = { ...image('completed'), asset: badAsset };
    const state = projectAssistantOutput('codex', undefined, update(badImage));
    assert.equal(state.images, undefined, JSON.stringify(badAsset));
    assert.equal(assistantOutputView({ ...state, images: [badImage as AssistantOutputImage] }).images, undefined);
    assert.equal(projectAssistantOutput('codex', { ...state, images: [badImage] }, {}).images, undefined);
  }
  assert.equal(projectAssistantOutput('codex', undefined, update({ ...image(), status: 'completed' })).images, undefined);
});

test('image-only history survives cache reopen and receives late persisted completion', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.emit('image.updated', { image: image() });
  f.emit('turn.finished', finish);
  const pending = f.store.read('s', 'running', '');
  assert.equal(pending.status, 'completed');
  assert.equal(pending.images?.[0].status, 'generating');
  f.emit('image.updated', { image: image('completed') });
  f.emit('session.succeeded', {});
  const complete = new AssistantOutputStore(f.db).read('s', 'succeeded', '');
  assert.deepEqual(complete.messages, []);
  assert.equal(complete.final_message_id, null);
  assert.deepEqual(complete.images, [image('completed')]);
  assert.deepEqual(f.store.read('s', 'succeeded', ''), complete);
});

test('restart recovery settles a lost generating image even when text previously completed', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.emit('image.updated', { image: image() });
  f.emit('image.updated', { image: image('completed', 'ready') });
  f.emit('native.event', text);
  f.emit('turn.finished', finish);
  f.store.read('s', 'running', 'Here is the image.');
  const reopened = new AssistantOutputStore(f.db).read('s', 'unknown', 'Here is the image.');
  assert.equal(reopened.images?.[0].status, 'unavailable');
  assert.deepEqual(reopened.images?.[1], image('completed', 'ready'));
  assert.equal(reopened.status, 'unknown');
  assert.equal(reopened.final_message_id, 'codex:answer');
  assert.deepEqual(new AssistantOutputStore(f.db).read('s', 'unknown', 'Here is the image.'), reopened);
});

test('session teardown with missing image outcome never leaves a permanent spinner', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.emit('image.updated', { image: image() });
  f.emit('turn.finished', finish);
  const output = f.store.read('s', 'succeeded', '');
  assert.equal(output.images?.[0].status, 'unavailable');
  assert.equal(output.status, 'completed');
});

test('malformed event fallback preserves completed images and legacy text across reopen', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.emit('image.updated', { image: image('completed') });
  f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
    .run('s', 'native.event', '{broken');
  for (const store of [f.store, new AssistantOutputStore(f.db)]) {
    const output = store.read('s', 'failed', 'Retained transcript.');
    assert.equal(output.messages[0].text, 'Retained transcript.');
    assert.equal(output.messages[0].basis, 'legacy');
    assert.deepEqual(output.images, [image('completed')]);
  }
});

test('paged cache rebuilding keeps images and delays terminal settlement until replay catches up', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.emit('image.updated', { image: image() });
  for (let i = 0; i < 4096; i++) f.emit('session.activity', {});
  f.emit('image.updated', { image: image('completed') });
  f.emit('turn.finished', finish);
  const first = f.store.read('s', 'succeeded', 'Retained text.');
  assert.equal(first.rebuilding, true);
  assert.equal(first.messages[0].text, 'Retained text.');
  assert.equal(first.images?.[0].status, 'generating');
  const next = new AssistantOutputStore(f.db).read('s', 'succeeded', 'Retained text.');
  assert.notEqual(next.rebuilding, true);
  assert.deepEqual(next.images, [image('completed')]);
});

test('version-one caches rebuild image history instead of trusting their old event cursor', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.emit('image.updated', { image: image('completed') });
  f.emit('turn.finished', finish);
  const old = projectAssistantOutput('codex', undefined, finish);
  f.db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)')
    .run('s', 'codex', 1, 2, JSON.stringify(old), 0);
  const output = f.store.read('s', 'succeeded', '');
  assert.deepEqual(output.images, [image('completed')]);
  assert.ok(Number(f.db.prepare('SELECT cache_version FROM assistant_output_views').get()?.cache_version) > 1,
    'the obsolete cache header is replaced by the current store version');
});
