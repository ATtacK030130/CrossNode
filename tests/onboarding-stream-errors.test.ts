import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const remoteModule = new URL('../packages/coordinator/src/onboarding-remote.ts', import.meta.url).href;

/** A separate Node process is intentional: an unhandled late stream error must
 * fail the test as a process crash, not be hidden by an uncaughtException hook. */
async function runStreamScenario(scenario: 'timeout' | 'cancel' | 'transport' | 'progress') {
  const source = `
    import { EventEmitter } from 'node:events';
    import { remoteFile } from ${JSON.stringify(remoteModule)};
    const scenario = ${JSON.stringify(scenario)};
    const abort = new AbortController();
    const progress = [];
    let opened;
    const ready = new Promise(resolve => { opened = resolve; });
    class RemoteRead extends EventEmitter {
      destroyed = false;
      destroyCalls = 0;
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.destroyCalls++;
        // ssh2 can fail several pending requests while its channel is closing.
        // The first error must not consume the only remaining error listener.
        queueMicrotask(() => {
          this.emit('error', new Error('No response from server'));
          queueMicrotask(() => {
            this.emit('error', new Error('No response from server (late close)'));
            this.emit('data', Buffer.from('late data must not count'));
            this.emit('close');
          });
        });
      }
    }
    const stream = new RemoteRead();
    const sftp = {
      lstat(_filename, callback) { callback(null, { mode: 0o100600, size: scenario === 'progress' ? 10 : 64 }); },
      createReadStream() { opened(); return stream; },
      readFile() { throw new Error('Expected the progress-aware stream path'); },
    };
    const reading = remoteFile(sftp, '/owned/runtime/component.mjs', abort.signal, 128,
      scenario === 'progress' ? 80 : 35, (done, total) => progress.push([done, total]));
    // Attach rejection handling immediately, before inducing the failure.
    const outcome = reading.then(bytes => ({ status: 'resolved', bytes: bytes.length }),
      error => ({ status: 'rejected', code: error.code, message: error.message }));
    await ready;
    const started = performance.now();
    let timer;
    if (scenario === 'progress') {
      let count = 0;
      timer = setInterval(() => {
        stream.emit('data', Buffer.from('x'));
        if (++count === 10) { clearInterval(timer); stream.emit('end'); }
      }, 15);
    } else {
      stream.emit('data', Buffer.from('x'));
      if (scenario === 'cancel') abort.abort();
      if (scenario === 'transport') stream.emit('error', Object.assign(new Error('First transport error'), { code: 'REMOTE_DROP' }));
    }
    const result = await outcome;
    clearInterval(timer);
    const beforeLate = progress.length;
    await new Promise(resolve => setTimeout(resolve, 20));
    console.log(JSON.stringify({ result, progress, beforeLate, destroyed: stream.destroyed,
      destroyCalls: stream.destroyCalls, elapsed: performance.now() - started }));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    windowsHide: true,
    timeout: 4000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', text => { stdout += text; });
  child.stderr.on('data', text => { stderr += text; });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  assert.equal(code, 0, `Stream scenario ${scenario} crashed instead of reporting its outcome:\n${stderr}`);
  assert.equal(stderr, '');
  return JSON.parse(stdout.trim()) as {
    result: { status: string; code?: string; bytes?: number; message?: string };
    progress: Array<[number, number]>; beforeLate: number; destroyed: boolean; destroyCalls: number; elapsed: number;
  };
}

for (const [scenario, code] of [
  ['timeout', 'ONBOARDING_TIMEOUT'], ['cancel', 'ONBOARDING_CANCELLED'], ['transport', 'REMOTE_DROP'],
] as const) {
  test(`remote verification ${scenario} remains an operation failure after repeated late SSH stream errors`, { timeout: 5000 }, async () => {
    const evidence = await runStreamScenario(scenario);
    assert.equal(evidence.result.status, 'rejected');
    assert.equal(evidence.result.code, code);
    assert.equal(evidence.destroyed, true);
    assert.equal(evidence.destroyCalls, 1);
    assert.equal(evidence.progress.length, evidence.beforeLate, 'late data cannot advance progress');
    assert.deepEqual(evidence.progress, [[0, 64], [1, 64]]);
  });
}

test('remote verification keeps a progressing transfer alive beyond the idle timeout and closes cleanly', { timeout: 5000 }, async () => {
  const evidence = await runStreamScenario('progress');
  assert.equal(evidence.result.status, 'resolved');
  assert.equal(evidence.result.bytes, 10);
  assert.ok(evidence.elapsed > 80, 'the whole transfer intentionally exceeds the idle deadline');
  assert.deepEqual(evidence.progress.map(([bytes]) => bytes), Array.from({ length: 11 }, (_, i) => i));
  assert.equal(evidence.destroyed, true);
  assert.equal(evidence.destroyCalls, 1);
  assert.equal(evidence.progress.length, evidence.beforeLate);
});
