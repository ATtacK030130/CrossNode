import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

// Include the dependency-free remote harness in the repository's *.test.ts suite.
test('model catalog execution-node compatibility harness', { timeout: 60000 }, async () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const { stdout } = await promisify(execFile)(process.execPath, ['--test', '--test-reporter=tap',
    fileURLToPath(new URL('./model-catalog-runner-update.test.mjs', import.meta.url))],
  { env, timeout: 55000, maxBuffer: 1024 * 1024, windowsHide: true });
  assert.match(stdout, /# tests 3\b/);
  assert.match(stdout, /# fail 0\b/);
});
