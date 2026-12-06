import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import ssh2, { type ClientChannel } from 'ssh2';
import {
  CLIENT_INSTANCE_FILENAME,
  computeHostFingerprintSha256,
  isClientInstanceId,
  loadOrCreateClientInstanceId,
} from '../packages/coordinator/src/client-instance.ts';
import {
  Nodes,
  cnsControlBinding,
  nodeRuntimeHash,
  nodeSchema,
  type NodeConfig,
} from '../packages/coordinator/src/nodes.ts';
import {
  adoptRemoteControlClient,
  closeRemoteControlClients,
  openControlledRuntime,
} from '../packages/coordinator/src/remote-controlled-runtime.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import {
  DEFAULT_CLIENT_LEASE_TTL_MS,
  cnsBundleCleanupProgram,
  cnsBundleInventoryProgram,
  cnsClientLeasePublishProgram,
  planCnsBundleRetention,
  type RemoteBundleInventory,
} from '../packages/coordinator/src/cns-bundle-lifecycle.ts';
import { cnsInstallationPath } from '../packages/coordinator/src/cns-installation-manifest.ts';
import { RUNTIME_BUNDLE_FILES } from '../packages/coordinator/src/runtime-bundle-files.ts';
import {
  ControlFrameDecoder,
  encodeControlFrame,
  type ControlFrame,
} from '../packages/agent-host/src/remote-control-protocol.ts';
import {
  remoteControlPaths,
  startRemoteControlService,
} from '../packages/agent-host/src/remote-control-service.ts';
import {
  connectRemoteControlService,
  readRemoteControlOwner,
} from '../packages/agent-host/src/remote-control-runner.ts';
import { durableLeaseDigest } from '../packages/agent-host/src/durable-runtime.ts';
import {
  toWirePath,
  windowsEnsurePrivateDirectory,
} from '../packages/agent-host/src/windows-control-platform.ts';
import type { RemoteDurableRuntimeRecord } from '../packages/coordinator/src/remote-durable-runtime.ts';
import type { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

async function until(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(20);
  }
  throw new Error('Condition timed out');
}

function createControlPeer(socket: net.Socket) {
  const decoder = new ControlFrameDecoder();
  const pending = new Map<string, { yes: (r: any) => void; no: (e: any) => void }>();
  let seq = 0;
  socket.on('data', (chunk) => {
    for (const frame of decoder.push(chunk)) {
      if (frame.meta.type !== 'response') continue;
      const item = pending.get(frame.meta.id);
      if (!item) continue;
      pending.delete(frame.meta.id);
      if (frame.meta.ok) item.yes(frame.meta.result);
      else item.no(Object.assign(new Error(frame.meta.error?.message ?? 'RPC failed'), { code: frame.meta.error?.code }));
    }
  });
  socket.on('close', () => {
    for (const item of pending.values()) item.no(new Error('Control socket closed'));
    pending.clear();
  });
  socket.on('error', () => {});
  return {
    request<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      const id = 'req-' + (++seq);
      return new Promise<T>((yes, no) => {
        pending.set(id, { yes, no });
        socket.write(encodeControlFrame({ type: 'request', id, method, params }));
      });
    },
  };
}

function wrapSocketAsClientChannel(socket: net.Socket): ClientChannel {
  const stderr = new PassThrough();
  const wrapped = Object.assign(socket, {
    stderr,
    close() {
      socket.destroy();
    },
  });
  return wrapped as unknown as ClientChannel;
}

// ---------------------------------------------------------------------------
// 1. Machine-fingerprint-bound client_instance_id
// ---------------------------------------------------------------------------

test('loadOrCreateClientInstanceId persists on same machine, regenerates on host fingerprint change, and recovers from corruption', async (t) => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-client-id-'));
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  assert.equal(isClientInstanceId(randomUUID()), true);
  assert.equal(isClientInstanceId('../escape'), false);
  assert.equal(isClientInstanceId('not-a-uuid'), false);
  assert.equal(isClientInstanceId(''), false);

  const rawMachineA = 'RAW-HW-MACHINE-A-SECRET-SERIAL-001';
  const rawMachineB = 'RAW-HW-MACHINE-B-SECRET-SERIAL-002';

  const idA1 = loadOrCreateClientInstanceId(stateDir, { hostFingerprint: () => rawMachineA });
  assert.equal(isClientInstanceId(idA1), true);

  const filePath = path.join(stateDir, CLIENT_INSTANCE_FILENAME);
  const savedRaw = await fs.readFile(filePath, 'utf8');
  assert.equal(savedRaw.includes(rawMachineA), false, 'raw hardware identifier must never be written to disk');
  const saved = JSON.parse(savedRaw);
  assert.equal(saved.schema_version, 1);
  assert.equal(saved.client_id, idA1);
  assert.equal(saved.host_fingerprint_sha256, computeHostFingerprintSha256({ hostFingerprint: () => rawMachineA }));
  assert.match(saved.host_fingerprint_sha256, /^sha256:[a-f0-9]{64}$/);

  // Same host fingerprint -> exact same UUID persisted across reloads
  const idA2 = loadOrCreateClientInstanceId(stateDir, { hostFingerprint: () => rawMachineA });
  assert.equal(idA2, idA1);

  // Simulated directory clone to another computer (different host fingerprint) -> regenerates fresh UUID
  const idB1 = loadOrCreateClientInstanceId(stateDir, { fingerprintProvider: () => rawMachineB });
  assert.equal(isClientInstanceId(idB1), true);
  assert.notEqual(idB1, idA1);
  const savedB = JSON.parse(await fs.readFile(filePath, 'utf8'));
  assert.equal(savedB.client_id, idB1);
  assert.equal(savedB.host_fingerprint_sha256, computeHostFingerprintSha256({ hostFingerprint: () => rawMachineB }));

  // Corrupted file -> regenerates cleanly
  await fs.writeFile(filePath, '{corrupted json', 'utf8');
  const idAfterCorrupt = loadOrCreateClientInstanceId(stateDir, { hostFingerprint: () => rawMachineB });
  assert.equal(isClientInstanceId(idAfterCorrupt), true);
  assert.notEqual(idAfterCorrupt, idB1);

  // Invalid UUID in file -> regenerates cleanly
  await fs.writeFile(
    filePath,
    JSON.stringify({
      schema_version: 1,
      client_id: 'not-a-valid-uuid',
      host_fingerprint_sha256: computeHostFingerprintSha256({ hostFingerprint: () => rawMachineB }),
      created_at: new Date().toISOString(),
    }),
    'utf8',
  );
  const idAfterInvalidUuid = loadOrCreateClientInstanceId(stateDir, { hostFingerprint: () => rawMachineB });
  assert.equal(isClientInstanceId(idAfterInvalidUuid), true);
  assert.notEqual(idAfterInvalidUuid, idAfterCorrupt);
});

