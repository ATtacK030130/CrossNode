import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  createHash,
  randomUUID,
} from 'node:crypto';
import ssh2 from 'ssh2';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';
import type { CredentialProtector } from '../packages/connection-service/src/credential-vault.ts';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';

function portableProtector(): CredentialProtector {
  const key = randomBytes(32);
  return {
    async protect(plain, entropy) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(entropy);
      const data = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), data]);
    },
    async unprotect(data, entropy) {
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAAD(entropy);
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
    },
  };
}
async function allFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) result.push(...(await allFiles(file)));
    else if (entry.isFile()) result.push(file);
  }
  return result;
}

test('State backups omit encrypted SSH authentication and restoration does not silently restore remembered logins', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-credential-backup-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host,{connectionServiceDirectory:path.join(directory,'service')});
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-credential-backup-'));
    await fs.rm(directory, { recursive: true });
  });
  const protector = process.platform === 'win32' ? undefined : portableProtector();
  const vaultDirectory = path.join(fixture.state, 'ssh-credentials');
  const vault = new CredentialVault(vaultDirectory, { protector });
  const binding = {
    host: 'synthetic.example',
    port: 22,
    username: 'synthetic',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
  };
  const credentials = {
    password: 'SYNTHETIC_ONLY_BACKUP_SECRET_' + randomBytes(8).toString('hex'),
  };
  await vault.save('nodes:backup-fixture', binding, credentials);
  const encryptedFiles = await fs.readdir(vaultDirectory);
  assert.equal(encryptedFiles.length, 1);
  const encrypted = await fs.readFile(path.join(vaultDirectory, encryptedFiles[0]));
  const backup = await server.backend.backups.create(fixture.config.workspace.id, [host]);
  const backupDirectory = path.join(fixture.state, 'backups', backup.id);
  const manifest = JSON.parse(
    await fs.readFile(path.join(backupDirectory, 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.contains_capability_secrets, false);
  assert.equal(
    manifest.files.some((item: { path: string }) => item.path.includes('ssh-credentials')),
    false,
  );
  for (const file of await allFiles(backupDirectory)) {
    const bytes = await fs.readFile(file);
    assert.equal(
      bytes.includes(Buffer.from(credentials.password)),
      false,
      'Plaintext must not reach backup files',
    );
    assert.equal(
      bytes.equals(encrypted),
      false,
      'Encrypted vault file must also stay outside portable state backup',
    );
    assert.notEqual(path.basename(file), encryptedFiles[0]);
  }
  const restored = await server.backend.backups.restore(
    backup.id,
    path.join(directory, 'restored'),
  );
  assert.equal(restored.all_old_grants_revoked, true);
  assert.equal(restored.started, false);
  const restoredConfig = JSON.parse(await fs.readFile(restored.host_config, 'utf8'));
  const restoredVault = new CredentialVault(
    path.join(restoredConfig.state_dir, 'ssh-credentials'),
    { protector },
  );
  assert.equal((await restoredVault.status('nodes:backup-fixture', binding)).saved, false);
  assert.equal(await restoredVault.resolve('nodes:backup-fixture', binding), null);
  assert.deepEqual(
    await vault.resolve('nodes:backup-fixture', binding),
    credentials,
    'Original remembered login remains in original private state only',
  );
});

