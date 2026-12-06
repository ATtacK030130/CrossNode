import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { assertInstalledUpdateComplete } from '../scripts/installed-update-state.ts';
import { ServiceControl, serviceDirectory } from '../packages/connection-service/src/control.ts';
import { resolveInstalledWorkbenchConfig } from '../scripts/installed-workbench-storage.ts';

test('interrupted installation blocks Host and service before configuration or catalogue writes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-update-guard-'));
  const previous = { CROSSNODE_PACKAGED: process.env.CROSSNODE_PACKAGED, CROSSNODE_INSTALLED_DATA: process.env.CROSSNODE_INSTALLED_DATA };
  try {
    const base = path.join(root, 'stable'), control = base + '.control', service = path.join(base, 'service');
    await fs.mkdir(control);
    process.env.CROSSNODE_PACKAGED = '1'; process.env.CROSSNODE_INSTALLED_DATA = base;
    await assertInstalledUpdateComplete();
    await fs.writeFile(path.join(control, '.installing'), 'incomplete');
    await assert.rejects(assertInstalledUpdateComplete(), { code: 'UPDATE_INSTALL_INCOMPLETE' });
    await assert.rejects(serviceDirectory(service), { code: 'UPDATE_INSTALL_INCOMPLETE' });
    await assert.rejects(ServiceControl.open(service), { code: 'UPDATE_INSTALL_INCOMPLETE' });
    assert.deepEqual(await fs.readdir(control), ['.installing']);
    assert.equal(await fs.lstat(base).then(() => true, () => false), false);
    // Only the installer's completed file switch removes this gate.
    await fs.unlink(path.join(control, '.installing'));
    await assertInstalledUpdateComplete();
    assert.deepEqual(await fs.readdir(control), []);
    // Native shell logs also live beside (not inside) the not-yet-created storage base.
    await fs.writeFile(path.join(control, 'desktop-host.log'), 'first launch');
    const config = await resolveInstalledWorkbenchConfig({ dataRoot: base, installRoot: path.join(root, 'app') });
    assert.equal(JSON.parse(await fs.readFile(config, 'utf8')).state_dir, path.join(base, 'state'));
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('development data is unaffected and missing installed data identity fails closed', async () => {
  await assertInstalledUpdateComplete({ CROSSNODE_PACKAGED: '0', CROSSNODE_INSTALLED_DATA: 'relative' });
  await assert.rejects(assertInstalledUpdateComplete({ CROSSNODE_PACKAGED: '1' }), { code: 'UPDATE_DATA_DIRECTORY_REQUIRED' });
});
