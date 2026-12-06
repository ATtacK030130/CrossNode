import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import vm from 'node:vm';
import { createHash, randomBytes } from 'node:crypto';
import { PassThrough, Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { ClientChannel } from 'ssh2';
import {
  ControlFrameDecoder,
  encodeControlFrame,
  writeControlFrame,
  type ControlFrame,
} from '../packages/agent-host/src/remote-control-protocol.ts';
import {
  DurableRuntimeJournal,
  durableLeaseDigest,
} from '../packages/agent-host/src/durable-runtime.ts';
import { streamDurableRuntime } from '../packages/agent-host/src/durable-runtime-observer.ts';
import { RemoteControlRuntime } from '../packages/agent-host/src/remote-control-runtime.ts';
import { startRemoteControlService } from '../packages/agent-host/src/remote-control-service.ts';
import {
  agentImageLimits,
  isCanonicalBase64,
  validateNativeImageInputs,
} from '../packages/agent-host/src/image-input.ts';
import { RemoteControlClient } from '../packages/coordinator/src/remote-control-client.ts';
import {
  RemoteBundleInventoryCache,
  cnsBundleInventoryProgram,
} from '../packages/coordinator/src/cns-bundle-lifecycle.ts';
import { cnsInstallationPath } from '../packages/coordinator/src/cns-installation-manifest.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

async function controlFixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wave4-control-'));
  await fs.chmod(root, 0o700);
  const directory = path.join(root, 'runtime');
  await fs.mkdir(directory, { mode: 0o700 });
  const lease = randomBytes(24).toString('hex');
  const record = {
    runtime_directory: directory,
    lease_sha256: durableLeaseDigest(lease),
    runner: path.join(root, 'crossnode-persistent-session.mjs'),
  };
  const bootstrap = {
    protocol_version: 3,
    durable: true,
    parent_stdin: false,
    runtime_directory: directory,
    control_lease: lease,
    command_file: path.join(directory, 'runtime-command-' + lease + '.json'),
  };
  await fs.writeFile(path.join(directory, 'runtime-bootstrap.json'), JSON.stringify(bootstrap), { mode: 0o600 });
  const journal = new DurableRuntimeJournal(directory, lease);
  const version = sha(root);
  const binding = 'sha256:' + sha(root);
  const service = await startRemoteControlService({ root, version, binding });
  t.after(async () => {
    journal.close();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(service.paths.directory, { recursive: true, force: true });
  });
  return { root, directory, lease, record, bootstrap, journal, version, binding, service };
}

