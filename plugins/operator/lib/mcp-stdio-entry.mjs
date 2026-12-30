import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { LazyOperatorClient } from './client.mjs';
import { executeOperatorTool, listOperatorTools } from './tools.mjs';

function parseStdioCliDiscoveryArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--endpoint' && next) {
      options.endpoint = next;
      i++;
    } else if (arg?.startsWith('--endpoint=')) {
      options.endpoint = arg.slice('--endpoint='.length);
    } else if (arg === '--token' && next) {
      options.token = next;
      i++;
    } else if (arg?.startsWith('--token=')) {
      options.token = arg.slice('--token='.length);
    } else if (arg === '--state-dir' && next) {
      options.stateDir = next;
      i++;
    } else if (arg?.startsWith('--state-dir=')) {
      options.stateDir = arg.slice('--state-dir='.length);
    } else if (arg === '--endpoint-file' && next) {
      options.endpointFile = next;
      i++;
    } else if (arg?.startsWith('--endpoint-file=')) {
      options.endpointFile = arg.slice('--endpoint-file='.length);
    } else if (arg === '--credentials-file' && next) {
      options.credentialsFile = next;
      i++;
    } else if (arg?.startsWith('--credentials-file=')) {
      options.credentialsFile = arg.slice('--credentials-file='.length);
    }
  }
  return options;
}

export function createOperatorStdioServer(executor) {
  const server = new Server(
    {
      name: 'crossnode-operator',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listOperatorTools(),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const toolName = request.params.name;
    const rawArgs = request.params.arguments;
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

    const reqMeta = request.params?._meta;
    const progressToken = extra._meta?.progressToken ?? reqMeta?.progressToken;
    const startedAt = Date.now();
    const progressTimer =
      progressToken !== undefined
        ? setInterval(() => {
            void extra
              .sendNotification({
                method: 'notifications/progress',
                params: {
                  progressToken,
                  progress: Math.max(1, Math.floor((Date.now() - startedAt) / 1000)),
                  message: `Waiting on ${toolName}...`,
                },
              })
              .catch(() => {});
          }, 15_000)
        : undefined;
    progressTimer?.unref?.();

    try {
      const result = await executeOperatorTool(toolName, args, executor, extra.signal);
      return {
        content: result.content,
        ...(result.isError ? { isError: true } : {}),
      };
    } finally {
      if (progressTimer !== undefined) {
        clearInterval(progressTimer);
      }
    }
  });

  return server;
}

const discoveryOptions = parseStdioCliDiscoveryArgs(process.argv.slice(2));
const lazyClient = new LazyOperatorClient(discoveryOptions);
const stdioServer = createOperatorStdioServer(lazyClient);

try {
  await stdioServer.connect(new StdioServerTransport());
} catch (error) {
  console.error(
    JSON.stringify({
      code: 'OPERATOR_MCP_STDIO_ERROR',
      message: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
}
