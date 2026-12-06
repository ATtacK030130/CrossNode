import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import ssh2 from 'ssh2';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';

const windows = { skip: process.platform !== 'win32', timeout: 45000 };
const password = 'SYNTHETIC_node_saved_password_20261025';
const passphrase = 'SYNTHETIC_node_key_passphrase_20261025';
test('Automatic server preparation reuses one saved handshake; cancellation and persistent manual stop do not reconnect behind the user',windows,async t=>{
  const f=await fixture(t);await f.nodes.connect(f.config.id,{password},undefined,{remember_credentials:true});f.nodes.disconnect(f.config.id);
  const count=f.successfulAuthentications,abort=new AbortController();
  const a=f.nodes.ensureConnected(f.config.id,abort.signal),b=f.nodes.ensureConnected(f.config.id);abort.abort();
  await assert.rejects(a,{code:'CANCELLED'});assert.equal((await b).connected,true);assert.equal(f.successfulAuthentications,count+1);
  f.nodes.disconnect(f.config.id,true);const nodes=f.reopen();await assert.rejects(nodes.ensureConnected(f.config.id),{code:'NODE_STOPPED'});
  await nodes.connect(f.config.id);assert.equal(nodes.poolStatus(f.config.id).manually_stopped,false);
  nodes.disconnect(f.config.id);const pending=nodes.connect(f.config.id);const rejected=assert.rejects(pending);nodes.disconnect(f.config.id,true);await rejected;
  assert.equal(nodes.get(f.config.id).connected,false);await assert.rejects(nodes.ensureConnected(f.config.id),{code:'NODE_STOPPED'});
});
async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-node-credentials-'));
  const serverKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ format: 'pem', type: 'pkcs1' })
    .toString();
  const parsedServer = ssh2.utils.parseKey(serverKey);
  if (parsedServer instanceof Error) throw parsedServer;
  const clientKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ format: 'pem', type: 'pkcs1', cipher: 'aes-256-cbc', passphrase })
    .toString();
  const parsedClient = ssh2.utils.parseKey(clientKey, passphrase);
  if (parsedClient instanceof Error) throw parsedClient;
  const keyFile = path.join(directory, 'encrypted_client_key.pem');
  await fs.writeFile(keyFile, clientKey);
  const clients = new Set<ssh2.Connection>();
  let successfulAuthentications = 0;
  const server = new ssh2.Server({ hostKeys: [serverKey] }, (client) => {
    clients.add(client);
    client.on('error', () => {});
    client.on('close', () => clients.delete(client));
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.password === password && ctx.username === 'fixture') {
        successfulAuthentications++;
        ctx.accept();
      } else if (
        ctx.method === 'publickey' &&
        ctx.key.data.equals(parsedClient.getPublicSSH()) &&
        (!ctx.signature || parsedClient.verify(ctx.blob!, ctx.signature, ctx.hashAlgo))
      ) {
        if (ctx.signature) successfulAuthentications++;
        ctx.accept();
      } else ctx.reject();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const dbFile = path.join(directory, 'nodes.sqlite');
  const vaultDirectory = path.join(directory, 'private-vault');
  let db = new DatabaseSync(dbFile);
  let nodes = new Nodes(db);
  nodes.credentialVault = new CredentialVault(vaultDirectory);
  const config = {
    id: 'fixture-node',
    name: 'Synthetic SSH',
    host: '127.0.0.1',
    port: address.port,
    username: 'fixture',
    host_key_sha256:
      'SHA256:' +
      createHash('sha256').update(parsedServer.getPublicSSH()).digest('base64').replace(/=+$/, ''),
    execution_user: 'fixture',
    remote_root: '/tmp/synthetic-crossnode',
    remote_claude: '/synthetic/claude',
  };
  nodes.register(config);
  t.after(async () => {
    nodes.close();
    for (const client of clients) client.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-node-credentials-'));
    await fs.rm(directory, { recursive: true });
  });
  return {
    directory,
    config,
    vaultDirectory,
    keyFile,
    get nodes() {
      return nodes;
    },
    get db() {
      return db;
    },
    get successfulAuthentications() {
      return successfulAuthentications;
    },
    reopen() {
      nodes.close();
      db.close();
      db = new DatabaseSync(dbFile);
      nodes = new Nodes(db);
      nodes.credentialVault = new CredentialVault(vaultDirectory);
      return nodes;
    },
  };
}

