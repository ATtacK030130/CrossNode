import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import { prepareAntigravityCrossnodeHook } from '../packages/agent-host/src/antigravity-subagents.ts';

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return dir;
}

function runHook(hookScript: string, toolCall: { name: string; args?: Record<string, unknown> }) {
  const res = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({ toolCall }),
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(res.status, 0, `hook exited with ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim()) as { decision: string; reason?: string };
}

test('Antigravity PreToolUse hook allows update_steps and truncated step output spill reads while denying other local files', async (t) => {
  const dir = await tempDir(t, 'crossnode-agy-p0-');
  const runtimeDir = path.join(dir, 'runtime');
  const brainRoot = path.join(dir, 'appdata', 'brain');
  const spillFile = path.join(
    brainRoot,
    'ff7397ae-1cdd-4ced-858c-62dae4e1bed1',
    '.system_generated',
    'steps',
    '42',
    'output.txt',
  );
  const transcriptFile = path.join(
    brainRoot,
    'ff7397ae-1cdd-4ced-858c-62dae4e1bed1',
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  const arbitraryFile = path.join(dir, 'secret.txt');

  await fs.mkdir(runtimeDir, { recursive: true });
  await fs.mkdir(path.dirname(spillFile), { recursive: true });
  await fs.mkdir(path.dirname(transcriptFile), { recursive: true });
  await fs.writeFile(spillFile, 'truncated full output\n', 'utf8');
  await fs.writeFile(transcriptFile, '{}\n', 'utf8');
  await fs.writeFile(arbitraryFile, 'secret\n', 'utf8');

  const { hookScript } = await prepareAntigravityCrossnodeHook(runtimeDir, ['crossnode'], {
    brainRoot,
  });

  // update_steps is safe UI checklist -> allowed in normal mode
  assert.equal(runHook(hookScript, { name: 'update_steps', args: { steps: [] } }).decision, 'allow');

  // truncated step output spill file -> auto_approve
  assert.equal(
    runHook(hookScript, { name: 'read_file', args: { Path: spillFile } }).decision,
    'auto_approve',
  );

  // transcripts and arbitrary local files remain denied
  assert.equal(
    runHook(hookScript, { name: 'read_file', args: { Path: transcriptFile } }).decision,
    'deny',
  );
  assert.equal(
    runHook(hookScript, { name: 'read_file', args: { Path: arbitraryFile } }).decision,
    'deny',
  );

  // path traversal attempt remains denied
  const traversalPath = path.join(
    brainRoot,
    'ff7397ae-1cdd-4ced-858c-62dae4e1bed1',
    '.system_generated',
    'steps',
    '42',
    '..',
    '..',
    'logs',
    'transcript.jsonl',
  );
  assert.equal(
    runHook(hookScript, { name: 'read_file', args: { Path: traversalPath } }).decision,
    'deny',
  );

  // Swarm worker mode still permits update_steps
  const workerRuntimeDir = path.join(dir, 'worker-runtime');
  await fs.mkdir(workerRuntimeDir, { recursive: true });
  const workerHook = await prepareAntigravityCrossnodeHook(workerRuntimeDir, ['crossnode'], {
    brainRoot,
    swarm: {
      role: 'worker',
      depth: 1,
      unattended: true,
      worktree_jailed_writes: false,
    },
  });
  assert.equal(
    runHook(workerHook.hookScript, { name: 'update_steps', args: { steps: [] } }).decision,
    'allow',
  );
});
