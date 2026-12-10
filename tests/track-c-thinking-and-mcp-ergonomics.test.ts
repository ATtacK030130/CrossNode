import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { agentToolSchemas } from '../packages/contracts/src/index.ts';
import { filterAgentToolNames, parseToolScope, type ToolScope } from '../packages/contracts/src/tool-scope.ts';
import {
  ANTIGRAVITY_MAX_EAGER_EXTENSION_TOOLS,
  NON_ANTIGRAVITY_MAX_FLAT_EXTENSION_TOOLS,
  decorateToolsForClient,
} from '../packages/mcp-bridge/src/tool-diagnostics.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { buildSteps, type StepEvent } from '../packages/workbench/src/lib-steps.ts';

test('lib-steps projects Antigravity and MiniMax streaming reasoning.delta into thinking steps without duplicating reasoningSummary', () => {
  const events: StepEvent[] = [
    {
      sequence: 1,
      kind: 'reasoning.delta',
      payload: {
        kind: 'reasoning.delta',
        text: '**Inspecting latency**\n',
        native: {
          method: 'session/update',
          params: {
            sessionId: 'agy-1',
            update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '**Inspecting latency**\n' } },
          },
        },
      },
    },
    {
      sequence: 2,
      kind: 'reasoning.delta',
      payload: {
        kind: 'reasoning.delta',
        text: 'Checking lib-steps and sessions.ts',
        native: {
          method: 'session/update',
          params: {
            sessionId: 'agy-1',
            update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking lib-steps and sessions.ts' } },
          },
        },
      },
    },
    {
      sequence: 3,
      kind: 'native.event',
      payload: {
        kind: 'native.event',
        native: {
          method: 'crossnode/reasoningSummary',
          params: { text: '**Inspecting latency**\nChecking lib-steps and sessions.ts' },
        },
      },
    },
    {
      sequence: 4,
      kind: 'native.event',
      payload: {
        native: {
          method: 'session/update',
          params: {
            sessionId: 'agy-1',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-plan',
              name: 'update_steps',
              status: 'completed',
              rawInput: { steps: [{ title: 'Check latency', status: 'in_progress' }] },
            },
          },
        },
      },
    },
    {
      sequence: 5,
      kind: 'reasoning.delta',
      payload: {
        kind: 'reasoning.delta',
        text: 'Second thought block after tool call',
      },
    },
  ];

  const liveSteps = buildSteps('antigravity', events, false);
  const thinking = liveSteps.filter((step) => step.kind === 'thinking');
  assert.equal(thinking.length, 2, 'should emit two distinct thinking blocks separated by tool call without duplicating summary');
  assert.match(thinking[0].detail ?? '', /Inspecting latency/);
  assert.match(thinking[0].detail ?? '', /Checking lib-steps/);
  assert.equal(thinking[1].detail, 'Second thought block after tool call');
  assert.equal(
    liveSteps.some((step) => step.toolName === 'update_steps'),
    false,
    'update_steps should stay hidden from raw action rows since it renders in the Plan card',
  );

  // After pruneSettledStreamEvents removes transient reasoning.delta rows,
  // crossnode/reasoningSummary must still reconstruct the thinking step.
  const settledOnly = events.filter((event) => event.kind !== 'reasoning.delta');
  const settledSteps = buildSteps('antigravity', settledOnly, true);
  const settledThinking = settledSteps.filter((step) => step.kind === 'thinking');
  assert.equal(settledThinking.length, 1);
  assert.match(settledThinking[0].detail ?? '', /Inspecting latency/);
});

test('tool-scope trims lazy-bootstrap Swarm tools in ordinary conversations to 3 entry tools', () => {
  const ordinary: ToolScope = {
    version: 1,
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    command_execution_available: true,
    has_command_profiles: false,
    team_role: 'none',
    is_call_sidecar: false,
    has_calls: false,
    has_mcp_extensions: false,
    has_visual_origins: false,
    has_artifacts: false,
    swarm_role: 'none',
    swarm_depth: null,
    swarm_auto_bootstrap: true,
    memory_enabled: true,
  };
  const parsed = parseToolScope(ordinary);
  assert.ok(parsed);
  const tools = filterAgentToolNames(parsed);
  const swarmTools = tools.filter((name) => name.startsWith('swarm_')).sort();
  assert.deepEqual(swarmTools, ['swarm_models', 'swarm_overview_update', 'swarm_spawn']);

  // Once promoted to active coordinator, all coordinator swarm tools are exposed.
  const coordTools = filterAgentToolNames({ ...parsed, swarm_role: 'coordinator', swarm_depth: 0 });
  assert.ok(coordTools.includes('swarm_kill'));
  assert.ok(coordTools.includes('swarm_land_execute'));
  assert.ok(coordTools.includes('swarm_post'));
});

test('contracts accept 600s wait_ms for commands and output_mode/sort_by for files tools', () => {
  const execParsed = agentToolSchemas.commands_exec.parse({
    executable: 'node',
    args: ['-v'],
    wait_ms: 600_000,
    idempotency_key: 'k-long-wait',
  });
  assert.equal(execParsed.wait_ms, 600_000);

  const searchParsed = agentToolSchemas.files_search.parse({
    query: 'hello',
    output_mode: 'files_with_matches',
    context_lines: 12,
  });
  assert.equal(searchParsed.output_mode, 'files_with_matches');
  assert.equal(searchParsed.context_lines, 12);

  const listParsed = agentToolSchemas.files_list.parse({
    pattern: '**/*.ts',
    sort_by: 'mtime',
  });
  assert.equal(listParsed.sort_by, 'mtime');
});

