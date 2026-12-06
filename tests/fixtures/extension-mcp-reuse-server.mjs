import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server = new Server(
  { name: 'synthetic-reuse', version: '1' },
  { capabilities: { tools: { listChanged: true } } },
);
let counter = 0,
  listings = 0,
  changed = false;
server.setRequestHandler(ListToolsRequestSchema, async () => {
  listings++;
  return {
    tools: [
      ...['identity', 'increment', 'change_schema', 'crash', 'hang'].map((name) => ({
        name,
        inputSchema: { type: 'object', additionalProperties: false },
      })),
      {
        name: 'echo',
        inputSchema: {
          type: 'object',
          properties: { text: { type: changed ? 'number' : 'string' } },
          required: ['text'],
          additionalProperties: false,
        },
      },
    ],
  };
});
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  if (name === 'hang') return new Promise(() => {});
  if (name === 'crash') process.exit(1);
  if (name === 'change_schema') {
    changed = true;
    await server.sendToolListChanged();
  }
  const value =
    name === 'identity'
      ? { pid: process.pid, counter, listings }
      : name === 'increment'
        ? ++counter
        : (request.params.arguments?.text ?? 'done');
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
});
await server.connect(new StdioServerTransport());
