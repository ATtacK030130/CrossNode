import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { EventEmitter } from 'node:events';
import type { Client, ClientChannel } from 'ssh2';
import { chromium } from 'playwright-core';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { verifyRemoteRuntimeStopped } from '../packages/coordinator/src/conversation-runtimes.ts';
import { controlAddress } from '../packages/connection-service/src/control.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-shutdown-backend-'));
  const source = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(source.config);
  await host.listen();
  const serviceDirectory = path.join(directory, 'service');
  await fs.mkdir(serviceDirectory);
  await fs.writeFile(path.join(serviceDirectory, 'owner.token'), 'synthetic-owner-token');
  const backend = new Backend(host, { connectionServiceDirectory: serviceDirectory });
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-shutdown-backend-'));
    await fs.rm(directory, { recursive: true });
  });
  return { directory, host, backend, serviceDirectory };
}

test('Backend shutdown cancels a pending connection catalogue IPC and joins its read without waiting for the 20 second transport timeout', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  let received!: () => void;
  const receivedRequest = new Promise<void>((resolve) => { received = resolve; });
  const sockets = new Set<Socket>();
  const service = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    socket.once('data', () => received());
    // The supervisor is alive but this reply never arrives.
  });
  await new Promise<void>((resolve) => service.listen(controlAddress(f.serviceDirectory), resolve));
  const request = f.backend.invoke({
    api_version: '1', request_id: randomUUID(), method: 'connections.list', params: {},
  }).then(() => 'resolved', () => 'rejected');
  await receivedRequest;
  const start = performance.now();
  const closing = f.backend.close();
  const result = await Promise.race([closing.then(() => 'closed'), delay(400).then(() => 'waiting')]);
  const elapsed = performance.now() - start;
  // Release the synthetic hold on old implementations so a failed assertion cannot leak handles.
  for (const socket of sockets) socket.destroy();
  await closing;
  await new Promise<void>((resolve) => service.close(() => resolve()));
  assert.equal(await request, 'rejected');
  t.diagnostic(`catalogue_read_shutdown_ms=${Math.round(elapsed)}`);
  assert.equal(result, 'closed', 'Shutdown waited for an obsolete read instead of cancelling its IPC socket');
});

test('Backend shutdown stops an owned telemetry sample before joining the resource sampler', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const id = 'synthetic-telemetry-node';
  f.backend.nodes.register({
    id, name: 'Synthetic telemetry node', host: '127.0.0.1', username: 'fixture',
    host_key_sha256: 'SHA256:' + 'A'.repeat(43), remote_root: '/fixture', remote_claude: '/fixture/claude',
  });
  let clientEnded = 0, channelClosed = 0;
  const client = Object.assign(new EventEmitter(), { end: () => { clientEnded++; } }) as unknown as Client;
  f.backend.nodes.live.set(id, client);
  // Use the actual telemetry collector with an owned synthetic channel; no SSH or service call.
  (f.backend.nodeTelemetry as any).connections = undefined;
  let started!: () => void;
  const sampled = new Promise<void>((resolve) => { started = resolve; });
  const channel = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    close() { channelClosed++; queueMicrotask(() => channel.emit('close', 1)); },
    destroy() { channelClosed++; },
  });
  f.backend.nodes.exec = async () => { started(); return channel as unknown as ClientChannel; };
  const sample = f.backend.nodeTelemetry.get(id);
  (f.backend as any).resourceSampling = sample.then(() => {});
  await sampled;
  const start = performance.now();
  const closing = f.backend.close();
  const result = await Promise.race([closing.then(() => 'closed'), delay(400).then(() => 'waiting')]);
  const elapsed = performance.now() - start;
  channel.emit('close', 1);
  await closing;
  const report = await sample;
  assert.equal(report.reason, 'BACKEND_CLOSING');
  assert.ok(channelClosed > 0, 'Shutdown must close the owned telemetry channel');
  assert.equal(clientEnded, 1, 'Shared SSH is closed only at the final node cleanup stage');
  t.diagnostic(`resource_sampler_shutdown_ms=${Math.round(elapsed)}`);
  assert.equal(result, 'closed', 'Shutdown joined the sample before asking telemetry to stop');
});

test('Backend shutdown interrupts a pending commands_status wait_ms long-poll immediately', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const created = f.host.store.create('local-owner', 'commands_exec', randomUUID(), {
    executable: process.execPath,
    args: ['-e', 'setTimeout(()=>{}, 20000)'],
    idempotency_key: randomUUID(),
  }, {});
  f.host.commands.start(created.operation.id, {
    id: 'node-command',
    executable: process.execPath,
    args: ['-e', 'setTimeout(()=>{}, 20000)'],
    timeout_ms: null,
    max_output_bytes: 65536,
  }, f.host.files.root);
  const waitRequest = f.backend.invoke({
    api_version: '1',
    request_id: randomUUID(),
    method: 'tools.invoke',
    params: {
      project_id: f.host.config.workspace.id,
      request: {
        protocol_version: '0.1',
        tool: 'commands_status',
        arguments: { operation_id: created.operation.id, wait_ms: 20000 },
      },
    },
  }).then(() => 'resolved', () => 'rejected');
  await delay(40);
  const start = performance.now();
  const closing = f.backend.close();
  const outcome = await Promise.race([closing.then(() => 'closed'), delay(600).then(() => 'waiting')]);
  const elapsed = performance.now() - start;
  await f.host.commands.close();
  await closing;
  await waitRequest;
  t.diagnostic(`commands_status_wait_shutdown_ms=${Math.round(elapsed)}`);
  assert.equal(outcome, 'closed', 'Shutdown waited for a 20s command status poll instead of waking it');
});

