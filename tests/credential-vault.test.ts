import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import {
  CredentialVault,
  WindowsDpapiProtector,
} from '../packages/connection-service/src/credential-vault.ts';
import type { CredentialProtector } from '../packages/connection-service/src/credential-vault.ts';

const binding = {
  host: 'ssh-fixture.example',
  port: 22,
  username: 'fixture',
  host_key_sha256: 'SHA256:' + 'a'.repeat(43),
  execution_user: 'dev',
};
function syntheticProtector(): CredentialProtector {
  const key = randomBytes(32);
  return {
    async protect(plain, entropy) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(entropy);
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    },
    async unprotect(encrypted, entropy) {
      const cipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12));
      cipher.setAAD(entropy);
      cipher.setAuthTag(encrypted.subarray(12, 28));
      return Buffer.concat([cipher.update(encrypted.subarray(28)), cipher.final()]);
    },
  };
}
async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-credential-vault-'));
  t.after(async () => {
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-credential-vault-'));
    await fs.rm(directory, { recursive: true });
  });
  return { directory, vaultDirectory: path.join(directory, 'ssh-credentials') };
}

test('Credential vault retains only encrypted data, survives reopen and binds exact SSH identity', async (t) => {
  const f = await fixture(t);
  const protector = syntheticProtector();
  const vault = new CredentialVault(f.vaultDirectory, { protector });
  const key = 'nodes:../../../cannot-escape';
  assert.equal((await vault.status(key, binding)).saved, false);
  assert.equal(await vault.resolve(key, binding), null);
  const credentials = {
    password: 'SYNTHETIC_SECRET_password_远端',
    passphrase: 'SYNTHETIC_SECRET_passphrase',
  };
  const status = await vault.save(key, binding, credentials);
  assert.equal(status.saved, true);
  assert.deepEqual(status.fields, ['password', 'passphrase']);
  assert.doesNotMatch(JSON.stringify(status), /SYNTHETIC_SECRET/);
  const files = await fs.readdir(f.vaultDirectory);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{64}\.json$/);
  const bytes = await fs.readFile(path.join(f.vaultDirectory, files[0]), 'utf8');
  assert.doesNotMatch(bytes, /SYNTHETIC_SECRET/);
  assert.equal(bytes.includes(Buffer.from(JSON.stringify(credentials)).toString('base64')), false);
  const reopened = new CredentialVault(f.vaultDirectory, { protector });
  assert.deepEqual(await reopened.resolve(key, binding), credentials);
  for (const changed of [
    { ...binding, host: 'another.example' },
    { ...binding, port: 2222 },
    { ...binding, username: 'other' },
    { ...binding, host_key_sha256: 'SHA256:' + 'b'.repeat(43) },
    { ...binding, execution_user: 'other' },
    { ...binding, private_key_file: 'C:/different-key' },
  ]) {
    assert.deepEqual(await vault.status(key, changed), {
      available: true,
      saved: false,
      protection: 'windows-dpapi-current-user',
      reason: 'BINDING_MISMATCH',
    });
    await assert.rejects(vault.resolve(key, changed), { code: 'CREDENTIAL_BINDING_MISMATCH' });
  }
  assert.equal(await vault.resolve('connections:same-id', binding), null);
  assert.deepEqual(await reopened.forget(key, { ...binding, host: 'edited-host.example' }), {
    forgotten: true,
  });
  assert.deepEqual(await vault.forget(key, binding), { forgotten: false });
  assert.deepEqual(await fs.readdir(f.vaultDirectory), []);
});

