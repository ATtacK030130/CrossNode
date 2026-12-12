import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ClientChannel } from 'ssh2';
import { DatabaseSync } from 'node:sqlite';
import { loadAgent } from '../packages/coordinator/src/agent-loading.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';

async function fixture(t: TestContext) {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-loading-transport-')),
  );
  const install = path.join(directory, 'Codex installation'), home = path.join(directory, 'native home');
  await fs.mkdir(install); await fs.mkdir(home);
  const entry = path.join(install, 'cli.cjs'), sentinel = path.join(directory, 'CLI-MUST-NOT-RUN');
  await fs.writeFile(path.join(install, 'package.json'), JSON.stringify({ name: '@openai/codex', bin: { codex: 'cli.cjs' } }));
  await fs.writeFile(entry, `require('node:fs').writeFileSync(${JSON.stringify(sentinel)},'unexpected metadata launch');`);
  const children = new Set<ReturnType<typeof spawn>>(), sources: string[] = [], failures: string[] = [];
  const nodes = {
    config: () => ({ id: 'remote-fixture', username: 'fixture', remote_node: process.execPath }),
    ensureConnected: async () => {},
    exec: async (_id: string, command: string) => {
      const encoded = /'--profile-base64' '([^']+)'/.exec(command)?.[1];
      assert.ok(encoded, 'the profile remains data in the remote Node argv');
      const child = spawn(process.execPath, ['--input-type=module', '-', '--profile-base64', encoded], {
        cwd: directory, windowsHide: true, shell: false,
        env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['pipe', 'pipe', 'pipe'],
      });
      children.add(child);
      const channel = new EventEmitter() as EventEmitter & {
        stderr: PassThrough; end: (source: string) => void; close: () => void; destroy: () => void;
      };
      channel.stderr = new PassThrough();
      child.stdin.on('error', () => {});
      child.stdout.on('data', data => channel.emit('data', data));
      child.stderr.on('data', data => { failures.push(data.toString()); channel.stderr.write(data); });
      child.once('error', error => channel.emit('error', error));
      child.once('close', code => { children.delete(child); channel.stderr.end(); channel.emit('close', code); });
      channel.end = source => { sources.push(source); child.stdin.end(source); };
      channel.close = () => { if (child.exitCode === null && !child.killed) child.kill(); };
      channel.destroy = channel.close;
      return channel as unknown as ClientChannel;
    },
  } as unknown as Nodes;
  t.after(async () => {
    await Promise.all([...children].map(child => new Promise<void>(resolve => {
      child.once('close', () => resolve()); child.kill();
    })));
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-agent-loading-transport-'));
    await fs.rm(actual, { recursive: true });
  });
  return { nodes, entry, home, sentinel, sources, failures };
}

test('compressed remote loading executes the shipped loader and preserves a savable fast profile', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const originalBundle = await fs.readFile('dist/remote/crossnode-agent-loader.mjs');
  const result = await loadAgent({ include_catalog: false, location: f.entry,
    profile: { node_id: 'remote-fixture', provider: 'codex', native_config: { kind: 'codex', home: f.home } } },
  f.nodes, undefined, { timeoutMs: 12000 });
  assert.equal(result.loaded, true);
  assert.equal(result.model_called, false);
  assert.equal(result.registered, false);
  assert.equal(result.existing_profile, null);
  assert.equal(result.profile.node_id, 'remote-fixture');
  assert.equal(result.profile.executable, process.execPath);
  assert.deepEqual(result.profile.executable_args, [f.entry]);
  assert.equal(agentProfileSchema.safeParse({ ...result.profile, id: 'remote-codex', name: 'Remote Codex' }).success, true);
  assert.equal(result.catalog.reason, 'MODEL_CATALOG_DEFERRED');
  assert.equal(result.catalog.source, 'unavailable');
  assert.deepEqual(result.catalog.models, []);
  assert.equal(await fs.stat(f.sentinel).catch(() => null), null, 'transporting the loader never launches the selected CLI');
  assert.equal(f.sources.length, 1);
  const transferredBytes = Buffer.byteLength(f.sources[0]);
  assert.ok(transferredBytes < originalBundle.length / 2,
    `loader transport should shrink materially (${transferredBytes} versus ${originalBundle.length} bytes)`);
  assert.deepEqual(f.failures, [], 'the real Node process can import the compressed ESM bundle without URL errors');
});

test('shipped remote loader recovers a removed managed Claude version onto its verified stable launcher', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const windows = process.platform === 'win32';
  const ext = windows ? '.exe' : '';
  const versions = path.join(f.home, '.local', 'share', 'claude', 'versions');
  const bin = path.join(f.home, '.local', 'bin');
  const configDir = path.join(f.home, '.claude');
  await fs.mkdir(versions, { recursive: true });
  await fs.mkdir(bin, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });

  const oldVersion = path.join(versions, '2.1.308' + ext);
  const currentVersion = path.join(versions, '2.1.311' + ext);
  const stableLauncher = path.join(bin, 'claude' + ext);
  const binary = Buffer.alloc(2048);
  binary.set(windows ? [0x4d, 0x5a] : [0x7f, 0x45, 0x4c, 0x46]);
  await fs.writeFile(currentVersion, binary, windows ? undefined : { mode: 0o755 });
  if (windows) await fs.writeFile(stableLauncher, binary);
  else await fs.symlink(currentVersion, stableLauncher);
  await assert.rejects(fs.stat(oldVersion), { code: 'ENOENT' });

  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db);
  const registered = profiles.create({
    id: 'remote-claude-old',
    name: 'Claude Code',
    provider: 'claude',
    node_id: 'remote-fixture',
    executable: oldVersion,
    native_config: { kind: 'claude', config_dir: configDir },
  });

  const result = await loadAgent(
    {
      include_catalog: false,
      location: oldVersion,
      profile: {
        node_id: 'remote-fixture',
        provider: 'claude',
        executable: oldVersion,
        native_config: { kind: 'claude', config_dir: configDir },
      },
    },
    f.nodes,
    profiles,
    { timeoutMs: 12000 },
  );
  assert.equal(result.loaded, true);
  assert.equal(result.model_called, false);
  assert.equal(result.profile.executable, stableLauncher);
  assert.deepEqual(result.profile.executable_args, []);
  assert.equal(result.existing_profile?.id, registered.id);

  // Saving the edited profile updates the stored executable without duplicate conflict.
  const updated = profiles.update(registered.id, registered.revision, {
    ...result.profile,
    id: registered.id,
    name: registered.name,
  });
  assert.equal(updated.executable, stableLauncher);
  assert.deepEqual(f.failures, []);
});