test(
  'Remembered node password survives a catalogue/vault restart without storing plaintext and wrong auth cannot replace it',
  windows,
  async (t) => {
    const f = await fixture(t);
    const first = await f.nodes.connect(f.config.id, { password }, undefined, {
      remember_credentials: true,
    });
    assert.equal(first.connected, true);
    assert.deepEqual(first.credential_save, { saved: true });
    assert.equal((await f.nodes.credentialStatus(f.config.id)).saved, true);
    const files = await fs.readdir(f.vaultDirectory);
    assert.equal(files.length, 1);
    const ciphertext = await fs.readFile(path.join(f.vaultDirectory, files[0]));
    assert.equal(ciphertext.includes(Buffer.from(password)), false);
    assert.equal(
      JSON.stringify(f.db.prepare('SELECT * FROM nodes').all()).includes(password),
      false,
    );
    assert.equal(
      JSON.stringify(f.db.prepare('SELECT * FROM node_revisions').all()).includes(password),
      false,
    );
    assert.equal(JSON.stringify(first).includes(password), false);
    const nodes = f.reopen();
    await assert.rejects(
      nodes.connect(f.config.id, {}, undefined, { use_saved_credentials: false }),
      { code: 'AUTH_REQUIRED' },
    );
    assert.equal((await nodes.connect(f.config.id)).connected, true);
    const beforeAlreadyConnected = await fs.readFile(path.join(f.vaultDirectory, files[0]));
    const ignored = await nodes.connect(
      f.config.id,
      { password: 'unverified-new-password' },
      undefined,
      { remember_credentials: true },
    );
    assert.equal(ignored.connected, true);
    assert.deepEqual(ignored.credential_save, { saved: false, reason: 'RECONNECT_REQUIRED' });
    assert.deepEqual(
      await fs.readFile(path.join(f.vaultDirectory, files[0])),
      beforeAlreadyConnected,
    );
    nodes.disconnect(f.config.id);
    await assert.rejects(
      nodes.connect(f.config.id, { password: 'wrong-password' }, undefined, {
        remember_credentials: true,
      }),
      { code: 'SSH_AUTH_FAILED' },
    );
    assert.deepEqual(await fs.readFile(path.join(f.vaultDirectory, files[0])), ciphertext);
    assert.equal((await nodes.connect(f.config.id)).connected, true);
  },
);

test(
  'Temporary node authentication remains temporary, identity changes cannot reuse saved auth, and busy removal preserves it',
  windows,
  async (t) => {
    const f = await fixture(t);
    assert.equal((await f.nodes.connect(f.config.id, { password })).connected, true);
    assert.equal((await f.nodes.credentialStatus(f.config.id)).saved, false);
    let nodes = f.reopen();
    await assert.rejects(nodes.connect(f.config.id), { code: 'AUTH_REQUIRED' });
    await nodes.connect(f.config.id, { password }, undefined, { remember_credentials: true });
    assert.throws(() => nodes.assertRemovable(f.config.id), { code: 'BUSY' });
    assert.equal((await nodes.credentialStatus(f.config.id)).saved, true);
    nodes.disconnect(f.config.id);
    const { id, ...fields } = nodes.config(f.config.id);
    nodes.update({ ...fields, node_id: id, expected_revision: 1, name: 'Renamed' });
    assert.equal((await nodes.credentialStatus(id)).saved, true);
    nodes.update({
      ...fields,
      node_id: id,
      expected_revision: 2,
      username: 'another-user',
      confirm_identity_change: true,
    });
    assert.equal((await nodes.credentialStatus(id)).saved, false);
    const calls = f.successfulAuthentications;
    await assert.rejects(nodes.connect(id), { code: 'CREDENTIAL_BINDING_MISMATCH' });
    assert.equal(f.successfulAuthentications, calls);
    nodes.assertRemovable(id);
    assert.deepEqual(await nodes.forgetCredentials(id), { forgotten: true });
    assert.deepEqual(nodes.remove(id), { removed: true, remote_files_deleted: false });
    assert.equal((await fs.readdir(f.vaultDirectory)).length, 0);
    nodes = f.reopen();
    assert.throws(() => nodes.config(id), { code: 'NOT_FOUND' });
  },
);

test(
  'Saved encrypted private key passphrase is reused without copying the key into node records',
  windows,
  async (t) => {
    const f = await fixture(t);
    const { id, ...fields } = f.nodes.config(f.config.id);
    f.nodes.update({ ...fields, node_id: id, expected_revision: 1, private_key_file: f.keyFile });
    const first = await f.nodes.connect(id, { passphrase }, undefined, {
      remember_credentials: true,
    });
    assert.equal(first.connected, true);
    assert.deepEqual(first.credential_save, { saved: true });
    assert.deepEqual((await f.nodes.credentialStatus(id)).fields, ['passphrase']);
    const nodes = f.reopen();
    assert.equal((await nodes.connect(id)).connected, true);
    const persisted = JSON.stringify(f.db.prepare('SELECT * FROM node_revisions').all());
    assert.equal(persisted.includes(passphrase), false);
    assert.equal(persisted.includes('BEGIN RSA PRIVATE KEY'), false);
  },
);

test(
  'Credential persistence failure reports a connected node without exposing protector errors',
  windows,
  async (t) => {
    const f = await fixture(t);
    f.nodes.credentialVault = new CredentialVault(f.vaultDirectory, {
      protector: {
        async protect() {
          throw new Error('PRIVATE_PROTECTOR_DIAGNOSTIC');
        },
        async unprotect() {
          throw new Error('PRIVATE_PROTECTOR_DIAGNOSTIC');
        },
      },
    });
    const result = await f.nodes.connect(f.config.id, { password }, undefined, {
      remember_credentials: true,
    });
    assert.equal(result.connected, true);
    assert.deepEqual(result.credential_save, {
      saved: false,
      reason: 'CREDENTIAL_STORAGE_UNAVAILABLE',
    });
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_PROTECTOR|SYNTHETIC_node_saved/);
    assert.equal((await f.nodes.credentialStatus(f.config.id)).saved, false);
    f.nodes.disconnect(f.config.id);
    f.nodes.credentialVault = undefined;
    assert.deepEqual(await f.nodes.credentialStatus(f.config.id), {
      available: false,
      saved: false,
      protection: 'windows-dpapi-current-user',
      reason: 'NOT_CONFIGURED',
    });
  },
);
