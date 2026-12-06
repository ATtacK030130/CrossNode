import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { durableJournalFilename, durableLeaseDigest } from '../packages/agent-host/src/durable-runtime.ts';
import { runtimeShutdownFilename } from '../packages/agent-host/src/runtime-shutdown.ts';
import {
  antigravitySlashCommandSupport,
  extractAntigravityAvailableCommands,
  extractAntigravitySlashCommand,
  isBlockedAntigravitySlashCommand,
  splitAntigravitySlashPrompt,
} from '../packages/agent-host/src/antigravity-slash-commands.ts';
import { agentControlCapabilities } from '../packages/agent-host/src/native-controls.ts';
import { createAntigravityRuntime } from '../packages/agent-host/src/antigravity-runtime.ts';
import { readAntigravityModelCatalog } from '../packages/agent-host/src/antigravity-model-catalog.ts';
import { modelCatalogSchema, type CatalogProfile } from '../packages/agent-host/src/model-catalog.ts';
import { ConversationGoals } from '../packages/coordinator/src/conversation-goals.ts';
import type { Conversation, Conversations, ConversationTurn } from '../packages/coordinator/src/conversations.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { buildPlan } from '../packages/workbench/src/lib-plan.ts';
import {
  resolveAntigravityEffortSelection,
  resolveAntigravityModelSelection,
} from '../packages/workbench/src/lib-native-controls.ts';
import {
  handleModelCatalogEvent,
  modelCatalogEventRevision,
  subscribeModelCatalogEvents,
} from '../packages/workbench/src/lib-model-catalog-cache.ts';

test('Antigravity slash policy exposes only advertised interactive commands and blocks unsafe/automated ones', () => {
  const advertised = extractAntigravityAvailableCommands([
    { name: 'compact', description: 'Compact conversation history' },
    { name: '/grill-me', description: 'Interview to align on requirements', input: { hint: '[task]' } },
    { name: 'learn', description: 'Capture reusable project rules' },
    { name: 'boost', description: 'Deep planning and verification' },
    { name: 'btw', description: 'Quick side question', input: { hint: '<question>' } },
    // Must all be excluded to respect official compliance and host boundaries:
    { name: 'goal', description: 'Standing autonomous objective' },
    { name: 'schedule', description: 'Cron task' },
    { name: 'teamwork', description: 'Multi-agent swarm' },
    { name: 'swarm', description: 'Swarm mode' },
    { name: 'browser', description: 'Native browser' },
    { name: 'permissions', description: 'Edit permissions' },
    { name: 'add-dir', description: 'Add arbitrary directory' },
    { name: 'exit', description: 'Exit CLI' },
    { name: 'logout', description: 'Logout account' },
    { name: 'fork', description: 'Fork conversation' },
    { name: 'rewind', description: 'Rewind history' },
  ]);

  const support = antigravitySlashCommandSupport(advertised);
  assert.equal(support.compact, true);
  assert.deepEqual(
    support.slash_commands.map((c) => c.name),
    ['grill-me', 'learn', 'boost', 'btw'],
  );
  assert.equal(support.slash_commands.find((c) => c.name === 'btw')?.requires_argument, true);

  const caps = agentControlCapabilities('antigravity', undefined, { available_commands: advertised });
  assert.equal(caps.functions.compact.supported, true);
  assert.equal(caps.functions.compact.accepts_instructions, false);
  assert.deepEqual(caps.functions.goal, {
    supported: true,
    implementation: 'crossnode',
    max_input_chars: 20000,
  });
  assert.deepEqual(
    caps.slash_commands?.map((c) => c.name),
    ['grill-me', 'learn', 'boost', 'btw'],
  );

  // Without advertised commands, ACP commands are not fabricated; Crossnode's managed /goal remains available.
  const defaultCaps = agentControlCapabilities('antigravity');
  assert.equal(defaultCaps.functions.compact.supported, false);
  assert.deepEqual(defaultCaps.functions.goal, {
    supported: true,
    implementation: 'crossnode',
    max_input_chars: 20000,
  });
  assert.equal(defaultCaps.slash_commands, undefined);
});

