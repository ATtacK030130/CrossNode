import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ClientChannel } from 'ssh2';
import { readRemoteQuota } from '../packages/coordinator/src/remote-quota-reader.ts';
import { catalogProfileSchema } from '../packages/agent-host/src/model-catalog.ts';
import type { CatalogProfile } from '../packages/agent-host/src/model-catalog.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import type { QuotaReaderResult } from '../packages/agent-host/src/quota-reader-contract.ts';

function fixture(t: TestContext) {
  // The fake transport never executes this source. Avoid depending on dist or
  // touching any native account, executable, credential file or SSH service.
  const read = t.mock.method(fs, 'readFile', (async (filename: unknown) => {
    assert.ok(
      String(filename).replaceAll('\\', '/').endsWith('/dist/remote/crossnode-agent-quota.mjs'),
    );
    return '// Synthetic quota reader source';
  }) as unknown as typeof fs.readFile);
  syncBuiltinESMExports();
  t.after(() => {
    read.mock.restore();
    syncBuiltinESMExports();
  });
  const config: Record<string, unknown> = {
    id: 'fixture',
    username: 'fixture',
    remote_node: '/fixture/node',
  };
  const calls: Array<{ profile: CatalogProfile; command: string; source?: string }> = [];
  let responseProvider: CatalogProfile['provider'] | undefined;
  const nodes = {
    config: () => config,
    exec: async (_id: string, command: string) => {
      const encoded = /'--profile-base64' '([^']+)'/.exec(command)?.[1];
      assert.ok(encoded);
      const profile = catalogProfileSchema.parse(
        JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')),
      );
      const call = { profile, command, source: undefined as string | undefined };
      calls.push(call);
      const channel = Object.assign(new EventEmitter(), {
        stderr: new PassThrough(),
        close: () => {},
        end: (source: string) => {
          call.source = source;
          const result: QuotaReaderResult = {
            update: {
              version: 1,
              provider: responseProvider ?? profile.provider,
              observed_at: '2026-11-01T00:00:00.000Z',
              quota: {
                status: 'available',
                windows: [{ id: 'fixture-balance', remaining: 7.5, unit: 'CNY' }],
              },
            },
            source: 'fixture',
            model_called: false,
          };
          queueMicrotask(() => {
            channel.emit('data', Buffer.from(JSON.stringify(result)));
            channel.emit('close', 0);
          });
        },
      });
      return channel as unknown as ClientChannel;
    },
  } as unknown as Nodes;
  return {
    nodes,
    config,
    calls,
    setResponseProvider: (provider: CatalogProfile['provider']) => {
      responseProvider = provider;
    },
  };
}

test('DSH remote quota reaches its node-local reader without a DSH CLI executable', async (t) => {
  const f = fixture(t);
  const profile = catalogProfileSchema.parse({
    provider: 'dsh',
    node_id: 'fixture',
    model_provider: 'official',
    environment_keys: ['FIXTURE_API_KEY'],
    native_config: { kind: 'dsh', provider_file: '/fixture/provider.json', provider: 'official' },
  });
  const result = await readRemoteQuota(profile, f.nodes, new AbortController().signal, true);
  assert.equal(f.calls.length, 1);
  assert.equal(result.update.provider, 'dsh');
  assert.equal(result.update.quota.status, 'available');
  assert.equal(result.update.quota.windows[0].remaining, 7.5);
  assert.equal(result.model_called, false);
  assert.equal(f.calls[0].profile.executable, undefined);
  assert.deepEqual(f.calls[0].profile.native_config, profile.native_config);
  assert.deepEqual(f.calls[0].profile.environment_keys, ['FIXTURE_API_KEY']);
  assert.match(f.calls[0].command, /'--refresh'/);
});

test('Codex and Claude keep their own executable requirement and do not borrow a DSH executable', async (t) => {
  const f = fixture(t);
  f.config.remote_dsh = '/fixture/dsh';
  for (const provider of ['codex', 'claude'] as const) {
    const profile = catalogProfileSchema.parse({ provider, node_id: 'fixture' });
    const missing = await readRemoteQuota(profile, f.nodes, new AbortController().signal);
    assert.equal(missing.update.provider, provider);
    assert.equal(missing.update.quota.reason, 'reader_unavailable');
    assert.deepEqual(missing.update.quota.windows, []);
  }
  assert.equal(f.calls.length, 0);
  for (const provider of ['codex', 'claude'] as const) {
    const executable = '/fixture/' + provider;
    f.config['remote_' + provider] = executable;
    const profile = catalogProfileSchema.parse({ provider, node_id: 'fixture' });
    const available = await readRemoteQuota(profile, f.nodes, new AbortController().signal);
    assert.equal(available.update.provider, provider);
    assert.equal(available.update.quota.status, 'available');
    assert.equal(f.calls.at(-1)!.profile.executable, executable);
  }
});

test('a remote quota response from another provider remains unusable', async (t) => {
  const f = fixture(t);
  f.config.remote_dsh = '/fixture/dsh';
  f.setResponseProvider('codex');
  const profile = catalogProfileSchema.parse({ provider: 'dsh', node_id: 'fixture' });
  const result = await readRemoteQuota(profile, f.nodes, new AbortController().signal);
  assert.equal(result.update.provider, 'dsh');
  assert.equal(result.update.quota.reason, 'read_failed');
  assert.deepEqual(result.update.quota.windows, []);
});
