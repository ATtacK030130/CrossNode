import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ClientChannel } from 'ssh2';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { discoverRemoteAgents } from '../packages/coordinator/src/remote-agent-discovery.ts';
import type { AgentDiscoveryReport } from '../packages/coordinator/src/agent-discovery.ts';

class Channel extends EventEmitter {
  stderr = new PassThrough();
  closed = 0;
  terminated = 0;
  source = '';
  onEnd: (channel: Channel) => void = () => {};
  end(source: string) { this.source = source; queueMicrotask(() => this.onEnd(this)); }
  close() { this.closed++; this.emit('close', 0); }
  signal(_name: string) { this.terminated++; }
  frame(value: unknown) { this.emit('data', Buffer.from(JSON.stringify(value) + '\n')); }
}
const hello = { type: 'hello', protocol: 1, node_id: 'server', execution_user: 'dev', home: '/home/dev', platform: 'linux' };
function candidate(id = 'claude-1') {
  return { candidate_id: id, installation_id: id, installation_root: '/home/dev/.local', provider: 'claude', name: 'Claude 娘', node_id: 'server',
    executable: '/home/dev/.local/bin/claude', executable_args: [], detected_paths: ['/home/dev/.local/bin/claude'],
    sources: ['known_location'], confidence: 'filename', supported: true, adoptable: true, reason: 'NATIVE_FILENAME_ONLY',
    requires_configuration: [], preparation_required: false, version: null, version_source: null, metadata: null,
    version_checked: false, authentication_checked: false, model_verified: false,
    profile_draft: { name: 'Claude 娘', node_id: 'server', provider: 'claude', executable: '/home/dev/.local/bin/claude',
      executable_args: [], environment_keys: [], web_search: 'disabled' } };
}
function snapshot(complete = false) {
  return { type: 'snapshot', metadata: { node_id: 'server', platform: 'linux', execution_user: 'dev', checked_at: new Date().toISOString(),
    providers: [{ provider: 'claude', found: true, manual_input_required: false, manual_reason: null, configuration_required: false }],
    scan: { directories_checked: 42, directories_queued: 0, directory_limit: null, candidate_limit: null,
      ignored_relative_directories: 0, unreadable_directories: 0, unreadable_files: 0, metadata_errors: 0,
      truncated: false, phase: complete ? 'complete' : 'searching', complete }, execution_performed: false,
    model_called: false, authentication_checked: false, automatic_registration: false, configuration_imported: false } };
}
function fixture(run: (channel: Channel) => void) {
  const channel = new Channel();
  channel.onEnd = run;
  const calls: Array<{ id: string; command: string; signal?: AbortSignal }> = [];
  const config = { id: 'server', username: 'root', execution_user: 'dev', remote_node: '/usr/bin/node' };
  const nodes = { config: () => config, ensureConnected: async () => {}, exec: async (id: string, command: string, options: { signal?: AbortSignal }) => {
    calls.push({ id, command, signal: options.signal });
    return channel as unknown as ClientChannel;
  } } as unknown as Nodes;
  return { channel, calls, nodes };
}

test('remote discovery uses the execution user and merges streamed deltas without a 128-result cap', async () => {
  const f = fixture(channel => {
    channel.frame(hello);
    for (let i = 0; i < 300; i++) {
      channel.frame({ type: 'candidate', candidate: candidate('claude-' + i) });
      if (i === 149) channel.frame(snapshot());
    }
    channel.frame({ type: 'candidate', candidate: { ...candidate('claude-0'), version: '2.0.0', version_source: 'package_metadata' } });
    const final = Buffer.from(JSON.stringify(snapshot(true)) + '\n' + JSON.stringify({ type: 'done' }) + '\n');
    for (let i = 0; i < final.length; i += 13) channel.emit('data', final.subarray(i, i + 13));
    channel.emit('close', 0);
  });
  const progress: AgentDiscoveryReport[] = [];
  const directory = "/home/dev/custom agents/a'b";
  const result = await discoverRemoteAgents({ node_id: 'server', additional_directories: [directory] }, f.nodes,
    { onProgress: report => progress.push(report) });
  assert.equal(result.candidates.length, 300);
  assert.equal(result.candidates[0].version, '2.0.0');
  assert.equal(result.candidates[0].name, 'Claude 娘');
  assert.deepEqual(progress.map(report => report.candidates.length), [150, 300]);
  assert.equal(result.providers[0].candidate_ids.length, 300);
  assert.equal(result.scan.complete, true);
  assert.match(f.calls[0].command, /runuser -u 'dev' --/);
  assert.doesNotMatch(f.calls[0].command, /custom agents|profile-base64/);
  assert.ok(f.channel.source.includes(JSON.stringify(directory)));
  assert.equal(f.channel.closed, 1);
  assert.equal(f.channel.terminated, 0);
  assert.equal(f.calls[0].signal?.aborted, true);
});