test('splitAntigravitySlashPrompt isolates whitelisted slash commands from Crossnode authorization suffix', () => {
  const suffix = '\n\n[Crossnode current-turn authorization]\n{"permission_mode":"ask"}\n';
  const split = splitAntigravitySlashPrompt('/learn keep UI concise' + suffix);
  assert.deepEqual(split, [
    { type: 'text', text: '/learn keep UI concise' },
    { type: 'text', text: '[Crossnode current-turn authorization]\n{"permission_mode":"ask"}\n' },
  ]);

  // Unlisted slash text or ordinary messages remain a single block.
  assert.deepEqual(splitAntigravitySlashPrompt('/exit' + suffix), [
    { type: 'text', text: '/exit' + suffix },
  ]);
  assert.deepEqual(splitAntigravitySlashPrompt('normal question' + suffix), [
    { type: 'text', text: 'normal question' + suffix },
  ]);

  // Attachments and extension sections also split cleanly even without an authorization header.
  const attachSuffix = '\n\n<crossnode_message_attachments>\n[{"artifact_id":"art-1"}]\n</crossnode_message_attachments>';
  assert.deepEqual(splitAntigravitySlashPrompt('/boost audit auth' + attachSuffix), [
    { type: 'text', text: '/boost audit auth' },
    { type: 'text', text: '<crossnode_message_attachments>\n[{"artifact_id":"art-1"}]\n</crossnode_message_attachments>' },
  ]);
  const extSuffix = '\n\n[Workstation-assigned extensions]\n[]\nGuidance';
  assert.deepEqual(splitAntigravitySlashPrompt('/grill-me' + extSuffix), [
    { type: 'text', text: '/grill-me' },
    { type: 'text', text: '[Workstation-assigned extensions]\n[]\nGuidance' },
  ]);

  // Leading command extraction & blocked-command guard never misclassify Unix/API paths.
  assert.equal(extractAntigravitySlashCommand('/goal finish this'), 'goal');
  assert.equal(isBlockedAntigravitySlashCommand('goal'), true);
  assert.equal(isBlockedAntigravitySlashCommand('schedule'), true);
  assert.equal(isBlockedAntigravitySlashCommand('browser'), true);
  assert.equal(isBlockedAntigravitySlashCommand('boost'), false);
  assert.equal(extractAntigravitySlashCommand('/usr/bin/env node'), null);
  assert.equal(extractAntigravitySlashCommand('/api/v1/users'), null);
  assert.equal(extractAntigravitySlashCommand('/etc/hosts is readable'), null);
});

const fakeAcpSlashServer = `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const sessionId = 'agy-slash-sess';
const commandMode = process.env.AGY_WITH_COMMANDS ?? '1';
const send = f => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...f }) + '\\n');
const update = u => send({ method: 'session/update', params: { sessionId, update: u } });
const configOptions = [
  { id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
  { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
];
createInterface({ input: process.stdin }).on('line', line => {
  const f = JSON.parse(line);
  fs.appendFileSync(process.env.ACP_LOG, JSON.stringify(f) + '\\n');
  if (f.method === 'initialize') {
    send({ id: f.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.11' }, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } } });
    return;
  }
  if (f.method === 'session/new' || f.method === 'session/load') {
    const announce = () => update({
      sessionUpdate: 'available_commands_update',
      availableCommands: commandMode === 'empty' ? [] : [
        { name: 'compact', description: 'Compact context' },
        { name: 'learn', description: 'Learn project rule', input: { hint: '[rule]' } },
        { name: 'grill-me', description: 'Interactive interview' },
        { name: 'schedule', description: 'Blocked unattended cron' },
      ],
    });
    if (commandMode === '1') announce();
    send({ id: f.id, result: { sessionId, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] }, configOptions } });
    if (commandMode === 'delayed' || commandMode === 'empty') setTimeout(announce, 350);
    return;
  }
  if (f.method === 'session/set_mode') { send({ id: f.id, result: {} }); return; }
  if (f.method === 'session/close') { send({ id: f.id, result: {} }); return; }
  if (f.method === 'session/prompt') {
    const first = f.params?.prompt?.[0]?.text ?? '';
    if (first === '/compact') {
      update({ sessionUpdate: 'usage_update', used: 2048, size: 1048576 });
      send({ id: f.id, result: { stopReason: 'end_turn', usage: { inputTokens: 2048, outputTokens: 12, totalTokens: 2060 } } });
      return;
    }
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
    send({ id: f.id, result: { stopReason: 'end_turn' } });
    return;
  }
});`;

