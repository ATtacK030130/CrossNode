import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  DSH_DESKTOP_BUNDLE,
  DSH_DESKTOP_RESULT,
  type DshDesktopLauncher,
} from '../packages/agent-host/src/dsh-desktop.ts';
import {
  readDshDesktop,
  readDshDesktopRunnerSource,
} from '../packages/agent-host/src/dsh-desktop-reader.ts';

const exec = promisify(execFile);
const runner = fileURLToPath(
  new URL('../packages/agent-host/src/dsh-desktop-runner.ts', import.meta.url),
);

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-desktop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  // The fixture uses a directory in place of the ASAR so the reader also runs under Node.
  const archive = path.join(root, 'app.asar');
  const pkg = path.join(archive, 'dsh');
  const installAnchor = path.join(pkg, 'package.json');
  const cli = path.join(pkg, 'custom', 'entry.mjs');
  const home = path.join(root, 'home');
  const profile = 'web';
  const directory = path.join(home, 'profiles', profile);
  const yaml = path.join(directory, 'cordis.yml');
  const desktop: DshDesktopLauncher = {
    root,
    executable: path.join(root, 'dsh'),
    electron: process.execPath,
    archive,
    installAnchor,
  };
  await fs.mkdir(path.dirname(cli), { recursive: true });
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    installAnchor,
    JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: './custom/entry.mjs' } }),
  );
  await fs.writeFile(cli, '');
  const writeProfile = (model: string) =>
    fs.writeFile(
      yaml,
      `- name: '@deepseek-ai/dsh-agent-default-model'\n  config: { model: ${model} }\n`,
    );
  await writeProfile('fixture-model');
  const profileRequest = { kind: 'profile', home, profile } as const;
  const controlsRequest = { kind: 'controls' } as const;
  const installControls = async (query = true) => {
    for (const id of [
      'sdk-jsonrpc-server',
      'sdk-protocol',
      'llm',
      'token-meter',
      'compaction-basic',
      'plan-mode',
      'permission-presets',
      'goal',
      'goal-round-driver',
      'command-goal',
      'tool-goal',
    ]) {
      const dir = path.join(path.dirname(cli), 'node_modules', '@deepseek-ai', 'dsh-' + id);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({ type: 'module', exports: './index.js' }),
      );
      await fs.writeFile(
        path.join(dir, 'index.js'),
        id === 'sdk-jsonrpc-server'
          ? `console.log('${DSH_DESKTOP_RESULT}obsolete frame'); process.stdout.write('vendor stdout without newline');
          process.on('beforeExit', () => console.log('trailing vendor stdout'));
          export class HarnessSdkJsonRpcServer { ${query ? 'query() {}' : ''} }`
          : 'export default {};',
      );
    }
  };
  return {
    desktop,
    root,
    profileRequest,
    controlsRequest,
    yaml,
    writeProfile,
    installControls,
    installAnchor,
    directory,
  };
}

test('the desktop runner emits a framed profile and resolves controls using the declared CLI', async (t) => {
  const f = await fixture(t);
  const { stdout } = await exec(process.execPath, [
    runner,
    JSON.stringify({ ...f.profileRequest, installAnchor: f.installAnchor }),
  ]);
  const frame = stdout.split('\n').find((line) => line.startsWith(DSH_DESKTOP_RESULT))!;
  const result = JSON.parse(frame.slice(DSH_DESKTOP_RESULT.length));
  assert.equal(result.ok, true);
  assert.equal(result.data.defaults.model, 'fixture-model');
  assert.match(result.data.source_hash, /^[a-f0-9]{64}$/);
  assert.equal(await readDshDesktop(f.desktop, f.controlsRequest), null);
  await f.installControls();
  // Replace the archive identity as an installed app update would.
  await fs.utimes(f.desktop.archive, new Date(10_000), new Date(10_000));
  const controls = await readDshDesktop(f.desktop, f.controlsRequest);
  assert.equal(controls?.nativeStateVerified, true);
  assert.ok(controls?.nativeState?.plan.includes(path.join('custom', 'node_modules')));
  await f.installControls(false);
  await fs.utimes(f.desktop.archive, new Date(20_000), new Date(20_000));
  const olderControls = await readDshDesktop(f.desktop, f.controlsRequest);
  assert.equal(olderControls?.nativeStateVerified, true);
  assert.equal(olderControls.nativeState, undefined);
});

