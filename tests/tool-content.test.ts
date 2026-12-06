import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  MAX_IMAGE_BYTES,
  normalizeToolResult,
  sanitizeToolEvent,
  toolCodexResult,
  toolMcpResult,
} from '../packages/mcp-bridge/src/content.ts';
import { testPng, testPngFrame, testImageEnvelope } from './fixtures/png.ts';

test('portable image converter bundles for Node 18 without newer builtin dependencies', async () => {
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL('../packages/mcp-bridge/src/content.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'esm',
    write: false,
    metafile: true,
  });
  const imports = Object.values(compiled.metafile.outputs).flatMap((output) =>
    output.imports.map((entry) => entry.path),
  );
  assert.deepEqual([...new Set(imports)], ['node:crypto']);
  assert.doesNotMatch(compiled.outputFiles[0].text, /from ['"]node:zlib['"]/);
});

test('image results are real MCP blocks and version-verified Codex dynamic image items', async () => {
  const fixture = testImageEnvelope();
  const base64 = fixture.data.frames[0].image_base64;
  for (const tool of ['visual_capture', 'browser_screenshot']) {
    const normalized = normalizeToolResult(tool, fixture);
    assert.equal(normalized.images.length, 1);
    assert.equal(normalized.images[0].width, 1);
    assert.equal(normalized.images[0].height, 1);
    assert.equal(JSON.stringify(normalized.metadata).includes(base64), false);
    assert.equal((normalized.metadata.data as any).frames[0].sha256, fixture.data.frames[0].sha256);

    const mcp = toolMcpResult(tool, fixture);
    assert.deepEqual(mcp.content[1], { type: 'image', mimeType: 'image/png', data: base64 });
    assert.equal(mcp.isError, false);
    assert.equal(JSON.stringify(mcp.structuredContent).includes(base64), false);
    assert.equal(JSON.stringify(mcp.content[0]).includes(base64), false);

    const codex = toolCodexResult(tool, fixture);
    const schema = JSON.parse(
      await fs.readFile(
        new URL('./fixtures/codex-dynamic-tool-response.schema.json', import.meta.url),
        'utf8',
      ),
    );
    const validate = new AjvJsonSchemaValidator().getValidator(schema);
    assert.equal(validate(codex).valid, true);
    assert.equal(
      validate({ contentItems: [{ type: 'inputImage', image_url: base64 }], success: true }).valid,
      false,
    );
    assert.deepEqual(codex.contentItems[1], {
      type: 'inputImage',
      imageUrl: 'data:image/png;base64,' + base64,
    });
    assert.equal(JSON.stringify(codex.contentItems[0]).includes(base64), false);
  }
  assert.equal(
    fixture.data.frames[0].image_base64,
    base64,
    'conversion must not mutate the source',
  );
});

test('partial, corrupt, mislabeled and over-budget images fail closed before model delivery', () => {
  const frame = testPngFrame();
  const invalid = (replacement: Record<string, unknown>, code = 'INVALID_IMAGE_RESULT') => {
    const value = testImageEnvelope();
    Object.assign(value.data.frames[0], replacement);
    assert.throws(() => toolMcpResult('visual_capture', value), { code });
    assert.throws(() => toolCodexResult('visual_capture', value), { code });
  };
  invalid({ mime_type: 'image/jpeg' });
  invalid({ bytes: frame.bytes + 1 });
  invalid({ sha256: 'sha256:' + '0'.repeat(64) });
  invalid({ image_base64: frame.image_base64 + '\n' });
  invalid({ image_base64: frame.image_base64.slice(0, -1) });
  invalid(testPngFrame(Buffer.from('PNG!')));
  invalid(testPngFrame(testPng().subarray(0, -12)));
  const corrupt = testPng();
  corrupt[corrupt.length - 1] ^= 1;
  invalid(testPngFrame(corrupt));
  const hugeDimension = testPng();
  hugeDimension.writeUInt32BE(10000, 16);
  hugeDimension.writeUInt32BE(crc32(hugeDimension.subarray(12, 29)), 29);
  invalid(testPngFrame(hugeDimension));
  invalid(testPngFrame(testPng(MAX_IMAGE_BYTES + 1)), 'OUTPUT_LIMIT');
  const exactLimit = testImageEnvelope([testPngFrame(testPng(MAX_IMAGE_BYTES))]);
  assert.equal(
    normalizeToolResult('browser_screenshot', exactLimit).images[0].bytes,
    MAX_IMAGE_BYTES,
  );
  assert.throws(() => toolMcpResult('visual_capture', testImageEnvelope([])), {
    code: 'INVALID_IMAGE_RESULT',
  });
  assert.throws(() => toolMcpResult('visual_capture', testImageEnvelope(Array(4).fill(frame))), {
    code: 'INVALID_IMAGE_RESULT',
  });
  assert.throws(() => toolMcpResult('browser_screenshot', testImageEnvelope([frame, frame])), {
    code: 'INVALID_IMAGE_RESULT',
  });
  assert.equal(
    normalizeToolResult('visual_capture', testImageEnvelope(Array(3).fill(frame))).images.length,
    3,
  );
  assert.throws(
    () =>
      toolMcpResult('browser_screenshot', {
        data: {
          image_chunk: { encoding: 'base64', content: frame.image_base64, next_offset: 262144 },
        },
      }),
    { code: 'INVALID_IMAGE_RESULT' },
  );
});

test('ordinary results and failed operation status are preserved without inventing images', () => {
  const result = {
    execution_node_id: 'node',
    data: { status: 'denied', reason: 'Owner rejected' },
  };
  for (const tool of ['workspace_info', 'browser_screenshot', 'visual_capture']) {
    assert.deepEqual(toolMcpResult(tool, result), {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      isError: true,
    });
    assert.equal(toolCodexResult(tool, result).success, false);
  }
  const text = { data: { content: 'A normal project file', status: 'succeeded' } };
  assert.equal(toolMcpResult('files_read', text).content.length, 1);
  assert.deepEqual(toolMcpResult('files_read', text).structuredContent, text);
  const imageSourceFile = {
    data: {
      files: [
        { content: 'const icon = "data:image/png;base64,' + testPngFrame().image_base64 + '";' },
      ],
    },
  };
  assert.deepEqual(toolMcpResult('files_read', imageSourceFile).structuredContent, imageSourceFile);
  assert.equal(
    JSON.stringify(sanitizeToolEvent(imageSourceFile)).includes(testPngFrame().image_base64),
    false,
  );
});

test('operation observations preserve failed evidence and long JSON without reporting a new tool failure', () => {
  for (const tool of ['commands_output', 'commands_status', 'operations_get']) {
    for (const status of ['failed', 'partial', 'unknown', 'denied']) {
      const data = tool === 'commands_output'
        ? { operation_id: 'op-failed', status, stdout: '中文\n"\\'.repeat(5000), stderr: 'missing file',
          next_stdout_offset: 25000, next_stderr_offset: 12, offset_unit: 'utf16_code_units' }
        : { id: 'op-failed', status, result: { exit_code: 1, error: { code: 'STATE_UNKNOWN', message: 'Inspect before retrying' } } };
      const value = { execution_node_id: 'node', workspace_id: 'workspace', data };
      const before = JSON.stringify(value);
      const result = toolMcpResult(tool, value);
      assert.equal(result.isError, false);
      const textBlock = result.content[0];
      assert.equal(textBlock.type, 'text');
      if (textBlock.type !== 'text') throw new Error('Expected metadata text');
      assert.deepEqual(JSON.parse(textBlock.text), value);
      assert.deepEqual(result.structuredContent, value);
      assert.equal(JSON.stringify(value), before);
      assert.equal(toolCodexResult(tool, value).success, true);
    }
    // A failed read is not an observation receipt; never turn it into success.
    assert.equal(toolMcpResult(tool, { error: { code: 'SCOPE_DENIED', message: 'Denied' } }).isError, true);
    assert.equal(toolMcpResult(tool, { data: { status: 'denied', reason: 'Denied' } }).isError, true);
  }
  assert.equal(toolMcpResult('commands_exec', { data: { id: 'op-failed', status: 'failed' } }).isError, true);
});

test('managed MCP results preserve operation evidence and deliver PNG blocks without binary metadata', () => {
  const frame = testPngFrame();
  const value = {
    execution_node_id: 'windows-host',
    workspace_id: 'project',
    data: {
      id: 'operation',
      status: 'succeeded',
      tool: 'mcp_call',
      result: {
        extension_id: 'browser-mcp',
        connector_node_id: 'local',
        result: {
          content: [
            { type: 'text', text: 'Synthetic external tool output' },
            { type: 'image', mimeType: 'image/png', data: frame.image_base64 },
          ],
        },
      },
    },
  };
  const mcp = toolMcpResult('mcp_call', value);
  assert.equal(mcp.isError, false);
  assert.deepEqual(mcp.content[1], {
    type: 'image',
    mimeType: 'image/png',
    data: frame.image_base64,
  });
  assert.equal((mcp.structuredContent.data as any).id, 'operation');
  assert.equal(JSON.stringify(mcp.structuredContent).includes(frame.image_base64), false);
  const codex = toolCodexResult('mcp_call', value);
  assert.equal(codex.contentItems[1].type, 'inputImage');
  assert.equal(codex.success, true);
  const unknown = structuredClone(value);
  unknown.data.status = 'unknown';
  assert.equal(toolCodexResult('mcp_call', unknown).success, false);
  assert.equal(toolMcpResult('mcp_call', unknown).isError, true);
});

test('native image echoes and raw result events are copied without binary payloads', () => {
  const base64 = testPngFrame().image_base64;
  const event = {
    method: 'item/completed',
    params: {
      item: {
        type: 'dynamicToolCall',
        status: 'completed',
        contentItems: [{ type: 'inputImage', imageUrl: 'data:image/png;base64,' + base64 }],
        content: [{ type: 'image', mimeType: 'image/png', data: base64 }],
        anthropic: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64 } },
        ],
        raw: testImageEnvelope(),
        serializedMcp: JSON.stringify({
          content: [{ type: 'image', mimeType: 'image/png', data: base64 }],
        }),
        nestedText: 'Preview: data:image/png;base64,' + base64,
      },
    },
  };
  const cleaned = sanitizeToolEvent(event);
  assert.equal(JSON.stringify(cleaned).includes(base64), false);
  assert.equal(cleaned.params.item.status, 'completed');
  assert.equal(cleaned.params.item.raw.data.frames[0].sha256, testPngFrame().sha256);
  assert.equal(event.params.item.content[0].data, base64);
});
