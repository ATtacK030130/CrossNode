import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  classifyDshStderr,
  resolveDshLaunchPlan,
  satisfiesNodeRange,
} from '../packages/agent-host/src/dsh-launch-plan.ts';
import { createDshRuntime, dshGuardSourceForMode, prepareDshProfile, preflightDshRuntime } from '../packages/agent-host/src/dsh.ts';
import { dshProfileBootstrapSource, dshProfileRows } from '../packages/agent-host/src/dsh-startup.ts';
import { DshTransportError, dshFailureDiagnostic } from '../packages/agent-host/src/dsh-errors.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';
import { parseRuntimeDiagnostic } from '../packages/agent-host/src/runtime-diagnostic.ts';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';

async function writePkg(root: string, name: string, pkg: Record<string, unknown>, entryCode = 'export default {};\n') {
  const dir = path.join(root, 'node_modules', ...name.split('/'));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js', ...pkg }));
  await fs.writeFile(path.join(dir, 'index.js'), entryCode);
  return path.join(dir, 'index.js');
}

test('satisfiesNodeRange evaluates DSH engines.node constraints accurately', () => {
  const range = '^24.22.3 || >=26.13.1';
  assert.equal(satisfiesNodeRange('24.19.0', range), false);
  assert.equal(satisfiesNodeRange('24.22.2', range), false);
  assert.equal(satisfiesNodeRange('24.22.3', range), true);
  assert.equal(satisfiesNodeRange('24.25.0', range), true);
  assert.equal(satisfiesNodeRange('25.2.1', range), false);
  assert.equal(satisfiesNodeRange('26.13.0', range), false);
  assert.equal(satisfiesNodeRange('26.13.1', range), true);
  assert.equal(satisfiesNodeRange('24.19.0', '>=24.9.0'), true);
});

