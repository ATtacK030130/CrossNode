import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createFixture } from './fixture.ts';

if (process.platform !== 'darwin') throw new Error('Run the packaged Mac smoke check on macOS.');
const i = process.argv.indexOf('--package-dir');
if (i < 0 || !process.argv[i + 1]) throw new Error('Use --package-dir <build:macos output>.');
const packageDirectory = path.resolve(process.argv[i + 1]);
const build = JSON.parse(await fs.readFile(path.join(packageDirectory, 'build-report.json'), 'utf8'));
assert.equal(build.experimental, true);
assert.equal(build.notarized, false);
assert.equal(build.updates_enabled, false);
assert.equal(path.basename(build.archive), build.archive);
const archive = path.join(packageDirectory, build.archive);
const bytes = await fs.readFile(archive);
assert.equal(bytes.length, build.bytes);
assert.equal(createHash('sha256').update(bytes).digest('hex'), build.sha256);
const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'crossnode-macos-package-'));
const relocated = path.join(base, 'A path with spaces', 'Crossnode.app');
await fs.mkdir(path.dirname(relocated), { recursive: true });
await promisify(execFile)('/usr/bin/ditto', ['-x', '-k', archive, path.dirname(relocated)]);
assert.equal((await fs.stat(relocated)).isDirectory(), true);
await promisify(execFile)('/usr/bin/codesign', ['--verify', '--deep', '--strict', relocated]);
const fixture = await createFixture(path.join(base, 'fixture'));
const privateHome = path.join(base, 'home');
await fs.mkdir(privateHome, { mode: 0o700 });
const state = path.join(privateHome, 'Library/Application Support/CrossnodeWorkstation/installed/stable');
const nativeReport = path.join(state + '.control', 'desktop-smoke.json');
const environment = { ...process.env, HOME: privateHome, NODE_OPTIONS: '', NODE_PATH: '' };
for (const key of Object.keys(environment)) if (key.startsWith('CROSSNODE_')) delete (environment as NodeJS.ProcessEnv)[key];
let output = '';
const child = spawn(path.join(relocated, 'Contents/MacOS/crossnode-desktop'), ['--smoke', '--config', fixture.hostFile], {
  cwd: base, env: environment, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', bytes => { output += bytes.toString(); });
child.stderr.on('data', bytes => { output += bytes.toString(); });
const code = await new Promise<number | null>((resolve, reject) => {
  const timer = setTimeout(() => {
    if (child.pid && child.exitCode === null) try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    reject(new Error('The relocated Mac app did not complete its native smoke check in 90 seconds.'));
  }, 90000);
  child.once('error', error => { clearTimeout(timer); reject(error); });
  child.once('close', value => { clearTimeout(timer); resolve(value); });
}).catch(async error => {
  await fs.writeFile(path.join(base, 'smoke.log'), output);
  throw error;
});
await fs.writeFile(path.join(base, 'smoke.log'), output);
assert.equal(code, 0, 'Native app failure; inspect ' + path.join(base, 'smoke.log'));
const report = JSON.parse(await fs.readFile(nativeReport, 'utf8'));
assert.equal(report.native_window_created, true);
assert.equal(report.webview_page_loaded, true);
for (const name of ['host.lock', 'ready.json', 'workbench-launch.json', 'workbench-runtime/host.lock'])
  assert.equal(await fs.stat(path.join(fixture.state, name)).then(() => true, () => false), false, name + ' remained after exit');
const evidence = path.resolve('.scratch/macos-acceptance');
await fs.mkdir(evidence, { recursive: true });
await fs.writeFile(path.join(evidence, 'packaged-' + process.arch + '.json'), JSON.stringify({
  ...report, passed: true, relocated_path_with_spaces: true, code_signing_verified: true,
  archive_extracted: true, archive_sha256: build.sha256,
  isolated_home: true, host_locks_removed: true, native_exit_code: code, fixture: base,
}, null, 2));
console.log(JSON.stringify({ passed: true, platform: process.platform, architecture: process.arch, fixture: base }));
