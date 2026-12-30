export {
  normalizeOperatorEndpoint,
  OperatorDiscoveryError,
  resolveOperatorConnection,
  type OperatorDiscoveryOptions,
  type OperatorEndpointDocument,
  type OperatorEndpointSource,
  type OperatorTokenSource,
  type ResolvedOperatorConnection,
} from './discovery.ts';

export {
  createInProcessOperatorExecutor,
  getEventSequenceCursor,
  LazyOperatorClient,
  newOperatorId,
  OperatorClient,
  OperatorHttpClient,
  OperatorRpcError,
  pollOperatorEvents,
  toOperatorExecutor,
  type OperatorEvent,
  type OperatorExecutor,
  type OperatorHttpClientOptions,
  type OperatorInProcessContext,
  type OperatorWaitForEventsOptions,
} from './client.ts';

export {
  executeOperatorTool,
  getOperatorTool,
  listOperatorTools,
  OPERATOR_TOOLS,
  type OperatorJsonSchema,
  type OperatorToolContentBlock,
  type OperatorToolDefinition,
  type OperatorToolResult,
} from './tools.ts';

export { handleOperatorMcpHttpRequest } from './mcp-http.ts';

export { runOperatorCli, type OperatorCliIo } from './cli.ts';
