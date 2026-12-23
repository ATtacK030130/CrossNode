import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { ExtensionMcpRuntime } from '../packages/extensions/src/mcp-runtime.ts';
import { mcpDefinitionSchema } from '../packages/extensions/src/contracts.ts';

const tool = (name: string): Tool => ({ name, inputSchema: { type: 'object' } });
type Page = { tools: Tool[]; nextCursor?: string };
function fixture(t: TestContext, page: (cursor?: string) => Page, allowed: string[]) {
  let discoveries = 0, calls = 0;
  const runtime = new ExtensionMcpRuntime({
    remoteTransportFactory: async () => {
      const transport: Transport = {
        async start() {},
        async close() { transport.onclose?.(); },
        async send(message) {
          if (!('method' in message) || !('id' in message)) return;
          let result: Record<string, unknown>;
          if (message.method === 'initialize') {
            result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
          } else if (message.method === 'tools/list') {
            discoveries++;
            result = page(message.params?.cursor as string | undefined);
          } else {
            calls++;
            result = { content: [{ type: 'text', text: String(message.params?.name) }] };
          }
          queueMicrotask(() => transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result }));
        },
      };
      return { transport };
    },
  });
  t.after(() => runtime.closeAll());
  const definition = mcpDefinitionSchema.parse({
    kind: 'mcp', id: 'fixture', name: 'Fixture', node_id: 'fixture-node',
    transport: { type: 'stdio', command: process.execPath, args: [], cwd: process.cwd() },
    allowed_tools: allowed, trust: 'owner_trusted',
  });
  return { runtime, definition, discoveries: () => discoveries, calls: () => calls };
}

test('a large MCP catalogue does not reject a small explicit selection on a later page', async t => {
  const f = fixture(t, cursor => cursor
    ? { tools: Array.from({ length: 150 }, (_, i) => tool('tool_' + (i + 150))) }
    : { tools: Array.from({ length: 150 }, (_, i) => tool('tool_' + i)), nextCursor: 'second' }, ['tool_250']);
  const probe = await f.runtime.probe(f.definition);
  assert.equal(probe.ready, true);
  assert.deepEqual(probe.tools.map(entry => entry.name), ['tool_250']);
  assert.equal(f.discoveries(), 2);
  const result = await f.runtime.call(f.definition, 'session', 'tool_250', {});
  assert.deepEqual(result.content, [{ type: 'text', text: 'tool_250' }]);
  await assert.rejects(f.runtime.call(f.definition, 'session', 'tool_0', {}), { code: 'SCOPE_DENIED' });
  assert.equal(f.calls(), 1);
});

test('all 256 tools permitted by the configuration schema can be discovered', async t => {
  const names = Array.from({ length: 256 }, (_, i) => 'tool_' + i);
  const f = fixture(t, () => ({ tools: names.map(tool) }), names);
  const probe = await f.runtime.probe(f.definition);
  assert.equal(probe.ready, true);
  assert.deepEqual(probe.tools.map(entry => entry.name), names);
  assert.equal(f.calls(), 0);
});

test('large discovery responses still fail before any tool submission', async t => {
  const f = fixture(t, () => ({ tools: [{ ...tool('selected'), description: 'x'.repeat(1024 * 1024) }] }), ['selected']);
  await assert.rejects(f.runtime.probe(f.definition), { code: 'OUTPUT_LIMIT' });
  assert.equal(f.calls(), 0);
});

test('discovery keeps rejecting duplicate selected tools and cyclic pagination', async t => {
  const duplicates = fixture(t, cursor => ({ tools: [tool('selected')], ...(cursor ? {} : { nextCursor: 'second' }) }), ['selected']);
  await assert.rejects(duplicates.runtime.probe(duplicates.definition), { code: 'MCP_PROTOCOL_ERROR' });
  const cycle = fixture(t, () => ({ tools: [], nextCursor: 'repeat' }), ['selected']);
  await assert.rejects(cycle.runtime.probe(cycle.definition), { code: 'MCP_PROTOCOL_ERROR' });
  assert.equal(cycle.discoveries(), 2);
  assert.equal(duplicates.calls() + cycle.calls(), 0);
});

test('unending discovery remains bounded even when every tool is unselected', async t => {
  const f = fixture(t, cursor => ({ tools: [tool('unselected')], nextCursor: String(Number(cursor ?? 0) + 1) }), ['selected']);
  await assert.rejects(f.runtime.probe(f.definition), { code: 'MCP_PROTOCOL_ERROR' });
  assert.equal(f.discoveries(), 11);
  assert.equal(f.calls(), 0);
});

