import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantImageAsset, ReplyImageSnapshot } from '../packages/contracts/src/assistant-output.ts';
import { findReplyImageSnapshotUrl, replyPreviewCacheKey } from '../packages/workbench/src/lib-reply-image.ts';

function makeAsset(overrides: Partial<AssistantImageAsset> = {}): AssistantImageAsset {
  return {
    artifact_id: 'artifact_img_01',
    asset_url: '/api/v1/attachments/artifact_img_01?project_id=proj_1',
    mime_type: 'image/png',
    bytes: 1024,
    width: 320,
    height: 240,
    ...overrides,
  };
}

test('findReplyImageSnapshotUrl matches exact src and returns validated attachment URL', () => {
  const snapshots: ReplyImageSnapshot[] = [
    { src: 'charts/output.png', asset: makeAsset() },
    {
      src: 'charts/other.jpg',
      asset: makeAsset({
        artifact_id: 'artifact_img_02',
        asset_url: '/api/v1/attachments/artifact_img_02?project_id=proj_1',
        mime_type: 'image/jpeg',
      }),
    },
  ];

  assert.equal(
    findReplyImageSnapshotUrl(snapshots, 'charts/output.png', 'charts/output.png'),
    '/api/v1/attachments/artifact_img_01?project_id=proj_1',
  );
  assert.equal(
    findReplyImageSnapshotUrl(snapshots, 'charts/other.jpg'),
    '/api/v1/attachments/artifact_img_02?project_id=proj_1',
  );
  assert.equal(findReplyImageSnapshotUrl(undefined, 'charts/output.png'), null);
  assert.equal(findReplyImageSnapshotUrl([], 'charts/output.png'), null);
  assert.equal(findReplyImageSnapshotUrl(snapshots, 'charts/missing.png', 'charts/missing.png'), null);
});

test('findReplyImageSnapshotUrl falls back to normalized file path and slash comparison', () => {
  const snapshots: ReplyImageSnapshot[] = [
    { src: 'file:///D:/foo/bar.png', asset: makeAsset() },
    {
      src: 'docs\\diagrams\\arch.webp',
      asset: makeAsset({
        artifact_id: 'artifact_arch',
        asset_url: '/api/v1/attachments/artifact_arch?project_id=proj_1',
        mime_type: 'image/webp',
      }),
    },
  ];

  // file:/// URL vs plain drive path
  assert.equal(
    findReplyImageSnapshotUrl(snapshots, 'D:/foo/bar.png', 'D:/foo/bar.png'),
    '/api/v1/attachments/artifact_img_01?project_id=proj_1',
  );
  // Windows backslash path vs file:/// forward-slash snapshot
  assert.equal(
    findReplyImageSnapshotUrl(snapshots, 'D:\\foo\\bar.png', 'D:\\foo\\bar.png'),
    '/api/v1/attachments/artifact_img_01?project_id=proj_1',
  );
  // Forward-slash Markdown path vs backslash snapshot
  assert.equal(
    findReplyImageSnapshotUrl(snapshots, 'docs/diagrams/arch.webp', 'docs/diagrams/arch.webp'),
    '/api/v1/attachments/artifact_arch?project_id=proj_1',
  );
  // Snapshot stored as plain path matched by file:/// src
  const plainSnapshots: ReplyImageSnapshot[] = [
    { src: 'D:/foo/bar.png', asset: makeAsset() },
  ];
  assert.equal(
    findReplyImageSnapshotUrl(plainSnapshots, 'file:///D:/foo/bar.png', 'D:/foo/bar.png'),
    '/api/v1/attachments/artifact_img_01?project_id=proj_1',
  );
});

test('findReplyImageSnapshotUrl rejects invalid or tampered asset URLs and non-image MIME types', () => {
  const cases: ReplyImageSnapshot[] = [
    {
      src: 'a.png',
      asset: makeAsset({ asset_url: 'https://evil.example/api/v1/attachments/artifact_img_01?project_id=proj_1' }),
    },
    {
      src: 'b.png',
      asset: makeAsset({ asset_url: '/api/v1/attachments/artifact_other?project_id=proj_1' }),
    },
    {
      src: 'c.png',
      asset: makeAsset({ asset_url: '/api/v1/attachments/artifact_img_01?project_id=proj_1&extra=1' }),
    },
    {
      src: 'd.png',
      asset: makeAsset({ asset_url: '/api/v1/attachments/artifact_img_01' }),
    },
    {
      src: 'e.png',
      asset: makeAsset({ artifact_id: '../escape' }),
    },
    {
      src: 'f.png',
      asset: makeAsset({ mime_type: 'image/svg+xml' as AssistantImageAsset['mime_type'] }),
    },
    {
      src: 'g.png',
      asset: makeAsset({ mime_type: 'text/html' as AssistantImageAsset['mime_type'] }),
    },
    {
      src: 'h.png',
      asset: makeAsset({ asset_url: '/api/v1/attachments/artifact_img_01?project_id=proj_1#frag' }),
    },
  ];

  for (const entry of cases) {
    assert.equal(
      findReplyImageSnapshotUrl([entry], entry.src, entry.src),
      null,
      `expected tampered/invalid asset for ${entry.src} to be rejected`,
    );
  }
});

test('replyPreviewCacheKey isolates overwritten image paths across distinct turn/message scopes', () => {
  const turn1Key = replyPreviewCacheKey('charts/output.png', 'turn-1:msg-1');
  const turn2Key = replyPreviewCacheKey('charts/output.png', 'turn-2:msg-1');
  const unscopedKey = replyPreviewCacheKey('charts/output.png');

  assert.notEqual(turn1Key, turn2Key);
  assert.notEqual(turn1Key, unscopedKey);
  assert.equal(unscopedKey, 'charts/output.png');
  assert.equal(turn1Key, 'turn-1:msg-1\0charts/output.png');
  assert.equal(turn2Key, 'turn-2:msg-1\0charts/output.png');
});