test('resolveDshLaunchPlan and prepareDshProfile select DSH 0.3 recipe without legacy mode/agents/dsh-session breaks', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-dsh03-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const dshDir = path.join(root, 'node_modules', '@deepseek-ai', 'dsh');
  await fs.mkdir(path.join(dshDir, 'lib'), { recursive: true });
  const cli = path.join(dshDir, 'lib', 'bin.js');
  await fs.writeFile(cli, '#!/usr/bin/env node\n');
  await fs.writeFile(path.join(dshDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh',
    version: '0.3.0-rc.2',
    bin: { dsh: 'lib/bin.js' },
    engines: { node: '^24.22.3 || >=26.13.1' },
  }));
  await writePkg(root, '@deepseek-ai/dsh-sdk-minimal', { version: '0.3.0-rc.2' });
  await writePkg(root, '@deepseek-ai/dsh-sdk-jsonrpc-server', { version: '0.3.0-rc.2' });
  await writePkg(root, '@deepseek-ai/dsh-tool-registry-native', { version: '0.3.0-rc.2' });
  await writePkg(root, '@deepseek-ai/dsh-session-store', { version: '0.3.0-rc.2' });
  await writePkg(root, '@deepseek-ai/dsh-session-data-persisted', { version: '0.3.0-rc.2' });

  const plan = resolveDshLaunchPlan(process.execPath, [cli], { nodeVersion: '24.22.3', hasEmbeddedBootstrap: true });
  assert.equal(plan.recipe, 'dsh-0.3');
  assert.equal(plan.compatibility, 'compatible');
  assert.equal(plan.dshVersion, '0.3.0-rc.2');
  assert.equal(plan.nodeCompatible, true);

  const modules = ['dsh-tool-registry-native', 'dsh-session-store', 'dsh-session-data-persisted'];
  const embedded = dshProfileRows({ cli, installAnchor: plan.installAnchor!, appBoot: '', cmdline: '', environment: '', proxy: '' },
    modules.map(name => ({ name: '@deepseek-ai/' + name })));
  assert.deepEqual(embedded.map(row => row.name), [plan.toolRegistryNative, plan.sessionStore, plan.sessionDataPersisted].map(file => pathToFileURL(file!).href));

  const home = path.join(root, 'dsh-home');
  const mcpConfig = path.join(root, 'mcp.json');
  await fs.writeFile(mcpConfig, JSON.stringify({
    mcpServers: {
      crossnode: { command: process.execPath, args: ['-e', ''], env: { CROSSNODE_BRIDGE_CONFIG: path.join(root, 'bridge.json') } },
    },
  }));
  const prepared = await prepareDshProfile({
    dsh: { home, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    cwd: root,
    mcpConfig,
    launchPlan: plan,
  });
  try {
    const patchRaw = await fs.readFile(path.join(home, 'profiles', prepared.profile, 'cordis.patch.yml'), 'utf8');
    const [{ insert: rows }] = JSON.parse(patchRaw) as Array<{ insert: Array<Record<string, any>> }>;
    const toolsRow = rows.find(r => r.id === 'tools');
    assert.deepEqual(toolsRow?.config, {}, 'DSH 0.3 dsh-tools must not pass deprecated mode: native');
    assert.ok(rows.some(r => r.id === 'tool-registry-native'), 'DSH 0.3 must mount tool-registry-native');
    const sessionRow = rows.find(r => r.id === 'session');
    assert.ok(String(sessionRow?.name).includes('dsh-session-store'), 'DSH 0.3 must mount dsh-session-store');
    assert.ok(rows.some(r => r.id === 'session-data-persisted'), 'DSH 0.3 must mount session-data-persisted');
    const agentLoopRow = rows.find(r => r.id === 'agent-loop');
    assert.equal(agentLoopRow?.config, undefined, 'DSH 0.3 agent-loop must omit deprecated agents: []');
  } finally {
    await prepared.release();
  }

  // Stamp changes if DSH package version changes in-place
  const stamp1 = await runtimeConfigurationSnapshot({ provider: 'dsh', executable: process.execPath, executable_args: [cli] });
  await fs.writeFile(path.join(dshDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh',
    version: '0.3.0-rc.4',
    bin: { dsh: 'lib/bin.js' },
    engines: { node: '^24.22.3 || >=26.13.1' },
  }));
  const stamp2 = await runtimeConfigurationSnapshot({ provider: 'dsh', executable: process.execPath, executable_args: [cli] });
  assert.notEqual(stamp1.stamp, stamp2.stamp);
  assert.notEqual(stamp1.inferenceInvariantStamp, stamp2.inferenceInvariantStamp);
  await fs.appendFile(plan.toolRegistryNative!, '// replaced in place\n');
  const stamp3 = await runtimeConfigurationSnapshot({ provider: 'dsh', executable: process.execPath, executable_args: [cli] });
  assert.notEqual(stamp2.inferenceInvariantStamp, stamp3.inferenceInvariantStamp);
});

test('dshGuardSourceForMode supports both legacy tools.schemas() and DSH 0.3 tools.getAll(scope)', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-dsh-guard-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const guardFile = path.join(dir, 'guard.mjs');
  await fs.writeFile(guardFile, dshGuardSourceForMode(false, false));
  const mod = await import(pathToFileURL(guardFile).href);

  // DSH 0.3 ToolsService: NO schemas(), ONLY getAll() + guard()
  const guards: Array<(exec: any) => any> = [];
  const listeners = new Map<string, (...args: any[]) => any>();
  const provided = new Map<string, unknown>();
  const tools03 = {
    guard: (fn: (exec: any) => any) => guards.push(fn),
    getAll: (_scope?: unknown) => [{ name: 'mcp__crossnode__workspace_info' }, { name: 'todo_write' }],
  };
  const ctx03 = {
    get: (key: string) => key === 'tools' ? tools03 : key === 'loader' ? { await: async () => {} } : undefined,
    on: (ev: string, fn: (...args: any[]) => any) => listeners.set(ev, fn),
    provide: (k: string, v: unknown) => provided.set(k, v),
  };
  assert.doesNotThrow(() => mod.apply(ctx03));
  assert.ok(provided.has('crossnodeGuard'));
  assert.equal(guards[0]({ name: 'mcp__crossnode__workspace_info' }), undefined);
  assert.equal(guards[0]({ name: 'todo_write' }), undefined);
  assert.ok(typeof guards[0]({ name: 'bash' }) === 'string');
  const preStep = listeners.get('agent/pre-step');
  assert.ok(preStep);
  let nextCalled = false;
  await preStep!({ agent: {} }, () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  // Bidirectional check: an unauthorized native tool alongside todo_write is still rejected by pre-step
  const pollutedTools = {
    guard: () => {},
    getAll: (_scope?: unknown) => [{ name: 'mcp__crossnode__workspace_info' }, { name: 'todo_write' }, { name: 'bash' }],
  };
  const pollutedListeners = new Map<string, (...args: any[]) => any>();
  mod.apply({
    get: (key: string) => key === 'tools' ? pollutedTools : key === 'loader' ? { await: async () => {} } : undefined,
    on: (ev: string, fn: (...args: any[]) => any) => pollutedListeners.set(ev, fn),
    provide: () => {},
  });
  await assert.rejects(
    () => pollutedListeners.get('agent/pre-step')!({ agent: {} }, () => {}),
    /The required Crossnode-only tool set is unavailable/,
  );

  // Bootstrap includes both overlays and overlayPaths
  const bootSrc = dshProfileBootstrapSource({
    cli: '/x/bin.js', installAnchor: '/x/package.json',
    appBoot: 'file:///a', cmdline: 'file:///b', environment: 'file:///c', proxy: 'file:///d',
  });
  assert.ok(bootSrc.includes('overlays:[]') && bootSrc.includes('overlayPaths:[]'));
});

