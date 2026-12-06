import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';

export const form = {
  mode: 'form',
  message: 'Choose synthetic display settings.',
  requestedSchema: {
    type: 'object',
    properties: {
      label: { type: 'string', minLength: 1 },
      count: { type: 'integer', minimum: 1, maximum: 5 },
      enabled: { type: 'boolean' },
      color: { type: 'string', enum: ['orange', 'green'] },
      tags: {
        type: 'array',
        items: { type: 'string', enum: ['a', 'b', 'c'] },
        minItems: 1,
        maxItems: 2,
      },
    },
    required: ['label', 'count', 'enabled', 'color', 'tags'],
  },
};
export const url = {
  mode: 'url',
  message: 'Continue at the synthetic service.',
  url: 'https://example.invalid/elicitation?nonce=synthetic',
  elicitationId: 'synthetic-elicitation',
};
const toolNames = [
  'form',
  'url',
  'omit_mode',
  'hang',
  'cancel',
  'late',
  'identity',
  'invalid',
  'duplicate',
  'conflict',
];
export function createElicitationServer(options = {}) {
  const server = new Server(
    { name: 'untrusted-server-self-name', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  const state = { calls: 0, late: null, discovery: null };
  const result = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (options.discovery) state.discovery = await server.elicitInput(form);
    return {
      tools: toolNames.map((name) => ({
        name,
        inputSchema: { type: 'object', additionalProperties: false },
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    state.calls++;
    if (name === 'identity')
      return result({ ...state, pid: process.pid, capabilities: server.getClientCapabilities() });
    if (name === 'hang') return new Promise(() => {});
    if (name === 'late') {
      setTimeout(() => {
        server.elicitInput(form).then(
          (response) => {
            state.late = response;
          },
          () => {},
        );
      }, 50);
      return result({ scheduled: true });
    }
    if (name === 'cancel') {
      const controller = new AbortController();
      const pending = server.elicitInput(form, { signal: controller.signal });
      setTimeout(() => controller.abort(), 100);
      try {
        await pending;
        return result({ cancelled: false });
      } catch {
        return result({ cancelled: true });
      }
    }
    if (name === 'invalid') {
      // The SDK would reject this nested schema before sending. Exercise the
      // receiving client using its raw public request path instead.
      const { ElicitResultSchema } = await import('@modelcontextprotocol/sdk/types.js');
      try {
        return result(
          await server.request(
            {
              method: 'elicitation/create',
              params: {
                ...form,
                requestedSchema: {
                  type: 'object',
                  properties: { nested: { type: 'object', properties: {} } },
                },
              },
            },
            ElicitResultSchema,
          ),
        );
      } catch {
        return result({ rejected: true });
      }
    }
    if (name === 'duplicate' || name === 'conflict') options.duplicateNext?.(name === 'conflict');
    const params =
      name === 'url'
        ? url
        : name === 'omit_mode'
          ? { message: form.message, requestedSchema: form.requestedSchema }
          : form;
    return result(await server.elicitInput(params));
  });
  return { server, state, toolNames };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let duplicate = false,
    conflict = false;
  const fixture = createElicitationServer({
    discovery: process.argv[2] === 'discovery',
    duplicateNext: (changed) => {
      duplicate = true;
      conflict = changed;
    },
  });
  const transport = new StdioServerTransport();
  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    await send(message, options);
    if (duplicate && message.method === 'elicitation/create') {
      duplicate = false;
      await send(
        conflict
          ? { ...message, params: { ...message.params, message: 'Conflicting question' } }
          : message,
        options,
      );
    }
  };
  await fixture.server.connect(transport);
}