test('Windows discovery matches the SSH account case-insensitively and verifies the actual remote platform', async () => {
  const f = fixture(channel => {
    channel.frame({ ...hello, execution_user: 'agent', home: 'C:\\Users\\agent', platform: 'win32' });
    const done = snapshot(true);
    channel.frame({ ...done, metadata: { ...done.metadata, execution_user: 'agent', platform: 'win32' } });
    channel.frame({ type: 'done' }); channel.emit('close', 0);
  });
  const nodes = { ...f.nodes, config: () => ({ id: 'server', username: 'HOST\\Agent', remote_platform: 'windows', remote_node: 'C:/node/node.exe' }) } as unknown as Nodes;
  const result = await discoverRemoteAgents({ node_id: 'server' }, nodes);
  assert.equal(result.scan.complete, true);
  assert.equal(result.platform, 'win32');
});

for (const [name, greeting] of [
  ['wrong user', { ...hello, execution_user: 'root' }],
  ['wrong node', { ...hello, node_id: 'different-server' }],
  ['invalid home', { ...hello, home: 'relative' }],
] as const) test(`remote discovery rejects ${name} before accepting candidates`, async () => {
  const f = fixture(channel => channel.frame(greeting));
  await assert.rejects(discoverRemoteAgents({ node_id: 'server' }, f.nodes), { code: 'EXECUTION_USER_MISMATCH' });
  assert.equal(f.channel.closed, 1);
});

test('a disconnected partial discovery remains an error instead of a successful empty or complete result', async () => {
  const f = fixture(channel => {
    channel.frame(hello);
    channel.frame({ type: 'candidate', candidate: candidate() });
    channel.frame(snapshot());
    channel.emit('close', 255);
  });
  const progress: AgentDiscoveryReport[] = [];
  await assert.rejects(discoverRemoteAgents({ node_id: 'server' }, f.nodes,
    { onProgress: report => progress.push(report) }), { code: 'AGENT_DISCOVERY_CONNECTION_LOST' });
  assert.equal(progress.length, 1);
  assert.equal(progress[0].candidates.length, 1);
  assert.equal(progress[0].scan.complete, false);
});

test('cancellation during channel acquisition settles and closes a late channel', { timeout: 5000 }, async () => {
  const f = fixture(() => {});
  let release!: (channel: ClientChannel) => void;
  const nodes = { config: f.nodes.config.bind(f.nodes), ensureConnected: async () => {}, exec: () => new Promise<ClientChannel>(resolve => { release = resolve; }) } as unknown as Nodes;
  const abort = new AbortController();
  const request = discoverRemoteAgents({ node_id: 'server' }, nodes, { signal: abort.signal });
  const checked = assert.rejects(request, { code: 'CANCELLED' });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  abort.abort();
  await checked;
  release(f.channel as unknown as ClientChannel);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.channel.closed, 1);
  assert.equal(f.channel.source, '');
});

test('cancelling a scan terminates only its owned control channel', async () => {
  const abort = new AbortController();
  const f = fixture(channel => {
    channel.frame(hello); channel.frame(snapshot());
  });
  await assert.rejects(discoverRemoteAgents({ node_id: 'server' }, f.nodes,
    { signal: abort.signal, onProgress: () => abort.abort() }), { code: 'CANCELLED' });
  assert.equal(f.channel.closed, 1);
  assert.equal(f.channel.terminated, 1);
});

test('cancelling while connecting preserves node cancellation and never opens a discovery channel', async () => {
  const f = fixture(() => {});
  const abort = new AbortController();
  let connecting = false;
  const nodes = { config: f.nodes.config.bind(f.nodes), exec: f.nodes.exec.bind(f.nodes),
    ensureConnected: (_id: string, signal: AbortSignal) => new Promise((_resolve, reject) => {
      connecting = true;
      signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })), { once: true });
    }),
  } as unknown as Nodes;
  const checked = assert.rejects(discoverRemoteAgents({ node_id: 'server' }, nodes, { signal: abort.signal }), { code: 'CANCELLED' });
  assert.equal(connecting, true);
  abort.abort();
  await checked;
  assert.equal(f.calls.length, 0);
});