async function createFakeServer(t: TestContext, withCommands = true) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-slash-'));
  const script = path.join(directory, 'cli.mjs');
  const log = path.join(directory, 'wire.jsonl');
  await fs.writeFile(script, fakeAcpSlashServer);
  let closeRuntime: (() => Promise<void>) | undefined;
  t.after(async () => {
    await closeRuntime?.();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const wire = async (): Promise<Record<string, any>[]> =>
    (await fs.readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map((row) => JSON.parse(row));
  return {
    directory,
    script,
    log,
    withCommands,
    wire,
    onClose: (fn: () => Promise<void>) => {
      closeRuntime = fn;
    },
  };
}

test('Antigravity runtime captures available_commands_update, runs clean /compact, and splits workflow prompts', async (t) => {
  const f = await createFakeServer(t, true);
  const startupEvents: Record<string, any>[] = [];
  const dashboardUpdates: Record<string, any>[] = [];
  const runtime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [f.script],
    cwd: f.directory,
    env: { ...process.env, ACP_LOG: f.log, AGY_WITH_COMMANDS: '1' },
    nativeConfig: { kind: 'antigravity', gemini_dir: path.join(f.directory, '.gemini') },
    emit: (event) => startupEvents.push(event),
    dashboard: (update) => dashboardUpdates.push(update),
    requestTimeoutMs: 2000,
  });
  f.onClose(() => runtime.close());

  assert.equal(runtime.capabilities.compact, true);
  assert.ok(
    startupEvents.some(
      (e) =>
        e.method === 'crossnode/antigravity' &&
        e.params?.event === 'available_commands' &&
        Array.isArray(e.params.commands) &&
        e.params.commands.some((c: { name: string }) => c.name === 'learn'),
    ),
  );

  // Pure /compact control turn without Crossnode suffix
  const compactResult = await runtime.control({
    action: 'compact',
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(compactResult.status, 'completed');
  assert.equal(compactResult.reusable, true);
  assert.equal(dashboardUpdates.filter((u) => u.context).at(-1)?.context?.used_tokens, 2048);

  // Whitelisted /learn prompt splits suffix into second text block
  const learnResult = await runtime.prompt({
    prompt: '/learn keep UI clean\n\n[Crossnode current-turn authorization]\n{"permission_mode":"ask"}\n',
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(learnResult.status, 'completed');

  const frames = await f.wire();
  const promptFrames = frames.filter((frame) => frame.method === 'session/prompt');
  assert.equal(promptFrames.length, 2);
  assert.deepEqual(promptFrames[0].params.prompt, [{ type: 'text', text: '/compact' }]);
  assert.deepEqual(promptFrames[1].params.prompt, [
    { type: 'text', text: '/learn keep UI clean' },
    { type: 'text', text: '[Crossnode current-turn authorization]\n{"permission_mode":"ask"}\n' },
  ]);
});

test('Antigravity runtime does not send /compact when ACP stays silent', async (t) => {
  const f = await createFakeServer(t, false);
  const runtime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [f.script],
    cwd: f.directory,
    env: { ...process.env, ACP_LOG: f.log, AGY_WITH_COMMANDS: '0' },
    nativeConfig: { kind: 'antigravity', gemini_dir: path.join(f.directory, '.gemini') },
    requestTimeoutMs: 2000,
  });
  f.onClose(() => runtime.close());

  assert.equal(runtime.capabilities.compact, false);
  const controller = new AbortController();
  const cancelled = runtime.control({ action: 'compact', signal: controller.signal, emit: () => {} });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  await assert.rejects(
    () => runtime.control({ action: 'compact', signal: new AbortController().signal, emit: () => {} }),
    { code: 'ANTIGRAVITY_COMMANDS_UNAVAILABLE' },
  );
  assert.equal((await f.wire()).filter(({ method }) => method === 'session/prompt').length, 0);
});

for (const mode of ['delayed', 'empty']) {
  test(`Antigravity durable worker handles a cold /compact with a ${mode} command announcement`,
    { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
      const f = await createFakeServer(t);
      const lease = 'b'.repeat(48), id = 'cold-compact', sessionId = 'agy-slash-sess';
      const command = path.join(f.directory, 'command.json');
      const bootstrap = path.join(f.directory, 'boot.json');
      const mcp = path.join(f.directory, 'mcp.json');
      const bridge = path.join(f.directory, 'bridge.json');
      const token = path.join(f.directory, 'fixture.token');
      const gemini = path.join(f.directory, 'gemini');
      await fs.mkdir(gemini);
      await fs.writeFile(token, 'fixture'.repeat(10));
      await fs.writeFile(bridge, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }));
      await fs.writeFile(mcp, JSON.stringify({ mcpServers: { crossnode: {
        command: process.execPath, args: ['unused.mjs'], env: { CROSSNODE_BRIDGE_CONFIG: bridge },
      } } }));
      await fs.writeFile(bootstrap, JSON.stringify({ command_file: command, runtime_directory: f.directory,
        parent_stdin: false, durable: true, protocol_version: 3, control_lease: lease, model_catalog_seed: true }));
      const worker = fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url));
      const child = spawn(process.execPath, [worker, bootstrap], { cwd: f.directory, windowsHide: true,
        env: { ...process.env, ACP_LOG: f.log, AGY_WITH_COMMANDS: mode }, stdio: ['ignore', 'ignore', 'pipe'] });
      const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      f.onClose(async () => {
        await fs.writeFile(path.join(f.directory, runtimeShutdownFilename(lease)), JSON.stringify({ version: 1, lease, action: 'close' }));
        const kill = setTimeout(() => child.kill(), 2500);
        try { await closed; } finally { clearTimeout(kill); }
      });
      const journal = path.join(f.directory, durableJournalFilename(durableLeaseDigest(lease)));
      const frames = async (): Promise<Record<string, any>[]> => {
        const raw = await fs.readFile(journal, 'utf8').catch((cause: NodeJS.ErrnoException) => {
          if (cause.code === 'ENOENT') return '';
          throw cause;
        });
        return raw.split('\n').slice(0, -1).map(line => JSON.parse(line).frame);
      };
      const until = async (type: string) => {
        const deadline = Date.now() + 8000;
        do {
          const found = (await frames()).find(frame => frame.type === type);
          if (found) return found;
          if (child.exitCode !== null) break;
          await delay(15);
        } while (Date.now() < deadline);
        assert.fail(`${type} missing: ${stderr} ${JSON.stringify((await frames()).slice(-3))}`);
      };
      await until('crossnode.runtime.ready');
      await fs.writeFile(command + '.tmp', JSON.stringify({ id, input: { provider: 'antigravity',
        executable: process.execPath, executable_args: [f.script], mcp_config: mcp, prompt: 'not an ACP prompt',
        control: 'compact', resume: sessionId, execution_node: 'remote-win', runtime: {
          environment_keys: ['ACP_LOG', 'AGY_WITH_COMMANDS'], native_config: { kind: 'antigravity', gemini_dir: gemini },
        },
      } }));
      await fs.rename(command + '.tmp', command);
      const done = await until('crossnode.runtime.done');
      assert.equal(done.id, id);
      const wire = await f.wire();
      assert.equal(wire.filter(frame => frame.method === 'session/new').length, 0);
      assert.equal(wire.filter(frame => frame.method === 'session/load').length, 1);
      const prompts = wire.filter(frame => frame.method === 'session/prompt');
      if (mode === 'delayed') {
        assert.equal(done.status, 'completed');
        assert.equal(done.reusable, true);
        assert.deepEqual(prompts.map(frame => frame.params), [{ sessionId, prompt: [{type: 'text', text: '/compact'}] }]);
        const finished = (await frames()).find(frame => frame.event?.params?.event === 'turn_finished');
        assert.equal(finished?.event.params.sessionId, sessionId);
        assert.equal(finished?.event.params.control, 'compact');
      } else {
        assert.equal(done.status, 'failed');
        assert.equal(done.model_started, false);
        assert.deepEqual(prompts, []);
        assert.equal((await frames()).find(frame => frame.event?.underlying_code)?.event.underlying_code, 'SESSION_CONTROL_UNSUPPORTED');
      }
    });
}

