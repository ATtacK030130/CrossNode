import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { ClientChannel } from 'ssh2';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import type { AgentRuntimeSnapshot } from '../packages/coordinator/src/agent-runtime.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { readRuntimeResumeEvidence } from '../packages/coordinator/src/runtime-compatibility-reader.ts';
import { nativeContentHash } from '../packages/agent-host/src/native-config.ts';
import { dshResumeSnapshotHash } from '../packages/agent-host/src/dsh-resume-compatibility.ts';
import type { DshResumeEvidence } from '../packages/agent-host/src/dsh-resume-compatibility.ts';

class Channel extends EventEmitter {
  stderr = new PassThrough();
  closed = 0;
  terminated = 0;
  source = '';
  onEnd: (channel: Channel) => void = () => {};
  end(source: string) {
    this.source = source;
    queueMicrotask(() => this.onEnd(this));
  }
  close() {
    this.closed++;
    this.emit('close', 0);
  }
  signal(_signal: string) {
    this.terminated++;
  }
  reply(value: unknown, code = 0) {
    const bytes = Buffer.from(JSON.stringify(value));
    for (let i = 0; i < bytes.length; i += 31) this.emit('data', bytes.subarray(i, i + 31));
    this.emit('close', code);
  }
}
const pin = (c: string) => 'sha256:' + c.repeat(64);
function snapshot(): AgentRuntimeSnapshot {
  const profile = agentProfileSchema.parse({
    id: 'reader-fixture',
    name: 'DSH reader fixture',
    executable: '/usr/bin/node',
    provider: 'dsh',
    node_id: 'remote',
    model: 'model',
    web_search: 'disabled',
    environment_keys: ['MODEL_KEY'],
    model_provider: 'route',
    native_config: {
      kind: 'dsh',
      home: '/home/dev/.dsh',
      provider: 'route',
      profile: 'web',
      provider_sha256: pin('a'),
    },
    dsh: { home: '/home/dev/controlled', profile: 'crossnode', provider: 'route', patches: [] },
  });
  return previewAgentProfile(
    { ...profile, revision: 1, created_at: '', updated_at: '', archived_at: null },
    {
      config: () => ({
        id: 'remote',
        name: 'Remote fixture',
        host: 'example.invalid',
        port: 22,
        username: 'root',
        execution_user: 'dev',
        host_key_sha256: 'SHA256:' + 'a'.repeat(43),
        remote_root: '/home/dev/crossnode',
        remote_node: '/usr/bin/node',
      }),
    } as unknown as Nodes,
  );
}
function evidence(value = snapshot()): DshResumeEvidence {
  return {
    version: 1,
    route: 'route',
    model: 'model',
    connection_hash: pin('b'),
    model_hash: pin('c'),
    effective_environment_keys: ['MODEL_KEY'],
    reasoning_effort: null,
    snapshot_hash: dshResumeSnapshotHash(value),
    source: 'current_pin',
  };
}
function fixture(run: (channel: Channel) => void) {
  const channel = new Channel();
  channel.onEnd = run;
  const calls: Array<{ id: string; command: string; signal?: AbortSignal }> = [];
  const nodes = {
    config: () => ({
      id: 'remote',
      username: 'root',
      execution_user: 'dev',
      remote_node: '/usr/bin/node',
    }),
    ensureConnected: async () => {},
    exec: async (id: string, command: string, options: { signal?: AbortSignal }) => {
      calls.push({ id, command, signal: options.signal });
      return channel as unknown as ClientChannel;
    },
  } as unknown as Nodes;
  return { channel, calls, nodes };
}

test('remote compatibility reads under the execution user and sends only settings on stdin', async () => {
  const current = snapshot();
  const f = fixture((channel) =>
    channel.reply({ execution_user: 'dev', current: evidence(current), previous: null }),
  );
  const result = await readRuntimeResumeEvidence(current, undefined, f.nodes);
  assert.deepEqual(result.current, evidence(current));
  assert.equal(result.previous, null);
  assert.match(f.calls[0].command, /runuser -u 'dev' --/);
  assert.doesNotMatch(f.calls[0].command, /provider_sha256|MODEL_KEY/);
  assert.match(f.channel.source, /__crossnodeResumeInput/);
  assert.equal(f.channel.closed, 1);
  assert.equal(f.channel.terminated, 0);
});

test('a saved previous contract avoids rescanning legacy files while current pins are still checked', async () => {
  const previous = snapshot(),
    saved = evidence(previous);
  previous.resume_compatibility = { version: 1, binding_hash: pin('d'), dsh: saved };
  const f = fixture((channel) =>
    channel.reply({ execution_user: 'dev', current: evidence(), previous: null }),
  );
  const result = await readRuntimeResumeEvidence(snapshot(), previous, f.nodes);
  const prefix = f.channel.source.split(';\n')[0];
  const payload = JSON.parse(prefix.slice(prefix.indexOf('=') + 1));
  assert.equal(payload.previous, undefined);
  assert.ok(payload.current);
  assert.deepEqual(result.previous, saved);
});

