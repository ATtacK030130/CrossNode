import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = path.join(root, '.crossnode', 'verification-' + Date.now());
await fs.mkdir(directory, { recursive: true });
const checks = [
  { name: 'native-build', args: ['scripts/build-native.ts'] },
  { name: 'workbench-build', args: ['scripts/build-workbench.ts'] },
  { name: 'api-contracts', args: ['scripts/export-api.ts'] },
  { name: 'remote-bundle', args: ['scripts/build-remote.ts'] },
  { name: 'typecheck', args: ['node_modules/typescript/bin/tsc', '--noEmit'] },
  {
    name: 'tests',
    args: ['--test', '--test-reporter=tap', '--test-concurrency=1', 'tests/*.test.ts'],
  },
  { name: 'mcp-demo', args: ['scripts/demo.ts'] },
];
const results = [];
for (const check of checks) {
  const output = await fs.open(path.join(directory, check.name + '.log'), 'wx', 0o600);
  let summary = '';
  const start = Date.now();
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, check.args, {
      cwd: root,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let pending = Promise.resolve();
    const collect = (chunk: Buffer) => {
      summary = (summary + chunk.toString()).slice(-6000);
      pending = pending.then(async () => {
        await output.write(chunk);
      });
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', reject);
    child.once('close', (code) => {
      void pending.then(() => resolve(code), reject);
    });
  });
  await output.close();
  const result = {
    name: check.name,
    exit_code: code,
    duration_ms: Date.now() - start,
    log: path.join(directory, check.name + '.log'),
    tests: check.name === 'tests' ? Number(summary.match(/# tests (\d+)/)?.[1] ?? 0) : undefined,
    passed: check.name === 'tests' ? Number(summary.match(/# pass (\d+)/)?.[1] ?? 0) : undefined,
  };
  results.push(result);
  console.log(JSON.stringify(result));
  if (code !== 0) {
    console.error(summary);
    process.exitCode = 1;
    break;
  }
}
const report = {
  status:
    results.length === checks.length && results.every((check) => check.exit_code === 0)
      ? 'passed'
      : 'failed',
  node: process.version,
  platform: process.platform,
  at: new Date().toISOString(),
  checks: results,
  model_called: false,
  remote_verified: false,
};
await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
await fs.writeFile(
  path.join(root, '.crossnode', 'latest-verification.json'),
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify({ status: report.status, report: path.join(directory, 'report.json') }));
