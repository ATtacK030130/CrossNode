import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-project-outcome-'));
  const prepared = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(prepared.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false });
  // Keep vault-boundary cases independent of the application's actual storage location.
  const vault = path.join(directory, 'private-vault');
  backend.nodes.credentialVault = new CredentialVault(vault);
  await fs.mkdir(vault);
  const projectRoot = path.join(directory, 'source');
  await fs.mkdir(projectRoot);
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-project-outcome-'));
    await fs.rm(actual, { recursive: true });
  });
  const register = (params: {id: string; name: string; root: string}, requestId = randomUUID()) =>
    backend.invoke({ api_version: '1', request_id: requestId, method: 'projects.register', params });
  const receipt = (requestId: string) => backend.db.prepare('SELECT status,result_json FROM management_requests WHERE request_id=?').get(requestId)!;
  return { directory, host, backend, projectRoot, vault, register, receipt };
}

test('project vault rejection is definite, replays that rejection, and allows a corrected new intent', async t => {
  const f = await fixture(t);
  const params = { id: 'source', name: 'Source', root: f.vault };
  const requestId = randomUUID();
  const denied = (error: unknown) => {
    assert.equal((error as CrossnodeError).code, 'SCOPE_DENIED');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  };
  await assert.rejects(f.register(params, requestId), denied);
  const first = f.receipt(requestId);
  assert.equal(first.status, 'rejected');
  assert.equal(JSON.parse(String(first.result_json)).outcome, 'rejected');
  assert.equal(f.backend.db.prepare('SELECT 1 FROM projects WHERE id=?').get(params.id), undefined);
  await assert.rejects(fs.stat(path.join(f.host.config.state_dir, 'coordinator', params.id)), { code: 'ENOENT' });
  await assert.rejects(f.register(params, requestId), denied);
  assert.deepEqual(f.receipt(requestId), first);
  const result = await f.register({ ...params, root: f.projectRoot });
  assert.equal((result as { data: {id: string} }).data.id, 'source');
  assert.equal(f.backend.requireOpen('source').files.root, f.projectRoot);
});

test('missing folders, duplicate IDs and duplicate roots all reject before project state changes', async t => {
  const f = await fixture(t);
  for (const params of [
    { id: 'missing', name: 'Missing', root: path.join(f.directory, 'missing') },
    { id: f.host.config.workspace.id, name: 'Duplicate', root: f.projectRoot },
    { id: 'duplicate-root', name: 'Duplicate root', root: f.host.files.root },
  ]) {
    const requestId = randomUUID();
    await assert.rejects(f.register(params, requestId), error => {
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    });
    assert.equal(f.receipt(requestId).status, 'rejected');
  }
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) AS n FROM projects').get()!.n, 1);
});

test('parent and child directories can both be registered as independent projects in either order', async t => {
  const f = await fixture(t);
  const childOfPrimary = path.join(f.host.files.root, 'nested');
  await fs.mkdir(childOfPrimary);
  const childResult = await f.register({ id: 'nested-child', name: 'Nested child', root: childOfPrimary });
  assert.equal((childResult as { data: { id: string } }).data.id, 'nested-child');
  assert.equal(f.backend.requireOpen('nested-child').files.root, childOfPrimary);

  const parentDir = path.join(f.directory, 'monorepo');
  const subDir = path.join(parentDir, 'packages', 'video');
  await fs.mkdir(subDir, { recursive: true });
  await f.register({ id: 'sub-first', name: 'Video subproject', root: subDir });
  await f.register({ id: 'parent-second', name: 'Monorepo parent', root: parentDir });
  assert.equal(f.backend.requireOpen('sub-first').files.root, subDir);
  assert.equal(f.backend.requireOpen('parent-second').files.root, parentDir);

  await assert.rejects(
    f.register({ id: 'sub-duplicate', name: 'Video duplicate', root: subDir }),
    error => {
      assert.equal((error as CrossnodeError).code, 'VERSION_CONFLICT');
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
});

test('a failure after Host creation remains uncertain even when its error code is SCOPE_DENIED', async t => {
  const f = await fixture(t);
  const original = Host.prototype.listen;
  let attempts = 0;
  t.mock.method(Host.prototype, 'listen', function(this: Host, ...args: Parameters<Host['listen']>) {
    if (this.config.workspace.id === 'late') {
      attempts++;
      throw new CrossnodeError('SCOPE_DENIED', 'Synthetic rejection after project state was created.');
    }
    return original.apply(this, args);
  });
  const params = { id: 'late', name: 'Late', root: f.projectRoot };
  const requestId = randomUUID();
  await assert.rejects(f.register(params, requestId), error => {
    assert.equal((error as CrossnodeError).code, 'SCOPE_DENIED');
    assert.equal(requestErrorOutcome(error), 'unknown');
    return true;
  });
  assert.equal(f.receipt(requestId).status, 'accepted');
  assert.equal(f.receipt(requestId).result_json, null);
  assert.equal((await fs.stat(path.join(f.host.config.state_dir, 'coordinator', params.id))).isDirectory(), true);
  await assert.rejects(f.register(params, requestId), error => {
    assert.equal((error as CrossnodeError).code, 'STATE_UNKNOWN');
    assert.equal(requestErrorOutcome(error), 'unknown');
    return true;
  });
  assert.equal(attempts, 1, 'an uncertain accepted registration is never automatically replayed');
});

test('legacy unresolved registration receipts are not reclassified from their error code', async t => {
  const f = await fixture(t);
  for (const status of ['accepted', 'rejected']) {
    const params = { id: 'legacy-' + status, name: 'Legacy', root: f.projectRoot };
    const requestId = randomUUID();
    const saved = status === 'rejected' ? JSON.stringify({ code: 'SCOPE_DENIED', message: 'Legacy rejection without outcome evidence.' }) : null;
    f.backend.db.prepare('INSERT INTO management_requests VALUES(?,?,?,?)')
      .run(requestId, hash(canonical({method: 'projects.register', params})), status, saved);
    await assert.rejects(f.register(params, requestId), error => {
      assert.equal(requestErrorOutcome(error), 'unknown');
      return true;
    });
    assert.equal(f.backend.db.prepare('SELECT 1 FROM projects WHERE id=?').get(params.id), undefined);
    assert.deepEqual({...f.receipt(requestId)}, {status, result_json: saved});
  }
});
