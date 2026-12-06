import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Nodes, nodeCredentialBinding } from '../packages/coordinator/src/nodes.ts';
import { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';
import { ConnectionAuthentication } from '../packages/coordinator/src/connection-authentication.ts';

const node = {
  id: 'saved-server',
  name: 'Synthetic server',
  host: 'fixture.example',
  port: 22,
  username: 'fixture',
  host_key_sha256: 'SHA256:' + 'a'.repeat(43),
  execution_user: 'dev',
  remote_root: '/test',
  remote_node: '/usr/bin/node',
};
async function fixture(t: any) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-auth-reuse-'));
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  nodes.register(node);
  // Isolated test protector; real Windows DPAPI has separate integration coverage.
  nodes.credentialVault = new CredentialVault(path.join(dir, 'vault'), {
    protector: {
      protect: async (b) => Buffer.from(b).reverse(),
      unprotect: async (b) => Buffer.from(b).reverse(),
    },
  });
  await nodes.credentialVault.save('nodes:' + node.id, nodeCredentialBinding(node), {
    password: 'synthetic-reuse-secret',
  });
  const connection: any = {
    id: 'connection',
    profile: { node: { ...node, id: 'bridge-node' }, lifetime: 'application' },
    desired: 'running',
    status: { state: 'auth_required', reason: 'AUTH_REQUIRED' },
  };
  const own: any = {
    available: true,
    saved: false,
    reusable: false,
    source: null,
    protection: 'windows-dpapi-current-user',
    reason: 'NOT_SAVED',
  };
  const calls: any[] = [];
  let captured: any;
  const auth = new ConnectionAuthentication(nodes, async (method, params) => {
    calls.push({ method, ...(params ? { id: params.id } : {}) });
    if (method === 'connections.list') return [connection];
    if (method === 'connections.get') return structuredClone(connection);
    if (method === 'connections.credentials.status') return { ...own };
    if (method === 'connections.credentials.forget') return { ...own };
    captured = params;
    const copy = structuredClone(params);
    return { state: 'accepted', received: copy };
  });
  t.after(async () => {
    nodes.close();
    db.close();
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('crossnode-auth-reuse-'));
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { auth, nodes, connection, own, calls, captured: () => captured };
}
test('Saved node login is reused across connection IDs with exact SSH identity and never returned to status or duplicated durably', async (t) => {
  const f = await fixture(t);
  const status = await f.auth.status('connection');
  assert.equal(status.saved, true);
  assert.equal(status.reusable, true);
  assert.equal(status.source, 'node_saved');
  assert.equal(status.node_id, node.id);
  assert.equal(JSON.stringify(status).includes('synthetic-reuse-secret'), false);
  const result = await f.auth.connect('connections.start', { id: 'connection' });
  assert.equal(result.received.credentials.password, 'synthetic-reuse-secret');
  assert.equal(result.received.remember_credentials, false);
  assert.equal(f.captured().credentials.password, undefined);
  assert.equal(
    f.calls.some((c) => c.method === 'connections.credentials.save'),
    false,
  );
});
test('Changed SSH host, user, fingerprint, execution user or key reference cannot borrow a saved node login', async (t) => {
  const f = await fixture(t);
  for (const [key, value] of [
    ['host', 'other.example'],
    ['port', 2222],
    ['username', 'other'],
    ['host_key_sha256', 'SHA256:' + 'b'.repeat(43)],
    ['execution_user', 'other'],
    ['private_key_file', 'C:/keys/other.pem'],
  ] as const) {
    f.connection.profile.node = { ...node, id: 'bridge-node', [key]: value };
    assert.equal((await f.auth.status('connection')).saved, false, key);
    const result = await f.auth.connect('connections.start', { id: 'connection' });
    assert.equal(result.received.credentials, undefined, key);
  }
});
test('Explicit login and no-saved-auth choices are honored; available connection memory skips node decryption', async (t) => {
  const f = await fixture(t);
  let resolves = 0;
  const original = f.nodes.credentialVault!.resolve.bind(f.nodes.credentialVault);
  f.nodes.credentialVault!.resolve = async (...args) => {
    resolves++;
    return original(...args);
  };
  await f.auth.connect('connections.retry', {
    id: 'connection',
    credentials: { password: 'manual' },
  });
  await f.auth.connect('connections.retry', { id: 'connection', use_saved_credentials: false });
  f.own.reusable = true;
  f.own.source = 'connection_memory';
  await f.auth.connect('connections.retry', { id: 'connection' });
  assert.equal(resolves, 0);
  await f.nodes.forgetCredentials(node.id);
  assert.equal((await f.auth.status('connection')).source, 'connection_memory');
});
test('Revoked records never decrypt login; restore only retries missing-login application connections', async (t) => {
  const f = await fixture(t);
  let resolves = 0;
  const original = f.nodes.credentialVault!.resolve.bind(f.nodes.credentialVault);
  f.nodes.credentialVault!.resolve = async (...args) => {
    resolves++;
    return original(...args);
  };
  f.connection.status = { state: 'revoked', reason: 'GRANT_REVOKED' };
  assert.equal((await f.auth.status('connection')).reusable, false);
  await f.auth.connect('connections.start', { id: 'connection' });
  await f.auth.restore();
  assert.equal(resolves, 0);
  for (const status of [
    { state: 'auth_required', reason: 'SSH_AUTH_FAILED' },
    { state: 'blocked', reason: 'SSH_HOST_KEY_MISMATCH' },
  ]) {
    f.connection.status = status;
    await f.auth.restore();
  }
  assert.equal(resolves, 0);
  f.connection.status = { state: 'auth_required', reason: 'AUTH_REQUIRED' };
  await f.auth.restore();
  assert.equal(resolves, 1);
});
test('Forgetting shared authentication removes its original node record rather than leaving a reusable copy', async (t) => {
  const f = await fixture(t);
  await f.auth.forget('connection');
  assert.equal((await f.nodes.credentialStatus(node.id)).saved, false);
  assert.equal((await f.auth.status('connection')).saved, false);
});
