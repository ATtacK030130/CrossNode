import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createFixture } from './fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';

const base = path.resolve('.crossnode', 'visual-smoke-' + Date.now());
await fs.mkdir(path.dirname(base), { recursive: true });
const fixture = await createFixture(base);
fixture.config.grants[0].visual_origins = ['https://belay.coldsmirk.com'];
const host = await Host.open(fixture.config);
const endpoint = await host.listen();
await fs.writeFile(path.join(fixture.state, 'ready.json'), JSON.stringify({ endpoint }));
const client = new Client({ name: 'visual-smoke', version: '1' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url))],
  env: { ...process.env, CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile } as Record<string, string>,
  stderr: 'pipe',
});
transport.stderr?.on('data', () => {});
try {
  await client.connect(transport);
  const response = await client.callTool({
    name: 'visual_capture',
    arguments: {
      url: 'https://belay.coldsmirk.com/',
      width: 1280,
      height: 800,
      scroll_y: 0,
      color_scheme: 'light',
      frame_offsets_ms: [0, 300],
    },
  });
  if (response.isError) throw new Error(JSON.stringify(response.content));
  const metadata = (
    response.structuredContent as {
      data: {
        url: string;
        title: string;
        styles: unknown[];
        frames: Array<{ sha256: string; bytes: number; offset_ms: number }>;
      };
    }
  ).data;
  const images = (response.content as Array<{ type: string; data?: string }>).filter(
    (block) => block.type === 'image',
  );
  if (images.length !== metadata.frames.length)
    throw new Error('MCP did not return every image frame.');
  if (JSON.stringify(response.structuredContent).includes('image_base64'))
    throw new Error('MCP structured response leaked encoded image data.');
  const output = [];
  for (const [index, frame] of metadata.frames.entries()) {
    const image = images[index];
    if (image.type !== 'image' || !image.data) throw new Error('Missing MCP image content block.');
    const bytes = Buffer.from(image.data, 'base64');
    if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.length !== frame.bytes)
      throw new Error('Visual tool did not return a complete PNG frame.');
    const filename = path.join(base, 'belay-' + frame.offset_ms + 'ms.png');
    await fs.writeFile(filename, bytes);
    output.push({ path: filename, bytes: bytes.length, sha256: frame.sha256 });
  }
  console.log(
    JSON.stringify({
      status: 'passed',
      url: metadata.url,
      title: metadata.title,
      styles: metadata.styles,
      frames: output,
      model_called: false,
      remote_verified: false,
    }),
  );
} finally {
  await client.close();
  await host.close();
}