test('Files.search supports files_with_matches and count modes, Files.list supports sort_by mtime, and replacement errors include line hints', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-track-c-'));
  try {
    const fileA = path.join(dir, 'a.ts');
    const fileB = path.join(dir, 'b.ts');
    await fs.writeFile(fileA, 'const alpha = 1;\nconst beta = 2;\nconst alpha = 3;\n', 'utf8');
    await fs.writeFile(fileB, 'export const alpha = 42;\n', 'utf8');
    const older = new Date(Date.now() - 60_000);
    const newer = new Date(Date.now());
    await fs.utimes(fileA, older, older);
    await fs.utimes(fileB, newer, newer);

    const files = await Files.open(dir);

    const listedMtime = await files.list('', 0, 10, { sort_by: 'mtime' });
    assert.deepEqual(
      listedMtime.entries.map((entry) => entry.path),
      ['b.ts', 'a.ts'],
    );

    const patternMtime = await files.list('', 0, 10, { pattern: '*.ts', sort_by: 'mtime' });
    assert.deepEqual(
      patternMtime.entries.map((entry) => entry.path),
      ['b.ts', 'a.ts'],
    );

    const filesOnly = await files.search('alpha', 10, { output_mode: 'files_with_matches' });
    assert.equal(filesOnly.output_mode, 'files_with_matches');
    assert.deepEqual(filesOnly.files, ['a.ts', 'b.ts']);

    const counted = await files.search('alpha', 10, { output_mode: 'count' });
    assert.equal(counted.output_mode, 'count');
    assert.deepEqual(counted.counts, [
      { path: 'a.ts', count: 2 },
      { path: 'b.ts', count: 1 },
    ]);
    assert.equal(counted.total_matches, 3);

    const readA = await files.read('a.ts');
    // Ambiguous old_text should include line numbers.
    await assert.rejects(
      () =>
        files.prepareReplacements([
          {
            path: 'a.ts',
            expected_hash: readA.hash,
            replacements: [{ old_text: 'const alpha =', new_text: 'let alpha =' }],
          },
        ]),
      (error: unknown) => {
        const msg = (error as Error).message;
        assert.match(msg, /lines 1, 3/);
        return true;
      },
    );

    // Non-matching old_text should include closest line hint.
    await assert.rejects(
      () =>
        files.prepareReplacements([
          {
            path: 'a.ts',
            expected_hash: readA.hash,
            replacements: [{ old_text: '  const beta = 2;\n  missing line', new_text: 'x' }],
          },
        ]),
      (error: unknown) => {
        const msg = (error as Error).message;
        assert.match(msg, /Closest line\(s\): L2:/);
        return true;
      },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('decorateToolsForClient keeps medium ext_* catalogs direct for non-Antigravity clients and caps extreme catalogs (>128) without antigravity _meta', () => {
  const builtins = [
    { name: 'files_read', description: 'Read files', inputSchema: { type: 'object' as const, properties: {} } },
    { name: 'mcp_call', description: 'Call extension tool.', inputSchema: { type: 'object' as const, properties: {} } },
  ];
  // Medium catalog (20 tools): omitted for Antigravity (>16), kept direct for Claude/Codex (<=128).
  const mediumExt = Array.from({ length: ANTIGRAVITY_MAX_EAGER_EXTENSION_TOOLS + 4 }, (_, i) => ({
    name: `ext_med_${i}`,
    description: `Medium tool ${i}`,
    inputSchema: { type: 'object' as const, properties: { q: { type: 'string' } } },
  }));
  const keptForClaude = decorateToolsForClient([...builtins, ...mediumExt], { antigravityAlwaysLoad: false });
  assert.deepEqual(keptForClaude, [...builtins, ...mediumExt]);
  const trimmedForAgy = decorateToolsForClient([...builtins, ...mediumExt], { antigravityAlwaysLoad: true });
  assert.deepEqual(
    trimmedForAgy.map((tool) => tool.name),
    ['files_read', 'mcp_call'],
  );

  // Extreme workstation catalog (>128 tools): omitted for non-Antigravity clients too, without antigravity _meta.
  const hugeExt = Array.from({ length: NON_ANTIGRAVITY_MAX_FLAT_EXTENSION_TOOLS + 4 }, (_, i) => ({
    name: `ext_bulk_${i}`,
    description: `Bulk tool ${i}`,
    inputSchema: { type: 'object' as const, properties: { q: { type: 'string' } } },
  }));
  const trimmed = decorateToolsForClient([...builtins, ...hugeExt], { antigravityAlwaysLoad: false });
  assert.deepEqual(
    trimmed.map((tool) => tool.name),
    ['files_read', 'mcp_call'],
  );
  assert.equal(trimmed[0]._meta, undefined);
  assert.equal(trimmed[1]._meta, undefined);
  assert.match(String(trimmed[1].description), /extensions_list/);
});
