import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Duplex, PassThrough } from 'node:stream';
import type { ClientChannel } from 'ssh2';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import type { AgentProfile } from '../packages/agent-host/src/profile.ts';
import {
  checkNativeExecutable,
  diagnoseLocalAgent,
} from '../packages/agent-host/src/native-diagnostics.ts';
import { probeAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { build } from 'esbuild';

const record = (profile: AgentProfile) => ({
  ...profile,
  revision: 1,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  archived_at: null,
});
const profileFor = (executable: string) =>
  agentProfileSchema.parse({
    id: 'probe-fixture',
    name: 'Synthetic executable fixture',
    provider: 'claude',
    node_id: 'local',
    executable,
  });

test('local diagnostics and settings probe recover a removed managed Claude version without rewriting profile', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-probe-update-'));
  t.after(async () => {
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-probe-update-'));
    await fs.rm(resolved, { recursive: true });
  });
  const versions = path.join(directory, '.local', 'share', 'claude', 'versions');
  const stable = path.join(
    directory,
    '.local',
    'bin',
    process.platform === 'win32' ? 'claude.exe' : 'claude',
  );
  await fs.mkdir(versions, { recursive: true });
  await fs.mkdir(path.dirname(stable), { recursive: true });
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const latest = path.join(versions, '2.1.311' + suffix);
  // A Node binary is a synthetic --version fixture, never an actual Claude/model invocation.
  await fs.copyFile(process.execPath, latest);
  if (process.platform === 'win32') await fs.link(latest, stable);
  else {
    await fs.chmod(latest, 0o755);
    await fs.symlink(latest, stable);
  }
  const profile = profileFor(path.join(versions, '2.1.308' + suffix));
  const original = JSON.stringify(profile);
  const settings = await probeAgentProfile(record(profile), {} as Nodes);
  const diagnostic = await diagnoseLocalAgent(profile);
  assert.equal(settings.available, true);
  assert.equal(settings.version, process.versions.node);
  assert.equal(settings.authentication, 'not_checked');
  assert.equal(settings.model_called, false);
  assert.equal(diagnostic.executable.available, true);
  assert.equal(diagnostic.executable.version, process.versions.node);
  assert.equal(JSON.stringify(profile), original);
  const bundle = await build({
    entryPoints: ['packages/agent-host/src/agent-version-runner.ts'],
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'esm',
    write: false,
  });
  const code = bundle.outputFiles[0]!.text;
  assert.ok(
    Buffer.byteLength(code) < 20 * 1024,
    'Version runner must remain cheap to send over SSH.',
  );
  assert.doesNotMatch(code, /inspectNativeConfiguration|agentEnvironment|Zod|account\/read/);
  const runner = path.join(directory, 'version-runner.mjs');
  await fs.writeFile(runner, code);
  const result = await promisify(execFile)(
    process.execPath,
    [
      runner,
      '--executable-base64',
      Buffer.from(
        JSON.stringify({
          provider: profile.provider,
          executable: profile.executable,
          executable_args: profile.executable_args,
        }),
      ).toString('base64'),
    ],
    { timeout: 10000, windowsHide: true },
  );
  assert.equal(result.stdout.trim(), process.versions.node);
});

test('cancelled version check returns before starting the executable', async () => {
  const result = await checkNativeExecutable(profileFor(process.execPath), {
    signal: AbortSignal.abort(),
  });
  assert.deepEqual(result, { available: false, version: null, reason: 'CANCELLED' });
});

test('executable-only runner returns only a version despite unavailable native account configuration', async () => {
  const profile = {
    ...profileFor(process.execPath),
    native_config: {
      kind: 'claude',
      config_dir: path.join(os.tmpdir(), 'nonexistent-crossnode-probe-config'),
    },
  };
  const result = await promisify(execFile)(
    process.execPath,
    [
      path.resolve('packages/agent-host/src/native-diagnostics-runner.ts'),
      '--profile-base64',
      Buffer.from(JSON.stringify(profile)).toString('base64'),
      '--executable-only',
    ],
    { timeout: 15000, windowsHide: true },
  );
  assert.equal(result.stdout.trim(), process.versions.node);
  assert.doesNotMatch(result.stdout, /authentication|native_configuration|account/);
});

test('remote settings probe sends resolver bundle to the selected execution user for managed version paths', async () => {
  const remote = {
    id: 'fixture-node',
    name: 'Fixture',
    host: 'fixture.invalid',
    port: 22,
    username: 'root',
    execution_user: 'agent',
    host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    remote_root: '/opt/crossnode',
    remote_node: '/usr/bin/node',
    remote_claude: '/opt/claude',
    remote_codex: '/opt/codex',
  };
  const profile = {
    ...profileFor('/home/agent/.local/share/claude/versions/2.1.308'),
    node_id: remote.id,
  };
  let command = '',
    transferred = '';
  const channel = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      transferred += chunk.toString();
      callback();
    },
    final(callback) {
      callback();
      queueMicrotask(() => {
        channel.push('2.1.311\n');
        setImmediate(() => channel.emit('close', 0));
      });
    },
  }) as unknown as ClientChannel;
  channel.stderr = new PassThrough() as any;
  channel.close = () => channel;
  const nodes = {
    config: () => remote,
    ensureConnected: async () => {},
    exec: async (_id: string, value: string) => {
      command = value;
      return channel;
    },
  } as unknown as Nodes;
  const result = await probeAgentProfile(record(profile), nodes);
  assert.equal(result.available, true);
  assert.equal(result.version, '2.1.311');
  assert.equal(result.model_called, false);
  assert.equal(result.authentication, 'not_checked');
  assert.match(command, /runuser -u 'agent' -- '\/usr\/bin\/node'/);
  assert.match(command, /'--executable-base64'/);
  const encoded = command.match(/'--executable-base64' '([^']+)'/)?.[1];
  assert.deepEqual(JSON.parse(Buffer.from(encoded!, 'base64').toString('utf8')), {
    provider: profile.provider,
    executable: profile.executable,
    executable_args: [],
  });
  assert.doesNotMatch(command, /exec '\/home\/agent/);
  assert.ok(transferred.length > 1000);
  assert.ok(Buffer.byteLength(transferred) < 20 * 1024);
  assert.doesNotMatch(transferred, /inspectNativeConfiguration|account\/read|Zod/);
  let closed = false;
  const hanging = new Duplex({
    read() {},
    write(_chunk, _encoding, callback) {
      callback();
    },
  }) as unknown as ClientChannel;
  hanging.stderr = new PassThrough() as any;
  hanging.close = () => {
    closed = true;
    return hanging;
  };
  nodes.exec = async () => hanging;
  const timedOut = await probeAgentProfile(record(profile), nodes, 30);
  assert.equal(timedOut.reason, 'EXECUTABLE_CHECK_TIMEOUT');
  assert.equal(closed, true);
  let started = false;
  nodes.exec = async () => {
    started = true;
    return hanging;
  };
  const cancelled = await probeAgentProfile(record(profile), nodes, 10000, AbortSignal.abort());
  assert.equal(cancelled.reason, 'EXECUTABLE_CHECK_CANCELLED');
  assert.equal(started, false);
});