test('Antigravity model catalog passively captures available_commands_update with zero extra probes', async (t) => {
  const f = await createFakeServer(t, true);
  const previousLog = process.env.ACP_LOG;
  const previousFlag = process.env.AGY_WITH_COMMANDS;
  process.env.ACP_LOG = f.log;
  process.env.AGY_WITH_COMMANDS = '1';
  t.after(() => {
    if (previousLog === undefined) delete process.env.ACP_LOG; else process.env.ACP_LOG = previousLog;
    if (previousFlag === undefined) delete process.env.AGY_WITH_COMMANDS; else process.env.AGY_WITH_COMMANDS = previousFlag;
  });

  const profile = {
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [f.script],
    web_search: 'disabled',
    environment_keys: ['ACP_LOG', 'AGY_WITH_COMMANDS'],
    native_config: { kind: 'antigravity', gemini_dir: path.join(f.directory, '.gemini') },
  } as unknown as CatalogProfile;

  const catalog = await readAntigravityModelCatalog(profile, 5000);
  assert.equal(catalog.reason, null);
  assert.equal(modelCatalogSchema.safeParse(catalog).success, true);
  assert.deepEqual(
    catalog.slash_commands?.map((c) => c.name),
    ['compact', 'learn', 'grill-me', 'schedule'],
  );

  const frames = await f.wire();
  assert.equal(frames.filter((frame) => frame.method === 'session/new').length, 1);
  assert.equal(frames.filter((frame) => frame.method === 'session/prompt').length, 0);
});

