import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireFrontendService } from '../scripts/frontend-service.ts';
import { RemoteDeployment } from '../scripts/remote-deployment.ts';
import type { RemoteFiles, RemoteAttributes } from '../scripts/remote-deployment.ts';

test('Old supervisors reject visual migration before remote state changes', () => {
  assert.throws(() => requireFrontendService({}, ['https://belay.coldsmirk.com']), {
    code: 'SERVICE_UPGRADE_REQUIRED',
  });
  assert.doesNotThrow(() =>
    requireFrontendService({ capabilities: { visual_origins: true, frontend_migration: 1 } }, [
      'https://belay.coldsmirk.com',
    ]),
  );
});

test('Failed deployment restores the old capability, endpoint, and owner even after partial activation', async () => {
  const files = new Map<string, { bytes: Buffer; attrs: RemoteAttributes }>();
  const originalAttrs = { uid: 1000, gid: 1000, mode: 0o100600, size: 0 };
  const root = '/home/dev/frontend';
  const seed = (name: string, text: string) =>
    files.set(root + '/' + name, {
      bytes: Buffer.from(text),
      attrs: { ...originalAttrs, size: text.length },
    });
  files.set(root, { bytes: Buffer.alloc(0), attrs: { ...originalAttrs, mode: 0o040700 } });
  seed('capability.token', 'previous-test-capability');
  seed('endpoint.json', 'previous-endpoint');
  seed('start-claude.sh', 'original-script');
  let failActivation = true;
  const io: RemoteFiles = {
    stat: async (name) => files.get(name)?.attrs ?? null,
    mkdir: async (name) => {
      files.set(name, { bytes: Buffer.alloc(0), attrs: { ...originalAttrs, mode: 0o040700 } });
    },
    read: async (name) => {
      assert.ok(files.has(name));
      return files.get(name)!.bytes;
    },
    write: async (name, bytes) => {
      files.set(name, { bytes, attrs: { ...originalAttrs, uid: 0, gid: 0, size: bytes.length } });
    },
    own: async (name, attrs) => {
      files.get(name)!.attrs = { ...attrs, mode: 0o100600 };
    },
    rename: async (from, to) => {
      if (failActivation && from.endsWith('/new-endpoint.json')) {
        failActivation = false;
        throw new Error('Simulated activation failure');
      }
      assert.ok(files.has(from));
      assert.equal(files.has(to), false);
      files.set(to, files.get(from)!);
      files.delete(from);
    },
  };
  const deployment = new RemoteDeployment(io, root);
  await assert.rejects(
    deployment.install({
      'capability.token': 'new-capability',
      'endpoint.json': 'new-endpoint',
      'start-claude.sh': 'new-script',
    }),
    /Simulated/,
  );
  await deployment.rollback();
  assert.equal((await io.read(root + '/capability.token')).toString(), 'previous-test-capability');
  assert.equal((await io.read(root + '/endpoint.json')).toString(), 'previous-endpoint');
  assert.equal((await io.read(root + '/start-claude.sh')).toString(), 'original-script');
  assert.equal((await io.stat(root + '/capability.token'))!.uid, 1000);
  const success = new RemoteDeployment(io, root);
  await success.install({ 'capability.token': 'new-capability', 'endpoint.json': 'new-endpoint' });
  await success.commit();
  await success.rollback();
  assert.equal((await io.read(root + '/capability.token')).toString(), 'new-capability');
  assert.equal((await io.stat(root + '/capability.token'))!.uid, 1000);
  assert.equal(
    (await io.read(success.backup + '/old-capability.token')).toString(),
    'previous-test-capability',
  );
});
