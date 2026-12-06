import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  controlAddress,
  serviceCall,
  serviceDirectory,
  ServiceControl,
} from '../packages/connection-service/src/control.ts';
import {
  readServiceLocation,
  rememberServiceLocation,
} from '../packages/connection-service/src/location.ts';

test('Service IPC resolves directory aliases before deriving its control address', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-service-paths-'));
  const state = await serviceDirectory(path.join(base, 'state'));
  const alias = path.join(base, 'alias');
  await fs.symlink(state, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const service = await ServiceControl.open(alias);
  t.after(async () => {
    await service.close();
    await fs.unlink(alias);
    const resolved = path.resolve(base);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-service-paths-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  assert.equal(service.directory, state);
  const recorded = JSON.parse(await fs.readFile(path.join(state, 'service-state.json'), 'utf8'));
  assert.equal(recorded.endpoint, controlAddress(state));
  for (const input of [state, alias, alias.replace(/\\/g, '/')]) {
    const status = await serviceCall(input, 'service.status');
    assert.equal(status.status, 'running');
    assert.equal(status.pid, process.pid);
    assert.deepEqual(await serviceCall(input, 'connections.list'), []);
  }
});

test('Control pipe spelling is stable for equivalent separator and dot paths', () => {
  const directory = path.join(os.tmpdir(), 'crossnode-address-check', 'state');
  assert.equal(controlAddress(directory), controlAddress(path.join(directory, '..', 'state')));
  if (process.platform === 'win32')
    assert.equal(controlAddress(directory), controlAddress(directory.replace(/\\/g, '/')));
});

test('Shared service selection stays stable across redirected and ordinary launch environments', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-service-location-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-service-location-'));
    await fs.rm(base, { recursive: true, force: true });
  });
  const service = await fs
    .mkdir(path.join(base, 'packaged-service'))
    .then(() => path.join(base, 'packaged-service'));
  const file = path.join(base, 'settings', 'service-location.json');
  const legacyA = path.join(base, 'local'),
    legacyB = path.join(base, 'redirected-local');
  assert.equal(readServiceLocation(file, legacyA), legacyA);
  const chosen = await rememberServiceLocation(service, file);
  assert.equal(readServiceLocation(file, legacyA), chosen);
  assert.equal(readServiceLocation(file, legacyB), chosen);
  assert.equal(readServiceLocation(file, legacyA, legacyB), legacyB);
  await fs.writeFile(file, '{"version":1,"directory":"relative"}');
  assert.throws(() => readServiceLocation(file, legacyA), /shared connection service location/);
});
