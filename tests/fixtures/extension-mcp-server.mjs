import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { writeFile, access } from 'node:fs/promises';

const mode = process.argv[2] ?? 'normal';
const server = new Server(
  { name: 'crossnode-synthetic-extension', version: '1.0.0' },
  { capabilities: { tools: {} } },
);
let counter = 0;
server.setRequestHandler(ListToolsRequestSchema, async () => {
  if (mode === 'discovery-marker' && await access(process.argv[3] + '.hold').then(() => true, () => false)) {
    await writeFile(process.argv[3] + '.listing', 'tools-list-received', { flag: 'wx' });
    return new Promise(() => {});
  }
  if (mode === 'discovery-hang') return new Promise(() => {});
  if (mode === 'malformed-schema')
    return {
      tools: [
        {
          name: 'echo',
          inputSchema: { type: 'object', $ref: 'https://invalid.example/not-loaded' },
        },
      ],
    };
  if (mode === 'cycle') return { tools: [], nextCursor: 'same' };
  return {
    tools: [
      {
        name: 'echo',
        description: 'A synthetic, session-local echo.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
          additionalProperties: false,
        },
      },
      { name: 'identity', inputSchema: { type: 'object', additionalProperties: false } },
      {
        name: 'increment',
        inputSchema: { type: 'object', additionalProperties: false },
        annotations: { readOnlyHint: true },
      },
      { name: 'hang', inputSchema: { type: 'object', additionalProperties: false } },
      { name: 'crash', inputSchema: { type: 'object', additionalProperties: false } },
      { name: 'large', inputSchema: { type: 'object', additionalProperties: false } },
      { name: 'secret', inputSchema: { type: 'object', additionalProperties: false } },
      { name: 'child', inputSchema: { type: 'object', additionalProperties: false } },
      {
        name: 'declared',
        inputSchema: { type: 'object', additionalProperties: false },
        outputSchema: {
          type: 'object',
          properties: { good: { type: 'boolean' } },
          required: ['good'],
        },
      },
      { name: 'error', inputSchema: { type: 'object', additionalProperties: false } },
    ],
  };
});
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (mode === 'discovery-marker') await writeFile(process.argv[3] + '.called', 'tool-received', { flag: 'wx' });
  const name = request.params.name;
  if (name === 'hang') {
    if (mode === 'hang-marker') await writeFile(process.argv[3], 'hang-received', { flag: 'wx' });
    return new Promise(() => {});
  }
  if (name === 'crash') {
    process.stderr.write(process.env.SYNTHETIC_MCP_SECRET ?? 'synthetic crash');
    process.exit(1);
  }
  if (name === 'large') return { content: [{ type: 'text', text: 'x'.repeat(1024 * 1024 + 50) }] };
  if (name === 'secret')
    return { content: [{ type: 'text', text: process.env.SYNTHETIC_MCP_SECRET ?? 'missing' }] };
  if (name === 'declared')
    return {
      content: [{ type: 'text', text: 'invalid synthetic output' }],
      structuredContent: { good: 'wrong' },
    };
  if (name === 'error')
    return {
      content: [{ type: 'text', text: 'Synthetic error with a confirmed response.' }],
      isError: true,
    };
  if (name === 'child') {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    return { content: [{ type: 'text', text: String(child.pid) }] };
  }
  const value =
    name === 'identity'
      ? process.pid
      : name === 'increment'
        ? ++counter
        : request.params.arguments.text;
  return { content: [{ type: 'text', text: String(value) }] };
});
await server.connect(new StdioServerTransport());
