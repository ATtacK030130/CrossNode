import assert from 'node:assert/strict';
import test from 'node:test';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  agentToolSchemas,
  ID_REGEX,
  id,
  IDEMPOTENCY_KEY_HINT,
  idempotencyKeySchema,
  toolNames,
  toolSchemas,
} from '../packages/contracts/src/index.ts';
import { contextPolicy, executionPermissionPolicy } from '../packages/contracts/src/context-policy.ts';
import { codexDynamicTools } from '../packages/agent-host/src/codex.ts';
import { extensionToolAlias } from '../packages/mcp-bridge/src/extension-tool-catalog.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { ScopedExtensionTools } from '../packages/mcp-bridge/src/scoped-extension-tools.ts';
import { BridgeToolDiagnosticError, buildToolInputError } from '../packages/mcp-bridge/src/tool-diagnostics.ts';

test('#49 idempotencyKeySchema accepts valid keys and rejects dots, spaces, colons, non-ASCII, and out-of-range lengths with actionable example', () => {
  for (const valid of ['check-1221-0958', 'test1221_99', 'a', 'A'.repeat(100), 'cmd_001']) {
    assert.equal(idempotencyKeySchema.safeParse(valid).success, true, `expected valid: ${valid}`);
  }

  for (const invalid of [
    '',
    'check.1221.0958',
    'test1221.99',
    'has space',
    'colon:key',
    '中文键',
    'a'.repeat(101),
  ]) {
    const parsed = idempotencyKeySchema.safeParse(invalid);
    assert.equal(parsed.success, false, `expected invalid: ${invalid}`);
    if (!parsed.success) {
      assert.equal(parsed.error.issues[0]?.message, IDEMPOTENCY_KEY_HINT);
      assert.match(parsed.error.issues[0]?.message ?? '', /cmd_001/);
    }
  }

  assert.equal(ID_REGEX.source, '^[a-zA-Z0-9_-]{1,100}$');
  assert.equal(idempotencyKeySchema.safeParse(undefined).success, false);
  assert.equal(toolSchemas.commands_exec.safeParse({ executable: 'node' }).success, false);
  // Generic id keeps the exact same regex without altering its schema semantics.
  assert.equal(id.safeParse('check.1221.0958').success, false);
  assert.equal(id.safeParse('check-1221-0958').success, true);
  assert.equal((z.toJSONSchema(id) as { description?: string }).description, undefined);
});

test('#49 all 31 model-facing built-in tools and ext_* wrapper expose required pattern + description on idempotency_key while hidden channels stay untouched', () => {
  const hiddenTools = new Set(['agent_native_approval', 'agent_user_input', 'agent_user_input_cancel']);
  const codex = new Map(codexDynamicTools().map(tool => [tool.name, tool.inputSchema]));
  // Existing tools must not lose their key. New keyed tools enter the checks automatically.
  const requiredKeys = new Set([
    'artifacts_save', 'browser_action', 'browser_batch', 'browser_emulate', 'browser_eval',
    'browser_navigate', 'browser_open', 'changes_apply', 'changes_restore', 'commands_exec',
    'commands_start', 'mcp_call', 'memory_revert', 'memory_upsert', 'operations_lookup',
    'skills_install', 'skills_install_cancel', 'swarm_cancel_turn', 'swarm_kill', 'swarm_land_execute',
    'swarm_overview_update', 'swarm_post', 'swarm_spawn', 'swarm_switch_model', 'team_assign',
    'team_cancel_job', 'team_interjection_acknowledge', 'team_interjection_confirm', 'team_message',
    'team_report', 'team_request_review',
  ]);

  for (const name of toolNames) {
    if (hiddenTools.has(name)) continue;
    const schema = z.toJSONSchema(agentToolSchemas[name]) as {
      properties?: Record<string, { type?: string; pattern?: string; description?: string }>;
      required?: string[];
    };
    const prop = schema.properties?.idempotency_key;
    if (!prop) continue;
    requiredKeys.delete(name);
    assert.ok(schema.required?.includes('idempotency_key'), `${name}: idempotency_key must remain required`);
    assert.equal(prop.type, 'string', `${name}: idempotency_key must be string`);
    assert.equal(prop.pattern, ID_REGEX.source, `${name}: idempotency_key pattern mismatch`);
    assert.equal(prop.description, IDEMPOTENCY_KEY_HINT, `${name}: idempotency_key description missing`);
    const dynamic = codex.get('crossnode_' + name);
    assert.deepEqual(dynamic?.properties?.idempotency_key, prop, `${name}: Codex schema mismatch`);
    assert.ok(dynamic?.required?.includes('idempotency_key'), name);
  }
  assert.deepEqual([...requiredKeys], [], 'Missing model-facing idempotency keys');

  // Hidden control channels keep their existing schemas unchanged.
  for (const name of hiddenTools) assert.ok(!codex.has('crossnode_' + name));
  for (const name of ['agent_native_approval', 'agent_user_input'] as const) {
    const schema = z.toJSONSchema(toolSchemas[name]);
    assert.deepEqual(schema.properties?.idempotency_key, { type: 'string', minLength: 1, maxLength: 200 });
  }

  // Third-party ext_* wrapper also carries the shared regex and hint description.
  const alias = extensionToolAlias(
    { id: 'ext_demo', name: 'Demo', definition_hash: 'abc123' },
    { name: 'ping', description: 'Ping service', inputSchema: { type: 'object', properties: {} } },
  );
  const aliasKeyProp = (alias.definition.inputSchema.properties as Record<string, Record<string, unknown>>)
    ?.idempotency_key;
  assert.ok(alias.definition.inputSchema.required?.includes('idempotency_key'));
  assert.equal(aliasKeyProp?.pattern, ID_REGEX.source);
  assert.equal(aliasKeyProp?.description, IDEMPOTENCY_KEY_HINT);
});