test('buildPlan parses Antigravity ACP plan updates into checklist items', () => {
  const plan = buildPlan('antigravity', [
    {
      sequence: 10,
      kind: 'native.event',
      payload: {
        native: {
          method: 'session/update',
          params: {
            sessionId: 'agy-1',
            update: {
              sessionUpdate: 'plan',
              entries: [
                { content: 'Inspect ACP commands', status: 'completed', priority: 'high' },
                { content: 'Wire slash menu', status: 'in_progress' },
                { content: 'Verify build', status: 'pending' },
              ],
            },
          },
        },
      },
    },
  ]);
  assert.ok(plan);
  assert.equal(plan.sequence, 10);
  assert.deepEqual(
    plan.items.map((item) => ({ text: item.text, status: item.status })),
    [
      { text: 'Inspect ACP commands', status: 'completed' },
      { text: 'Wire slash menu', status: 'in_progress' },
      { text: 'Verify build', status: 'pending' },
    ],
  );
});

test('Antigravity runtime blocks unenabled slash commands and waits/validates whitelisted ones', async (t) => {
  // 1) Delayed announcement: waits up to 1.5s, sends /learn, rejects unadvertised /boost, blocks raw /goal & /schedule.
  const f = await createFakeServer(t);
  const runtime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [f.script],
    cwd: f.directory,
    env: { ...process.env, ACP_LOG: f.log, AGY_WITH_COMMANDS: 'delayed' },
    nativeConfig: { kind: 'antigravity', gemini_dir: path.join(f.directory, '.gemini') },
    requestTimeoutMs: 3000,
  });
  f.onClose(() => runtime.close());

  // Blocked commands are rejected before session/prompt with zero wire traffic.
  for (const blockedPrompt of ['/goal finish everything', '/schedule 5m ping', '/browser open google.com']) {
    await assert.rejects(
      () => runtime.prompt({ prompt: blockedPrompt, signal: new AbortController().signal, emit: () => {} }),
      { code: 'ANTIGRAVITY_SLASH_COMMAND_UNSUPPORTED' },
    );
  }
  assert.equal((await f.wire()).filter(({ method }) => method === 'session/prompt').length, 0);

  // Whitelisted /learn waits for delayed available_commands_update and flushes the pending lifecycle event on session_started.
  const turnEvents: Record<string, any>[] = [];
  const res = await runtime.prompt({
    prompt: '/learn keep docs factual\n\n[Crossnode current-turn authorization]\n{"permission_mode":"ask"}\n',
    signal: new AbortController().signal,
    emit: (event) => turnEvents.push(event),
  });
  assert.equal(res.status, 'completed');
  assert.ok(
    turnEvents.some(
      (event) =>
        event.method === 'crossnode/antigravity' &&
        event.params?.event === 'available_commands' &&
        Array.isArray(event.params.commands),
    ),
  );
  // /boost was NOT in fakeAcpSlashServer's advertised list, so it must fail with SESSION_CONTROL_UNSUPPORTED.
  await assert.rejects(
    () => runtime.prompt({ prompt: '/boost audit architecture', signal: new AbortController().signal, emit: () => {} }),
    { code: 'SESSION_CONTROL_UNSUPPORTED' },
  );
  // Normal file path starting with / passes straight through as ordinary text.
  const pathTurn = await runtime.prompt({
    prompt: '/usr/local/bin/node is the path',
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(pathTurn.status, 'completed');
  const prompts = (await f.wire()).filter(({ method }) => method === 'session/prompt');
  assert.equal(prompts.length, 2);
  assert.deepEqual(prompts[0].params.prompt, [
    { type: 'text', text: '/learn keep docs factual' },
    { type: 'text', text: '[Crossnode current-turn authorization]\n{"permission_mode":"ask"}\n' },
  ]);
  assert.deepEqual(prompts[1].params.prompt, [
    { type: 'text', text: '/usr/local/bin/node is the path' },
  ]);

  // 2) Silent ACP: whitelisted /learn fails cleanly with ANTIGRAVITY_COMMANDS_UNAVAILABLE and sends 0 prompts.
  const fSilent = await createFakeServer(t);
  const silentRuntime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [fSilent.script],
    cwd: fSilent.directory,
    env: { ...process.env, ACP_LOG: fSilent.log, AGY_WITH_COMMANDS: '0' },
    nativeConfig: { kind: 'antigravity', gemini_dir: path.join(fSilent.directory, '.gemini') },
    requestTimeoutMs: 3000,
  });
  fSilent.onClose(() => silentRuntime.close());
  await assert.rejects(
    () => silentRuntime.prompt({ prompt: '/learn rule', signal: new AbortController().signal, emit: () => {} }),
    { code: 'ANTIGRAVITY_COMMANDS_UNAVAILABLE' },
  );
  assert.equal((await fSilent.wire()).filter(({ method }) => method === 'session/prompt').length, 0);
});