test(
  'Owner HTTP remembers only verified SSH auth, returns metadata without secrets, and exposes explicit forget',
  { timeout: 30000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-credential-http-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    await host.listen();
    const server = new WorkbenchServer(host,{connectionServiceDirectory:path.join(directory,'service')});
    const launch = await server.listen();
    if (process.platform !== 'win32')
      server.backend.nodes.credentialVault = new CredentialVault(
        path.join(fixture.state, 'ssh-credentials'),
        { protector: portableProtector() },
      );
    const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ format: 'pem', type: 'pkcs1' })
      .toString();
    const parsed = ssh2.utils.parseKey(privateKey);
    assert.ok(!(parsed instanceof Error));
    const password = 'SYNTHETIC_HTTP_ONLY_PASSWORD_' + randomBytes(8).toString('hex');
    const clients = new Set<ssh2.Connection>();
    const ssh = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
      clients.add(client);
      client.on('error', () => {});
      client.on('close', () => clients.delete(client));
      client.on('authentication', (auth) =>
        auth.method === 'password' && auth.username === 'fixture' && auth.password === password
          ? auth.accept()
          : auth.reject(),
      );
    });
    await new Promise<void>((resolve) => ssh.listen(0, '127.0.0.1', resolve));
    const address = ssh.address();
    assert.ok(address && typeof address !== 'string');
    t.after(async () => {
      await server.close();
      await host.close();
      for (const client of clients) client.end();
      await new Promise<void>((resolve) => ssh.close(() => resolve()));
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-credential-http-'));
      await fs.rm(directory, { recursive: true });
    });
    const login = await fetch(launch.launch_url, { redirect: 'manual' });
    const headers = {
      cookie: login.headers.get('set-cookie')!.split(';')[0],
      origin: launch.endpoint,
      'Content-Type': 'application/json',
      'X-Crossnode-Control': '1',
    };
    const responses: unknown[] = [];
    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
      const response = await fetch(launch.endpoint + '/api/v1/rpc', {
        method: 'POST',
        headers,
        body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
      });
      const value = await response.json();
      responses.push(value);
      assert.equal(value.ok, true, JSON.stringify(value));
      return value.data;
    };
    const node = {
      id: 'http-fixture',
      name: 'Private SSH fixture',
      host: '127.0.0.1',
      port: address.port,
      username: 'fixture',
      host_key_sha256:
        'SHA256:' +
        createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, ''),
      remote_root: '/synthetic',
      remote_claude: '/synthetic/claude',
    };
    await rpc('nodes.register', node);
    assert.equal((await rpc('nodes.credentials.status', { node_id: node.id })).saved, false);
    const connected = await rpc('nodes.connect', {
      node_id: node.id,
      credentials: { password },
      remember_credentials: true,
    });
    assert.equal(connected.connected, true);
    assert.deepEqual(connected.credential_save, { saved: true });
    assert.equal((await rpc('nodes.credentials.status', { node_id: node.id })).saved, true);
    await rpc('nodes.disconnect', { node_id: node.id });
    assert.equal((await rpc('nodes.connect', { node_id: node.id })).connected, true);
    const listing = await rpc('nodes.list');
    assert.equal(listing[0].id, node.id);
    await rpc('nodes.credentials.forget', { node_id: node.id });
    assert.equal((await rpc('nodes.credentials.status', { node_id: node.id })).saved, false);
    assert.equal(JSON.stringify(responses).includes(password), false);
    for (const table of ['nodes', 'node_revisions', 'management_requests', 'management_events']) {
      assert.equal(
        JSON.stringify(server.backend.db.prepare('SELECT * FROM ' + table).all()).includes(
          password,
        ),
        false,
        'Secrets must not reach persisted ' + table,
      );
    }
    // The account key must not be served from the source workspace or leak through RPC errors.
    const anonymous = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        origin: launch.endpoint,
        'Content-Type': 'application/json',
        'X-Crossnode-Control': '1',
      },
      body: JSON.stringify({
        api_version: '1',
        request_id: randomUUID(),
        method: 'nodes.connect',
        params: { node_id: node.id, credentials: { password }, remember_credentials: true },
      }),
    });
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.text()).includes(password), false);
  },
);

test('Isolated frontend acceptance RPC cannot discover local Agents or read, remember, or forget SSH credentials', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-credential-scope-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    rpcGuard: (method, params) => previewRpcGuard(fixture.config.workspace.id, method, params),
  });
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-credential-scope-'));
    await fs.rm(directory, { recursive: true });
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const headers = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    origin: launch.endpoint,
    'Content-Type': 'application/json',
    'X-Crossnode-Control': '1',
  };
  for (const [method, params] of [
    ['agent_profiles.discover', {}],
    ['nodes.credentials.status', { node_id: 'missing' }],
    ['nodes.credentials.forget', { node_id: 'missing' }],
    [
      'nodes.connect',
      {
        node_id: 'missing',
        credentials: { password: 'SYNTHETIC_SCOPE_PASSWORD' },
        remember_credentials: true,
      },
    ],
    ['connections.credentials.status', { id: 'missing' }],
    ['connections.credentials.forget', { id: 'missing' }],
  ] as const) {
    const response = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
    const value = await response.json();
    assert.equal(value.ok, false);
    assert.equal(value.error.code, 'SCOPE_DENIED');
    assert.equal(JSON.stringify(value).includes('SYNTHETIC_SCOPE_PASSWORD'), false);
  }
  assert.equal(
    await fs.access(path.join(fixture.state, 'ssh-credentials')).then(
      () => true,
      () => false,
    ),
    false,
  );
});