test('classifyDshStderr and runtimeFailure produce safe versioned diagnostics without leaking raw stderr', () => {
  const c1 = classifyDshStderr('EntryValidationError: mode Removed. Mount a native or PTC root tool registry instead. Bearer sk-secret-123');
  assert.equal(c1.code, 'DSH_PROFILE_INCOMPATIBLE');
  assert.equal(c1.module_id, '@deepseek-ai/dsh-tools');

  const c2 = classifyDshStderr('Error: This DSH version has no compatible Crossnode executor guard.');
  assert.equal(c2.code, 'DSH_PROFILE_INCOMPATIBLE');
  assert.equal(c2.module_id, 'crossnode-tool-guard');

  const transportErr = new DshTransportError(1, null, false, {
    code: 'DSH_PROFILE_INCOMPATIBLE',
    reason: 'plugin_interface_incompatible',
    moduleId: '@deepseek-ai/dsh-tools',
    submissionState: 'not_submitted',
    diagnostic: {
      version: 1,
      provider: 'dsh',
      phase: 'initializing_agent',
      underlying_code: 'DSH_PROFILE_INCOMPATIBLE',
      reason: 'plugin_interface_incompatible',
      dsh_version: '0.3.0-rc.2',
      node_version: '24.19.0',
      required_node_range: '^24.22.3 || >=26.13.1',
      supported_range: '0.2.2 - 0.3.0-rc.4',
      compatibility: 'incompatible',
      adapter_recipe: 'dsh-0.3',
      launch_mode: 'embedded_sdk',
      module_id: '@deepseek-ai/dsh-tools',
      exit_code: 1,
      exit_signal: null,
      submission_state: 'not_submitted',
    },
  });
  const dshDiag = dshFailureDiagnostic(transportErr);
  assert.equal(dshDiag?.underlying_code, 'DSH_PROFILE_INCOMPATIBLE');
  assert.equal(dshDiag?.diagnostic?.submission_state, 'not_submitted');
  assert.ok(dshDiag?.diagnostic?.diagnostic_id?.startsWith('diag_'));

  const failure = runtimeFailure(transportErr, {
    code: 'PERSISTENT_RUNTIME_FAILED',
    provider: 'dsh',
    phase: 'initializing_agent',
  });
  assert.equal(failure.underlying_code, 'DSH_PROFILE_INCOMPATIBLE');
  const parsed = parseRuntimeDiagnostic((failure as any).diagnostic);
  assert.ok(parsed);
  assert.equal(parsed?.submission_state, 'not_submitted');
  assert.equal(parsed?.module_id, '@deepseek-ai/dsh-tools');
  assert.equal(JSON.stringify(failure).includes('sk-secret-123'), false);
  const rebuilt = runtimeFailure({
    code: 'DSH_PROFILE_INCOMPATIBLE', prompt_receipt_confirmed: false, reason: 'Bearer sk-secret-123',
    diagnostic: { ...parsed, module_id: 'C:\\private\\file', reason: 'Bearer sk-secret-123', compatibility: 'compatible' },
  }, { code: 'PERSISTENT_RUNTIME_FAILED', provider: 'dsh', phase: 'initializing_agent' });
  assert.doesNotMatch(JSON.stringify(rebuilt), /private|sk-secret-123/);
  assert.equal(rebuilt.diagnostic?.compatibility, 'incompatible');
  assert.equal(rebuilt.diagnostic?.submission_state, 'not_submitted');
  assert.equal(rebuilt.diagnostic?.diagnostic_id, parsed.diagnostic_id);
});