test('Wave 4A: slow consumer backpressure prioritizes control RPC responses ahead of queued stream events', async (t) => {
  const f = await controlFixture(t);
  // Seed a large journal backlog (~160 frames x 32 KiB = ~5 MiB) so TCP send
  // buffers saturate when the client pauses reading.
  const payloadChunk = 'x'.repeat(32 * 1024);
  for (let i = 1; i <= 160; i++) {
    f.journal.append({ type: 'crossnode.runtime.event', seq_hint: i, text: payloadChunk });
  }
  f.journal.flush();

  const sock = net.connect(f.service.paths.socket);
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', resolve);
    sock.once('error', reject);
  });
  t.after(() => sock.destroy());

  const decoder = new ControlFrameDecoder();
  const received: ControlFrame[] = [];
  sock.on('data', (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) received.push(frame);
  });

  const sendReq = (id: string, method: string, params: Record<string, unknown> = {}) => {
    sock.write(encodeControlFrame({ type: 'request', id, method, params }));
  };
  const waitFrame = async (pred: (frame: ControlFrame) => boolean, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = received.find(pred);
      if (found) return found;
      await delay(10);
    }
    throw new Error('Timed out waiting for control frame');
  };

  sendReq('req-hello', 'hello', {});
  const helloResp = await waitFrame((frame) => frame.meta.type === 'response' && frame.meta.id === 'req-hello');
  assert.equal(helloResp.meta.ok, true);
  assert.ok(helloResp.meta.result.capabilities.includes('control_response_priority'));
  assert.ok(helloResp.meta.result.capabilities.includes('stage_chunk_256k'));

  // Attach to the heavy journal backlog, then pause client reads immediately to
  // force kernel/socket backpressure on the server side.
  sendReq('req-attach', 'attach', {
    record: f.record,
    cursor: { seq: 0, offset: 0 },
    subscription: 'sub-heavy',
  });
  await waitFrame((frame) => frame.meta.type === 'response' && frame.meta.id === 'req-attach');

  sock.pause();
  // Give the server time to fill the TCP send buffer and hit waitingDrain=true.
  await delay(120);
  // Issue urgent control RPCs while the stream is deeply backpressured.
  sendReq('req-urgent-inspect', 'inspect', { record: f.record });
  sendReq('req-urgent-diag', 'diagnostics', {});
  await delay(60);

  // Resume reading and verify urgent RPC responses preempt remaining stream events.
  sock.resume();
  const inspectResp = await waitFrame((frame) => frame.meta.type === 'response' && frame.meta.id === 'req-urgent-inspect');
  const diagResp = await waitFrame((frame) => frame.meta.type === 'response' && frame.meta.id === 'req-urgent-diag');
  assert.equal(inspectResp.meta.ok, true);
  assert.equal(diagResp.meta.ok, true);

  // Wait until all 160 journal events have arrived and verify strict seq continuity.
  await waitFrame(() => {
    const dataEvents = received.filter(
      (frame) => frame.meta.type === 'event' && frame.meta.event === 'data' && !frame.payload.toString('utf8').includes('durable_heartbeat'),
    );
    return dataEvents.length >= 160;
  }, 8000);

  const inspectIdx = received.indexOf(inspectResp);
  const lastDataIdx = received.reduce(
    (last, frame, idx) =>
      frame.meta.type === 'event' && frame.meta.event === 'data' && !frame.payload.toString('utf8').includes('durable_heartbeat')
        ? idx
        : last,
    -1,
  );
  assert.ok(
    inspectIdx >= 0 && inspectIdx < lastDataIdx,
    `Urgent control response (idx=${inspectIdx}) must arrive ahead of remaining backlogged events (lastDataIdx=${lastDataIdx})`,
  );

  // Verify zero gaps/reordering across all 160 streamed frames.
  const seqs = received
    .filter((frame) => frame.meta.type === 'event' && frame.meta.event === 'data')
    .map((frame) => JSON.parse(frame.payload.toString('utf8')))
    .filter((entry) => typeof entry.seq === 'number')
    .map((entry) => entry.seq);
  assert.equal(seqs.length, 160);
  for (let i = 0; i < seqs.length; i++) assert.equal(seqs[i], i + 1);

  sendReq('req-unsub', 'unsubscribe', { subscription: 'sub-heavy' });
  const unsubResp = await waitFrame((frame) => frame.meta.type === 'response' && frame.meta.id === 'req-unsub');
  assert.equal(unsubResp.meta.ok, true);
});