test('runner errors and mismatched candidate identities cannot masquerade as discovery results', async () => {
  const failure = fixture(channel => channel.frame({ type: 'error', code: 'AGENT_DISCOVERY_FAILED' }));
  await assert.rejects(discoverRemoteAgents({ node_id: 'server' }, failure.nodes), { code: 'AGENT_DISCOVERY_FAILED' });
  const mismatch = fixture(channel => {
    channel.frame(hello); channel.frame({ type: 'candidate', candidate: { ...candidate(), node_id: 'local' } });
  });
  await assert.rejects(discoverRemoteAgents({ node_id: 'server' }, mismatch.nodes), { code: 'AGENT_DISCOVERY_PROTOCOL_INVALID' });
});

test('an incomplete result marker does not claim that remote discovery completed', async () => {
  const f = fixture(channel => { channel.frame(hello); channel.frame(snapshot()); channel.frame({ type: 'done' }); });
  await assert.rejects(discoverRemoteAgents({ node_id: 'server' }, f.nodes), { code: 'AGENT_DISCOVERY_INCOMPLETE' });
});

test('a finished scan preserves partial filesystem coverage without converting it into a connection error', async () => {
  const f = fixture(channel => {
    channel.frame(hello);
    channel.frame({ type: 'candidate', candidate: candidate() });
    const partial = snapshot(true);
    partial.metadata.scan.complete = false;
    partial.metadata.scan.unreadable_directories = 1;
    channel.frame(partial); channel.frame({ type: 'done' }); channel.emit('close', 0);
  });
  const result = await discoverRemoteAgents({ node_id: 'server' }, f.nodes);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.scan.phase, 'complete');
  assert.equal(result.scan.complete, false);
  assert.equal(result.scan.unreadable_directories, 1);
});

test('the built discovery runner streams a real filesystem result without launching the discovered Agent', { timeout: 20000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-remote-discovery-'));
  const bin = path.join(directory, 'bin');
  await fs.mkdir(bin);
  const executable = path.join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude');
  await fs.writeFile(executable, process.platform === 'win32' ? 'MZnot-an-executable' : Buffer.from('7f454c4601020304', 'hex'), { mode: 0o700 });
  let child: ReturnType<typeof spawn> | undefined;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill(); await new Promise(resolve => child!.once('close', resolve));
    }
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-remote-discovery-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const channel = new Channel();
  const originalClose = channel.close.bind(channel);
  channel.close = () => { if (child && child.exitCode === null) child.kill(); originalClose(); };
  channel.onEnd = () => {};
  channel.end = source => {
    child = spawn(process.execPath, ['--input-type=module', '-'], {
      cwd: directory, windowsHide: true,
      env: { PATH: bin, HOME: directory, USERPROFILE: directory, SystemRoot: process.env.SystemRoot },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', chunk => channel.emit('data', chunk));
    child.stderr!.pipe(channel.stderr);
    child.once('error', error => channel.emit('error', error));
    child.once('close', code => channel.emit('close', code));
    // Synthetic SSH account, restricted to this fixture home; no real server or credentials.
    const account = { username: 'dev', homedir: directory, uid: 1000, gid: 1000, shell: null };
    // The server baseline is Node 18. ESBuild lowers syntax, not newer built-in APIs.
    // Removing this Node 20+ method reproduces the actual remote compatibility failure.
    child.stdin!.end('Array.prototype.toSorted=undefined;\n(await import("node:os")).default.userInfo=()=>(' + JSON.stringify(account) + ');\n' + source);
  };
  const nodes = {
    config: () => ({ id: 'server', username: 'root', execution_user: 'dev', remote_node: '/usr/bin/node' }),
    ensureConnected: async () => {}, exec: async () => channel,
  } as unknown as Nodes;
  const result = await discoverRemoteAgents({ node_id: 'server', providers: ['claude'], additional_directories: [bin] }, nodes);
  assert.equal(result.node_id, 'server');
  assert.equal(result.execution_user, 'dev');
  assert.equal(result.candidates.find(value => value.supported)?.executable, await fs.realpath(executable));
  assert.equal(result.scan.complete, true);
  assert.equal(result.execution_performed, false);
  assert.equal(result.model_called, false);
});