// ---------------------------------------------------------------------------
// 2. Per-client cnsControlBinding isolation with real CNS daemons
// ---------------------------------------------------------------------------

async function makePrivateRoot(prefix: string): Promise<{ outerTmp: string; rawRoot: string; wireRoot: string; cleanup: () => Promise<void> }> {
  const outerTmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  const rawRoot = path.join(outerTmp, 'cns-root');
  if (process.platform === 'win32') {
    assert.equal(windowsEnsurePrivateDirectory(rawRoot), true);
  } else {
    await fs.mkdir(rawRoot, { mode: 0o700 });
  }
  return {
    outerTmp,
    rawRoot,
    wireRoot: toWirePath(rawRoot),
    cleanup: () => fs.rm(outerTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  };
}

test('cnsControlBinding isolates two clients onto independent real CNS daemons while keeping nodeRuntimeHash identical', { timeout: 30000 }, async (t) => {
  const { wireRoot, cleanup } = await makePrivateRoot('crossnode-cns-iso-');

  const dbA = new DatabaseSync(':memory:');
  const dbB = new DatabaseSync(':memory:');
  const clientA = randomUUID();
  const clientB = randomUUID();
  const nodesA = new Nodes(dbA, { clientInstanceId: clientA });
  const nodesB = new Nodes(dbB, { clientInstanceId: clientB });

  const baseConfig: NodeConfig = nodeSchema.parse({
    id: 'shared-node',
    name: 'Shared Server',
    host: 'example.test',
    port: 22,
    username: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_platform: process.platform === 'win32' ? 'windows' : 'linux',
    remote_root: wireRoot,
    remote_node: toWirePath(process.execPath),
  });
  nodesA.register(baseConfig);
  nodesB.register(baseConfig);

  const cfgA = nodesA.config('shared-node');
  const cfgB = nodesB.config('shared-node');

  // nodeRuntimeHash stays identical (session/durable compatibility)
  assert.equal(nodeRuntimeHash(cfgA), nodeRuntimeHash(cfgB));
  // cnsControlBinding is distinct per client_instance_id
  const bindingA = nodesA.controlBinding(cfgA);
  const bindingB = nodesB.controlBinding(cfgB);
  assert.match(bindingA, /^sha256:[a-f0-9]{64}$/);
  assert.match(bindingB, /^sha256:[a-f0-9]{64}$/);
  assert.notEqual(bindingA, bindingB);
  assert.notEqual(bindingA, nodeRuntimeHash(cfgA));
  assert.equal(bindingA, cnsControlBinding(cfgA, clientA));
  assert.equal(bindingB, cnsControlBinding(cfgB, clientB));

  // Spawn two real local CNS daemons via connectRemoteControlService
  const executable = path.resolve('dist/remote/crossnode-control-service.mjs');
  const version = sha(await fs.readFile(executable));
  const pathsA = remoteControlPaths(wireRoot, version, bindingA);
  const pathsB = remoteControlPaths(wireRoot, version, bindingB);
  assert.notEqual(pathsA.directory, pathsB.directory);
  assert.notEqual(pathsA.socket, pathsB.socket);

  const sockets: net.Socket[] = [];
  const pidsToKill: number[] = [];
  t.after(async () => {
    for (const sock of sockets) sock.destroy();
    for (const pid of pidsToKill) {
      try {
        process.kill(pid);
      } catch {
        // Already exited.
      }
    }
    await delay(100);
    nodesA.close();
    nodesB.close();
    dbA.close();
    dbB.close();
    await fs.rm(pathsA.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
    await fs.rm(pathsB.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
    await cleanup().catch(() => {});
  });

  const sockA = await connectRemoteControlService(wireRoot, version, bindingA, executable, { directWindowsSpawn: true });
  sockets.push(sockA);
  const ownerA = readRemoteControlOwner(pathsA.owner, wireRoot, version, bindingA);
  pidsToKill.push(ownerA.pid);

  const sockB = await connectRemoteControlService(wireRoot, version, bindingB, executable, { directWindowsSpawn: true });
  sockets.push(sockB);
  const ownerB = readRemoteControlOwner(pathsB.owner, wireRoot, version, bindingB);
  pidsToKill.push(ownerB.pid);

  // Two distinct independent daemon processes
  assert.notEqual(ownerA.pid, ownerB.pid);
  assert.notEqual(ownerA.epoch, ownerB.epoch);

  const peerA = createControlPeer(sockA);
  const peerB = createControlPeer(sockB);
  const helloA = await peerA.request('hello');
  const helloB = await peerB.request('hello');
  assert.equal(helloA.binding, bindingA);
  assert.equal(helloB.binding, bindingB);
  assert.notEqual(helloA.epoch, helloB.epoch);

  // Terminating daemon A does NOT affect daemon B
  sockA.destroy();
  process.kill(ownerA.pid);
  await delay(150);
  const helloBAfter = await peerB.request('hello');
  assert.equal(helloBAfter.binding, bindingB);
  assert.equal(helloBAfter.epoch, helloB.epoch);
});

// ---------------------------------------------------------------------------
// 3. Cross-upgrade detached worker recovery (legacy binding -> per-client binding)
// ---------------------------------------------------------------------------

test('detached worker started under legacy nodeRuntimeHash daemon recovers seamlessly via per-client cnsControlBinding daemon', { timeout: 25000 }, async (t) => {
  const { rawRoot, wireRoot, cleanup } = await makePrivateRoot('crossnode-upgrade-recover-');

  const db = new DatabaseSync(':memory:');
  const clientId = randomUUID();
  const nodes = new Nodes(db, { clientInstanceId: clientId });
  const abort = new AbortController();
  const openSockets: net.Socket[] = [];
  let legacyService: Awaited<ReturnType<typeof startRemoteControlService>> | undefined;
  let upgradedService: Awaited<ReturnType<typeof startRemoteControlService>> | undefined;
  let workerPid: number | undefined;

  t.after(async () => {
    abort.abort();
    closeRemoteControlClients(nodes);
    for (const s of openSockets) s.destroy();
    await upgradedService?.close().catch(() => {});
    await legacyService?.close().catch(() => {});
    if (workerPid !== undefined) {
      try {
        process.kill(workerPid);
      } catch {
        // Already exited.
      }
    }
    nodes.close();
    db.close();
    await delay(150);
    if (upgradedService) await fs.rm(upgradedService.paths.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
    if (legacyService) await fs.rm(legacyService.paths.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
    await cleanup().catch(() => {});
  });

  const config = nodeSchema.parse({
    id: 'upgrade-node',
    name: 'Upgrade Node',
    host: 'upgrade.invalid',
    port: 22,
    username: 'dev',
    host_key_sha256: 'SHA256:' + 'b'.repeat(43),
    remote_platform: process.platform === 'win32' ? 'windows' : 'linux',
    remote_root: wireRoot,
    remote_node: toWirePath(process.execPath),
  });
  nodes.register(config);

  const legacyBinding = nodeRuntimeHash(config);
  const newBinding = nodes.controlBinding(config);
  assert.notEqual(newBinding, legacyBinding);

  const version = sha('upgrade-control-service-v1');
  const controlScript = wireRoot + '/crossnode-control-service.mjs';

  // Write a real synthetic detached worker that writes durable owner + journal frames
  // and exits cleanly when runtime-close-<lease>.json is published.
  const workerScriptPath = path.join(rawRoot, 'crossnode-persistent-session.mjs');
  const durableRuntimeModuleUrl = new URL('../packages/agent-host/src/durable-runtime.ts', import.meta.url).href;
  await fs.writeFile(
    workerScriptPath,
    `
import * as fs from 'node:fs';
import path from 'node:path';
import { DurableRuntimeJournal, durableLeaseDigest } from ${JSON.stringify(durableRuntimeModuleUrl)};
const bootstrap = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const lease = bootstrap.control_lease;
const leaseHash = durableLeaseDigest(lease);
const journal = new DurableRuntimeJournal(bootstrap.runtime_directory, lease);
journal.append({ type: 'crossnode.runtime.ready', worker_pid: process.pid });
const closeFile = path.join(bootstrap.runtime_directory, 'runtime-close-' + leaseHash.slice(0, 32) + '.json');
const timer = setInterval(() => {
  if (fs.existsSync(closeFile)) {
    clearInterval(timer);
    journal.append({ type: 'crossnode.runtime.closed', reason: 'requested' });
    journal.close();
    setTimeout(() => process.exit(0), 250);
  }
}, 25);
setTimeout(() => { clearInterval(timer); journal.close(); process.exit(0); }, 20000);
`,
    { mode: 0o600 },
  );

  // Step 1: Start old CNS daemon with legacyBinding = nodeRuntimeHash(config)
  legacyService = await startRemoteControlService({
    root: wireRoot,
    version,
    binding: legacyBinding,
  });

  const runtimeDir = wireRoot + '/runtime-session-1';
  const lease = randomBytes(24).toString('hex');
  const leaseHash = durableLeaseDigest(lease);
  const record: RemoteDurableRuntimeRecord = {
    node_id: config.id,
    node_runtime_hash: legacyBinding, // Persisted durable record keeps nodeRuntimeHash!
    project_id: 'project-upgrade',
    runtime_directory: runtimeDir,
    lease_sha256: leaseHash,
    runner: toWirePath(workerScriptPath),
    mcpScript: wireRoot + '/crossnode-mcp.mjs',
    control_script: controlScript,
    control_version: version,
  };
  const bootstrap = JSON.stringify({
    protocol_version: 3,
    durable: true,
    parent_stdin: false,
    runtime_directory: runtimeDir,
    control_lease: lease,
    command_file: runtimeDir + '/runtime-command-' + lease + '.json',
  });

  // Spawn real detached worker through legacy daemon
  const legacySock = net.connect(legacyService.paths.socket);
  await new Promise<void>((yes, no) => {
    legacySock.once('connect', yes);
    legacySock.once('error', no);
  });
  const legacyPeer = createControlPeer(legacySock);
  const legacyHello = await legacyPeer.request('hello');
  assert.equal(legacyHello.binding, legacyBinding);
  const started = await legacyPeer.request('start_checked', {
    record: {
      runtime_directory: record.runtime_directory,
      lease_sha256: record.lease_sha256,
      runner: record.runner,
      mcpScript: record.mcpScript,
      project_id: record.project_id,
    },
    bootstrap,
  });
  assert.equal(started.status, 'spawned');

  // Wait until the worker publishes runtime-durable-owner.json and journal
  const ownerFile = path.join(rawRoot, 'runtime-session-1', 'runtime-durable-owner.json');
  await until(() => fsSync.existsSync(ownerFile));
  const initialOwner = await legacyPeer.request('owner', {
    record: {
      runtime_directory: record.runtime_directory,
      lease_sha256: record.lease_sha256,
      runner: record.runner,
    },
  });
  assert.equal(initialOwner.alive, true);
  assert.equal(initialOwner.owner?.state, 'running');
  workerPid = initialOwner.owner?.pid;

  // Shut down legacy daemon while the detached worker stays alive!
  legacySock.destroy();
  await legacyService.close();

  // Step 2: Start new CNS daemon with per-client binding = cnsControlBinding(config, clientId)
  upgradedService = await startRemoteControlService({
    root: wireRoot,
    version,
    binding: newBinding,
  });

  // Wire nodes.exec to connect to the upgraded per-client daemon socket
  const execCommands: string[] = [];
  nodes.ensureConnected = async () => nodes.get(config.id);
  nodes.exec = async (_nodeId: string, command: string) => {
    execCommands.push(command);
    const sock = net.connect(upgradedService!.paths.socket);
    await new Promise<void>((yes, no) => {
      sock.once('connect', yes);
      sock.once('error', no);
    });
    openSockets.push(sock);
    return wrapSocketAsClientChannel(sock);
  };

  // Recover the detached worker via openControlledRuntime with old record.node_runtime_hash
  const frames: Array<Record<string, unknown>> = [];
  const terminals: Error[] = [];

  const transport = await openControlledRuntime({
    nodes,
    record,
    signal: abort.signal,
    onFrame: (frame) => frames.push(frame),
    onTerminal: (error) => terminals.push(error),
  });

  await until(() => frames.some((f) => f.type === 'crossnode.runtime.ready'));
  assert.equal(terminals.length, 0, 'recovery across binding upgrade must not emit NODE_CONFIG_CHANGED or terminal errors');
  assert.equal(execCommands.length, 1);

  // On Windows, remoteCommand encodes PowerShell base64; decode to assert newBinding was sent
  const rawCommand =
    process.platform === 'win32'
      ? Buffer.from(execCommands[0].split('-EncodedCommand ')[1], 'base64').toString('utf16le')
      : execCommands[0];
  assert.ok(rawCommand.includes(newBinding), 'upgraded client must connect with cnsControlBinding');
  assert.equal(rawCommand.includes(legacyBinding), false, 'upgraded client must not pass legacy nodeRuntimeHash as binding');

  // Stop the recovered worker cleanly through the upgraded daemon
  await transport.close();
  assert.equal(terminals.length, 0);

  // Also verify adoptRemoteControlClient & ConversationRuntimes.adoptCnsPreparation enforce cnsControlBinding
  const badClient: any = {
    connected: true,
    currentHello: { root: wireRoot, version, binding: legacyBinding, epoch: 'ep-bad', uid: 0, capabilities: [] },
    rebindOpen() {},
    close() {},
  };
  assert.throws(
    () => adoptRemoteControlClient(nodes, config.id, wireRoot, version, badClient),
    { code: 'NODE_CONFIG_CHANGED' },
  );
  const goodClient: any = {
    connected: true,
    currentHello: { root: wireRoot, version, binding: newBinding, epoch: 'ep-good', uid: 0, capabilities: [] },
    rebindOpen() {},
    close() {},
  };
  const adopted = adoptRemoteControlClient(nodes, config.id, wireRoot, version, goodClient);
  assert.equal(adopted.binding, newBinding);
});

// ---------------------------------------------------------------------------
// 4. Multi-client bundle lease retention, TOCTOU protection, blob guard, live-process guard
// ---------------------------------------------------------------------------

test('multi-client peer leases protect older bundles & blobs in planner and cleanup, expire by remote mtime, and guard live processes', () => {
  const root = '/srv/cns';
  const clientA = randomUUID();
  const clientB = randomUUID();
  const v1 = '1'.repeat(64);
  const v2 = '2'.repeat(64);
  const v3 = '3'.repeat(64);
  const vOld = '4'.repeat(64);
  const vLive = '5'.repeat(64);

  type FsEntry = { bytes?: Buffer; directory?: boolean; uid: number; mode: number; mtimeMs: number };
  const entries = new Map<string, FsEntry>();
  const now = Date.now();
  const mkdir = (p: string, mtimeMs = now) => {
    if (!entries.has(p)) entries.set(p, { directory: true, uid: 1000, mode: 0o700, mtimeMs });
  };
  mkdir('/');
  mkdir('/home');
  mkdir('/home/dev');
  mkdir('/home/dev/.local');
  mkdir('/home/dev/.local/share');
  mkdir('/home/dev/.local/share/crossnode-cns');
  mkdir('/home/dev/.local/share/crossnode-cns/installations');
  mkdir('/srv');
  mkdir(root);
  mkdir(root + '/runtime-bundles');
  mkdir(root + '/runtime-bundles/.files');

  const manifestPath = cnsInstallationPath('/home/dev', root);
  entries.set(manifestPath, {
    bytes: Buffer.from(JSON.stringify({ bundle_directory: root + '/runtime-bundles/' + v3 })),
    uid: 1000,
    mode: 0o600,
    mtimeMs: now,
  });

  const blobHashes = new Map<string, string>();
  for (const [ver, ageMs] of [
    [v1, 4000],
    [v2, 2000],
    [v3, 1000],
    [vOld, 5000],
    [vLive, 6000],
  ] as const) {
    const dir = root + '/runtime-bundles/' + ver;
    mkdir(dir, now - ageMs);
    const bytes = Buffer.from('control-bytes-' + ver);
    const h = sha(bytes);
    blobHashes.set(ver, h);
    entries.set(dir + '/crossnode-control-service.mjs', { bytes, uid: 1000, mode: 0o600, mtimeMs: now - ageMs });
    entries.set(root + '/runtime-bundles/.files/' + h, { bytes, uid: 1000, mode: 0o600, mtimeMs: now - ageMs });
  }

  // Simulated /proc with a live process referencing vLive (no lease file for vLive!)
  const procEntries = new Map<string, FsEntry>();
  procEntries.set('/proc', { directory: true, uid: 0, mode: 0o555, mtimeMs: now });
  procEntries.set('/proc/4242', { directory: true, uid: 1000, mode: 0o555, mtimeMs: now });
  procEntries.set('/proc/4242/cmdline', {
    bytes: Buffer.from(`/usr/bin/node\0${root}/runtime-bundles/${vLive}/crossnode-control-service.mjs\0--serve\0`),
    uid: 1000,
    mode: 0o444,
    mtimeMs: now,
  });

  const err = (code: string) => Object.assign(new Error(code), { code });
  const lookup = (p: string): FsEntry => {
    const e = entries.get(p) ?? procEntries.get(p);
    if (!e) throw err('ENOENT');
    return e;
  };
  let nextFd = 10;
  const openFds = new Map<number, string>();
  const fakeFs = {
    lstatSync: (p: string) => {
      const e = lookup(p);
      return {
        uid: e.uid,
        mode: e.mode,
        size: e.bytes?.length ?? 0,
        mtimeMs: e.mtimeMs,
        isDirectory: () => !!e.directory,
        isFile: () => !!e.bytes,
        isSymbolicLink: () => false,
      };
    },
    realpathSync: (p: string) => {
      lookup(p);
      return p;
    },
    mkdirSync: (p: string, opts?: { mode?: number }) => {
      if (entries.has(p)) throw err('EEXIST');
      entries.set(p, { directory: true, uid: 1000, mode: opts?.mode ?? 0o700, mtimeMs: Date.now() });
    },
    openSync: (p: string, flag: string, mode = 0o600) => {
      if (flag === 'wx' && entries.has(p)) throw err('EEXIST');
      if (flag === 'wx') entries.set(p, { bytes: Buffer.alloc(0), uid: 1000, mode, mtimeMs: Date.now() });
      const fd = nextFd++;
      openFds.set(fd, p);
      return fd;
    },
    writeFileSync: (target: number | string, data: string | Buffer) => {
      const p = typeof target === 'number' ? openFds.get(target)! : target;
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
      entries.set(p, { bytes: buf, uid: 1000, mode: 0o600, mtimeMs: Date.now() });
    },
    fsyncSync: () => {},
    closeSync: (fd: number) => {
      openFds.delete(fd);
    },
    renameSync: (from: string, to: string) => {
      const e = lookup(from);
      entries.set(to, e);
      entries.delete(from);
    },
    readdirSync: (p: string) => {
      lookup(p);
      const prefix = p.endsWith('/') ? p : p + '/';
      const out = new Set<string>();
      for (const map of [entries, procEntries]) {
        for (const k of map.keys()) {
          if (k.startsWith(prefix)) {
            const rest = k.slice(prefix.length);
            if (rest && !rest.includes('/')) out.add(rest);
          }
        }
      }
      return [...out];
    },
    readFileSync: (p: string, enc?: string) => {
      const b = lookup(p).bytes!;
      return enc ? b.toString(enc as BufferEncoding) : b;
    },
    unlinkSync: (p: string) => {
      lookup(p);
      entries.delete(p);
    },
    rmdirSync: (p: string) => {
      lookup(p);
      entries.delete(p);
    },
  };

  const runVm = (program: string) => {
    let out = '';
    vm.runInNewContext('(function(){' + program + '})()', {
      Buffer,
      Date,
      require: (name: string) =>
        name === 'fs'
          ? fakeFs
          : name === 'path'
            ? path.posix
            : name === 'os'
              ? { userInfo: () => ({ username: 'dev', homedir: '/home/dev' }) }
              : { createHash, randomBytes },
      process: { platform: 'linux', pid: 9999, getuid: () => 1000 },
      console: { log: (line: string) => { out = line; } },
    });
    return JSON.parse(out);
  };

  // Client B publishes its active lease for v1
  const pubB = runVm(
    cnsClientLeasePublishProgram({
      root,
      user: 'dev',
      clientId: clientB,
      bundleDirectory: root + '/runtime-bundles/' + v1,
      bundleVersion: v1,
      referencedDirectories: [root + '/runtime-bundles/' + v1],
      referencedVersions: [v1],
    }),
  );
  assert.equal(pubB.ok, true);
  assert.equal(pubB.lease.client_id, clientB);
  assert.ok(entries.has(root + '/runtime-bundles/.clients/' + clientB + '.json'));

  // Client A inventories -> sees Client B's lease
  const inv = runVm(cnsBundleInventoryProgram({ root, user: 'dev' }));
  assert.equal(inv.ok, true);
  assert.equal(inv.client_leases.length, 1);
  assert.equal(inv.client_leases[0].client_id, clientB);

  // Plan retention from Client A's perspective (v3 is manifest/current, keepRecent=1 protects v2)
  const plan = planCnsBundleRetention({
    nodeId: 'cloud',
    remoteRoot: root,
    inventory: {
      remote_root: root,
      manifest_bundle_directory: inv.manifest_bundle_directory,
      directories: inv.directories,
      cache_blobs: inv.cache_blobs,
      cache_hashes_complete: inv.cache_hashes_complete,
      client_leases: inv.client_leases,
    } as RemoteBundleInventory,
    references: {
      currentDirectories: [root + '/runtime-bundles/' + v3],
      currentVersions: [v3],
    },
    referencesComplete: true,
    keepRecent: 1,
    selfClientId: clientA,
  });

  const v1Item = plan.items.find((i) => i.version === v1)!;
  assert.equal(v1Item.action, 'retain');
  assert.ok(v1Item.reasons.includes('peer_client_lease'));
  assert.ok(v1Item.referenced_by.includes('peer_client:' + clientB));
  assert.equal(
    plan.reclaimable_cache_blobs.some((b) => b.hash === blobHashes.get(v1)),
    false,
    'blob belonging to peer-leased v1 must not be reclaimable',
  );

  // TOCTOU + live-process + surviving-directory blob guard:
  // Even if cleanup is asked to delete [v1, vLive, vOld] and all their blobs,
  // v1 is skipped due to Client B's lease, vLive is skipped due to /proc/4242/cmdline,
  // and BOTH blob(v1) and blob(vLive) are preserved while vOld and blob(vOld) are deleted!
  const clean1 = runVm(
    cnsBundleCleanupProgram({
      root,
      user: 'dev',
      selfClientId: clientA,
      directories: [v1, vLive, vOld],
      blobs: [blobHashes.get(v1)!, blobHashes.get(vLive)!, blobHashes.get(vOld)!],
    }),
  );
  assert.equal(clean1.ok, true);
  assert.deepEqual(clean1.deleted_directories, [root + '/runtime-bundles/' + vOld]);
  assert.deepEqual(clean1.skipped_directories, [v1, vLive]);
  assert.deepEqual(clean1.deleted_blobs, [blobHashes.get(vOld)!]);
  assert.equal(entries.has(root + '/runtime-bundles/' + v1 + '/crossnode-control-service.mjs'), true);
  assert.equal(entries.has(root + '/runtime-bundles/' + vLive + '/crossnode-control-service.mjs'), true);
  assert.equal(entries.has(root + '/runtime-bundles/.files/' + blobHashes.get(v1)!), true);
  assert.equal(entries.has(root + '/runtime-bundles/.files/' + blobHashes.get(vLive)!), true);
  assert.equal(entries.has(root + '/runtime-bundles/' + vOld), false);
  assert.equal(entries.has(root + '/runtime-bundles/.files/' + blobHashes.get(vOld)!), false);

  // Expire Client B's lease via remote stat.mtimeMs (even though JSON updated_at_ms is fresh!)
  const leaseEntry = entries.get(root + '/runtime-bundles/.clients/' + clientB + '.json')!;
  leaseEntry.mtimeMs = Date.now() - (DEFAULT_CLIENT_LEASE_TTL_MS + 60_000);

  const invExpired = runVm(cnsBundleInventoryProgram({ root, user: 'dev' }));
  assert.equal(invExpired.client_leases.length, 0, 'expired peer lease must be ignored based on remote stat.mtimeMs');

  const clean2 = runVm(
    cnsBundleCleanupProgram({
      root,
      user: 'dev',
      selfClientId: clientA,
      directories: [v1],
      blobs: [blobHashes.get(v1)!],
    }),
  );
  assert.equal(clean2.ok, true);
  assert.deepEqual(clean2.deleted_directories, [root + '/runtime-bundles/' + v1]);
  assert.deepEqual(clean2.deleted_blobs, [blobHashes.get(v1)!]);
  assert.equal(entries.has(root + '/runtime-bundles/' + v1), false);
});

test('real OS live-process command-line guard prevents cnsBundleCleanupProgram from deleting an in-use bundle even without any lease file', { timeout: 30000 }, async (t) => {
  const { rawRoot, wireRoot, cleanup } = await makePrivateRoot('crossnode-live-guard-');
  const isWindows = process.platform === 'win32';
  const bundlesDir = path.join(rawRoot, 'runtime-bundles');
  const filesDir = path.join(bundlesDir, '.files');
  const vLive = 'a'.repeat(64);
  const vDead = 'b'.repeat(64);
  const liveDir = path.join(bundlesDir, vLive);
  const deadDir = path.join(bundlesDir, vDead);

  if (isWindows) {
    assert.equal(windowsEnsurePrivateDirectory(bundlesDir), true);
    assert.equal(windowsEnsurePrivateDirectory(filesDir), true);
    assert.equal(windowsEnsurePrivateDirectory(liveDir), true);
    assert.equal(windowsEnsurePrivateDirectory(deadDir), true);
  } else {
    await fs.mkdir(bundlesDir, { mode: 0o700 });
    await fs.mkdir(filesDir, { mode: 0o700 });
    await fs.mkdir(liveDir, { mode: 0o700 });
    await fs.mkdir(deadDir, { mode: 0o700 });
  }

  const liveBytes = Buffer.from('// synthetic live bundle script\n');
  const deadBytes = Buffer.from('// synthetic dead bundle script\n');
  const liveHash = sha(liveBytes);
  const deadHash = sha(deadBytes);
  const liveScript = path.join(liveDir, 'crossnode-control-service.mjs');
  const deadScript = path.join(deadDir, 'crossnode-control-service.mjs');
  await fs.writeFile(liveScript, liveBytes, { mode: 0o600 });
  await fs.writeFile(deadScript, deadBytes, { mode: 0o600 });
  await fs.writeFile(path.join(filesDir, liveHash), liveBytes, { mode: 0o600 });
  await fs.writeFile(path.join(filesDir, deadHash), deadBytes, { mode: 0o600 });

  // Spawn a real background Node child process with <liveDir>/crossnode-control-service.mjs in its argv (NO lease file!)
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)', toWirePath(liveScript)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  t.after(async () => {
    try {
      child.kill();
    } catch {
      // Already exited.
    }
    await delay(100);
    await cleanup().catch(() => {});
  });
  // Give the OS a moment to register the child command line
  await delay(150);

  const program = cnsBundleCleanupProgram({
    root: wireRoot,
    user: os.userInfo().username,
    directories: [vLive, vDead],
    blobs: [liveHash, deadHash],
    ...(isWindows ? { platform: 'windows' as const } : {}),
  });

  const stdout = execFileSync(process.execPath, ['--input-type=commonjs', '-'], {
    input: '(function(){' + program + '})()',
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  });
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.skipped_directories, [vLive], 'live process argv must protect vLive without any lease file');
  assert.deepEqual(parsed.deleted_directories, [wireRoot + '/runtime-bundles/' + vDead]);
  assert.deepEqual(parsed.deleted_blobs, [deadHash], 'surviving vLive blob must be protected');
  assert.equal(fsSync.existsSync(liveScript), true);
  assert.equal(fsSync.existsSync(path.join(filesDir, liveHash)), true);
  assert.equal(fsSync.existsSync(deadDir), false);
  assert.equal(fsSync.existsSync(path.join(filesDir, deadHash)), false);
});

test('ConversationRuntimes publishes and throttles client lease renewal, treats lease failures as non-fatal, and clears timers on disconnect/close', async (t) => {
  const db = new DatabaseSync(':memory:');
  const clientId = randomUUID();
  const nodes = new Nodes(db, { clientInstanceId: clientId });
  const config = nodeSchema.parse({
    id: 'lease-node',
    name: 'Lease Node',
    host: 'lease.invalid',
    port: 22,
    username: 'root',
    execution_user: 'dev',
    host_key_sha256: 'SHA256:' + 'c'.repeat(43),
    remote_platform: 'linux',
    remote_root: '/home/dev/cns',
    remote_node: '/usr/bin/node',
  });
  nodes.register(config);
  nodes.live.set(config.id, { end() {} } as any);

  const files: Record<string, Buffer> = Object.fromEntries(
    RUNTIME_BUNDLE_FILES.map((name) => [name, Buffer.from('synthetic ' + name)]),
  );
  const fileManifest = Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((name) => [name, { sha256: sha(files[name]), size: files[name].length }]),
  );
  const version = sha(
    JSON.stringify(
      Object.fromEntries(
        Object.keys(files)
          .sort()
          .map((name) => [name, sha(files[name])]),
      ),
    ),
  );
  const bundleDir = config.remote_root + '/runtime-bundles/' + version;
  const manifest = {
    product: 'crossnode-cns',
    schema_version: 1,
    state: 'ready',
    installation_id: sha('/home/dev\0dev\0' + config.remote_root),
    root: config.remote_root,
    execution_user: 'dev',
    home: '/home/dev',
    remote_node: config.remote_node,
    node_sha256: 'a'.repeat(64),
    node_version: 'v24.22.2',
    runtime_directory: config.remote_root + '/runtime-dev',
    bundle_directory: bundleDir,
    bundle_version: version,
    files: fileManifest,
  };

  let leasePublishCount = 0;
  let failLease = false;
  const warnings: any[] = [];
  const channels: Duplex[] = [];
  const controlBinding = nodes.controlBinding(config);

  nodes.ensureConnected = async () => nodes.get(config.id);
  nodes.exec = async () => {
    const decoder = new ControlFrameDecoder();
    const ch = new Duplex({
      read() {},
      write(chunk: Buffer, _enc, cb) {
        for (const frame of decoder.push(chunk)) {
          if (frame.meta.method === 'hello') {
            queueMicrotask(() =>
              ch.push(
                encodeControlFrame({
                  type: 'response',
                  id: frame.meta.id,
                  ok: true,
                  result: {
                    protocol: 1,
                    root: config.remote_root,
                    version: sha(files['crossnode-control-service.mjs']),
                    binding: controlBinding,
                    epoch: 'lease-epoch',
                    uid: 1000,
                    capabilities: ['verify_bundle'],
                  },
                }),
              ),
            );
          }
        }
        cb();
      },
    });
    const wrapped = Object.assign(ch, { stderr: new PassThrough(), close() { ch.destroy(); } });
    channels.push(wrapped);
    return wrapped as unknown as ClientChannel;
  };
  (nodes as any).client = () => ({
    exec: (command: string, cb: Function) => {
      const ch = Object.assign(new EventEmitter(), { stderr: new PassThrough(), close() {}, destroy() {}, signal() {} });
      cb(null, ch);
      setImmediate(() => {
        if (command.includes('// crossnode-cns-client-lease-publish')) {
          leasePublishCount++;
          if (failLease) {
            ch.emit('data', Buffer.from(JSON.stringify({ ok: false, code: 'CNS_LEASE_WRITE_FAILED' })));
          } else {
            ch.emit(
              'data',
              Buffer.from(
                JSON.stringify({
                  ok: true,
                  lease: {
                    schema_version: 1,
                    client_id: clientId,
                    updated_at_ms: Date.now(),
                    ttl_ms: DEFAULT_CLIENT_LEASE_TTL_MS,
                    bundle_directory: bundleDir,
                    bundle_version: version,
                    referenced_directories: [bundleDir],
                    referenced_versions: [version],
                  },
                }),
              ),
            );
          }
          ch.emit('close', 0);
          return;
        }
        ch.emit('data', Buffer.from(JSON.stringify({ ok: true, manifest, changed: true })));
        ch.emit('close', 0);
      });
    },
  });

  const pool = new ConversationRuntimes(nodes);
  const internal = pool as any;
  t.mock.method(internal, 'bundleFiles', async () => files);
  t.mock.method(internal.bundles, 'preparationIdentity', async () => version);
  t.mock.method(internal.remoteBundles, 'ensure', async () => ({ directory: bundleDir, reused: true }));
  t.mock.method(pool, 'prepareExecution', async () => ({
    directory: config.remote_root + '/runtime-dev',
    user: 'dev',
    uid: 1000,
    gid: 1000,
    home: '/home/dev',
    reused: true,
  }));
  pool.onCnsLeaseWarning = (w) => warnings.push(w);
  t.after(async () => {
    await pool.close();
    for (const c of channels) c.destroy();
    nodes.close();
    db.close();
  });

  // prepareCns publishes lease once
  const prepared = await pool.prepareCns(config.id);
  assert.equal(prepared.valid(), true);
  assert.equal(leasePublishCount, 1);

  // Throttled renewal skips when signature & window unchanged
  await pool.refreshClientLease(config.id);
  assert.equal(leasePublishCount, 1);

  // Forced renewal (e.g. failure) is non-fatal and records warning
  failLease = true;
  await pool.refreshClientLease(config.id, { force: true });
  assert.equal(leasePublishCount, 2);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].error.code, 'CNS_LEASE_WRITE_FAILED');

  // Disconnect cleanly stops heartbeat timer
  pool.onNodeDisconnected(config.id);
  assert.equal(internal.clientLeaseHeartbeatTimers.size, 0);
});