test('Wave 4B: writeControlFrame avoids payload copy, observer streams multi-MiB frames in O(N), and chunked base64 image validation stays exact', async (t) => {
  // 1. writeControlFrame corks and writes payload Buffer by reference without copying.
  const payload = Buffer.alloc(512 * 1024, 0x41);
  const writtenChunks: Buffer[] = [];
  let corkCount = 0;
  let uncorkCount = 0;
  const mockWritable = {
    cork() { corkCount++; },
    uncork() { uncorkCount++; },
    write(chunk: Buffer, cb?: (error?: Error | null) => void) {
      writtenChunks.push(chunk);
      cb?.(null);
      return true;
    },
  };
  const ok = writeControlFrame(mockWritable, { type: 'chunk', id: 'req-1', index: 0, offset: 0 }, payload);
  assert.equal(ok, true);
  assert.equal(corkCount, 1);
  assert.equal(uncorkCount, 1);
  assert.equal(writtenChunks.length, 2);
  assert.equal(writtenChunks[1], payload, 'payload Buffer must be written by reference without Buffer.concat copy');

  const decoder = new ControlFrameDecoder();
  const decoded = decoder.push(Buffer.concat(writtenChunks));
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].meta.type, 'chunk');
  assert.equal(decoded[0].payload.length, payload.length);

  // Empty payload writes 1 chunk and decodes to zero-length Buffer.
  writtenChunks.length = 0;
  writeControlFrame(mockWritable, { type: 'response', id: 'r1', ok: true, result: { ok: true } });
  assert.equal(writtenChunks.length, 1);
  const decodedEmpty = decoder.push(writtenChunks[0]);
  assert.equal(decodedEmpty.length, 1);
  assert.equal(decodedEmpty[0].payload.length, 0);

  // 2. streamDurableRuntime streams a ~2.5 MiB journal frame across 10 x 256 KiB reads with writeBuffer.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wave4-obs-'));
  await fs.chmod(dir, 0o700);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const lease = randomBytes(24).toString('hex');
  const digest = durableLeaseDigest(lease);
  const bootstrapFile = path.join(dir, 'runtime-bootstrap.json');
  await fs.writeFile(
    bootstrapFile,
    JSON.stringify({
      protocol_version: 3,
      durable: true,
      parent_stdin: false,
      runtime_directory: dir,
      control_lease: lease,
      command_file: path.join(dir, 'runtime-command-' + lease + '.json'),
    }),
    { mode: 0o600 },
  );
  const journal = new DurableRuntimeJournal(dir, lease);
  const bigText = 'M'.repeat(2_500_000);
  const f1 = journal.append({ type: 'crossnode.runtime.event', big: bigText });
  const f2 = journal.append({ type: 'crossnode.runtime.done', id: 'turn-big' });
  journal.close();

  const streamedBuffers: Buffer[] = [];
  await streamDurableRuntime({
    filename: bootstrapFile,
    digest,
    seq: 0,
    offset: 0,
    signal: new AbortController().signal,
    writeBuffer: async (frame) => {
      streamedBuffers.push(frame);
    },
  });
  assert.equal(streamedBuffers.length, 2);
  const parsed1 = JSON.parse(streamedBuffers[0].toString('utf8'));
  const parsed2 = JSON.parse(streamedBuffers[1].toString('utf8'));
  assert.equal(parsed1.seq, f1.seq);
  assert.equal(parsed1.offset, f1.offset);
  assert.equal(parsed1.frame.big.length, 2_500_000);
  assert.equal(parsed2.seq, f2.seq);
  assert.equal(parsed2.offset, f2.offset);

  // 3. Chunked base64 validation handles >1 MiB valid PNG and rejects malformed chunks/padding/magic.
  const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const pngBody = randomBytes(1_200_001); // non-multiple of 3 to exercise '=' padding
  const pngBytes = Buffer.concat([pngHeader, pngBody]);
  const pngBase64 = pngBytes.toString('base64');
  const pngSha = 'sha256:' + sha(pngBytes);
  assert.equal(isCanonicalBase64(pngBase64), true);
  assert.equal(isCanonicalBase64(pngBase64.slice(0, 300_000) + '!' + pngBase64.slice(300_001)), false);

  const validated = validateNativeImageInputs(
    [{ mime_type: 'image/png', image_base64: pngBase64, bytes: pngBytes.length, sha256: pngSha }],
    agentImageLimits.claude,
  );
  assert.equal(validated.length, 1);
  assert.equal(validated[0].bytes, pngBytes.length);

  // Corrupt a byte in the middle of the multi-chunk base64 string -> SHA mismatch rejected.
  const mid = 400_000;
  const flippedChar = pngBase64[mid] === 'A' ? 'B' : 'A';
  const tampered = pngBase64.slice(0, mid) + flippedChar + pngBase64.slice(mid + 1);
  assert.throws(
    () =>
      validateNativeImageInputs(
        [{ mime_type: 'image/png', image_base64: tampered, bytes: pngBytes.length, sha256: pngSha }],
        agentImageLimits.claude,
      ),
    /Image bytes or hash do not match/,
  );

  // Wrong magic header rejected.
  const fakePng = Buffer.concat([Buffer.from('NOTAPNG!'), randomBytes(128)]);
  assert.throws(
    () =>
      validateNativeImageInputs(
        [{ mime_type: 'image/png', image_base64: fakePng.toString('base64'), bytes: fakePng.length, sha256: 'sha256:' + sha(fakePng) }],
        agentImageLimits.claude,
      ),
    /declared image format/,
  );
});

