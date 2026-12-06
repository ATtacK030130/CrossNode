import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { toolNames, toolSchemas, agentToolSchemas } from '../packages/contracts/src/index.ts';
import { contextPolicy } from '../packages/contracts/src/context-policy.ts';
import { MAX_IMAGE_BYTES, MAX_MEDIA_IMAGE_BYTES, normalizeToolResult, toolMcpResult, toolCodexResult } from '../packages/mcp-bridge/src/content.ts';
import { sessionAttachmentContext } from '../packages/coordinator/src/session-attachments.ts';
import { deriveNativeRecoveryEffects } from '../packages/coordinator/src/session-recovery.ts';
import { ImageTransferActivities, type ImageTransferActivity } from '../packages/agent-host/src/image-transfer-activity.ts';
import { nativeSessionActivity, recordedSessionActivity, advanceNativeActivity, activityHint } from '../packages/coordinator/src/session-activity.ts';
import { recordedActivity } from '../packages/workbench/src/lib-agent-activity.ts';
import { describeTool } from '../packages/workbench/src/lib-steps.ts';
import { mediaToolMetadata } from '../packages/workbench/src/lib-media-tools.ts';
import { testPng, testPngFrame } from './fixtures/png.ts';

test('document requests select exactly one node file or attachment and expose continuation parameters', () => {
  assert.ok(toolNames.includes('documents_read'));
  assert.deepEqual(toolSchemas.documents_read.parse({ path: 'C:\\Users\\owner\\Desktop\\paper.pdf' }), {
    path: 'C:\\Users\\owner\\Desktop\\paper.pdf', mode: 'text', offset: 0, max_chars: 20000,
  });
  assert.deepEqual(toolSchemas.documents_read.parse({ artifact_id: 'artifact_document', mode: 'pages', pages: '2,5-6' }), {
    artifact_id: 'artifact_document', mode: 'pages', pages: '2,5-6', offset: 0, max_chars: 20000,
  });
  assert.equal(toolSchemas.documents_read.parse({ path: 'paper.pdf', query: 'findings', offset: 5,
    expected_hash: 'sha256:' + 'a'.repeat(64) }).offset, 5);
  for (const value of [{}, { path: 'a.pdf', artifact_id: 'artifact_document' },
    { path: 'a.pdf', offset: -1 }, { path: 'a.pdf', max_chars: 64001 }, { path: 'a.pdf', expected_hash: 'old' }])
    assert.equal(toolSchemas.documents_read.safeParse(value).success, false);
  const schema = z.toJSONSchema(agentToolSchemas.documents_read);
  assert.equal(schema.type, 'object');
  assert.ok(schema.properties?.artifact_id && schema.properties?.path && schema.properties?.pages);
});

test('document text and metadata pass without requiring images or inventing an image read', () => {
  for (const frames of [undefined, []]) {
    const value = { data: { format: 'docx', hash: 'sha256:' + 'a'.repeat(64), content: '<h1>结果</h1><table><tr><td>42</td></tr></table>',
      next_offset: 120, ...(frames ? { frames } : {}) } };
    const result = toolMcpResult('documents_read', value);
    assert.equal(result.isError, false);
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, 'text');
    if (result.content[0].type === 'text') assert.deepEqual(JSON.parse(result.content[0].text), value);
    assert.deepEqual(normalizeToolResult('documents_read', value).images, []);
  }
  assert.equal(toolMcpResult('documents_read', { error: { code: 'GRANT_REVOKED' } }).isError, true);
  assert.throws(() => toolMcpResult('documents_read', { data: { frames: 'not-frames' } }), { code: 'INVALID_IMAGE_RESULT' });
});

