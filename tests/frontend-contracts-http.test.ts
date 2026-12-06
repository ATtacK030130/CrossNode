import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { CrossnodeClient, CrossnodeApiError } from '../packages/client/src/index.ts';
import { ServiceControl } from '../packages/connection-service/src/control.ts';
import { eventEpoch } from '../packages/p0-host/src/event-cursor.ts';
import { fail } from '../packages/contracts/src/index.ts';

async function setup(t: TestContext, withService = false) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-contract-http-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await fs.mkdir(path.join(directory, 'service'));
  const service = withService ? await ServiceControl.open(path.join(directory, 'service')) : null;
  const server = new WorkbenchServer(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  await host.listen();
  const launch = await server.listen();
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const headers = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    origin: launch.endpoint,
    'X-Crossnode-Control': '1',
    'Content-Type': 'application/json',
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const authenticated = new Headers(init?.headers);
    for (const [key, value] of Object.entries(headers)) authenticated.set(key, value);
    return originalFetch(input, { ...init, headers: authenticated });
  };
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await server.close();
    await service?.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-contract-http-'));
    await fs.rm(directory, { recursive: true });
  });
  return { server, service, host, client: new CrossnodeClient(launch.endpoint + '/api/v1') };
}

test('Owner HTTP errors carry rejection evidence and preserve uncertain effects with the original request ID', async (t) => {
  const f = await setup(t);
  const check = (outcome: string, requestId: string) => (e: unknown) => {
    assert.ok(e instanceof CrossnodeApiError);
    assert.equal(e.outcome, outcome);
    assert.equal(e.requestId, requestId);
    return true;
  };
  const malformed = 'invalid-limit';
  await assert.rejects(
    f.client.call('sessions.list', { limit: 0 }, { requestId: malformed }),
    check('rejected', malformed),
  );
  const invalidProfile = {
    id: 'wrong-node-profile',
    name: 'No such node',
    provider: 'claude' as const,
    node_id: 'absent-node',
    executable: 'C:/synthetic/no-model.exe',
  };
  const rejection = 'rejected-profile';
  await assert.rejects(
    f.client.call('agent_profiles.create', invalidProfile, { requestId: rejection }),
    check('rejected', rejection),
  );
  await assert.rejects(
    f.client.call('agent_profiles.create', invalidProfile, { requestId: rejection }),
    check('rejected', rejection),
  );
  assert.equal(
    f.server.backend.db
      .prepare('SELECT status FROM management_requests WHERE request_id=?')
      .get(rejection)?.status,
    'rejected',
  );
  // The same domain code after an untracked effect is not proof of rejection.
  let effects = 0;
  f.server.backend.nodes.connect = async () => {
    effects++;
    fail('INVALID_REQUEST', 'Synthetic post-effect failure');
  };
  const uncertain = randomUUID();
  await assert.rejects(
    f.client.call('nodes.connect', { node_id: 'synthetic' }, { requestId: uncertain }),
    check('unknown', uncertain),
  );
  assert.equal(effects, 1);
  f.server.backend.backups.create = async () => {
    effects++;
    fail('VERSION_CONFLICT', 'Synthetic post-effect conflict');
  };
  const durableUnknown = 'durable-unknown';
  await assert.rejects(
    f.client.call('backups.create', {}, { requestId: durableUnknown }),
    check('unknown', durableUnknown),
  );
  await assert.rejects(
    f.client.call('backups.create', {}, { requestId: durableUnknown }),
    check('unknown', durableUnknown),
  );
  assert.equal(effects, 2, 'unknown mutation was not replayed');
  assert.equal(
    f.server.backend.db
      .prepare('SELECT status FROM management_requests WHERE request_id=?')
      .get(durableUnknown)?.status,
    'accepted',
  );
  f.server.backend.db
    .prepare("UPDATE management_requests SET status='rejected',result_json=? WHERE request_id=?")
    .run(
      JSON.stringify({
        code: 'VERSION_CONFLICT',
        message: 'Legacy rejection without effect evidence',
      }),
      durableUnknown,
    );
  await assert.rejects(
    f.client.call('backups.create', {}, { requestId: durableUnknown }),
    check('unknown', durableUnknown),
  );
  assert.equal(effects, 2);
  f.server.backend.db
    .prepare("UPDATE management_requests SET status='completed',result_json='{' WHERE request_id=?")
    .run(durableUnknown);
  await assert.rejects(
    f.client.call('backups.create', {}, { requestId: durableUnknown }),
    check('unknown', durableUnknown),
  );
  assert.equal(effects, 2, 'corrupt stored result did not re-execute the request');
});