test('#49 one-shot aliases check only the authorized outer key and forward third-party arguments intact', async () => {
  const calls: unknown[] = [];
  const client = {
    async call(tool: string, args: unknown) {
      if (tool === 'workspace_info') return { data: {} };
      if (tool === 'extensions_list') return { data: {
        snapshot_hash: 'frozen', total: 1, next_offset: 1, complete: true,
        extensions: [{ id: 'demo', kind: 'mcp', definition_hash: 'v1', tools: [{ name: 'ping', inputSchema: { type: 'object' } }] }],
      } };
      calls.push({ tool, args });
    },
  } as unknown as BridgeClient;
  const bridge = new ScopedExtensionTools(client, false);
  const [{ name }] = await bridge.list();
  const nested = { idempotency_key: 'third.party' };
  const invalid = { arguments: nested, idempotency_key: 'private.key' };
  await assert.rejects(bridge.call('ext_unlisted', invalid), { code: 'SCOPE_DENIED' });
  await assert.rejects(bridge.call(name, invalid), error => {
    assert.ok(error instanceof BridgeToolDiagnosticError);
    assert.equal(error.payload.executed, false);
    assert.match(error.payload.message, /idempotency_key.*cmd_001/);
    assert.doesNotMatch(JSON.stringify(error.payload), /private\.key|third\.party/);
    return true;
  });
  assert.equal(calls.length, 0);
  await bridge.call(name, { arguments: nested, idempotency_key: 'cmd_001' });
  assert.deepEqual(calls, [{ tool: 'mcp_call', args: {
    extension_id: 'demo', tool: 'ping', arguments: nested, idempotency_key: 'cmd_001',
  } }]);
});

test('#49 MCP tool-diagnostics returns sanitized hint for invalid idempotency_key without echoing user input, and contextPolicy states the rule', () => {
  const secretInvalidKey = 'SECRET_TOKEN.1221.0958';
  const parsed = toolSchemas.commands_exec.safeParse({
    executable: 'powershell.exe',
    args: ['-NoProfile', '-Command', "Write-Output 'ok'"],
    idempotency_key: secretInvalidKey,
  });
  assert.equal(parsed.success, false);
  if (parsed.success) return;

  const inputSchema = z.toJSONSchema(agentToolSchemas.commands_exec) as Tool['inputSchema'];
  const diagnostic = buildToolInputError('commands_exec', parsed.error, inputSchema, {
    executable: 'powershell.exe',
    idempotency_key: secretInvalidKey,
  });

  assert.equal(diagnostic.payload.code, 'INVALID_REQUEST');
  assert.equal(diagnostic.payload.executed, false);
  assert.equal(diagnostic.payload.phase, 'input_validation');
  assert.ok(diagnostic.payload.message.includes(IDEMPOTENCY_KEY_HINT));
  assert.equal(diagnostic.payload.details.issues?.[0]?.path, 'idempotency_key');
  assert.equal(diagnostic.payload.details.issues?.[0]?.expected, IDEMPOTENCY_KEY_HINT);
  assert.equal(JSON.stringify(diagnostic.payload).includes(secretInvalidKey), false);

  assert.match(executionPermissionPolicy, /cmd_001/);
  assert.match(contextPolicy, /no dots or spaces/i);
  assert.match(contextPolicy, /operations_lookup/);
});