test('PDF pages use native image blocks with existing integrity and media size limits', () => {
  const first = { ...testPngFrame(), page: 2 }, second = { ...testPngFrame(testPng(512)), page: 5 };
  const value = { data: { format: 'pdf', total_pages: 20, frames: [first, second] } };
  const mcp = toolMcpResult('documents_read', value), codex = toolCodexResult('documents_read', value);
  assert.deepEqual(mcp.content.slice(1), [first, second].map(frame => ({ type: 'image', mimeType: 'image/png', data: frame.image_base64 })));
  assert.equal(JSON.stringify(mcp.structuredContent).includes('image_base64'), false);
  assert.equal((mcp.structuredContent.data as { frames: { page: number }[] }).frames[1].page, 5);
  assert.equal(codex.contentItems[1].type, 'inputImage');
  assert.equal(normalizeToolResult('documents_read', { data: { frames: [testPngFrame(testPng(MAX_IMAGE_BYTES + 1))] } }).images.length, 1);
  assert.throws(() => normalizeToolResult('documents_read', { data: { frames: [testPngFrame(testPng(MAX_MEDIA_IMAGE_BYTES + 1))] } }), { code: 'OUTPUT_LIMIT' });
  assert.throws(() => normalizeToolResult('documents_read', { data: { frames: Array(4).fill(first) } }), { code: 'INVALID_IMAGE_RESULT' });
  assert.throws(() => normalizeToolResult('documents_read', { data: { frames: [{ ...first, sha256: 'sha256:' + '0'.repeat(64) }] } }), { code: 'INVALID_IMAGE_RESULT' });
  const shown = JSON.stringify(mediaToolMetadata('mcp__crossnode__documents_read', value));
  assert.ok(shown.includes('total_pages'));
  assert.ok(!shown.includes(first.image_base64));
});

test('attachment instructions point PDF and Word references to local document reading', () => {
  const context = sessionAttachmentContext([{ id: 'artifact_doc', name: 'report.docx', path: 'private/local/store/original', bytes: 3_000_000,
    hash: 'sha256:' + 'a'.repeat(64), mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'file' }]);
  assert.match(context, /documents_read/);
  assert.match(context, /mode:"text"/);
  assert.match(context, /Original documents remain on the execution node/);
  assert.match(context, /Video and other binary attachments/);
  assert.doesNotMatch(context, /private\/local\/store|native video\/PDF/);
  assert.match(contextPolicy, /documents_read/);
  assert.match(contextPolicy, /Original documents stay on the execution node/);
});

test('unfinished document reads are classified as read-only while mutations stay unconfirmed', () => {
  const begin = (name: string) => [{ type: 'assistant', session_id: 'native-session', message: {
    content: [{ type: 'tool_use', id: 'read-document', name, input: {} }],
  } }];
  assert.equal(deriveNativeRecoveryEffects('claude', begin('mcp__crossnode__documents_read')), 'read_only');
  assert.equal(deriveNativeRecoveryEffects('claude', begin('mcp__crossnode__changes_apply')), 'unconfirmed');
  assert.equal(deriveNativeRecoveryEffects('claude', begin('mcp__other__documents_read')), 'unconfirmed');
});

test('document transfer progress survives reconnect projection without labeling it as an image upload', t => {
  const events: ImageTransferActivity[] = [], transfer = new ImageTransferActivities(event => events.push(event));
  t.after(() => transfer.close());
  transfer.update({ request_id: 'document-read', tool: 'documents_read', state: 'waiting_connection', received_bytes: 100, total_bytes: 1000 });
  assert.equal(events[0].tool, 'documents_read');
  const hint = nativeSessionActivity('claude', 'native.event', { method: 'crossnode/imageTransferProgress', params: events[0] });
  assert.equal(hint?.tool, 'documents_read');
  assert.equal(recordedSessionActivity(hint)?.tool, 'documents_read');
  const displayed = recordedActivity(hint);
  assert.match(displayed?.label ?? '', /文档|document/);
  transfer.update({ request_id: 'document-read', tool: 'documents_read', state: 'complete', received_bytes: 1000, total_bytes: 1000 });
  assert.equal(events.at(-1)?.phase, 'waiting_model');
  const state = advanceNativeActivity({ native: activityHint('reading', 'native', 'documents_read') }, activityHint('waiting_model'), 'crossnode/imageTransferProgress');
  assert.equal(state.native.phase, 'waiting_model');
  const step = describeTool('mcp__crossnode__documents_read', { path: 'paper.pdf', pages: '2-3' });
  assert.equal(step.kind, 'read'); assert.equal(step.target, 'paper.pdf · 2-3');
});