test('Connection SSE transmits persistent catalogue epoch, resets ahead/old cursors, and resumes matching events', async (t) => {
  const f = await setup(t, true);
  const catalogue = f.service!.manager.catalogue;
  catalogue.event('match', 'synthetic.one', {});
  catalogue.event('other', 'synthetic.other', {});
  const epoch = eventEpoch(catalogue.db);
  const initialLast = catalogue.events().last_sequence;
  const abort = new AbortController();
  t.after(() => abort.abort());
  const resets: string[] = [];
  let opened: unknown;
  const stream = f.client.connectionEvents(
    999,
    abort.signal,
    (metadata) => {
      opened = metadata;
    },
    'match',
    {
      epoch,
      onReset: (e) => {
        resets.push(e.payload.reason);
      },
    },
  );
  const read = () =>
    Promise.race([
      stream.next(),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error('SSE did not deliver fixture event')),
          5000,
        );
        timer.unref();
      }),
    ]);
  const one = await read();
  assert.equal(one.value?.kind, 'synthetic.one');
  assert.deepEqual(resets, ['cursor_ahead']);
  assert.deepEqual(opened, { epoch, last_sequence: initialLast });
  const newEpoch = eventEpoch(catalogue.db, true);
  catalogue.event('match', 'synthetic.two', {});
  const afterReset = await read();
  assert.equal(afterReset.value?.kind, 'synthetic.one');
  assert.deepEqual(resets, ['cursor_ahead', 'epoch_changed']);
  assert.notEqual(epoch, newEpoch);
  assert.equal((await read()).value?.kind, 'synthetic.two');
  await stream.return(undefined);

  // With a matching epoch, reconnect after the last consumed item without replay.
  const page = catalogue.events();
  assert.equal(page.epoch, newEpoch);
  const end = page.last_sequence;
  catalogue.event('match', 'synthetic.three', {});
  const resumed = f.client.connectionEvents(end, abort.signal, undefined, 'match', {
    epoch: newEpoch,
    onReset: () => assert.fail('unexpected reset'),
  });
  assert.equal((await resumed.next()).value?.kind, 'synthetic.three');
  await resumed.return(undefined);
});

test('Connection catalogue epoch survives reopen and changes with a rebuilt database', async (t) => {
  const { ConnectionCatalogue } = await import('../packages/connection-service/src/catalogue.ts');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-catalogue-epoch-'));
  const filename = path.join(directory, 'catalogue.sqlite');
  let catalogue = new ConnectionCatalogue(filename);
  catalogue.event(null, 'fixture', {});
  const epoch = catalogue.events().epoch;
  catalogue.close();
  catalogue = new ConnectionCatalogue(filename);
  assert.equal(catalogue.events().epoch, epoch);
  catalogue.close();
  await fs.rename(filename, filename + '.previous');
  catalogue = new ConnectionCatalogue(filename);
  assert.notEqual(catalogue.events().epoch, epoch);
  assert.equal(catalogue.events().last_sequence, 0);
  catalogue.close();
  t.after(async () => {
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-catalogue-epoch-'));
    await fs.rm(directory, { recursive: true });
  });
});