test('the desktop reader preserves known error codes and safe messages', async (t) => {
  const f = await fixture(t);
  await assert.rejects(readDshDesktop(f.desktop, { ...f.profileRequest, profile: '../private' }), {
    code: 'INVALID_CONFIG',
    message: 'Use an absolute DSH home and a valid profile name.',
  });
  await fs.writeFile(f.yaml, 'apiKey: ["private-yaml-value"');
  await assert.rejects(readDshDesktop(f.desktop, f.profileRequest), {
    code: 'NATIVE_CONFIG_INVALID',
    message: 'The native configuration cannot be parsed safely.',
  });
  await fs.writeFile(f.yaml, 'enabled: true');
  await assert.rejects(readDshDesktop(f.desktop, f.profileRequest), {
    code: 'NATIVE_CONFIG_UNSUPPORTED',
    message: 'This DSH profile format is not supported.',
  });
  await fs.rm(f.yaml);
  await fs.writeFile(
    path.join(f.directory, 'package.json'),
    JSON.stringify({
      dsh: { profile: { bundles: ['@fixture/missing-bundle'] } },
    }),
  );
  await assert.rejects(readDshDesktop(f.desktop, f.profileRequest), {
    code: 'NATIVE_CONFIG_UNAVAILABLE',
    message: 'Declared DSH bundle "@fixture/missing-bundle" is unavailable.',
  });
});

test('a stdin-piped desktop reader without a bundle or TS source reports how to recover', async (t) => {
  const f = await fixture(t);
  const remote = pathToFileURL(path.join(f.root, '[eval1]')).href;
  const module = pathToFileURL(
    path.join(f.root, 'packages', 'agent-host', 'src', 'dsh-desktop-reader.ts'),
  );
  const source = fileURLToPath(new URL('./dsh-desktop-runner.ts', module));
  await assert.rejects(readDshDesktopRunnerSource(remote), {
    code: 'NATIVE_CONFIG_UNSUPPORTED',
    message: /reader bundle is missing.*Rebuild the remote bundles/,
  });
  await assert.rejects(readDshDesktopRunnerSource(module.href), {
    code: 'NATIVE_CONFIG_UNSUPPORTED',
  });
  await fs.writeFile(path.join(f.root, 'dsh-desktop-runner.ts'), '');
  await assert.rejects(readDshDesktopRunnerSource(remote), { code: 'NATIVE_CONFIG_UNSUPPORTED' });
  await fs.mkdir(path.dirname(source), { recursive: true });
  await fs.writeFile(source, '');
  assert.equal(
    await readDshDesktopRunnerSource(module.href),
    `await import(${JSON.stringify(pathToFileURL(source).href)});`,
  );
  const dist = path.join(f.root, 'dist', 'remote');
  await fs.mkdir(dist, { recursive: true });
  await fs.writeFile(path.join(dist, DSH_DESKTOP_BUNDLE), '// bundled reader');
  assert.equal(await readDshDesktopRunnerSource(module.href), '// bundled reader');
  assert.equal(
    await readDshDesktopRunnerSource(
      pathToFileURL(path.join(dist, 'crossnode-dsh-session.mjs')).href,
    ),
    '// bundled reader',
  );
});

const posixOnly = { skip: process.platform === 'win32' && 'requires a shell fixture' };
const shell = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

async function fakeElectron(desktop: DshDesktopLauncher, script: string) {
  const electron = path.join(desktop.root, 'electron');
  await fs.writeFile(electron, '#!/bin/sh\n' + script + '\n', { mode: 0o755 });
  return { ...desktop, electron };
}

test(
  'the desktop reader reports non-zero exit and recognizes a dev import failure without exposing stderr',
  posixOnly,
  async (t) => {
    const f = await fixture(t);
    const desktop = await fakeElectron(
      f.desktop,
      "printf '%s\\n' 'ERR_UNKNOWN_FILE_EXTENSION: apiKey=secret-value' >&2; exit 17",
    );
    await assert.rejects(readDshDesktop(desktop, f.profileRequest), {
      code: 'NATIVE_CONFIG_UNAVAILABLE',
      message:
        'DeepSeek Harness Desktop could not read its bundled runtime (exit code 17; its reader module could not be loaded. Run npm run build:remote and retry).',
    });
    const noisy = await fakeElectron(desktop, "printf '%s\\n' 'vendor noise without a result'");
    await assert.rejects(readDshDesktop(noisy, f.profileRequest), {
      code: 'NATIVE_CONFIG_INVALID',
    });
  },
);