test('remote wrong execution identity, malformed evidence and native pin errors reject before use', async () => {
  for (const response of [
    { execution_user: 'root', current: evidence(), previous: null },
    { execution_user: 'dev', current: { ...evidence(), version: 99 }, previous: null },
    { execution_user: 'dev', current: { ...evidence(), connection_hash: 'bad' }, previous: null },
  ]) {
    const f = fixture((channel) => channel.reply(response));
    await assert.rejects(readRuntimeResumeEvidence(snapshot(), undefined, f.nodes), {
      code: 'RUNTIME_COMPATIBILITY_INVALID',
    });
    assert.equal(f.channel.closed, 1);
  }
  const pinFailure = fixture((channel) => channel.reply({ error: 'NATIVE_CONFIG_CHANGED' }, 1));
  await assert.rejects(readRuntimeResumeEvidence(snapshot(), undefined, pinFailure.nodes), {
    code: 'NATIVE_CONFIG_CHANGED',
  });
});

test('a disconnected response is rejected and the owned channel is always released', async () => {
  const f = fixture((channel) => channel.emit('error', new Error('Synthetic disconnect')));
  await assert.rejects(readRuntimeResumeEvidence(snapshot(), undefined, f.nodes), {
    code: 'NODE_DISCONNECTED',
  });
  assert.equal(f.channel.closed, 1);
  assert.equal(f.channel.terminated, 1);
});

test('cancellation still closes the channel when the SSH server rejects TERM', async () => {
  const controller = new AbortController();
  const f = fixture(() => controller.abort());
  f.channel.signal = () => {
    throw new Error('Synthetic unsupported signal');
  };
  await assert.rejects(
    readRuntimeResumeEvidence(snapshot(), undefined, f.nodes, controller.signal),
    { code: 'CANCELLED' },
  );
  assert.equal(f.channel.closed, 1);
});

test(
  'cancellation during acquisition settles promptly and discards a late channel',
  { timeout: 5000 },
  async () => {
    const controller = new AbortController();
    const f = fixture(() => {});
    let release!: (channel: ClientChannel) => void;
    const nodes = {
      config: f.nodes.config.bind(f.nodes),
      ensureConnected: async () => {},
      exec: () =>
        new Promise<ClientChannel>((resolve) => {
          release = resolve;
        }),
    } as unknown as Nodes;
    const pending = readRuntimeResumeEvidence(snapshot(), undefined, nodes, controller.signal);
    const rejected = assert.rejects(pending, { code: 'CANCELLED' });
    while (!release) await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await rejected;
    release(f.channel as unknown as ClientChannel);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.channel.closed, 1);
    assert.equal(f.channel.source, '');
  },
);

test('cancelling node preparation never opens a compatibility channel', async () => {
  const controller = new AbortController();
  const f = fixture(() => {});
  const nodes = {
    config: f.nodes.config.bind(f.nodes),
    exec: f.nodes.exec.bind(f.nodes),
    ensureConnected: (_id: string, signal: AbortSignal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })),
          { once: true },
        );
      }),
  } as unknown as Nodes;
  const pending = assert.rejects(
    readRuntimeResumeEvidence(snapshot(), undefined, nodes, controller.signal),
    { code: 'CANCELLED' },
  );
  controller.abort();
  await pending;
  assert.equal(f.calls.length, 0);
});

test('built compatibility runner verifies data-only configuration under Node 18-compatible APIs', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-resume-reader-'));
  let child: ChildProcess | undefined;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'close');
      child.kill();
      await done;
    }
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-resume-reader-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const file = path.join(directory, 'provider.json');
  const source = JSON.stringify({
    providers: {
      route: {
        apiKeyEnv: 'MODEL_KEY',
        api: 'openai-completions',
        baseURL: 'https://example.invalid/v1',
        models: [{ id: 'model' }],
      },
    },
  });
  await fs.writeFile(file, source);
  const current = snapshot();
  current.runtime.native_config = {
    kind: 'dsh',
    provider_file: file,
    provider: 'route',
    provider_sha256: nativeContentHash(source),
  };
  const f = fixture(() => {});
  f.channel.end = (text) => {
    child = spawn(process.execPath, ['--input-type=module', '-'], {
      cwd: directory,
      windowsHide: true,
      env: { PATH: '', SystemRoot: process.env.SystemRoot },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (chunk) => f.channel.emit('data', chunk));
    child.stderr!.pipe(f.channel.stderr);
    child.once('error', (error) => f.channel.emit('error', error));
    child.once('close', (code) => f.channel.emit('close', code));
    child.stdin!.end(
      'Array.prototype.toSorted=undefined;Object.groupBy=undefined;\n(await import("node:os")).default.userInfo=()=>({username:"dev"});\n' +
        text,
    );
  };
  const result = await readRuntimeResumeEvidence(current, current, f.nodes);
  assert.equal(result.current.snapshot_hash, dshResumeSnapshotHash(current));
  assert.equal(result.current.route, 'route');
  assert.deepEqual(result.current.effective_environment_keys, ['MODEL_KEY']);
  assert.equal(result.previous?.source, 'legacy_pin');
  assert.equal(result.previous?.connection_hash, result.current.connection_hash);
});
