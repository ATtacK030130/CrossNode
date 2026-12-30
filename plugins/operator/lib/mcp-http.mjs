import { toOperatorExecutor } from './client.mjs';
import { executeOperatorTool, listOperatorTools } from './tools.mjs';

const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';
const SERVER_INFO = {
  name: 'crossnode-operator',
  version: '1.0.0',
};
export const MAX_HTTP_BODY_BYTES = Math.ceil((128 * 1024 * 1024) / 3) * 4 + 4 * 1024 * 1024;

export class PayloadTooLargeError extends Error {
  constructor(maxBytes) {
    super(`Request body exceeds ${maxBytes} bytes limit.`);
    this.name = 'PayloadTooLargeError';
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidJsonRpcId(value) {
  return (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function sendJson(res, statusCode, payload) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

export async function drainRemainingRequest(req) {
  req.resume();
  if (req.complete || req.destroyed) return;
  await new Promise((resolve) => {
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

export async function readRequestBody(req, maxBytes = MAX_HTTP_BODY_BYTES) {
  const declaredLength = Number(req.headers['content-length']);
  if (Number.isSafeInteger(declaredLength) && declaredLength > maxBytes) {
    await drainRemainingRequest(req);
    throw new PayloadTooLargeError(maxBytes);
  }
  const chunks = [];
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

async function dispatchJsonRpcMessage(rawMessage, executor, signal) {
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

  const id = hasId ? rawMessage.id : null;
  const method = rawMessage.method;
  const params = isRecord(rawMessage.params) ? rawMessage.params : {};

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
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
          },
        };
      }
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
 */
export async function handleOperatorMcpHttpRequest(req, res, executorOrContext, options = {}) {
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
  const onExternalAbort = () => abortController.abort();
  res.on('close', onClose);
  if (options.signal) {
    if (options.signal.aborted) abortController.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    let rawBody;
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

    let parsed;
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
      const nonNull = responses.filter((item) => item !== null);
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
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
