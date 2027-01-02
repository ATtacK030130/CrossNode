import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import {
  assistantOutputView,
  projectAssistantOutput,
} from '../packages/coordinator/src/assistant-output.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';
import {
  extractMarkdownImageSources,
  localFilePathFromMarkdownSrc,
  snapshotReplyImages,
} from '../packages/coordinator/src/reply-image-snapshots.ts';
import { PREVIEW_IMAGE_MAX_BYTES } from '../packages/coordinator/src/file-preview-read.ts';

function makePng(tag: string): Buffer {
  // Valid PNG header (>= 24 bytes for outputImageType) + distinct payload bytes.
  const header = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const body = Buffer.from(`IHDR-test-png-payload-${tag}`.padEnd(32, '0'), 'utf8');
  return Buffer.concat([header, body]);
}

function makeJpeg(tag: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`jpeg-${tag}`, 'utf8')]);
}

function makeWebp(tag: string): Buffer {
  return Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'binary'), Buffer.from(`webp-${tag}`, 'utf8')]);
}

function makeGif(tag: string): Buffer {
  return Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from(`gif-${tag}-data`, 'utf8')]);
}

async function createSnapshotFixture(t: test.TestContext) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-reply-img-'));
  const projectRoot = path.join(baseDir, 'project');
  const externalDir = path.join(baseDir, 'external');
  const stateDir = path.join(baseDir, 'state');
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.mkdir(externalDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  const db = new DatabaseSync(':memory:');
  const artifacts = new Artifacts(db);
  const host = {
    config: {
      workspace: { id: 'proj_test', root: projectRoot },
      state_dir: stateDir,
    },
  } as Parameters<typeof snapshotReplyImages>[0]['host'];

  t.after(async () => {
    db.close();
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  return { baseDir, projectRoot, externalDir, stateDir, db, artifacts, host };
}

test('extractMarkdownImageSources parses local images, handles nesting/angles/titles, and skips code & remote URLs', () => {
  const markdown = [
    'Here is a relative chart: ![Chart](docs/chart.png) and duplicate ![Again](docs/chart.png).',
    'With spaces and title: ![Space](<docs/my chart.png> "Monthly revenue").',
    'With nested brackets and parens: ![Alt [v1] (draft)](assets/fig(1).png "Figure (1)").',
    'Windows paths: ![WinSlash](D:/work/out.webp) and ![WinBack](C:\\Users\\me\\shot.jpg).',
    'File URL: ![FileUrl](file:///C:/Users/me/brain/render%201.png).',
    'Relative dot path: ![Dot](./images/preview.gif).',
    'Remote/non-local skipped: ![Web](https://example.com/a.png) ![Http](http://example.com/b.png) ![Data](data:image/png;base64,AAAA) ![Blob](blob:https://x/1) ![Mail](mailto:a@b.com) ![Js](javascript:alert(1)) ![Hash](#local) ![Empty]().',
    'Inline code skipped: `![Inline](docs/inline-skip.png)` and `` `![DoubleInline](docs/double-skip.png)` ``.',
    'Escaped bang skipped: \\![Escaped](docs/escaped-skip.png).',
    '   ```markdown',
    '   ![FenceTick](docs/fence-tick-skip.png)',
    '   ```',
    '~~~~',
    '```',
    '![FenceTilde](docs/fence-tilde-skip.png)',
    '~~~',
    '![StillInside4Tilde](docs/fence-tilde-still-inside.png)',
    '~~~~',
    'After fences: ![After](docs/after.png).',
  ].join('\n');

  const extracted = extractMarkdownImageSources(markdown);
  assert.deepEqual(extracted, [
    'docs/chart.png',
    'docs/my chart.png',
    'assets/fig(1).png',
    'D:/work/out.webp',
    'C:\\Users\\me\\shot.jpg',
    'file:///C:/Users/me/brain/render%201.png',
    './images/preview.gif',
    'docs/after.png',
  ]);
});

test('localFilePathFromMarkdownSrc normalizes local paths and rejects invalid/remote targets', () => {
  assert.equal(localFilePathFromMarkdownSrc('docs/a.png'), 'docs/a.png');
  assert.equal(localFilePathFromMarkdownSrc('docs/a.png#L10-L20'), 'docs/a.png');
  assert.equal(localFilePathFromMarkdownSrc('docs/a.png:12-20'), 'docs/a.png');
  assert.equal(localFilePathFromMarkdownSrc('docs/a.png:12:4'), 'docs/a.png');
  assert.equal(localFilePathFromMarkdownSrc('D:/repo/img.png'), 'D:/repo/img.png');
  assert.equal(localFilePathFromMarkdownSrc('file:///C:/Users/me/my%20img.png#frag'), 'C:/Users/me/my img.png');
  assert.equal(localFilePathFromMarkdownSrc('file:///tmp/my%20img.png'), '/tmp/my img.png');
  assert.equal(localFilePathFromMarkdownSrc('file:///C:/bad%ZZ.png'), null);
  assert.equal(localFilePathFromMarkdownSrc('https://example.com/a.png'), null);
  assert.equal(localFilePathFromMarkdownSrc('data:image/png;base64,AAAA'), null);
  assert.equal(localFilePathFromMarkdownSrc('#heading'), null);
  assert.equal(localFilePathFromMarkdownSrc(''), null);
  assert.equal(localFilePathFromMarkdownSrc('a'.repeat(2001)), null);
});

test('snapshotReplyImages snapshots project + external images, isolates overwrites, deduplicates unchanged bytes, and survives deletion', async (t) => {
  const f = await createSnapshotFixture(t);
  const relPath = path.join(f.projectRoot, 'docs', 'plot.png');
  await fs.mkdir(path.dirname(relPath), { recursive: true });
  const pngV1 = makePng('turn-1');
  await fs.writeFile(relPath, pngV1);

  const extPath = path.join(f.externalDir, 'brain diagram.webp');
  const webpBytes = makeWebp('ext-1');
  await fs.writeFile(extPath, webpBytes);
  const extFileUrl = pathToFileURL(extPath).href;

  // While a plugin is handling local bitmaps the host must not read a second copy.
  assert.deepEqual(await snapshotReplyImages({
    host: f.host, root: f.projectRoot, artifacts: f.artifacts, delegateBitmaps: true,
    texts: [`![Plot](docs/plot.png)\n![Ext](${extFileUrl})`],
  }), []);

  // Turn 1: snapshot both relative project image and external absolute image.
  const turn1 = await snapshotReplyImages({
    host: f.host,
    root: f.projectRoot,
    artifacts: f.artifacts,
    texts: [`![Plot](docs/plot.png)\n![Ext](${extFileUrl})`],
  });

  assert.equal(turn1.length, 2);
  assert.equal(turn1[0].src, 'docs/plot.png');
  assert.equal(turn1[0].asset.mime_type, 'image/png');
  assert.equal(turn1[0].asset.bytes, pngV1.length);
  assert.equal(
    turn1[0].asset.asset_url,
    `/api/v1/attachments/${turn1[0].asset.artifact_id}?project_id=proj_test`,
  );

  assert.equal(turn1[1].src, extFileUrl);
  assert.equal(turn1[1].asset.mime_type, 'image/webp');
  assert.equal(turn1[1].asset.bytes, webpBytes.length);

  // Overwrite docs/plot.png on disk for Turn 2, leave external image unchanged.
  const pngV2 = makePng('turn-2-updated-content');
  await fs.writeFile(relPath, pngV2);

  const turn2 = await snapshotReplyImages({
    host: f.host,
    root: f.projectRoot,
    artifacts: f.artifacts,
    texts: [`![Plot](docs/plot.png)\n![Ext](${extFileUrl})`],
  });

  assert.equal(turn2.length, 2);
  // Overwritten file gets a brand-new artifact_id while Turn 1 keeps original bytes!
  assert.notEqual(turn2[0].asset.artifact_id, turn1[0].asset.artifact_id);
  // Unchanged file deduplicates to the exact same artifact_id!
  assert.equal(turn2[1].asset.artifact_id, turn1[1].asset.artifact_id);

  // Verify artifact directory contains only 3 files (pngV1, webpBytes, pngV2) — no duplicate for unchanged webp.
  const artifactFiles = await fs.readdir(path.join(f.stateDir, 'artifacts'));
  assert.equal(artifactFiles.length, 3);

  // Delete both source files from disk; both Turn 1 and Turn 2 snapshots still verify and serve original bytes!
  await fs.unlink(relPath);
  await fs.unlink(extPath);

  const v1Verified = await f.artifacts.openVerifiedFile(f.host, turn1[0].asset.artifact_id);
  const v2Verified = await f.artifacts.openVerifiedFile(f.host, turn2[0].asset.artifact_id);
  const extVerified = await f.artifacts.openVerifiedFile(f.host, turn1[1].asset.artifact_id);

  assert.deepEqual(await fs.readFile(v1Verified.filename), pngV1);
  assert.deepEqual(await fs.readFile(v2Verified.filename), pngV2);
  assert.deepEqual(await fs.readFile(extVerified.filename), webpBytes);
  assert.equal(v1Verified.info.mime_type, 'image/png');
  assert.equal(extVerified.info.mime_type, 'image/webp');
});

test('snapshotReplyImages skips missing, non-image, empty, and oversized files without aborting valid images', async (t) => {
  const f = await createSnapshotFixture(t);
  const fakePng = path.join(f.projectRoot, 'fake.png');
  await fs.writeFile(fakePng, '<svg><script>alert(1)</script></svg>');

  const emptyPng = path.join(f.projectRoot, 'empty.png');
  await fs.writeFile(emptyPng, Buffer.alloc(0));

  const hugePng = path.join(f.projectRoot, 'huge.png');
  await fs.writeFile(hugePng, Buffer.alloc(PREVIEW_IMAGE_MAX_BYTES + 1, 0x41));

  const validJpg = path.join(f.projectRoot, 'valid.jpg');
  const jpgBytes = makeJpeg('ok');
  await fs.writeFile(validJpg, jpgBytes);

  const validGif = path.join(f.projectRoot, 'valid.gif');
  const gifBytes = makeGif('ok');
  await fs.writeFile(validGif, gifBytes);

  const snapshots = await snapshotReplyImages({
    host: f.host,
    root: f.projectRoot,
    artifacts: f.artifacts,
    texts: [
      '![Missing](does-not-exist.png)',
      '![Fake](fake.png) ![Empty](empty.png) ![Huge](huge.png)',
      '![GoodJpg](valid.jpg) ![GoodGif](valid.gif)',
    ],
  });

  assert.deepEqual(
    snapshots.map((s) => ({ src: s.src, mime: s.asset.mime_type, bytes: s.asset.bytes })),
    [
      { src: 'valid.jpg', mime: 'image/jpeg', bytes: jpgBytes.length },
      { src: 'valid.gif', mime: 'image/gif', bytes: gifBytes.length },
    ],
  );
});

test('projectAssistantOutput and AssistantOutputStore accept reply_images.snapshotted after turn.finished and persist across reloads', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s1', 'dsh');

  const emit = (kind: string, payload: unknown) =>
    db
      .prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
      .run('s1', kind, JSON.stringify(payload));

  emit('message.delta', {
    text: 'Result: ![Chart](docs/chart.png)',
    native: {
      method: 'session.event',
      params: {
        sessionId: 'native',
        event: {
          type: 'assistant/message',
          data: {
            turn: 1,
            step: 1,
            message: {
              id: 'm1',
              role: 'assistant',
              content: [{ type: 'text', text: 'Result: ![Chart](docs/chart.png)' }],
            },
            stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } }],
          },
        },
      },
    },
  });
  emit('native.event', {
    native: {
      method: 'session.event',
      params: {
        sessionId: 'native',
        event: { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      },
    },
  });
  emit('turn.finished', {
    status: 'completed',
    native: {
      method: 'crossnode/turnFinished',
      params: { session_id: 'native', status: 'completed', reason: 'completed' },
    },
  });

  // First read while running caches the projection at cursor=3 (already terminated=true!).
  const store = new AssistantOutputStore(db);
  const beforeSnapshot = store.read('s1', 'running', '', false);
  assert.equal(beforeSnapshot.status, 'completed');
  assert.equal(beforeSnapshot.reply_images, undefined);

  // Now emit reply_images.snapshotted AFTER turn.finished (terminated === true).
  const validSnapshot = {
    src: 'docs/chart.png',
    asset: {
      artifact_id: 'artifact_12345678',
      asset_url: '/api/v1/attachments/artifact_12345678?project_id=proj_test',
      mime_type: 'image/png' as const,
      bytes: 1234,
    },
  };
  const invalidSnapshot = {
    src: 'docs/evil.png',
    asset: {
      artifact_id: 'artifact_999',
      asset_url: 'https://evil.example/x.png',
      mime_type: 'image/png' as const,
      bytes: 42,
    },
  };
  emit('reply_images.snapshotted', { snapshots: [validSnapshot, invalidSnapshot] });

  // Reading with status='succeeded' triggers session.succeeded reconciliation as well;
  // reply_images must survive both terminated=true projection and subsequent events.
  const afterSnapshot = store.read('s1', 'succeeded', 'Result: ![Chart](docs/chart.png)', false);
  assert.deepEqual(afterSnapshot.reply_images, [validSnapshot]);

  // Reload from assistant_output_views using a brand-new AssistantOutputStore instance.
  const reloaded = new AssistantOutputStore(db).read(
    's1',
    'succeeded',
    'Result: ![Chart](docs/chart.png)',
    false,
  );
  assert.deepEqual(reloaded.reply_images, [validSnapshot]);

  // Direct reducer check: duplicate src replaces earlier entry and survives subsequent event.
  const updatedSnapshot = {
    src: 'docs/chart.png',
    asset: {
      artifact_id: 'artifact_87654321',
      asset_url: '/api/v1/attachments/artifact_87654321?project_id=proj_test',
      mime_type: 'image/png' as const,
      bytes: 4321,
    },
  };
  let state = projectAssistantOutput('claude', undefined, {
    kind: 'turn.finished',
    status: 'completed',
    event_seq: 1,
  });
  assert.equal(state.terminated, true);
  state = projectAssistantOutput('claude', state, {
    kind: 'reply_images.snapshotted',
    snapshots: [validSnapshot, updatedSnapshot],
    event_seq: 2,
  });
  state = projectAssistantOutput('claude', state, {
    kind: 'session.succeeded',
    event_seq: 3,
  });
  assert.deepEqual(assistantOutputView(state).reply_images, [updatedSnapshot]);
});
