import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { claudeInlineToolImage, imageToolPreviews, stepImageIdentity } from '../packages/workbench/src/lib-media-tools.ts';
import { buildSteps } from '../packages/workbench/src/lib-steps.ts';
import { announcesMotion } from '../packages/workbench/src/lib-step-image-motion.ts';
import { buildClaudeUserToolReceipt, isClaudeNativeImageReadTool } from '../packages/agent-host/src/claude-runtime.ts';
import { sanitizeToolEvent } from '../packages/mcp-bridge/src/content.ts';

test('image references preserve order and crop without embedding image data', () => {
  const crop = { x: 10, y: 20, width: 300, height: 200 };
  for (const tool of ['images_read', 'mcp__crossnode__images_read', 'crossnode_images_read']) {
    assert.deepEqual(imageToolPreviews(tool, JSON.stringify({ paths: ['中文 a.png', 'b.jpg', '中文 a.png'], crop, max_width: 960 })),
      [{ path: '中文 a.png', crop }, { path: 'b.jpg', crop }]);
  }
  assert.deepEqual(imageToolPreviews('Read', { file_path: 'D:\\project\\a.PNG' }), [{path:'D:\\project\\a.PNG'}]);
  assert.deepEqual(imageToolPreviews('view_image', { path: 'review.webp' }), [{path:'review.webp'}]);
  assert.deepEqual(imageToolPreviews('Read', { file_path: 'loading.gif' }), [{path:'loading.gif'}]);
});

test('animation is read from the file header, not from the extension', () => {
  const webp = (chunk: string, flags: number) => Buffer.concat([
    Buffer.from('RIFF\0\0\0\0WEBP' + chunk, 'latin1'), Buffer.from([10, 0, 0, 0, flags, 0, 0, 0]),
  ]);
  assert.equal(announcesMotion(webp('VP8X', 0x12)), true);
  assert.equal(announcesMotion(webp('VP8X', 0x10)), false);
  assert.equal(announcesMotion(webp('VP8 ', 0x02)), false);
  assert.equal(announcesMotion(Buffer.from('GIF89a')), true);
  assert.equal(announcesMotion(Buffer.from([0x89, 0x50, 0x4e, 0x47])), false);
  assert.equal(announcesMotion(new Uint8Array()), false);
});

test('only explicit image tool input becomes a preview reference', () => {
  for (const [tool, input] of [
    ['Read', { file_path: 'notes.md' }], ['files_write', { path: 'new.png' }],
    ['browser_snapshot', { path: 'page.png' }], ['video_frames', { path:'movie.mp4', timestamps_ms:[0] }],
    ['images_read', 'bad JSON'], ['images_read', {paths:['https://example.com/p.png', 'data:image/png;base64,AA', 'file:///C:/a.png']}],
    ['images_read', {paths:['a.png'], crop:{x:0,y:0,width:-1,height:2}}],
  ] as const) assert.deepEqual(imageToolPreviews(tool, input), []);
});

test('historical Claude image read metadata works with sanitized empty result', () => {
  const steps = buildSteps('claude', [
    {sequence:1, kind:'native.event', payload:{native:{type:'assistant',message:{content:[{
      type:'tool_use',id:'read-images',name:'mcp__crossnode__images_read',input:{paths:['review/one.png','review/two.png']},
    }]}}}},
    {sequence:2, kind:'native.event', payload:{native:{type:'user',message:{content:[{
      type:'tool_result',tool_use_id:'read-images',content:JSON.stringify({data:{}}),
    }]}}}},
  ], true);
  assert.equal(steps[0].status,'ok');
  assert.deepEqual(steps[0].images,[{path:'review/one.png'},{path:'review/two.png'}]);
  assert.deepEqual(steps[0].result,{data:{}});
});

test('Claude native Read attaches safe inline image bytes from tool_use_result for remote temp paths', () => {
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const steps = buildSteps('claude', [
    { sequence: 1, kind: 'native.event', payload: { native: { type: 'assistant', message: { content: [{
      type: 'tool_use', id: 'read-5', name: 'Read', input: { file_path: '/tmp/claude-1001/session/images/5.png' },
    }] } } } },
    { sequence: 2, kind: 'native.event', payload: { native: {
      type: 'user',
      message: { content: [{
        type: 'tool_result',
        tool_use_id: 'read-5',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png' } }],
      }] },
      tool_use_result: { type: 'image', file: { base64: b64, type: 'image/png', originalSize: 68 } },
    } } },
  ], true);
  assert.equal(steps[0].status, 'ok');
  assert.deepEqual(steps[0].images, [{
    path: '/tmp/claude-1001/session/images/5.png',
    inline: { mime_type: 'image/png', base64: b64 },
  }]);
  assert.notEqual(
    stepImageIdentity(steps[0].images![0]),
    stepImageIdentity({ path: '/tmp/claude-1001/session/images/5.png' }),
  );
  // Reject non-raster MIME types (e.g. SVG) and invalid base64.
  assert.equal(claudeInlineToolImage([], { type: 'image', file: { type: 'image/svg+xml', base64: b64 } }), undefined);
  assert.equal(claudeInlineToolImage([], { type: 'image', file: { type: 'image/png', base64: 'not*valid!base64' } }), undefined);
});