// ---------------------------------------------------------------------------
// 5. Offline imported node pending-trust gate
// ---------------------------------------------------------------------------

test('node_pending_trust blocks connect & ensureConnected until confirm_pending_trust is true, then clears after handshake', { timeout: 20000 }, async (t) => {
  const password = 'SYNTHETIC_pending_trust_password_2026';
  const serverKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ format: 'pem', type: 'pkcs1' })
    .toString();
  const parsedServer = ssh2.utils.parseKey(serverKey);
  if (parsedServer instanceof Error) throw parsedServer;

  const clients = new Set<ssh2.Connection>();
  let sshAttempts = 0;
  const server = new ssh2.Server({ hostKeys: [serverKey] }, (client) => {
    sshAttempts++;
    clients.add(client);
    client.on('error', () => {});
    client.on('close', () => clients.delete(client));
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.password === password && ctx.username === 'fixture') {
        ctx.accept();
      } else {
        ctx.reject();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  let vaultLookups = 0;
  nodes.credentialVault = {
    available: true,
    resolve: async () => {
      vaultLookups++;
      return { password };
    },
  } as unknown as CredentialVault;

  t.after(async () => {
    nodes.close();
    for (const c of clients) c.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  const config = {
    id: 'imported-node',
    name: 'Imported Offline Node',
    host: '127.0.0.1',
    port: address.port,
    username: 'fixture',
    host_key_sha256:
      'SHA256:' + createHash('sha256').update(parsedServer.getPublicSSH()).digest('base64').replace(/=+$/, ''),
    execution_user: 'fixture',
    remote_root: '/tmp/imported-cns',
  };
  nodes.register(config);
  assert.equal(nodes.hasPendingTrust(config.id), false);
  assert.equal(nodes.get(config.id).pending_trust, false);

  // Mark pending trust (simulating offline share import without server probe)
  nodes.markPendingTrust(config.id, 'share_import_offline');
  assert.equal(nodes.hasPendingTrust(config.id), true);
  assert.equal(nodes.get(config.id).pending_trust, true);

  // Default connect, explicit false, and ensureConnected MUST fail BEFORE SSH or vault access
  await assert.rejects(nodes.connect(config.id, { password }), { code: 'HOST_TRUST_CONFIRMATION_REQUIRED' });
  await assert.rejects(
    nodes.connect(config.id, { password }, undefined, { confirm_pending_trust: false }),
    { code: 'HOST_TRUST_CONFIRMATION_REQUIRED' },
  );
  await assert.rejects(nodes.ensureConnected(config.id), { code: 'HOST_TRUST_CONFIRMATION_REQUIRED' });
  assert.equal(sshAttempts, 0, 'blocked pending-trust connect must never open SSH');
  assert.equal(vaultLookups, 0, 'blocked pending-trust connect must never read credential vault');
  assert.equal(nodes.hasPendingTrust(config.id), true);

  // Confirmed connect succeeds and clears pending_trust
  const connected = await nodes.connect(config.id, { password }, undefined, { confirm_pending_trust: true });
  assert.equal(connected.connected, true);
  assert.equal(connected.pending_trust, false);
  assert.equal(nodes.hasPendingTrust(config.id), false);
  assert.equal(nodes.get(config.id).pending_trust, false);
  assert.equal(sshAttempts, 1);

  // Subsequent reconnect works without confirm_pending_trust
  nodes.disconnect(config.id);
  const reconnected = await nodes.connect(config.id, { password });
  assert.equal(reconnected.connected, true);
  assert.equal(reconnected.pending_trust, false);
  assert.equal(sshAttempts, 2);

  // remove() deletes any pending trust record
  nodes.disconnect(config.id);
  nodes.markPendingTrust(config.id, 'share_import_offline');
  assert.equal(nodes.hasPendingTrust(config.id), true);
  nodes.remove(config.id);
  assert.equal(nodes.hasPendingTrust(config.id), false);
});
