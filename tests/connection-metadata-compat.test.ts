import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createFixture } from '../scripts/fixture.ts';
import { connectionSchema } from '../packages/connection-service/src/contracts.ts';
import { hostBinding } from '../packages/connection-service/src/catalogue.ts';
import { SshConnectionTransport } from '../packages/connection-service/src/transport.ts';
import type { WorkerSshClient } from '../packages/connection-service/src/ssh-broker.ts';

test('new worker negotiates metadata batching with new brokers and retains old broker support', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-metadata-compat-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-metadata-compat-'));
    await fs.rm(directory, { recursive: true });
  });
  for (const mode of ['old', 'new', 'timeout', 'unsupported-batch', 'wrong-token'] as const) {
    const fixture = await createFixture(path.join(directory, mode));
    const profile = connectionSchema.parse({ version: 1, id: 'fixture', host_config_file: fixture.hostFile,
      grant_id: fixture.config.grants[0].id, remote_directory: '/fixture/bridge',
      node: { id: 'fixture', name: 'Fixture', host: '127.0.0.1', port: 22, username: 'fixture',
        host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/fixture', remote_node: '/usr/bin/node' },
    });
    const calls: Array<{action:string;name?:string}> = [];
    const broker = { async call(action: string, params: any = {}) {
      calls.push({ action, ...(params.name ? {name: params.name} : {}) });
      if (action === 'release') return {};
      if (action === 'connect') return mode === 'old' ? { connected: true } : { connected: true, capabilities: ['metadata'] };
      if (action === 'metadata') {
        if (mode === 'timeout') throw Object.assign(new Error('synthetic timeout'), { code: 'CONNECTION_TIMEOUT' });
        if (mode === 'unsupported-batch') throw Object.assign(new Error('synthetic unknown'), { code: 'INVALID_REQUEST' });
        return { port: 54321, capability: mode === 'wrong-token' ? 'wrong' : fixture.token };
      }
      if (action === 'read') {
        const data = params.name === 'bridge.json' ? JSON.stringify({ endpoint_file: '/fixture/bridge/endpoint.json', token_file: '/fixture/bridge/capability.token' })
          : params.name === 'endpoint.json' ? JSON.stringify({ endpoint: 'http://127.0.0.1:54321' }) : fixture.token;
        return Buffer.from(data).toString('base64');
      }
      if (action === 'forward') return { remote_port: 54321 };
      throw new Error('Unexpected action');
    } } as unknown as WorkerSshClient;
    const transport = new SshConnectionTransport(profile, {}, hostBinding(fixture.config), fixture.config.grants[0].expires_at, () => {}, broker);
    try {
      await transport.open();
      if (mode === 'old' || mode === 'new') {
        await transport.connect(new AbortController().signal);
        assert.equal(transport.health().tunnel, true);
        assert.deepEqual(calls.map(c=>c.action), mode === 'old' ? ['connect','read','read','read','forward'] : ['connect','metadata','forward']);
        if (mode === 'old') assert.deepEqual(calls.filter(c=>c.action==='read').map(c=>c.name), ['bridge.json','capability.token','endpoint.json']);
      } else {
        await assert.rejects(transport.connect(new AbortController().signal), {
          code: mode === 'timeout' ? 'CONNECTION_TIMEOUT' : mode === 'unsupported-batch' ? 'INVALID_REQUEST' : 'CAPABILITY_MISMATCH',
        });
        assert.deepEqual(calls.map(c=>c.action), ['connect','metadata']);
        assert.equal(transport.health().tunnel, false);
      }
    } finally { await transport.close(); }
  }
});