test('Claude, Codex and DSH images_read steps attach immutable host tool receipt artifacts across event orderings', () => {
  const makeReceipt = (paths: string[], ids: string[], grant = 'grant_1') => {
    const requestId = randomUUID();
    return {
      version: 1,
      source: 'host_tool_receipt',
      receipt_id: `${grant}/${requestId}`,
      request_id: requestId,
      images: paths.map((filePath, index) => ({
        path: filePath,
        artifact: {
          id: ids[index],
          sha256: 'sha256:' + String(index + 1).repeat(64).slice(0, 64),
          mime_type: 'image/png',
          bytes: 128 + index,
        },
      })),
    };
  };

  const paths = ['c01-bridge.png', 'c02-yatai.png', 'c03-bench.png'];
  const crop = { x: 4, y: 8, width: 120, height: 80 };
  const receipt1 = makeReceipt(paths, ['artifact_c01', 'artifact_c02', 'artifact_c03']);
  const receipt2 = makeReceipt(paths, ['artifact_c01_v2', 'artifact_c02_v2', 'artifact_c03_v2']);

  const claudeUse = (seq: number, id: string, withCrop = false) => ({
    sequence: seq,
    kind: 'native.event',
    payload: {
      native: {
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            id,
            name: 'mcp__crossnode__images_read',
            input: { paths, ...(withCrop ? { crop } : {}) },
          }],
        },
      },
    },
  });
  const claudeResult = (seq: number, id: string) => ({
    sequence: seq,
    kind: 'native.event',
    payload: {
      native: {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify({ data: {} }) }] },
      },
    },
  });
  const hostReceipt = (seq: number, projection: ReturnType<typeof makeReceipt>, withCrop = false) => ({
    sequence: seq,
    kind: 'host.tool_result',
    payload: {
      tool: 'images_read',
      input: { paths, ...(withCrop ? { crop } : {}) },
      result: { data: {} },
      projection,
    },
  });

  // 1) Normal ordering: tool_use -> host.tool_result (with duplicate replay) -> tool_result, plus crop preservation.
  const normal = buildSteps('claude', [
    claudeUse(1, 'call-1', true),
    hostReceipt(2, receipt1, true),
    hostReceipt(3, receipt1, true),
    claudeResult(4, 'call-1'),
  ], true);
  assert.equal(normal.length, 1);
  assert.equal(normal[0].status, 'ok');
  assert.deepEqual(normal[0].images?.map(img => img.artifact?.id), ['artifact_c01', 'artifact_c02', 'artifact_c03']);
  assert.deepEqual(normal[0].images?.map(img => img.crop), [crop, crop, crop]);

  // 2) Late host.tool_result arriving after native tool_result, plus repeated read of identical paths.
  const late = buildSteps('claude', [
    claudeUse(1, 'call-1'),
    claudeResult(2, 'call-1'),
    hostReceipt(3, receipt1),
    claudeUse(4, 'call-2'),
    claudeResult(5, 'call-2'),
    hostReceipt(6, receipt2),
  ], true);
  assert.equal(late.length, 2);
  assert.deepEqual(late[0].images?.map(img => img.artifact?.id), ['artifact_c01', 'artifact_c02', 'artifact_c03']);
  assert.deepEqual(late[1].images?.map(img => img.artifact?.id), ['artifact_c01_v2', 'artifact_c02_v2', 'artifact_c03_v2']);

  // 3) Early host.tool_result arriving before native tool_use (replayed after loop).
  const early = buildSteps('claude', [
    hostReceipt(1, receipt1),
    claudeUse(2, 'call-1'),
    claudeResult(3, 'call-1'),
  ], true);
  assert.equal(early.length, 1);
  assert.deepEqual(early[0].images?.map(img => img.artifact?.id), ['artifact_c01', 'artifact_c02', 'artifact_c03']);

  // 4) DSH also attaches host.tool_result artifacts to its native tool/call step.
  const dsh = buildSteps('dsh', [
    { sequence: 1, kind: 'native.event', payload: { native: { method: 'session.event', params: { event: {
      type: 'tool/call', data: { callId: 'dsh-1', name: 'mcp__crossnode__images_read', arguments: JSON.stringify({ paths }) },
    } } } } },
    hostReceipt(2, receipt1),
    { sequence: 3, kind: 'native.event', payload: { native: { method: 'session.event', params: { event: {
      type: 'tool/result', data: { message: { toolCallId: 'dsh-1', isError: false, content: [{ type: 'text', text: '{"data":{}}' }] } },
    } } } } },
  ], true);
  assert.equal(dsh.length, 1);
  assert.deepEqual(dsh[0].images?.map(img => img.artifact?.id), ['artifact_c01', 'artifact_c02', 'artifact_c03']);
});