test('preflightDshRuntime completes handshake with zero model calls and reports failure diagnostics on plugin exit', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-dsh-preflight-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const mcpConfig = path.join(dir, 'mcp.json');
  await fs.writeFile(mcpConfig, JSON.stringify({
    mcpServers: {
      crossnode: { command: process.execPath, args: ['-e', ''], env: { CROSSNODE_BRIDGE_CONFIG: path.join(dir, 'bridge.json') } },
    },
  }));

  // 1) Healthy fake DSH that responds to initialize + safety + shutdown (fails if session/prompt is ever called)
  const okScript = path.join(dir, 'fake-dsh-ok.mjs');
  await fs.writeFile(okScript, `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', line => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.3.0-rc.2' } } }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'crossnode.safety', params: { version: 1, executor_guard: true, native_permissions: false, ready: true, tools: ['mcp__crossnode__workspace_info', 'todo_write'] } }) + '\\n');
      } else if (msg.method === 'shutdown') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
        process.exit(0);
      } else if (msg.method === 'session/prompt' || msg.method === 'session/query') {
        process.exit(99);
      }
    });
  `);
  const okRes = await preflightDshRuntime({
    executable: process.execPath,
    executableArgs: [okScript],
    cwd: dir,
    dsh: { home: path.join(dir, 'home-ok'), profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    mcpConfig,
    signal: AbortSignal.timeout(10000),
    stderr: () => {},
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.diagnostic.compatibility, 'compatible');
  assert.equal(okRes.diagnostic.submission_state, 'not_submitted');
  await assert.rejects(fs.stat(path.join(dir, 'home-ok')), { code: 'ENOENT' });

  // Bidirectional safety check: unauthorized native tool in crossnode.safety fails preflight with SCOPE_DENIED
  const unguardedScript = path.join(dir, 'fake-dsh-unguarded.mjs');
  await fs.writeFile(unguardedScript, `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', line => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.2.2-rc.5' } } }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'crossnode.safety', params: { version: 1, executor_guard: true, native_permissions: false, ready: true, tools: ['mcp__crossnode__workspace_info', 'todo_write', 'bash'] } }) + '\\n');
      } else if (msg.method === 'shutdown') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
        process.exit(0);
      }
    });
  `);
  const unguardedRes = await preflightDshRuntime({
    executable: process.execPath,
    executableArgs: [unguardedScript],
    cwd: dir,
    dsh: { home: path.join(dir, 'home-unguarded'), profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    mcpConfig,
    signal: AbortSignal.timeout(10000),
    stderr: () => {},
  });
  assert.equal(unguardedRes.ok, false);
  assert.equal(unguardedRes.diagnostic.underlying_code, 'SCOPE_DENIED');

  // 2) Failing fake DSH simulating DSH 0.3 plugin incompatibility stderr + exit 1
  const failScript = path.join(dir, 'fake-dsh-fail.mjs');
  await fs.writeFile(failScript, `
    process.stderr.write('EntryValidationError: mode Removed. Mount a native or PTC root tool registry instead. SECRET_TOKEN_XYZ\\n');
    process.exit(1);
  `);
  const failRes = await preflightDshRuntime({
    executable: process.execPath,
    executableArgs: [failScript],
    cwd: dir,
    dsh: { home: path.join(dir, 'home-fail'), profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    mcpConfig,
    signal: AbortSignal.timeout(10000),
    stderr: () => {},
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.diagnostic.underlying_code, 'DSH_PROFILE_INCOMPATIBLE');
  assert.equal(failRes.diagnostic.module_id, '@deepseek-ai/dsh-tools');
  assert.equal(failRes.diagnostic.submission_state, 'not_submitted');
  assert.equal(JSON.stringify(failRes).includes('SECRET_TOKEN_XYZ'), false);
  await assert.rejects(fs.stat(path.join(dir, 'home-fail')), { code: 'ENOENT' });
  const lateExit = path.join(dir, 'late-exit.mjs');
  await fs.writeFile(lateExit, `
    import { once } from 'node:events';
    await once(process.stdin, 'data');
    process.stdout.write(JSON.stringify({ jsonrpc:'2.0', id:1, result:{ serverInfo:{ name:'deepseek-harness-sdk-runtime' } } }) + '\\n');
    process.stderr.write('x'.repeat(20000) + ' EntryValidationError: mode Removed. Mount a native or PTC root tool registry instead.');
    process.exitCode = 17;
    process.stdin.pause();
  `);
  const late = await preflightDshRuntime({ executable: process.execPath, executableArgs: [lateExit], cwd: dir,
    dsh: { home: path.join(dir, 'home-late'), profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    mcpConfig, signal: AbortSignal.timeout(10000), stderr() {} });
  assert.equal(late.ok, false);
  assert.equal(late.diagnostic.exit_code, 17);
  assert.equal(late.diagnostic.underlying_code, 'DSH_PROFILE_INCOMPATIBLE');
});

for (const boundary of ['before', 'dispatched', 'confirmed'] as const) {
  test(`DSH command followed by failure ${boundary}: submission evidence is scoped to the current turn`, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-dsh-turn-'));
    const script = path.join(dir, 'sdk.mjs'), mcpConfig = path.join(dir, 'mcp.json');
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: { crossnode: {
      command: process.execPath, args: [], env: { CROSSNODE_BRIDGE_CONFIG: path.join(dir, 'bridge.json') },
    } } }));
    await fs.writeFile(script, `
      import { createInterface } from 'node:readline';
      const send = value => process.stdout.write(JSON.stringify({ jsonrpc:'2.0', ...value }) + '\\n');
      let turn = 0;
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (method === 'initialize') {
          send({ method:'crossnode.safety', params:{version:1, executor_guard:true, ready:true, tools:['mcp__crossnode__workspace_info']} });
          send({ id, result:{ serverInfo:{name:'deepseek-harness-sdk-runtime'}, crossnodeControls:{version:1,query:true,plan:true} } });
        } else if (method === 'crossnode/setMode') {
          if (++turn === 2 && '${boundary}' === 'before') send({ id, error:{code:-32602} });
          else send({ id, result:{ mode: params.mode } });
        } else if (method === 'session/query' && turn === 1) {
          send({ id, result:{ kind:'command', execution:{ commandId:'c', result:{kind:'success'} } } });
          send({ method:'session.query.completed', params:{sessionId:params.sessionId,commandId:'c',finishReason:'completed',finalResponse:'Done'} });
        } else if (method === 'session/query' && '${boundary}' === 'confirmed') {
          send({ id, result:{ kind:'prompt', messageId:'accepted' } });
        } else if (method === 'shutdown') { send({ id, result:{} }); break; }
        else send({ id, error:{code:-32603} });
      }
    `);
    const signal = AbortSignal.timeout(10000);
    const runtime = await createDshRuntime({ executable: process.execPath, executableArgs: [script], cwd: dir, model: 'fixture',
      dsh: { home: path.join(dir, 'home'), profile: 'crossnode', provider: 'deepseek-official', patches: [] },
      mcpConfig, signal, stderr() {} });
    t.after(() => runtime.close());
    const turn = { signal, emit() {} };
    assert.equal((await runtime.prompt({ ...turn, prompt: '/compact' })).status, 'completed');
    await assert.rejects(runtime.prompt({ ...turn, prompt: 'second' }), error => {
      const diag = dshFailureDiagnostic(error)?.diagnostic;
      assert.equal(diag?.submission_state, boundary === 'before' ? 'not_submitted' : boundary === 'confirmed' ? 'confirmed' : 'unknown');
      assert.equal(diag?.phase, boundary === 'confirmed' ? 'waiting_model' : 'submitting_message');
      return true;
    });
  });
}
