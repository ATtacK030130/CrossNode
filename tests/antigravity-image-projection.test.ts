import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { captureToolImageReceipt } from '../packages/coordinator/src/tool-image-receipts.ts';
import { buildSteps } from '../packages/workbench/src/lib-steps.ts';
import { stepImageIdentity, toolReceiptImages } from '../packages/workbench/src/lib-media-tools.ts';
import { normalizeToolResult, toolMcpResult } from '../packages/mcp-bridge/src/content.ts';
import { testPng, testPngFrame } from './fixtures/png.ts';

test('Host-returned images remain identical to MCP bytes across source changes, event replay and artifact reload', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-images-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].modes = ['read'];
  fixture.config.grants[0].permission_mode = 'read_only';
  const host = await Host.open(fixture.config);
  let db = new DatabaseSync(path.join(directory, 'projection.sqlite'));
  let artifacts = new Artifacts(db);
  t.after(async () => {
    await host.close(); db.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    await fs.rm(directory, { recursive: true });
  });
  await fs.writeFile(path.join(fixture.root, 'red.png'), testPng());
  const args = { paths: ['red.png'], detail: 'original' };
  const result = await host.invoke(fixture.token, { protocol_version: '0.1', tool: 'images_read', arguments: args });
  const modelImages = normalizeToolResult('images_read', result).images;
  const mcpImages = toolMcpResult('images_read', result).content.filter(block => block.type === 'image');
  assert.equal(mcpImages.length, 1);
  const projection = await captureToolImageReceipt(artifacts, host, {
    tool: 'images_read', input: args, result, request_id: randomUUID(), grant_id: fixture.config.grants[0].id,
  });
  assert.ok(projection);
  const image = projection.images[0];
  assert.equal(image.artifact.sha256, modelImages[0].sha256);
  await fs.writeFile(path.join(fixture.root, 'red.png'), 'source changed after the model saw it');
  db.close(); db = new DatabaseSync(path.join(directory, 'projection.sqlite')); artifacts = new Artifacts(db);
  const stored = await artifacts.readBytes(host, image.artifact.id);
  assert.equal(stored.bytes.toString('base64'), modelImages[0].data);
  assert.equal(stored.bytes.toString('base64'), mcpImages[0].data);
  assert.throws(() => artifacts.get(image.artifact.id, 'another-project'), /does not belong/);
  const event = { sequence: 1, kind: 'host.tool_result', payload: {
    tool: 'images_read', input: args, result: { data: {} }, projection,
  } };
  const events = JSON.parse(JSON.stringify([event, { ...event, sequence: 2 }]));
  const steps = buildSteps('antigravity', events, true);
  assert.equal(steps.length, 1, 'replayed receipts do not duplicate steps');
  assert.equal(steps[0].status, 'ok');
  assert.deepEqual(steps[0].images, projection.images);
  assert.equal(buildSteps('claude', events, true).length, 0, 'other provider lifecycle remains untouched');
  assert.equal(JSON.stringify(events).includes(modelImages[0].data), false, 'event contains references, never base64');
  const changed = { ...projection, receipt_id: fixture.config.grants[0].id + '/' + randomUUID() };
  assert.equal(toolReceiptImages(changed), undefined, 'identity mismatch cannot create a success image');
  const failed = { ...event, payload: { ...event.payload, result: { error: { code: 'DENIED' } } } };
  const failedSteps = buildSteps('antigravity', [failed], true);
  assert.equal(failedSteps[0].status, 'failed');
  assert.equal(failedSteps[0].images?.some(item => Boolean(item.artifact)), false);
});

test('image batches are validated before storing any bytes; missing identities and failures produce no projection', async () => {
  let captures = 0;
  const artifacts = { importFile: async () => { captures++; throw new Error('must not capture'); } } as unknown as Artifacts;
  const host = {} as Host;
  const valid = testPngFrame();
  const input = { tool: 'images_read', input: { paths: ['one.png', 'two.png'] },
    result: { data: { frames: [valid, { ...valid, sha256: 'sha256:' + '0'.repeat(64) }] } },
    request_id: randomUUID(), grant_id: 'test-grant' };
  await assert.rejects(captureToolImageReceipt(artifacts, host, input), /SHA-256/);
  assert.equal(captures, 0);
  assert.equal(await captureToolImageReceipt(artifacts, host, { ...input, request_id: undefined }), undefined);
  assert.equal(await captureToolImageReceipt(artifacts, host, { ...input, result: { error: { code: 'DENIED' } } }), undefined);
  assert.equal(captures, 0);
  assert.notEqual(stepImageIdentity({ path: 'same.png', artifact: { id: 'artifact_a', sha256: 'a'.repeat(64), mime_type: 'image/png', bytes: 70 } }),
    stepImageIdentity({ path: 'same.png', artifact: { id: 'artifact_b', sha256: 'b'.repeat(64), mime_type: 'image/png', bytes: 70 } }));
});

test('ACP tool updates retain partial fields, isolate session identities and exclude history replay', () => {
  const frame = (sequence: number, sessionId: string, update: Record<string, unknown>, replay = false) => ({
    sequence, kind: 'session.native', payload: { native: {
      jsonrpc: '2.0', method: 'session/update', params: { sessionId, update }, crossnode: { provider: 'antigravity', replay },
    } },
  });
  const input = { paths: ['one.png'], detail: 'original' };
  const events = [
    frame(1, 'one', { sessionUpdate: 'tool_call', toolCallId: 'same', name: 'mcp_crossnode_images_read', rawInput: input, status: 'in_progress' }),
    frame(2, 'one', { sessionUpdate: 'tool_call_update', toolCallId: 'same', status: 'completed' }),
    frame(3, 'two', { sessionUpdate: 'tool_call', toolCallId: 'same', name: 'mcp_crossnode_images_read', rawInput: { paths: ['two.png'] }, status: 'failed' }),
    frame(4, 'history', { sessionUpdate: 'tool_call', toolCallId: 'ignored', name: 'mcp_crossnode_images_read', rawInput: input, status: 'completed' }, true),
  ];
  const steps = buildSteps('antigravity', events, true);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].status, 'ok');
  assert.equal(steps[0].toolName, 'images_read');
  assert.deepEqual(steps[0].input, input);
  assert.equal(steps[0].result, undefined, 'completed status does not invent a result body');
  assert.equal(steps[0].images, undefined, 'ACP status never invents image blocks');
  assert.equal(steps[1].status, 'failed');
  assert.notEqual(steps[0].id, steps[1].id);
});