test('Claude native Read preserves inline images across parallel calls and >1 MiB screenshots without duplicating MCP images_read', () => {
  const b64A = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const b64B = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

  assert.equal(isClaudeNativeImageReadTool('Read', { file_path: '/tmp/shot-a.png' }), true);
  assert.equal(isClaudeNativeImageReadTool('view_image', { path: 'review/shot-b.jpg' }), true);
  assert.equal(isClaudeNativeImageReadTool('Read', { file_path: 'loading.gif' }), true);
  assert.equal(isClaudeNativeImageReadTool('mcp__crossnode__images_read', { paths: ['a.png'] }), false);
  assert.equal(isClaudeNativeImageReadTool('Read', { file_path: 'notes.md' }), false);

  // 1) Parallel native Read calls in a single user tool_result envelope retain per-call inline bytes after sanitizeToolEvent.
  const parallelRawUser = {
    type: 'user',
    uuid: 'u-parallel',
    session_id: 's-1',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'read-a',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64A } }],
        },
        {
          type: 'tool_result',
          tool_use_id: 'read-b',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64B } }],
        },
        {
          type: 'tool_result',
          tool_use_id: 'mcp-img',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64A } }],
        },
      ],
    },
  };
  const parallelReceipt = sanitizeToolEvent(
    buildClaudeUserToolReceipt(parallelRawUser, parallelRawUser.message.content, new Set(['read-a', 'read-b'])),
  );
  assert.equal(parallelReceipt.message.content[2].crossnode_inline_image, undefined, 'MCP images_read does not embed duplicate inline base64');

  const parallelSteps = buildSteps('claude', [
    {
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'read-a', name: 'Read', input: { file_path: '/tmp/shot-a.png' } },
              { type: 'tool_use', id: 'read-b', name: 'Read', input: { file_path: '/tmp/shot-b.jpg' } },
              { type: 'tool_use', id: 'mcp-img', name: 'mcp__crossnode__images_read', input: { paths: ['c.png'] } },
            ],
          },
        },
      },
    },
    { sequence: 2, kind: 'native.event', payload: { native: parallelReceipt } },
  ], true);
  assert.deepEqual(parallelSteps[0].images, [{ path: '/tmp/shot-a.png', inline: { mime_type: 'image/png', base64: b64A } }]);
  assert.deepEqual(parallelSteps[1].images, [{ path: '/tmp/shot-b.jpg', inline: { mime_type: 'image/jpeg', base64: b64B } }]);
  assert.deepEqual(parallelSteps[2].images, [{ path: 'c.png' }]);

  // 2) A ~1.15 MiB base64 screenshot read via native Read survives without exceeding 1.65 MiB or duplicating tool_use_result.file.base64.
  const largeB64 = 'A'.repeat(1_150_000);
  const largeRawUser = {
    type: 'user',
    uuid: 'u-large',
    session_id: 's-1',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'read-large',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: largeB64 } }],
        },
      ],
    },
    tool_use_result: { type: 'image', file: { base64: largeB64, type: 'image/png', originalSize: 862500 } },
  };
  const largeReceipt = sanitizeToolEvent(
    buildClaudeUserToolReceipt(largeRawUser, largeRawUser.message.content, new Set(['read-large'])),
  );
  const serializedLarge = JSON.stringify(largeReceipt);
  assert.ok(Buffer.byteLength(serializedLarge) < 1_650_000);
  assert.equal(largeReceipt.tool_use_result?.file?.base64, undefined, 'duplicate base64 stripped from tool_use_result.file');

  const largeSteps = buildSteps('claude', [
    {
      sequence: 1,
      kind: 'native.event',
      payload: { native: { type: 'assistant', message: { content: [
        { type: 'tool_use', id: 'read-large', name: 'Read', input: { file_path: '/tmp/highres-shot.png' } },
      ] } } },
    },
    { sequence: 2, kind: 'native.event', payload: { native: largeReceipt } },
  ], true);
  assert.equal(largeSteps[0].images?.[0]?.inline?.base64.length, 1_150_000);
});