test(
  'desktop profile reads coalesce in flight without caching stale results while controls stay cached',
  posixOnly,
  async (t) => {
    const f = await fixture(t);
    await f.installControls();
    const launches = path.join(f.root, 'launches');
    const desktop = await fakeElectron(
      f.desktop,
      `echo started >> ${shell(launches)}
exec ${shell(process.execPath)} "$@"`,
    );
    const [first, second] = await Promise.all([
      readDshDesktop(desktop, f.profileRequest),
      readDshDesktop(desktop, f.profileRequest),
    ]);
    assert.deepEqual(first, second);
    assert.equal(await fs.readFile(launches, 'utf8'), 'started\n');
    await f.writeProfile('edited-model');
    assert.equal((await readDshDesktop(desktop, f.profileRequest)).defaults.model, 'edited-model');
    assert.equal(await fs.readFile(launches, 'utf8'), 'started\nstarted\n');

    const controls1 = await readDshDesktop(desktop, f.controlsRequest);
    assert.ok(controls1);
    controls1.server = 'caller-mutation';
    const controls2 = await readDshDesktop(desktop, f.controlsRequest);
    assert.ok(controls2 && controls2.server !== 'caller-mutation');
    assert.equal(await fs.readFile(launches, 'utf8'), 'started\nstarted\nstarted\n');
  },
);

test('desktop profile reads pick up local bundle patch edits immediately without stale caching', async (t) => {
  const f = await fixture(t);
  const profileDir = f.directory;
  const bundleDir = path.join(profileDir, 'node_modules', 'local-patch');
  await fs.mkdir(bundleDir, { recursive: true });
  await fs.writeFile(
    path.join(profileDir, 'package.json'),
    JSON.stringify({ private: true, dsh: { profile: { bundles: ['local-patch'] } } }),
  );
  await fs.writeFile(
    path.join(bundleDir, 'package.json'),
    JSON.stringify({ name: 'local-patch', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
  );
  const patchFile = path.join(bundleDir, 'cordis.patch.yml');
  const writeBundleModel = (model: string) =>
    fs.writeFile(
      patchFile,
      JSON.stringify([{ insert: [{ name: '@deepseek-ai/dsh-agent-default-model', config: { model } }] }]),
    );
  await writeBundleModel('bundle-model-v1');
  assert.equal((await readDshDesktop(f.desktop, f.profileRequest)).defaults.model, 'bundle-model-v1');
  // Editing only the bundle patch (without touching top-level profile files) must be visible immediately.
  await writeBundleModel('bundle-model-v2');
  assert.equal((await readDshDesktop(f.desktop, f.profileRequest)).defaults.model, 'bundle-model-v2');
});

test(
  'aborting the last desktop reader kills Electron and allows a retry',
  { ...posixOnly, timeout: 5000 },
  async (t) => {
    const f = await fixture(t);
    const marker = path.join(f.root, 'started');
    const desktop = await fakeElectron(
      f.desktop,
      `if [ -f ${shell(marker)} ]; then exec ${shell(process.execPath)} "$@"; fi
echo "$$" > ${shell(marker)}
exec /bin/sleep 30`,
    );
    const abort = new AbortController();
    const pending = readDshDesktop(desktop, f.profileRequest, { signal: abort.signal });
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    t.after(() => abort.abort());
    let pid: number;
    while (!(pid = Number(await fs.readFile(marker, 'utf8').catch(() => ''))))
      await delay(10, undefined, { signal: t.signal });
    abort.abort();
    await rejected;
    await assert.rejects(readDshDesktop(desktop, f.profileRequest, { signal: abort.signal }), {
      name: 'AbortError',
    });
    while (true) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH');
        break;
      }
      await delay(10, undefined, { signal: t.signal });
    }
    assert.equal((await readDshDesktop(desktop, f.profileRequest)).defaults.model, 'fixture-model');
  },
);

test(
  'a desktop metadata timeout retains only a safe stderr summary',
  { ...posixOnly, timeout: 15_000 },
  async (t) => {
    const f = await fixture(t);
    const desktop = await fakeElectron(
      f.desktop,
      "printf '%s\n' 'private-yaml-value' >&2; exec /bin/sleep 30",
    );
    await assert.rejects(readDshDesktop(desktop, f.profileRequest), {
      code: 'NATIVE_CONFIG_UNAVAILABLE',
      message:
        'DeepSeek Harness Desktop could not read its bundled runtime (timed out; Electron reported an error on stderr).',
    });
  },
);