test('mixed schema dialects per field, default 2020-12 and validation on call', async t => {
  const legacy = { type: 'object' as const, $schema: 'http://json-schema.org/draft-07/schema#' };
  const modern = { type: 'object' as const, $schema: 'https://json-schema.org/draft/2020-12/schema' };
  const tools = [
    { name: 'legacy', inputSchema: legacy },
    { name: 'input', inputSchema: modern },
    { name: 'output', inputSchema: legacy, outputSchema: modern },
    { name: 'implicit', inputSchema: { type: 'object' as const, unevaluatedProperties: false } },
  ];
  const names = tools.map(entry => entry.name);
  const f = fixture(t, () => ({ tools }), names);
  assert.deepEqual((await f.runtime.discoverTools(f.definition)).tools.map(entry => entry.name), names);
  assert.equal((await f.runtime.probe(f.definition)).ready, true);
  await assert.rejects(f.runtime.call(f.definition, 'scope', 'implicit', { extra: true }), {
    code: 'INVALID_REQUEST',
  });
  assert.equal(f.calls(), 0);
  await f.runtime.call(f.definition, 'scope', 'implicit', {});
  assert.equal(f.calls(), 1);
  // The fixture returned text without the declared structured object, after submission.
  await assert.rejects(f.runtime.call(f.definition, 'scope', 'output', {}), {
    code: 'MCP_PROTOCOL_ERROR',
    message: /executed.*schema.*cannot be used/i,
  });
  // A confirmed post-response schema error does not lock subsequent calls.
  await f.runtime.call(f.definition, 'scope', 'implicit', {});
  assert.equal(f.calls(), 3);
});

test('draft and formal discovery skip invalid or oversized schemas with warnings without blocking healthy tools', async t => {
  const hugeSchema = {
    type: 'object' as const,
    properties: { payload: { type: 'string', description: 'x'.repeat(70_000) } },
  };
  const tools = [
    tool('ok'),
    { name: 'unknown', inputSchema: { type: 'object' as const, $schema: 'https://invalid.example/private' } },
    { ...tool('bad'), outputSchema: { type: 'object' as const, $ref: 'https://invalid.example/private' } },
    { name: 'oversized', inputSchema: hugeSchema },
  ];
  const f = fixture(t, () => ({ tools }), ['ok']);
  const draft = await f.runtime.discoverTools(f.definition);
  assert.deepEqual(draft.tools.map(entry => entry.name), ['ok']);
  assert.match(draft.warnings![0]!, /unknown.*inputSchema/);
  assert.match(draft.warnings![1]!, /bad.*outputSchema/);
  assert.match(draft.warnings![2]!, /oversized.*inputSchema.*64 KiB/);
  assert.doesNotMatch(JSON.stringify(draft.warnings), /private/);
  assert.equal((await f.runtime.probe(f.definition)).ready, true);

  // Formal probe skips bad/oversized tools with warnings while keeping healthy tools usable.
  const mixedDef = { ...f.definition, allowed_tools: ['ok', 'unknown', 'oversized'] };
  const mixed = await f.runtime.probe(mixedDef);
  assert.equal(mixed.connected, true);
  assert.equal(mixed.ready, true);
  assert.deepEqual(mixed.tools.map(entry => entry.name), ['ok']);
  assert.deepEqual(mixed.missing_allowed_tools, []);
  assert.match(mixed.warnings![0]!, /unknown.*inputSchema/);
  assert.match(mixed.warnings![1]!, /oversized.*inputSchema.*64 KiB/);
  assert.doesNotMatch(JSON.stringify(mixed.warnings), /private/);

  // Healthy tool executes normally; skipped tools cannot be called without validation.
  const okResult = await f.runtime.call(mixedDef, 'mixed-session', 'ok', {});
  assert.deepEqual(okResult.content, [{ type: 'text', text: 'ok' }]);
  assert.equal(f.calls(), 1);
  await assert.rejects(f.runtime.call(mixedDef, 'mixed-session', 'unknown', {}), {
    code: 'MCP_TOOL_UNAVAILABLE',
    message: /skipped/i,
  });
  await assert.rejects(f.runtime.call(mixedDef, 'mixed-session', 'oversized', {}), {
    code: 'MCP_TOOL_UNAVAILABLE',
    message: /skipped/i,
  });
  assert.equal(f.calls(), 1, 'skipped tools must never be submitted to the server');

  // If every allowed tool is skipped, probe stays connected but ready is false.
  const allBad = await f.runtime.probe({ ...f.definition, allowed_tools: ['bad'] });
  assert.equal(allBad.connected, true);
  assert.equal(allBad.ready, false);
  assert.deepEqual(allBad.tools, []);
  assert.match(allBad.warnings![0]!, /bad.*outputSchema/);
});
