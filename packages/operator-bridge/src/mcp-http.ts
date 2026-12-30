import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  toOperatorExecutor,
  type OperatorExecutor,
  type OperatorInProcessContext,
} from './client.ts';
import { executeOperatorTool, listOperatorTools } from './tools.ts';

const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';
const SERVER_INFO = {
  name: 'crossnode-operator',
  version: '0.6.3',
} as const;
const MAX_HTTP_BODY_BYTES = Math.ceil((128 * 1024 * 1024) / 3) * 4 + 4 * 1024 * 1024;

type JsonRpcId = string | number | null;

interface JsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes limit.`);
    this.name = 'PayloadTooLargeError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidJsonRpcId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

async function drainRemainingRequest(req: IncomingMessage): Promise<void> {
  req.resume();
  if (req.complete || req.destroyed) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      req.off('end', finish);
      req.off('close', finish);
      req.off('error', finish);
      resolve();
    };
    const timer = setTimeout(finish, 2000);
    timer.unref?.();
    req.once('end', finish);
    req.once('close', finish);
    req.once('error', finish);
  });
}

async function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const declaredLength = Number(req.headers['content-length']);
  if (Number.isSafeInteger(declaredLength) && declaredLength > maxBytes) {
    await drainRemainingRequest(req);
    throw new PayloadTooLargeError(maxBytes);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    total += buf.length;
    if (total > maxBytes) {
      await drainRemainingRequest(req);
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function dispatchJsonRpcMessage(
  rawMessage: unknown,
  executor: OperatorExecutor,
  signal: AbortSignal,
): Promise<JsonRpcResponse | null> {
  if (!isRecord(rawMessage) || rawMessage.jsonrpc !== '2.0' || typeof rawMessage.method !== 'string') {
    const fallbackId = isRecord(rawMessage) && isValidJsonRpcId(rawMessage.id) ? rawMessage.id : null;
    return {
      jsonrpc: '2.0',
      id: fallbackId,
      error: {
        code: -32600,
        message: 'Invalid Request: expected a JSON-RPC 2.0 message object.',
      },
    };
  }

  const hasId = Object.hasOwn(rawMessage, 'id') && rawMessage.id !== undefined;
  if (hasId && !isValidJsonRpcId(rawMessage.id)) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32600,
        message: 'Invalid Request: JSON-RPC id must be a string, number, or null.',
      },
    };
  }

  const id: JsonRpcId = hasId ? (rawMessage.id as JsonRpcId) : null;
  const method = rawMessage.method;
  const params = isRecord(rawMessage.params) ? rawMessage.params : {};

  // JSON-RPC notifications (no `id`) never produce a JSON-RPC response object.
  if (!hasId) {
    return null;
  }

  try {
    switch (method) {
      case 'initialize': {
        const requestedVersion =
          typeof params.protocolVersion === 'string' && params.protocolVersion.trim().length > 0
            ? params.protocolVersion.trim()
            : DEFAULT_MCP_PROTOCOL_VERSION;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: requestedVersion,
            capabilities: {
              tools: {},
            },
            serverInfo: SERVER_INFO,
          },
        };
      }
      case 'notifications/initialized':
      case 'ping': {
        return {
          jsonrpc: '2.0',
          id,
          result: {},
        };
      }
      case 'tools/list': {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: listOperatorTools(),
          },
        };
      }
      case 'tools/call': {
        const toolName = typeof params.name === 'string' ? params.name.trim() : '';
        if (!toolName) {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: 'Invalid params: "name" must be a non-empty tool name.',
            },
          };
        }
        const toolArgs = isRecord(params.arguments) ? params.arguments : {};
        const result = await executeOperatorTool(toolName, toolArgs, executor, signal);
        return {
          jsonrpc: '2.0',
          id,
          result,
        };
      }
      case 'resources/list': {
        return {
          jsonrpc: '2.0',
          id,
          result: { resources: [] },
        };
      }
      case 'resources/templates/list': {
        return {
          jsonrpc: '2.0',
          id,
          result: { resourceTemplates: [] },
        };
      }
      case 'prompts/list': {
        return {
          jsonrpc: '2.0',
          id,
          result: { prompts: [] },
        };
      }
      default: {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: `Method not found: ${method}`,
          },
        };
      }
    }
  } catch (error) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: error instanceof Error ? error.message : 'Internal JSON-RPC error.',
      },
    };
  }
}

/**
 * Zero-dependency MCP Streamable HTTP JSON-RPC 2.0 handler.
 * Safe to import directly in Crossnode WorkbenchServer without loading external MCP packages.
 */
export async function handleOperatorMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  executorOrContext: OperatorExecutor | OperatorInProcessContext,
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();

  if (method === 'DELETE' || method === 'OPTIONS') {
    res.writeHead(204, {
      Allow: 'POST, DELETE',
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  if (method !== 'POST') {
    res.writeHead(405, {
      Allow: 'POST, DELETE',
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32600,
          message: 'Method Not Allowed: use stateless POST JSON-RPC 2.0 for MCP Streamable HTTP.',
        },
      }),
    );
    return;
  }

  const executor = toOperatorExecutor(executorOrContext);
  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on('close', onClose);

  try {
    let rawBody: string;
    try {
      rawBody = await readRequestBody(req, MAX_HTTP_BODY_BYTES);
    } catch (error) {
      const statusCode = error instanceof PayloadTooLargeError ? 413 : 400;
      sendJson(res, statusCode, {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: error instanceof Error ? error.message : 'Failed to read request body.',
        },
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: 'Parse error: invalid JSON payload.',
        },
      });
      return;
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32600,
            message: 'Invalid Request: JSON-RPC batch array must not be empty.',
          },
        });
        return;
      }
      const responses = await Promise.all(
        parsed.map((item) => dispatchJsonRpcMessage(item, executor, abortController.signal)),
      );
      if (res.writableEnded || res.destroyed) return;
      const nonNull = responses.filter((item): item is JsonRpcResponse => item !== null);
      if (nonNull.length === 0) {
        res.writeHead(202, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      sendJson(res, 200, nonNull);
      return;
    }

    const singleResponse = await dispatchJsonRpcMessage(
      parsed,
      executor,
      abortController.signal,
    );
    if (res.writableEnded || res.destroyed) return;
    if (singleResponse === null) {
      res.writeHead(202, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    sendJson(res, 200, singleResponse);
  } finally {
    res.off('close', onClose);
  }
}
