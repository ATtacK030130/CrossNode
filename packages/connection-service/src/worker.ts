import path from 'node:path';
import { ConnectionCatalogue } from './catalogue.ts';
import { ConnectionRuntime } from './runtime.ts';
import { SshConnectionTransport } from './transport.ts';
import { safeCode, emptyHealth } from './contracts.ts';
import type { Credentials } from './contracts.ts';
import {WorkerSshClient} from './ssh-broker.ts';

const [directory, connectionId] = process.argv.slice(2);
if (!directory || !connectionId || !process.send)
  throw new Error('Worker requires supervisor IPC.');

async function main() {
const catalogue = new ConnectionCatalogue(path.join(directory, 'connections.sqlite'));
const send = (value: unknown) => {
  if (process.connected) process.send?.(value, () => {});
};
let transport: SshConnectionTransport | undefined;
let runtime: ConnectionRuntime | undefined;
const broker=new WorkerSshClient();
const openingAbort = new AbortController();
const startedAt = performance.now();
const stage = (stage: string, phase: 'begin' | 'end') => send({
  type: 'shutdown.stage', stage, phase, elapsed_ms: Math.round(performance.now() - startedAt),
});
let stopping = false;
const timer = setInterval(() => send({ type: 'heartbeat', at: new Date().toISOString() }), 1000);
const abort = () => {
  if (!stopping) stage('stop', 'begin');
  stopping = true;
  openingAbort.abort();
  runtime?.stop();
};
process.on('disconnect', abort);
process.once('SIGTERM', abort);
process.once('SIGINT', abort);
process.on('message', (message: any) => {
  if (message?.type === 'stop') abort();
  if (message?.type === 'renew') {
    try {
      const record = catalogue.get(connectionId);
      if (runtime) runtime.profile.lifetime = record.profile.lifetime;
      transport?.renew(record.expires_at);
      send({ type: 'reply', request_id: message.request_id, ok: true });
    } catch (error) {
      send({
        type: 'reply',
        request_id: message.request_id,
        ok: false,
        code: safeCode(error),
      });
    }
  }
});
try {
  const input = await new Promise<{ credentials: Credentials }>((resolve, reject) => {
    process.once('message', resolve);
    process.once('disconnect', () => reject(new Error('Supervisor disconnected.')));
  });
  const record = catalogue.get(connectionId);
  openingAbort.signal.throwIfAborted();
  transport = new SshConnectionTransport(
    record.profile,
    input.credentials ?? {},
    record.binding_hash,
    record.expires_at,
    (port) => catalogue.bindPort(connectionId, port),
    broker,
  );
  transport.onLifecycleStage = stage;
  stage('transport.open', 'begin');
  try { await transport.open(openingAbort.signal); }
  finally { stage('transport.open', 'end'); }
  runtime = new ConnectionRuntime(record.profile, transport, (status) =>
    send({ type: 'status', status }),
  );
  if (stopping || !process.connected) runtime.stop();
  await runtime.run();
} catch (error) {
  const record = catalogue.get(connectionId);
  send({
    type: 'status',
    status: {
      state: stopping ? 'stopped' : 'blocked',
      reason: stopping ? 'STOPPED_BY_OWNER' : safeCode(error),
      health: emptyHealth(),
      attempt: 0,
      retry_at: null,
      last_healthy_at: null,
      heartbeat_at: new Date().toISOString(),
      expires_at: record.expires_at,
      expiry_warning: false,
      unresolved_operations: 0,
    },
  });
  process.exitCode = stopping ? 0 : 1;
} finally {
  clearInterval(timer);
  await transport?.close();
  broker.close();
  catalogue.close();
  stage('worker.cleanup', 'end');
  if (process.connected) process.disconnect();
}
}

void main().catch(() => {
  process.exitCode = 1;
});
