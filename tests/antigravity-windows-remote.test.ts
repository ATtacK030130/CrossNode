import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readAntigravityQuota } from '../packages/agent-host/src/quota-antigravity.ts';

async function listQuotaTempDirs(): Promise<Set<string>> {
  const names = await fs.readdir(os.tmpdir());
  return new Set(names.filter((name) => name.startsWith('crossnode-agy-quota-')));
}

test('readAntigravityQuota awaits child termination before removing temp dir (no Windows EBUSY leak)',
  { skip: process.platform !== 'win32', timeout: 25000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-quota-test-'));
    t.after(() => fs.rm(workDir, { recursive: true, force: true }).catch(() => {}));

    // Fake CLI that writes an interactive auth prompt and keeps running (holding cwd) until killed.
    const fakeAuthPromptScript = path.join(workDir, 'fake-auth-prompt.mjs');
    await fs.writeFile(
      fakeAuthPromptScript,
      `process.stdout.write('Open this link in a browser to log in\\n');
setInterval(() => {}, 1000);
`,
    );

    // Fake CLI that hangs silently until timeout/abort while holding cwd.
    const fakeHangScript = path.join(workDir, 'fake-hang.mjs');
    await fs.writeFile(fakeHangScript, 'setInterval(() => {}, 1000);\n');

    const before = await listQuotaTempDirs();

    const authResult = await readAntigravityQuota({
      executable: process.execPath,
      executable_args: [fakeAuthPromptScript],
      runtime: { web_search: 'disabled', environment_keys: [] },
      timeout_ms: 5000,
      verifyAuth: async () => 'available',
    });
    assert.equal(authResult.update.quota.reason, 'auth_required');

    const afterAuth = await listQuotaTempDirs();
    const leakedAfterAuth = [...afterAuth].filter((name) => !before.has(name));
    assert.deepEqual(leakedAfterAuth, [], 'auth-prompt abort must not leak crossnode-agy-quota-* dir');

    const abortController = new AbortController();
    setTimeout(() => abortController.abort(), 300);
    const abortedResult = await readAntigravityQuota(
      {
        executable: process.execPath,
        executable_args: [fakeHangScript],
        runtime: { web_search: 'disabled', environment_keys: [] },
        timeout_ms: 35000,
        verifyAuth: async () => 'available',
      },
      abortController.signal,
    );
    assert.equal(abortedResult.update.quota.reason, 'read_failed');

    const afterAbort = await listQuotaTempDirs();
    const leakedAfterAbort = [...afterAbort].filter((name) => !before.has(name));
    assert.deepEqual(leakedAfterAbort, [], 'aborted quota read must not leak crossnode-agy-quota-* dir');
  });

test('agent-test-runner prepares default ~/.gemini before nativeAgentEnvironment, but rejects nonexistent explicit gemini_dir',
  { skip: process.platform !== 'win32', timeout: 25000 }, async (t) => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-first-run-'));
    t.after(() => fs.rm(workDir, { recursive: true, force: true }).catch(() => {}));

    const runnerPath = path.resolve('packages/agent-host/src/agent-test-runner.ts');
    const fakeExe = path.join(workDir, 'fake-agy.cmd');
    await fs.writeFile(fakeExe, '@echo off\r\nexit /b 1\r\n');

    const runTestRunner = async (
      homeDir: string,
      nativeConfig: { kind: 'antigravity'; gemini_dir?: string; app_data_dir?: string },
    ) => {
      const caseDir = path.join(workDir, 'case-' + randomUUID());
      await fs.mkdir(caseDir, { recursive: true });
      const inputFile = path.join(caseDir, 'input.json');
      await fs.writeFile(
        inputFile,
        JSON.stringify({
          profile: {
            id: 'agy-test',
            name: 'Antigravity Test',
            provider: 'antigravity',
            node_id: 'local',
            executable: fakeExe,
            executable_args: [],
            environment_keys: [],
            web_search: 'disabled',
            native_config: nativeConfig,
          },
          nonce: 'a'.repeat(32),
          timeout_ms: 10000,
          monitor_stdin: false,
        }),
      );
      const child = spawn(
        process.execPath,
        ['--experimental-strip-types', runnerPath, inputFile],
        {
          cwd: caseDir,
          env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let stdout = '';
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      await new Promise<void>((resolve) => child.once('close', () => resolve()));
      const lines = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      return lines.find((line) => line.kind === 'agent_test.result');
    };

    // Case 1: Clean home with NO ~/.gemini yet -> default namespace must be prepared first,
    // so nativeAgentEnvironment succeeds instead of failing NATIVE_CONFIG_UNAVAILABLE.
    const cleanHome = path.join(workDir, 'clean-home');
    await fs.mkdir(cleanHome, { recursive: true });
    const cleanResult = await runTestRunner(cleanHome, { kind: 'antigravity', app_data_dir: 'crossnode' });
    assert.ok(cleanResult, 'expected agent_test.result frame');
    assert.notEqual(cleanResult.reason, 'NATIVE_CONFIG_UNAVAILABLE');
    const policyFile = path.join(cleanHome, '.gemini', 'crossnode', 'settings.json');
    const policy = JSON.parse(await fs.readFile(policyFile, 'utf8'));
    assert.equal(policy.toolPermission, 'always-proceed');
    assert.ok(policy.permissions.deny.includes('command(*)'));

    // Case 2: Explicit nonexistent gemini_dir -> must still fail NATIVE_CONFIG_UNAVAILABLE
    // without creating the custom directory.
    const missingCustomDir = path.join(workDir, 'does-not-exist-gemini');
    const customResult = await runTestRunner(cleanHome, {
      kind: 'antigravity',
      gemini_dir: missingCustomDir,
      app_data_dir: 'crossnode',
    });
    assert.ok(customResult, 'expected agent_test.result frame');
    assert.equal(customResult.reason, 'NATIVE_CONFIG_UNAVAILABLE');
    await assert.rejects(() => fs.stat(missingCustomDir));
  });