test('Wave 4B+4C: RemoteControlClient negotiates 256 KiB pipelined chunks, finishes asynchronously, and caches verified claimed inbox', async (t) => {
  // Part 1: Verify pipelined concurrency and capability-negotiated 256 KiB chunk sizing against a mock channel.
  let activeWrites = 0;
  let maxConcurrentWrites = 0;
  const receivedChunks: Buffer[] = [];
  const decoder = new ControlFrameDecoder();
  const mockChannel = new Duplex({
    writableHighWaterMark: 1024 * 1024,
    read() {},
    write(chunk: Buffer, _enc, cb) {
      for (const frame of decoder.push(chunk)) {
        if (frame.meta.type === 'request' && frame.meta.method === 'hello') {
          this.push(
            encodeControlFrame({
              type: 'response',
              id: frame.meta.id,
              ok: true,
              result: {
                protocol: 1,
                root: '/opt/cns',
                version: '1'.repeat(64),
                epoch: 'ep-pipe',
                uid: 1000,
                capabilities: ['stage', 'stage_chunk_256k', 'commit', 'discard'],
              },
            }),
          );
          cb();
          return;
        }
        if (frame.meta.type === 'chunk') {
          receivedChunks.push(frame.payload);
        }
        if (frame.meta.type === 'finish') {
          this.push(encodeControlFrame({ type: 'response', id: frame.meta.id, ok: true, result: { stage_id: 'pipe-stage-1' } }));
        }
      }
      setTimeout(cb, 10);
    },
  });
  const origWrite = mockChannel.write.bind(mockChannel);
  mockChannel.write = ((chunk: any, ...rest: any[]) => {
    const maybeCb = typeof rest[0] === 'function' ? rest[0] : typeof rest[1] === 'function' ? rest[1] : undefined;
    if (!maybeCb) return origWrite(chunk, ...rest);
    activeWrites++;
    maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
    const wrappedCb = (err?: Error | null) => {
      activeWrites--;
      maybeCb(err);
    };
    return typeof rest[0] === 'function' ? origWrite(chunk, wrappedCb) : origWrite(chunk, rest[0], wrappedCb);
  }) as any;
  const channelWithStderr = Object.assign(mockChannel, { stderr: new PassThrough(), close() { mockChannel.destroy(); } });
  const pipeClient = new RemoteControlClient({
    open: async () => channelWithStderr as unknown as ClientChannel,
    expectedRoot: '/opt/cns',
    expectedVersion: '1'.repeat(64),
    connectTimeoutMs: 2000,
    requestTimeoutMs: 3000,
  });
  t.after(() => pipeClient.close());

  const bigCommand = Buffer.alloc(1024 * 1024 + 50_000, 0x62); // >1 MiB => 5 chunks of <= 256 KiB
  const stageRes = await pipeClient.stage({ lease_sha256: 'a'.repeat(64) }, [
    { name: 's.token', bytes: 'tok' },
    { name: 's.bridge.json', bytes: '{}' },
    { name: 's.mcp.json', bytes: '{}' },
    { name: 'runtime-command.json', bytes: bigCommand },
  ]);
  assert.equal(stageRes.stage_id, 'pipe-stage-1');
  const cmdChunks = receivedChunks.slice(3);
  assert.equal(cmdChunks.length, 5, '1.05 MiB command must split into 5 x <=256 KiB chunks when stage_chunk_256k is supported');
  assert.ok(cmdChunks.every((c) => c.length <= 256 * 1024));
  assert.equal(cmdChunks[0].length, 256 * 1024);
  assert.ok(maxConcurrentWrites >= 2, `Expected pipelined concurrent writes, got maxConcurrentWrites=${maxConcurrentWrites}`);
  assert.deepEqual(Buffer.concat(cmdChunks), bigCommand);

  // Part 2: End-to-end stage + async fsync + commit against real startRemoteControlService,
  // plus verified inbox cache hit across stage() -> commit() after a prior large command.
  const f = await controlFixture(t);
  const realClient = new RemoteControlClient({
    open: async () => {
      const sock = net.connect(f.service.paths.socket);
      await new Promise<void>((yes, no) => { sock.once('connect', yes); sock.once('error', no); });
      return Object.assign(sock, { stderr: new PassThrough(), close() { sock.destroy(); } }) as unknown as ClientChannel;
    },
    expectedRoot: f.root,
    expectedVersion: f.version,
    expectedBinding: f.binding,
    connectTimeoutMs: 2000,
    requestTimeoutMs: 5000,
  });
  t.after(() => realClient.close());

  const turn1Cmd = {
    id: 'turn-large-1',
    input: { dsh_lease_id: f.lease, prompt: 'hello', pad: 'Z'.repeat(600_000) },
  };
  const turn1Bytes = Buffer.from(JSON.stringify(turn1Cmd));
  const staged1 = await realClient.stage(f.record, [
    { name: 'turn-large-1.token', bytes: 'tok-1' },
    { name: 'turn-large-1.bridge.json', bytes: '{}' },
    { name: 'turn-large-1.mcp.json', bytes: '{}' },
    { name: path.basename(f.bootstrap.command_file), bytes: turn1Bytes },
  ]);
  await realClient.commitStage(staged1.stage_id, () => {});
  assert.deepEqual(await fs.readFile(f.bootstrap.command_file), turn1Bytes);

  // Claim turn 1 via DurableRuntimeJournal so inbox is claimed, then verify RemoteControlRuntime
  // populates verifiedInboxCache on stage(), hits the same entry on repeat assertInboxClaimed,
  // and invalidates the cache on commit().
  assert.equal(f.journal.claim('turn-large-1', turn1Cmd), true);
  const runtime = new RemoteControlRuntime(f.root);
  const cache = (runtime as any).verifiedInboxCache as Map<string, { cmdSig: string; accPath: string; accSig: string }>;
  assert.equal(cache.size, 0);
  const cmd2Bytes = Buffer.from(JSON.stringify({ id: 'turn-2', input: { dsh_lease_id: f.lease } }));
  const stage2 = runtime.stage(
    f.record,
    [
      { name: 'turn-2.token', size: 5 },
      { name: 'turn-2.bridge.json', size: 2 },
      { name: 'turn-2.mcp.json', size: 2 },
      { name: path.basename(f.bootstrap.command_file), size: cmd2Bytes.length },
    ],
    'req-cache-test',
  );
  const cachedAfterStage = cache.get(f.bootstrap.command_file);
  assert.ok(cachedAfterStage, 'stage() must cache stat-verified claimed inbox fingerprint');

  // Re-running assertInboxClaimed with unchanged command & accepted files hits the same cached entry.
  (runtime as any).assertInboxClaimed(f.record, f.bootstrap.command_file);
  assert.equal(cache.get(f.bootstrap.command_file), cachedAfterStage, 'unchanged claimed inbox must hit cached fingerprint without re-reading');

  runtime.chunk(stage2, 0, 0, Buffer.from('tok-2'));
  runtime.chunk(stage2, 1, 0, Buffer.from('{}'));
  runtime.chunk(stage2, 2, 0, Buffer.from('{}'));
  runtime.chunk(stage2, 3, 0, cmd2Bytes);
  await runtime.finishStageAsync(stage2);
  runtime.commit(stage2);
  assert.equal(cache.has(f.bootstrap.command_file), false, 'commit() must invalidate verifiedInboxCache');
  // Now the newly committed turn-2 is unclaimed -> staging turn-3 must fail with BUSY.
  assert.throws(
    () =>
      runtime.stage(
        f.record,
        [
          { name: 'turn-3.token', size: 5 },
          { name: 'turn-3.bridge.json', size: 2 },
          { name: 'turn-3.mcp.json', size: 2 },
          { name: path.basename(f.bootstrap.command_file), size: 2 },
        ],
        'req-busy-test',
      ),
    { code: 'BUSY' },
  );
});