test('Antigravity /model and /effort command resolution and catalog event invalidation', () => {
  const catalog = {
    current_model: 'gemini-4-neon',
    current_reasoning_effort: 'high',
    models: [
      {
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        is_default: true,
        reasoning_efforts: [
          { id: 'low', name: 'Low' },
          { id: 'medium', name: 'Medium' },
          { id: 'high', name: 'High' },
          { id: 'xhigh', name: 'Extra High' },
        ],
        default_reasoning_effort: 'high',
      },
      {
        id: 'gpt-oss-120b',
        name: 'GPT OSS 120B',
        is_default: false,
        reasoning_efforts: [],
        default_reasoning_effort: null,
      },
    ],
  };

  assert.deepEqual(resolveAntigravityModelSelection('default', catalog, 'xhigh'), {
    ok: true,
    model: null,
    effort: null,
    display: null,
  });
  assert.deepEqual(resolveAntigravityModelSelection('neon', catalog, 'xhigh'), {
    ok: true,
    model: 'gemini-4-neon',
    effort: 'xhigh',
    display: 'Gemini 4 Neon',
  });
  // Switching to a model that does not support previous effort clears effort cleanly.
  assert.deepEqual(resolveAntigravityModelSelection('gpt-oss-120b', catalog, 'xhigh'), {
    ok: true,
    model: 'gpt-oss-120b',
    effort: null,
    display: 'GPT OSS 120B',
  });
  assert.equal(resolveAntigravityModelSelection('nonexistent', catalog, null).ok, false);

  assert.deepEqual(resolveAntigravityEffortSelection('更高', catalog, 'gemini-4-neon'), {
    ok: true,
    effort: 'xhigh',
    display: 'Extra High',
  });
  assert.deepEqual(resolveAntigravityEffortSelection('default', catalog, 'gemini-4-neon'), {
    ok: true,
    effort: null,
    display: null,
  });
  assert.deepEqual(resolveAntigravityEffortSelection('high', catalog, 'gpt-oss-120b'), {
    ok: false,
    reason: 'unsupported_model',
  });
  assert.deepEqual(resolveAntigravityEffortSelection('ultra', catalog, 'gemini-4-neon'), {
    ok: false,
    reason: 'not_found',
    supported: ['low', 'medium', 'high', 'xhigh'],
  });

  // model_catalog.updated notifies native-controls subscribers even when the model cache was empty.
  const before = modelCatalogEventRevision();
  let notifications = 0;
  const off = subscribeModelCatalogEvents(() => { notifications++; });
  try {
    handleModelCatalogEvent({
      kind: 'model_catalog.updated',
      payload: { node_id: 'remote-win', provider: 'antigravity' },
    });
    assert.equal(modelCatalogEventRevision(), before + 1);
    assert.equal(notifications, 1);
  } finally {
    off();
  }
});

