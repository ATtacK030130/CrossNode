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
import { CrossnodeClient, CrossnodeApiError } from '../packages/client/src/index.ts';
import { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';
import type { CredentialProtector } from '../packages/connection-service/src/credential-vault.ts';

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

function generateHostKey() {
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ format: 'pem', type: 'pkcs1' })
    .toString();
  const parsed = ssh2.utils.parseKey(privateKey);
  assert.ok(!(parsed instanceof Error));
  const fingerprint =
    'SHA256:' +
    createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '');
  return { privateKey, fingerprint };
}

test(
  'Host key mismatch and SSH auth rejections return rejected outcome and support probe -> update -> reconnect with new password',
  { timeout: 30000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-hostkey-recovery-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    await host.listen();
    const server = new WorkbenchServer(host, {
      connectionServiceDirectory: path.join(directory, 'service'),
    });
    const launch = await server.listen();
    if (process.platform !== 'win32') {
      server.backend.nodes.credentialVault = new CredentialVault(
        path.join(fixture.state, 'ssh-credentials'),
        { protector: portableProtector() },
      );
    }

    const firstKey = generateHostKey();
    const rotatedKey = generateHostKey();
    assert.notEqual(firstKey.fingerprint, rotatedKey.fingerprint);

    const oldPassword = 'SYNTHETIC_OLD_PASSWORD_' + randomBytes(8).toString('hex');
    const newPassword = 'SYNTHETIC_NEW_PASSWORD_' + randomBytes(8).toString('hex');

    let activeKey = firstKey.privateKey;
    let activePassword = oldPassword;
    let ssh: ssh2.Server | null = null;
    const clients = new Set<ssh2.Connection>();

    const startSsh = async (port = 0) => {
      const next = new ssh2.Server({ hostKeys: [activeKey] }, (client) => {
        clients.add(client);
        client.on('error', () => {});
        client.on('close', () => clients.delete(client));
        client.on('authentication', (auth) =>
          auth.method === 'password' && auth.username === 'fixture' && auth.password === activePassword
            ? auth.accept()
            : auth.reject(),
        );
      });
      await new Promise<void>((resolve) => next.listen(port, '127.0.0.1', resolve));
      ssh = next;
      const address = next.address();
      assert.ok(address && typeof address !== 'string');
      return address.port;
    };

    const stopSsh = async () => {
      for (const client of clients) client.end();
      clients.clear();
      if (ssh) {
        const closing = ssh;
        ssh = null;
        await new Promise<void>((resolve) => closing.close(() => resolve()));
      }
    };

    const sshPort = await startSsh(0);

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
      for (const [k, v] of Object.entries(headers)) authenticated.set(k, v);
      return originalFetch(input, { ...init, headers: authenticated });
    };

    t.after(async () => {
      globalThis.fetch = originalFetch;
      await server.close();
      await host.close();
      await stopSsh();
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-hostkey-recovery-'));
      await fs.rm(directory, { recursive: true });
    });

    const client = new CrossnodeClient(launch.endpoint + '/api/v1');
    const nodeBase = {
      id: 'vps-node',
      name: 'VPS Fixture',
      host: '127.0.0.1',
      port: sshPort,
      username: 'fixture',
      host_key_sha256: firstKey.fingerprint,
      remote_root: '/synthetic',
      remote_node: '/usr/bin/node',
    };

    const registered = await client.call('nodes.register', nodeBase, { requestId: randomUUID() });
    assert.equal(registered.revision, 1);

    const initialConnect = await client.call(
      'nodes.connect',
      {
        node_id: nodeBase.id,
        credentials: { password: oldPassword },
        remember_credentials: true,
      },
      { requestId: randomUUID() },
    );
    assert.equal(initialConnect.connected, true);
    assert.deepEqual(initialConnect.credential_save, { saved: true });

    await client.call('nodes.disconnect', { node_id: nodeBase.id }, { requestId: randomUUID() });

    // Simulate cloud VPS password reset that also rotates SSH host key.
    await stopSsh();
    activeKey = rotatedKey.privateKey;
    activePassword = newPassword;
    await startSsh(sshPort);

    // 1. Connecting with new password before updating fingerprint rejects deterministically (outcome === 'rejected').
    await assert.rejects(
      client.call(
        'nodes.connect',
        {
          node_id: nodeBase.id,
          credentials: { password: newPassword },
          remember_credentials: true,
          use_saved_credentials: false,
        },
        { requestId: randomUUID() },
      ),
      (error: unknown) => {
        assert.ok(error instanceof CrossnodeApiError);
        assert.equal(error.code, 'SSH_HOST_KEY_MISMATCH');
        assert.equal(error.outcome, 'rejected');
        return true;
      },
    );

    // 2. Probing server host key works without authentication and reports changed fingerprint.
    const probe = await client.call('nodes.onboarding.host_key', {
      host: nodeBase.host,
      port: nodeBase.port,
    });
    assert.equal(probe.fingerprint, rotatedKey.fingerprint);
    assert.equal(probe.trust, 'changed');
    assert.equal(probe.authentication_attempted, false);

    // 3. Updating fingerprint without explicit identity confirmation rejects cleanly with outcome === 'rejected'.
    const { id: _id, ...updateFields } = nodeBase;
    await assert.rejects(
      client.call(
        'nodes.update',
        {
          ...updateFields,
          node_id: nodeBase.id,
          expected_revision: registered.revision,
          host_key_sha256: probe.fingerprint,
        },
        { requestId: randomUUID() },
      ),
      (error: unknown) => {
        assert.ok(error instanceof CrossnodeApiError);
        assert.equal(error.code, 'NODE_IDENTITY_CONFIRMATION_REQUIRED');
        assert.equal(error.outcome, 'rejected');
        return true;
      },
    );

    // 4. Updating fingerprint with explicit confirmation succeeds and clears old bound credentials.
    const updated = await client.call(
      'nodes.update',
      {
        ...updateFields,
        node_id: nodeBase.id,
        expected_revision: registered.revision,
        confirm_identity_change: true,
        host_key_sha256: probe.fingerprint,
      },
      { requestId: randomUUID() },
    );
    assert.equal(updated.revision, 2);
    assert.equal(updated.host_key_sha256, rotatedKey.fingerprint);
    assert.equal(
      (await client.call('nodes.credentials.status', { node_id: nodeBase.id })).saved,
      false,
    );

    // 5. Wrong password after fingerprint update rejects cleanly with SSH_AUTH_FAILED and outcome === 'rejected'.
    await assert.rejects(
      client.call(
        'nodes.connect',
        {
          node_id: nodeBase.id,
          credentials: { password: oldPassword },
          remember_credentials: true,
          use_saved_credentials: false,
        },
        { requestId: randomUUID() },
      ),
      (error: unknown) => {
        assert.ok(error instanceof CrossnodeApiError);
        assert.equal(error.code, 'SSH_AUTH_FAILED');
        assert.equal(error.outcome, 'rejected');
        return true;
      },
    );

    // 6. Correct new password succeeds and saves encrypted credentials bound to the new fingerprint.
    const reconnected = await client.call(
      'nodes.connect',
      {
        node_id: nodeBase.id,
        credentials: { password: newPassword },
        remember_credentials: true,
        use_saved_credentials: false,
      },
      { requestId: randomUUID() },
    );
    assert.equal(reconnected.connected, true);
    assert.deepEqual(reconnected.credential_save, { saved: true });

    // 7. Disconnect and reconnect using the newly saved credentials without re-entering password.
    await client.call('nodes.disconnect', { node_id: nodeBase.id }, { requestId: randomUUID() });
    const savedConnect = await client.call(
      'nodes.connect',
      { node_id: nodeBase.id },
      { requestId: randomUUID() },
    );
    assert.equal(savedConnect.connected, true);
  },
);