test('Wave 4D: incremental bundle inventory index skips unchanged file hashing and background cleanup enforces safety & cooldown', async (t) => {
  // 1. Incremental bundle inventory index via isolated VM.
  const root = '/srv/crossnode';
  const vCurrent = 'a'.repeat(64);
  const vOld = 'b'.repeat(64);
  type FsEntry = { bytes?: Buffer; directory?: boolean; uid: number; mode: number; mtimeMs: number; ctimeMs: number };
  const entries = new Map<string, FsEntry>();
  const mkdir = (p: string, mtimeMs = 100) => {
    if (!entries.has(p)) entries.set(p, { directory: true, uid: 1000, mode: 0o700, mtimeMs, ctimeMs: mtimeMs });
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
    bytes: Buffer.from(JSON.stringify({ bundle_directory: root + '/runtime-bundles/' + vCurrent })),
    uid: 1000,
    mode: 0o600,
    mtimeMs: 500,
    ctimeMs: 500,
  });
  for (const [ver, mtimeMs] of [
    [vCurrent, 500],
    [vOld, 100],
  ] as const) {
    mkdir(root + '/runtime-bundles/' + ver, mtimeMs);
    entries.set(root + '/runtime-bundles/' + ver + '/crossnode-mcp.mjs', {
      bytes: Buffer.from('mcp-' + ver),
      uid: 1000,
      mode: 0o600,
      mtimeMs,
      ctimeMs: mtimeMs,
    });
  }

  let bundleFileReads = 0;
  const err = (code: string) => Object.assign(Error(code), { code });
  const getEntry = (p: string) => {
    const e = entries.get(p);
    if (!e) throw err('ENOENT');
    return e;
  };
  const fakeFs = {
    lstatSync: (p: string) => {
      const e = getEntry(p);
      return {
        uid: e.uid,
        mode: e.mode,
        size: e.bytes?.length ?? 0,
        mtimeMs: e.mtimeMs,
        ctimeMs: e.ctimeMs,
        isDirectory: () => !!e.directory,
        isFile: () => !!e.bytes,
        isSymbolicLink: () => false,
      };
    },
    readdirSync: (p: string) => {
      getEntry(p);
      const prefix = p.endsWith('/') ? p : p + '/';
      const out = new Set<string>();
      for (const k of entries.keys()) {
        if (k.startsWith(prefix)) {
          const r = k.slice(prefix.length);
          if (r && !r.includes('/')) out.add(r);
        }
      }
      return [...out];
    },
    readFileSync: (p: string, enc?: string) => {
      if (p.endsWith('.mjs')) bundleFileReads++;
      const b = getEntry(p).bytes!;
      return enc ? b.toString(enc as BufferEncoding) : b;
    },
  };

  const runInventory = (knownFiles?: Record<string, Record<string, { size: number; mtime_ms: number; ctime_ms?: number; sha256: string }>>) => {
    let out = '';
    vm.runInNewContext('(function(){' + cnsBundleInventoryProgram({ root, user: 'dev', knownFiles }) + '})()', {
      Buffer,
      require: (name: string) =>
        name === 'fs'
          ? fakeFs
          : name === 'path'
            ? path.posix
            : name === 'os'
              ? { userInfo: () => ({ username: 'dev', homedir: '/home/dev' }) }
              : { createHash },
      process: { platform: 'linux', getuid: () => 1000 },
      console: { log: (line: string) => { out = line; } },
    });
    return JSON.parse(out);
  };

  const cache = new RemoteBundleInventoryCache();
  // First scan: cold cache hashes both .mjs files.
  const first = runInventory(cache.knownFiles('node-1', 'rt-hash'));
  assert.equal(first.hashed_files, 2);
  assert.equal(first.reused_index_files, 0);
  assert.equal(bundleFileReads, 2);
  cache.update('node-1', 'rt-hash', first);

  // Second scan: warm incremental index reuses both digests with ZERO .mjs file reads!
  bundleFileReads = 0;
  const second = runInventory(cache.knownFiles('node-1', 'rt-hash'));
  assert.equal(second.hashed_files, 0);
  assert.equal(second.reused_index_files, 2);
  assert.equal(bundleFileReads, 0);
  assert.deepEqual(second.directories.map((d: any) => d.file_hashes), first.directories.map((d: any) => d.file_hashes));

  // Mutate one file's mtimeMs -> ONLY that file is re-hashed.
  const oldFilePath = root + '/runtime-bundles/' + vOld + '/crossnode-mcp.mjs';
  entries.set(oldFilePath, {
    bytes: Buffer.from('mcp-updated-' + vOld),
    uid: 1000,
    mode: 0o600,
    mtimeMs: 999,
    ctimeMs: 999,
  });
  const third = runInventory(cache.knownFiles('node-1', 'rt-hash'));
  assert.equal(third.hashed_files, 1);
  assert.equal(third.reused_index_files, 1);
  assert.equal(bundleFileReads, 1);

  // 2. Background bundle cleanup scheduler guards incomplete references, enforces cooldown, and supports force/close.
  const pool = new ConversationRuntimes({ live: new Map([['remote-1', {}]]) } as unknown as Nodes, 4);
  t.after(() => pool.close());

  let cleanupCalls = 0;
  t.mock.method(pool, 'cleanupRemoteBundles', (async () => {
    cleanupCalls++;
    await delay(10);
    return {
      node_id: 'remote-1',
      dry_run: false,
      plan: {} as any,
      deleted_directories: [],
      skipped_directories: [],
      deleted_blobs: [],
      freed_bytes: 0,
      retired_clients: { retired: 0, kept: 0, clients: [] },
    };
  }) as any);

  // Without referencedDurableRecords wired, background cleanup MUST refuse to run.
  assert.equal(pool.scheduleBackgroundBundleCleanup('remote-1', { delayMs: 0 }), null);
  assert.equal(cleanupCalls, 0);

  // Wire complete references -> runs once, then cooldown blocks immediate repeat unless forced.
  pool.referencedDurableRecords = () => [];
  const firstRun = pool.scheduleBackgroundBundleCleanup('remote-1', { delayMs: 0 });
  assert.ok(firstRun);
  // Concurrent in-flight request deduplicated.
  assert.equal(pool.scheduleBackgroundBundleCleanup('remote-1', { delayMs: 0 }), null);
  await firstRun;
  assert.equal(cleanupCalls, 1);

  // Within cooldown window -> throttled.
  assert.equal(pool.scheduleBackgroundBundleCleanup('remote-1', { delayMs: 0 }), null);
  assert.equal(cleanupCalls, 1);

  // Forced run bypasses cooldown.
  const forcedRun = pool.scheduleBackgroundBundleCleanup('remote-1', { delayMs: 0, force: true });
  assert.ok(forcedRun);
  await forcedRun;
  assert.equal(cleanupCalls, 2);

  // Local node never schedules remote bundle cleanup.
  assert.equal(pool.scheduleBackgroundBundleCleanup('local', { delayMs: 0, force: true }), null);
});
