import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';
import { toolNames } from '../packages/contracts/src/index.ts';
import { testPngFrame } from './fixtures/png.ts';

test('real SDK stdio client discovers tools and reads/edits/restores through HTTP host', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mcp-test-'));
  const fixture = await createFixture(path.join(parent, 'fixture'));
  fixture.config.grants[0].visual_origins = ['https://belay.coldsmirk.com'];
  const host = await Host.open(fixture.config);
  host.visual.capture = async () => ({
    url: 'https://belay.coldsmirk.com/',
    title: 'Belay',
    viewport: { width: 1, height: 1 },
    color_scheme: 'light' as const,
    scroll_y: 0,
    hover_selector: null,
    styles: [],
    isolated_profile: true,
    blocked_cross_origin_resources: true,
    blocked_origins: [],
    fonts_ready: true,
    requests_attempted: 1,
    frames: [testPngFrame()],
  });
  host.scopedResourceTool = async (_grant, tool) => {
    assert.equal(tool, 'browser_screenshot');
    return { id: 'fixture-screenshot', frames: [testPngFrame()] };
  };
  const endpoint = await host.listen();
  await fs.writeFile(path.join(fixture.state, 'ready.json'), JSON.stringify({ endpoint }));
  const client = new Client({ name: 'crossnode-test', version: '0.0.1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url))],
    env: {
      ...(commandEnvironment() as Record<string, string>),
      CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile,
    },
    stderr: 'pipe',
  });
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const runtimeControlTools = ['agent_native_approval', 'agent_user_input', 'agent_user_input_cancel'];
    assert.deepEqual(
      tools.tools.map((tool) => tool.name).sort(),
      toolNames.filter((tool) => !runtimeControlTools.includes(tool)).sort(),
    );
    for (const name of ['browser_action', 'browser_navigate']) {
      const tool = tools.tools.find(tool => tool.name === name)!;
      assert.ok(tool.inputSchema.required?.includes('expected_revision'), name + ' advertises the revision requirement');
      assert.match(tool.description!, /expected_revision/);
      const rejected = await client.callTool({ name, arguments: {
        browser_id: 'fixture', idempotency_key: 'missing-revision-' + name,
        ...(name === 'browser_action' ? { action: 'click', selector: '#button' } : { url: 'https://example.com/' }),
      } });
      assert.equal(rejected.isError, true, 'omitted revision is rejected before contacting the Host');
      assert.match(JSON.stringify(rejected), /expected_revision/);
    }
    const visual = await client.callTool({
      name: 'visual_capture',
      arguments: {
        url: 'https://belay.coldsmirk.com/',
        width: 1280,
        height: 800,
        scroll_y: 0,
        color_scheme: 'light',
        frame_offsets_ms: [0],
      },
    });
    assert.equal(visual.isError, false);
    const blocks = visual.content as Array<{ type: string; data?: string; text?: string }>;
    assert.equal(blocks.find((block) => block.type === 'image')?.data, testPngFrame().image_base64);
    assert.equal(
      JSON.stringify(visual.structuredContent).includes(testPngFrame().image_base64),
      false,
    );
    assert.equal(
      JSON.stringify(blocks.filter((block) => block.type === 'text')).includes(
        testPngFrame().image_base64,
      ),
      false,
    );
    const screenshot = await client.callTool({
      name: 'browser_screenshot',
      arguments: { browser_id: 'fixture' },
    });
    assert.equal(screenshot.isError, false);
    assert.deepEqual(
      (screenshot.content as any[]).find((block) => block.type === 'image'),
      {
        type: 'image',
        mimeType: 'image/png',
        data: testPngFrame().image_base64,
      },
    );
    assert.equal(
      JSON.stringify(screenshot.structuredContent).includes(testPngFrame().image_base64),
      false,
    );
    host.scopedResourceTool = async () => ({ frames: [{ ...testPngFrame(), bytes: 1 }] });
    const corruptScreenshot = await client.callTool({
      name: 'browser_screenshot',
      arguments: { browser_id: 'fixture' },
    });
    assert.equal(corruptScreenshot.isError, true);
    assert.equal(
      (corruptScreenshot.content as any[]).some((block) => block.type === 'image'),
      false,
    );
    assert.match(JSON.stringify(corruptScreenshot.content), /INVALID_IMAGE_RESULT/);
    const read = await client.callTool({
      name: 'files_read',
      arguments: { paths: ['arithmetic.mjs'] },
    });
    assert.ok(!read.isError);
    const file = (read.structuredContent as any).data.files[0];
    const applied = await client.callTool({
      name: 'changes_apply',
      arguments: {
        files: [
          {
            path: 'arithmetic.mjs',
            expected_hash: file.hash,
            content: 'export const sum = (a,b) => a+b;\n',
          },
        ],
        idempotency_key: 'mcp-edit',
      },
    });
    assert.ok(!applied.isError);
    const operation = (applied.structuredContent as any).data;
    assert.equal(operation.status, 'succeeded');
    assert.match(await fs.readFile(path.join(fixture.root, 'arithmetic.mjs'), 'utf8'), /a\+b/);
    const restored = await client.callTool({
      name: 'changes_restore',
      arguments: { operation_id: operation.id, idempotency_key: 'mcp-restore' },
    });
    assert.ok(!restored.isError);
    assert.equal(
      await fs.readFile(path.join(fixture.root, 'arithmetic.mjs'), 'utf8'),
      file.content,
    );
    const denied = await client.callTool({
      name: 'files_read',
      arguments: { paths: ['../capability.token'] },
    });
    assert.equal(denied.isError, true);
  } finally {
    await client.close();
    await host.close();
    assert.equal(await fs.realpath(parent), path.resolve(parent));
    assert.equal(path.dirname(parent), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(parent).startsWith('crossnode-mcp-test-'));
    await fs.rm(parent, { recursive: true });
  }
});
