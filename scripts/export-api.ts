import * as fs from 'node:fs/promises';
import path from 'node:path';
import { apiSchema } from '../packages/coordinator/src/contracts.ts';
const folder = path.resolve('packages/contracts/generated');
await fs.mkdir(folder, { recursive: true });
const schema = apiSchema();
await fs.writeFile(
  path.join(folder, 'management-api.schema.json'),
  JSON.stringify(schema, null, 2) + '\n',
);
const rpcSchemas = Object.fromEntries(
  Object.entries(schema.procedures).map(([method, params]) => [
    method,
    {
      type: 'object',
      required: ['api_version', 'request_id', 'method', 'params'],
      additionalProperties: false,
      properties: {
        api_version: { const: '1' },
        request_id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,100}$' },
        method: { const: method },
        params,
      },
    },
  ]),
);
const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Crossnode Local Owner API',
    version: '1.0.0',
    description:
      'Same-origin local owner interface and local Operator Bearer bridge. Internal Agent MCP grant tokens are not accepted.',
  },
  servers: [
    {
      url: 'http://127.0.0.1:{port}',
      variables: {
        port: { default: '0', description: 'Use the actual random local workbench port.' },
      },
    },
  ],
  paths: {
    '/api/v1/character-media/{id}/{variant}': {
      get: {
        operationId: 'characterAnimationMedia',
        description: 'Owner Cookie authenticated local character media. Immutable content, poster or compact variant; byte ranges and private ETag caching supported. Does not require an open project.',
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,100}$' } },
          { in: 'path', name: 'variant', required: true, schema: { enum: ['content', 'poster', 'compact'] } },
          { in: 'header', name: 'Range', schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Validated image or video bytes.' },
          '206': { description: 'Partial media content.' },
          '304': { description: 'The private cached media is current.' },
          '401': { description: 'Owner authentication required.' },
          '404': { description: 'Unknown or archived media.' },
          '416': { description: 'Invalid byte range.' },
        },
      },
    },
    '/api/v1/character-assets/{id}': {
      get: {
        operationId: 'characterAsset',
        description:
          'Owner Cookie authenticated PNG bytes; usable as a same-origin image URL. No Agent token or X-Crossnode-Control header is required for this GET. Archived assets return 404.',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,100}$' },
          },
        ],
        responses: {
          '200': {
            description: 'Validated PNG; private, no-store; integrity checked before serving.',
          },
          '401': { description: 'Owner authentication required.' },
          '404': { description: 'Unknown or archived asset.' },
        },
      },
    },
    '/api/v1/system-events': {
      get: {
        operationId: 'managementEvents',
        parameters: [
          { in: 'query', name: 'after', schema: { type: 'integer', minimum: 0 } },
          { in: 'header', name: 'X-Crossnode-Control', required: true, schema: { const: '1' } },
        ],
        responses: {
          '200': {
            description:
              'Authenticated SSE; event=management, id=durable sequence. Resume with after.',
          },
          '401': { description: 'Owner authentication required.' },
          '403': { description: 'Same-origin control header required.' },
        },
      },
    },
    '/api/v1/connection-events': {
      get: {
        operationId: 'connectionEvents',
        parameters: [
          { in: 'query', name: 'after', schema: { type: 'integer', minimum: 0 } },
          {
            in: 'query',
            name: 'connection_id',
            schema: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,100}$' },
          },
          { in: 'header', name: 'X-Crossnode-Control', required: true, schema: { const: '1' } },
        ],
        responses: {
          '200': {
            description:
              'Authenticated SSE; event=connection, id=durable sequence. Retention gaps emit event=reset with kind=history.truncated and advance the cursor.',
          },
          '400': { description: 'Invalid query or connection service unavailable.' },
          '401': { description: 'Owner authentication required.' },
          '403': { description: 'Same-origin control header required.' },
        },
      },
    },
    '/api/v1/session-events': {
      get: {
        operationId: 'sessionEvents',
        parameters: [
          { in: 'query', name: 'session_id', required: true, schema: { type: 'string' } },
          { in: 'query', name: 'after', schema: { type: 'integer', minimum: 0 } },
          { in: 'header', name: 'X-Crossnode-Control', required: true, schema: { const: '1' } },
        ],
        responses: {
          '200': {
            description:
              'SSE; event=session, id=durable sequence. Resume with after; SDK supports AbortSignal.',
          },
          '401': { description: 'Owner authentication required.' },
          '404': { description: 'Session not found.' },
        },
      },
    },
    '/api/v1/rpc': {
      post: {
        operationId: 'rpc',
        parameters: [
          { in: 'header', name: 'X-Crossnode-Control', required: true, schema: { const: '1' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                oneOf: Object.keys(schema.procedures).map((name) => ({
                  $ref: '#/components/schemas/' + name,
                })),
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Successful RPC envelope: api_version, request_id, ok=true, data.',
          },
          '400': {
            description:
              'RPC error envelope. error.outcome=rejected only with no-effect evidence; unknown requires querying the original request, never automatic replay.',
            content: { 'application/json': { schema: schema.error_envelope } },
          },
          '401': { description: 'Missing owner HttpOnly session cookie.' },
          '403': { description: 'Invalid origin or missing control header.' },
        },
      },
    },
    '/api/v1/events': {
      get: {
        operationId: 'projectEvents',
        parameters: [
          { in: 'query', name: 'project_id', required: true, schema: { type: 'string' } },
          { in: 'query', name: 'after', schema: { type: 'integer', minimum: 0 } },
          { in: 'header', name: 'X-Crossnode-Control', required: true, schema: { const: '1' } },
        ],
        responses: {
          '200': {
            description:
              'SSE; event=operation, id=monotonic project event sequence, data=event JSON.',
          },
        },
      },
    },
    '/api/v1/schema': {
      get: {
        operationId: 'schema',
        responses: {
          '200': { description: 'Runtime validation schema, including per-method parameters.' },
        },
      },
    },
    '/api/v1/operator/mcp': {
      post: {
        operationId: 'operatorMcp',
        description:
          'Local Operator Streamable HTTP MCP endpoint (JSON-RPC 2.0). Authenticated via Owner Cookie or Authorization: Bearer cn_op_... operator token on loopback.',
        responses: {
          '200': { description: 'JSON-RPC 2.0 MCP response or batch response.' },
          '202': { description: 'Accepted JSON-RPC 2.0 notification.' },
          '401': { description: 'Operator Bearer token or Owner Cookie required.' },
          '403': { description: 'Operator bridge paused or cross-origin browser request denied.' },
        },
      },
    },
  },
  components: { schemas: rpcSchemas },
  'x-crossnode-procedures': Object.keys(schema.procedures),
};
for (const endpoint of [
  '/api/v1/events',
  '/api/v1/session-events',
  '/api/v1/system-events',
  '/api/v1/connection-events',
] as const) {
  const parameters = openapi.paths[endpoint].get.parameters as Array<{
    in: string;
    name: string;
    required?: boolean;
    schema: Record<string, unknown>;
  }>;
  parameters.push({
    in: 'query',
    name: 'epoch',
    schema: { type: 'string' },
  });
  openapi.paths[endpoint].get.responses['200'].description +=
    ' X-Crossnode-Event-Epoch and X-Crossnode-Event-Last describe the source. Supply the saved epoch when resuming. Source changes or future cursors emit event=reset, kind=stream.reset; clear cursors and refetch the view.';
}
await fs.writeFile(path.join(folder, 'openapi.json'), JSON.stringify(openapi, null, 2) + '\n');
console.log(
  'Exported ' + Object.keys(schema.procedures).length + ' management procedures and OpenAPI 3.1.',
);
