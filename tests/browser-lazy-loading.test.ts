import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
for (const mode of ['idle', 'stream-cancel']) {
  test(`Browser engine is loaded on demand and cancelled startup cannot open a page: ${mode}`, { timeout: 20000 }, async () => {
    const { stdout } = await run(process.execPath, [fileURLToPath(new URL('./fixtures/lazy-browser-import.ts', import.meta.url)), mode], {
      windowsHide: true, timeout: 18000,
    });
    assert.deepEqual(JSON.parse(stdout), { mode, imports: mode === 'idle' ? 0 : 1, launches: 0 });
  });
}