test('Credential vault refuses tampering and encryption failures without leaking secrets or overwriting old data', async (t) => {
  const f = await fixture(t);
  const protector = syntheticProtector();
  const vault = new CredentialVault(f.vaultDirectory, { protector });
  await vault.save('nodes:one', binding, { password: 'SYNTHETIC_SECRET' });
  const filename = path.join(f.vaultDirectory, (await fs.readdir(f.vaultDirectory))[0]);
  const original = await fs.readFile(filename);
  const broken = new CredentialVault(f.vaultDirectory, {
    protector: {
      ...protector,
      async protect() {
        throw Error('SYNTHETIC_SECRET');
      },
    },
  });
  await assert.rejects(broken.save('nodes:one', binding, { password: 'new' }), (error) => {
    assert.equal((error as { code: string }).code, 'CREDENTIAL_STORAGE_UNAVAILABLE');
    assert.doesNotMatch(String(error), /SYNTHETIC_SECRET/);
    return true;
  });
  assert.deepEqual(await fs.readFile(filename), original);
  const envelope = JSON.parse(original.toString());
  const encrypted = Buffer.from(envelope.protected_base64, 'base64');
  encrypted[encrypted.length - 1] ^= 1;
  envelope.protected_base64 = encrypted.toString('base64');
  await fs.writeFile(filename, JSON.stringify(envelope));
  await assert.rejects(vault.resolve('nodes:one', binding), {
    code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
  });
  // Falsifying outer identity cannot bypass the entropy and inner binding checks.
  const newBinding = { ...binding, username: 'changed' };
  const namespace = 'nodes:one';
  envelope.binding_hash = createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        namespace,
        host: newBinding.host,
        port: newBinding.port,
        username: newBinding.username,
        host_key_sha256: newBinding.host_key_sha256,
        execution_user: newBinding.execution_user,
        private_key_file: null,
      }),
    )
    .digest('hex');
  await fs.writeFile(filename, JSON.stringify(envelope));
  await assert.rejects(vault.resolve(namespace, newBinding), {
    code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
  });
  await fs.writeFile(filename, 'not valid JSON');
  assert.equal((await vault.status(namespace, binding)).reason, 'CORRUPT');
  assert.deepEqual(await vault.forget(namespace, binding), { forgotten: true });
  await assert.rejects(vault.save('empty', binding, {}), { code: 'INVALID_REQUEST' });
});

test('Credential vault serializes competing saves and forgets and rejects linked targets', async (t) => {
  const f = await fixture(t);
  const protector = syntheticProtector();
  const first = new CredentialVault(f.vaultDirectory, { protector });
  const second = new CredentialVault(f.vaultDirectory, { protector });
  const saved = first.save('nodes:race', binding, { password: 'first' });
  const replacement = second.save('nodes:race', binding, { password: 'second' });
  await Promise.all([saved, replacement]);
  assert.deepEqual(await first.resolve('nodes:race', binding), { password: 'second' });
  await Promise.all([
    first.save('nodes:race', binding, { password: 'third' }),
    second.forget('nodes:race', binding),
  ]);
  assert.equal(await first.resolve('nodes:race', binding), null);
  await first.save('nodes:linked', binding, { password: 'SYNTHETIC_SECRET' });
  const filename = path.join(f.vaultDirectory, (await fs.readdir(f.vaultDirectory))[0]);
  const outside = path.join(f.directory, 'outside.json');
  await fs.link(filename, outside);
  assert.equal((await first.status('nodes:linked', binding)).reason, 'CORRUPT');
  await assert.rejects(first.resolve('nodes:linked', binding), {
    code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
  });
  await assert.rejects(first.save('nodes:linked', binding, { password: 'new' }), {
    code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
  });
  await assert.rejects(first.forget('nodes:linked', binding), {
    code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
  });
  assert.equal(await fs.stat(outside).then((s) => s.nlink), 2);
});

test('Windows DPAPI roundtrip is current-user encrypted and unsupported systems do not fall back to plaintext', async (t) => {
  const f = await fixture(t);
  const vault = new CredentialVault(f.vaultDirectory);
  if (process.platform !== 'win32') {
    assert.equal((await vault.status('nodes:real', binding)).reason, 'UNSUPPORTED_PLATFORM');
    await assert.rejects(vault.save('nodes:real', binding, { password: 'never saved' }), {
      code: 'CREDENTIAL_STORAGE_UNSUPPORTED',
    });
    assert.deepEqual(await fs.readdir(f.directory), []);
    return;
  }
  const credentials = {
    password: 'Synthetic-real-DPAPI-fixture-密码',
    passphrase: 'Synthetic-passphrase',
  };
  const result = await vault.save('nodes:real', binding, credentials);
  assert.equal(result.saved, true);
  assert.deepEqual(
    await new CredentialVault(f.vaultDirectory).resolve('nodes:real', binding),
    credentials,
  );
  const files = await fs.readdir(f.vaultDirectory);
  for (const file of files)
    assert.doesNotMatch(
      await fs.readFile(path.join(f.vaultDirectory, file), 'utf8'),
      /Synthetic-real|Synthetic-passphrase|密码/,
    );
  const cipher = new WindowsDpapiProtector();
  const plain = Buffer.from('isolated-fixture');
  const encrypted = await cipher.protect(plain, Buffer.from('fixture-entropy'));
  await assert.rejects(cipher.unprotect(encrypted, Buffer.from('wrong-entropy')), {
    code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
  });
  assert.deepEqual(await vault.forget('nodes:real', binding), { forgotten: true });
});
