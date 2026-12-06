import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PassThrough } from 'node:stream';
import { initializeSigning, signingStatus, smokeSigning, buildSignedInstaller, exportSigningBackup, importSigningBackup, hiddenPassword } from '../scripts/update-signing.ts';
import { WindowsDpapiProtector } from '../packages/connection-service/src/credential-vault.ts';

const windows = process.platform === 'win32';
test('official signer and CurrentUser DPAPI create an encrypted test vault, never replace its identity, and keep stdout private', { skip: !windows, timeout: 60000 }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-update-signing-test-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-update-signing-test-'));
    await fs.rm(base, { recursive: true, force: true });
  });
  const options = { directory: path.join(base, 'CrossnodeReleaseKeys') };
  const names = ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'CROSSNODE_UPDATE_PUBKEY'];
  const before = names.map(name => process.env[name]);
  const status = await initializeSigning(options);
  assert.deepEqual(Object.keys(status).sort(), ['public_key_fingerprint', 'vault']);
  assert.match(status.public_key_fingerprint, /^SHA256:[a-f0-9]{64}$/);
  const stored = await fs.readFile(status.vault, 'utf8');
  const envelope = JSON.parse(stored);
  assert.equal(envelope.protection, 'windows-dpapi-current-user');
  const decrypted = await new WindowsDpapiProtector().unprotect(Buffer.from(envelope.encrypted, 'base64'), Buffer.from('Crossnode updater signing vault v1'));
  const material = JSON.parse(decrypted.toString()); decrypted.fill(0);
  assert.equal(material.password, '');
  assert.ok(!stored.includes(material.private_key));
  assert.deepEqual(await smokeSigning(options), status);
  await assert.rejects(initializeSigning(options), /already exists/);
  assert.equal(await fs.readFile(status.vault, 'utf8'), stored);
  assert.deepEqual(await fs.readdir(options.directory), ['updater.vault.json']);
  const cli = await promisify(execFile)(process.execPath, ['scripts/update-signing.ts', 'status'], {
    env: { ...process.env, LOCALAPPDATA: base }, windowsHide: true,
  });
  assert.deepEqual(JSON.parse(cli.stdout), status);
  assert.ok(!cli.stdout.includes(material.private_key)); assert.equal(cli.stderr, '');
  const explicit = await promisify(execFile)(process.execPath, ['scripts/update-signing.ts', 'status', '--directory', options.directory], {
    env: { ...process.env, LOCALAPPDATA: path.join(base, 'not-the-vault') }, windowsHide: true,
  });
  assert.deepEqual(JSON.parse(explicit.stdout), status);
  assert.deepEqual(names.map(name => process.env[name]), before);
  // Failure output must not echo private key material, even from the signing child.
  await assert.rejects(buildSignedInstaller(['--unsigned'], options), /accepts only/);
  const corrupt = { ...envelope, encrypted: Buffer.from('invalid ciphertext').toString('base64') };
  await fs.writeFile(status.vault, JSON.stringify(corrupt));
  await assert.rejects(smokeSigning(options), error => {
    assert.ok(error instanceof Error); assert.ok(!error.message.includes(material.private_key)); return true;
  });
});

test('key tools do not initialize during status, reject source paths and reject linked vault roots', { skip: !windows, timeout: 30000 }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-update-signing-path-test-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-update-signing-path-test-'));
    await fs.rm(base, { recursive: true, force: true });
  });
  const missing = path.join(base, 'missing');
  await assert.rejects(signingStatus({ directory: missing }));
  assert.equal(await fs.stat(missing).then(() => true, () => false), false);
  await assert.rejects(initializeSigning({ directory: path.resolve('.scratch/must-not-create-signing-key') }), /outside the source/);
  const real = path.join(base, 'real'); await fs.mkdir(real);
  const link = path.join(base, 'linked'); await fs.symlink(real, link, 'junction');
  await assert.rejects(initializeSigning({ directory: link }), /linked/);
  assert.deepEqual(await fs.readdir(real), []);
});