test('ConversationGoals executes Antigravity /goal via Crossnode managed compatibility loop without native_goal', async (t) => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversation_approval_continuations(source_session_id TEXT PRIMARY KEY,
    conversation_id TEXT,target_turn_id TEXT UNIQUE,state TEXT);`);
  const chat = {
    id: 'chat-agy-goal',
    project_id: 'project-agy',
    agent_profile_id: 'profile-agy',
    expected_profile_revision: 1,
    agent_profile: { id: 'profile-agy', provider: 'antigravity', revision: 1, archived_at: null },
    revision: 1,
    runtime_options: { model: 'gemini-4-neon' },
    settings: { work_mode: 'default', authorization: { modes: ['read', 'edit', 'execute'] } },
    active_session_id: null,
    last_session_id: null,
    status: 'empty',
    deleted: false,
    archived: false,
    branch_id: null,
  } as unknown as Conversation;
  const turns: ConversationTurn[] = [];
  const sends: Record<string, any>[] = [];
  const host = {
    closed: false,
    maintenance: false,
    store: {
      hasUnresolvedMutations: () => false,
      pendingApprovals: () => [],
      approvalOutcomes: () => [],
    },
  } as unknown as Host;
  const conversations = {
    matchesContinuationBinding: (current: Conversation, saved: string, binding: (chat: Conversation) => string) => binding(current) === saved,
    get: () => ({ ...chat }),
    getTurn: (id: string) => {
      const turn = turns.find((item) => item.id === id);
      if (!turn) throw new Error('missing turn');
      return turn;
    },
    messages: () => turns.slice(-1),
    send: async (input: unknown) => {
      const args = input as Record<string, any>;
      sends.push(args);
      const turn = {
        id: args.id,
        session_id: args.id,
        conversation_id: chat.id,
        text: args.text,
        assistant_text: '',
        status: 'running',
        session: { provider: 'antigravity', grant_id: 'grant-' + args.id },
        updated_at: new Date().toISOString(),
        output_truncated: false,
      } as ConversationTurn;
      turns.push(turn);
      chat.revision++;
      chat.active_session_id = args.id;
      chat.last_session_id = args.id;
      chat.status = 'running';
      return { conversation: { ...chat }, turn };
    },
    cancel: () => ({ ...chat }),
  } as unknown as Pick<Conversations, 'get' | 'getTurn' | 'messages' | 'send' | 'cancel' | 'matchesContinuationBinding'>;
  const goals = new ConversationGoals(db, conversations, {
    host: () => host,
    canRun: () => true,
    nativeGoalSupported: () => false,
  });
  t.after(async () => {
    await goals.close();
    db.close();
  });

  const created = goals.set({
    conversation_id: chat.id,
    id: 'goal-agy-1',
    expected_revision: chat.revision,
    objective: 'Fix all lint warnings in the module',
    max_rounds: null,
  });
  assert.equal(created.engine, 'crossnode');
  assert.equal(created.status, 'active');

  await goals.tick();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].native_goal, undefined);
  const tagMatch = String(sends[0].text).match(/<(crossnode-goal-[a-f0-9]{32})>/);
  assert.ok(tagMatch, 'Crossnode goal turn should embed a structured report tag');

  turns[0].assistant_text = `Done.\n<${tagMatch[1]}>${JSON.stringify({ status: 'complete', summary: 'All warnings fixed', progress: true })}</${tagMatch[1]}>`;
  turns[0].status = 'succeeded';
  chat.active_session_id = null;
  chat.status = 'succeeded';

  await goals.tick();
  const completed = goals.get(chat.id);
  assert.equal(completed?.status, 'completed');
  assert.equal(completed?.completion_source, 'agent_report');
  assert.equal(completed?.summary, 'All warnings fixed');
});