test('Backend shutdown closes pending browsers before joining reads and aborts read-only RPCs via shutdownSignal', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const stages: string[] = [];
  f.backend.onShutdownStage = (stage, phase) => {
    if (phase === 'begin') stages.push(stage);
  };
  let enteredLaunch!: () => void;
  const launched = new Promise<void>((resolve) => { enteredLaunch = resolve; });
  let releaseLaunch!: (value: unknown) => void;
  const launchHold = new Promise<any>((resolve) => { releaseLaunch = resolve; });
  t.mock.method(chromium, 'launch', () => {
    enteredLaunch();
    return launchHold;
  });
  const pendingBrowser = f.backend.browsers.create(f.host, {
    id: 'late-shutdown-browser',
    url: 'http://127.0.0.1:1',
    channel: 'msedge',
    width: 400,
    height: 400,
  }).then(() => 'resolved', () => 'rejected');
  await launched;

  const nodeId = 'remote-diag-shutdown';
  f.backend.nodes.register({
    id: nodeId,
    name: 'Remote Diagnostic Node',
    host: '127.0.0.1',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'B'.repeat(43),
    remote_root: '/fixture',
    remote_claude: '/fixture/claude',
  });
  let connectStarted!: () => void;
  const connecting = new Promise<void>((resolve) => { connectStarted = resolve; });
  let observedSignal: AbortSignal | undefined;
  f.backend.nodes.ensureConnected = async (_id, signal) => {
    observedSignal = signal;
    connectStarted();
    await new Promise<void>((_resolve, reject) => {
      if (signal?.aborted) { reject(new Error('aborted')); return; }
      signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    return f.backend.nodes.get(nodeId);
  };
  const profile = f.backend.agentProfiles.create({
    id: 'claude-diag-shutdown',
    name: 'Claude Diag',
    provider: 'claude',
    node_id: nodeId,
    environment_keys: [],
  });
  const diagnoseRequest = f.backend.invoke({
    api_version: '1',
    request_id: randomUUID(),
    method: 'agent_profiles.diagnose',
    params: { id: profile.id },
  });
  await connecting;

  const mcpSignal = (f.backend as any).nativeMcp().signal(6000) as AbortSignal;
  assert.equal(mcpSignal.aborted, false);
  const start = performance.now();
  const closing = f.backend.close();
  // Resolve the mocked Playwright launch once browsers.closeAll() begins so
  // the creating browser aborts cleanly without waiting on real Chrome.
  await delay(30);
  releaseLaunch({
    newContext() { throw new Error('Cancelled launch'); },
    close: async () => {},
  });
  const outcome = await Promise.race([closing.then(() => 'closed'), delay(600).then(() => 'waiting')]);
  const elapsed = performance.now() - start;
  await closing;
  await Promise.all([pendingBrowser, diagnoseRequest]);
  assert.equal(mcpSignal.aborted, true);
  assert.equal(observedSignal?.aborted, true);
  assert.ok(stages.indexOf('browsers') >= 0 && stages.indexOf('reads') >= 0);
  assert.ok(stages.indexOf('browsers') < stages.indexOf('reads'), `expected browsers before reads, got ${JSON.stringify(stages)}`);
  t.diagnostic(`browser_and_reads_shutdown_ms=${Math.round(elapsed)}`);
  assert.equal(outcome, 'closed');
});

test('verifyRemoteRuntimeStopped succeeds during Backend shutdown when SSH transport is already live', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const id = 'synthetic-live-stop-node';
  f.backend.nodes.register({
    id,
    name: 'Synthetic live stop node',
    host: '127.0.0.1',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'C'.repeat(43),
    remote_root: '/fixture',
    remote_claude: '/fixture/claude',
  });
  const client = Object.assign(new EventEmitter(), { end: () => {} }) as unknown as Client;
  f.backend.nodes.live.set(id, client);
  (f.backend as any).closing = true;
  f.backend.nodes.exec = async () => {
    const channel = Object.assign(new EventEmitter(), {
      stderr: Object.assign(new EventEmitter(), { resume() {} }),
      close() {},
      end() {
        queueMicrotask(() => {
          channel.emit('data', Buffer.from(JSON.stringify({
            execution_user: 'fixture',
            stopped: true,
            reason: 'OWNED_RUNTIME_STOPPED',
          })));
          channel.emit('close', 0);
        });
      },
    });
    return channel as unknown as ClientChannel;
  };
  const proof = await verifyRemoteRuntimeStopped(f.backend.nodes, {
    node_id: id,
    provider: 'claude',
    runtime_directory: '/fixture/runtime',
  });
  assert.deepEqual(proof, { stopped: true, reason: 'OWNED_RUNTIME_STOPPED' });
});