test('password-encrypted backup restores the same identity into a separate DPAPI vault and rejects corruption', { skip: !windows, timeout: 60000 }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-signing-backup-test-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-signing-backup-test-'));
    await fs.rm(base, { recursive: true, force: true });
  });
  const original = { directory: path.join(base, 'original') }, restored = { directory: path.join(base, 'restored') };
  const source = await initializeSigning(original), backup = path.join(base, 'release-key.backup.json');
  const password = 'disposable test password 123!';
  await exportSigningBackup(backup, password, original);
  const text = await fs.readFile(backup, 'utf8'), envelope = JSON.parse(text);
  assert.equal(envelope.cipher, 'aes-256-gcm'); assert.equal(envelope.kdf.name, 'scrypt');
  assert.ok(!text.includes(password)); assert.ok(!text.includes('private_key'));
  const imported = await importSigningBackup(backup, password, restored);
  assert.equal(imported.public_key_fingerprint, source.public_key_fingerprint);
  assert.deepEqual(await smokeSigning(restored), imported);
  const saved = await fs.readFile(imported.vault);
  await assert.rejects(importSigningBackup(backup, password, restored), /already exists/);
  assert.deepEqual(await fs.readFile(imported.vault), saved);
  await assert.rejects(exportSigningBackup(backup, password, original), { code: 'EEXIST' });
  assert.equal(await fs.readFile(backup, 'utf8'), text);
  const rejected = { directory: path.join(base, 'must-not-be-created') };
  await assert.rejects(importSigningBackup(backup, 'wrong disposable password', rejected), /incorrect or.*modified/);
  for (const field of ['ciphertext', 'tag', 'fingerprint']) {
    const changed = { ...envelope };
    changed[field] = field === 'fingerprint' ? 'SHA256:' + '0'.repeat(64)
      : (changed[field][0] === 'A' ? 'B' : 'A') + changed[field].slice(1);
    const altered = path.join(base, field + '.json'); await fs.writeFile(altered, JSON.stringify(changed));
    await assert.rejects(importSigningBackup(altered, password, rejected), /incorrect or.*modified/);
  }
  assert.equal(await fs.stat(rejected.directory).then(() => true, () => false), false);
  await assert.rejects(exportSigningBackup(path.join(base, 'weak.json'), 'short', original), /at least 12/);
  await assert.rejects(exportSigningBackup(path.resolve('forbidden-backup.json'), password, original), /outside the source/);
});

test('backup CLI requires a non-echoing terminal and never consumes password from argv, env or stdin', async () => {
  for (const action of ['export', 'import']) {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/update-signing.ts', action,
      action === 'export' ? '--out' : '--file', path.join(os.tmpdir(), 'unused-signing-backup.json')],
    { env: { ...process.env, CROSSNODE_BACKUP_PASSWORD: 'must-not-be-consumed' }, windowsHide: true }), (error: any) => {
      assert.match(error.stderr, /interactive terminal/); assert.equal(error.stdout, '');
      assert.ok(!error.stderr.includes('must-not-be-consumed')); return true;
    });
  }
});

test('CLI rejects ambiguous or relative vault directory overrides', async () => {
  for (const args of [['--directory'], ['--directory', 'relative-vault'],
    ['--directory', os.tmpdir(), '--directory', os.tmpdir()]]) {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/update-signing.ts', 'status', ...args],
      { windowsHide: true }), (error: any) => {
      assert.match(error.stderr, /one absolute vault directory/); assert.equal(error.stdout, ''); return true;
    });
  }
});

test('hidden password restores fresh, paused and flowing terminals even when validation or entry fails', async () => {
  for (const initial of [null, false, true]) {
    for (const ending of ['return', 'cancel']) {
      const source = new PassThrough();
      Object.assign(source, { isTTY: true, isRaw: false, setRawMode(raw: boolean) { this.isRaw = raw; return this; } });
      const input = source as unknown as typeof process.stdin;
      if (initial === false) source.pause();
      else if (initial === true) source.resume();
      assert.equal(source.readableFlowing, initial);
      let printed = '';
      const output = { isTTY: true, write(value: string) { printed += value; return true; } } as unknown as typeof process.stderr;
      const pending = hiddenPassword('Password: ', input, output);
      input.emit('keypress', 'x', { name: 'x' });
      if (ending === 'return') {
        input.emit('keypress', '\r', { name: 'return' });
        const short = await pending;
        // The production password validation fails only after hiddenPassword resolves.
        await assert.rejects(exportSigningBackup(path.join(os.tmpdir(), 'must-not-write-backup.json'), short), /at least 12/);
      } else {
        input.emit('keypress', '\u0003', { name: 'c', ctrl: true });
        await assert.rejects(pending, /cancelled/);
      }
      assert.equal(input.isRaw, false);
      assert.equal(input.readableFlowing, initial === true);
      assert.equal(input.listenerCount('keypress'), 0);
      assert.equal(printed, 'Password: \n', 'typed input must never be echoed');
      source.destroy();
    }
  }
});
