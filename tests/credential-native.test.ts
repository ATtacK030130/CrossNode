import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { WindowsDpapiProtector, windowsCredentialHelperPath } from '../packages/connection-service/src/credential-vault.ts';

const windows = { skip: process.platform !== 'win32', timeout: 20000 };
test('native DPAPI reads existing PowerShell blobs and writes compatible CurrentUser blobs', windows, async () => {
  const native = new WindowsDpapiProtector(), legacy = new WindowsDpapiProtector({ nativeHelper: null });
  const plain = Buffer.from('Synthetic credential — 密码 — no account used'), entropy = randomBytes(32);
  const legacyBlob = await legacy.protect(plain, entropy);
  const recovered = await native.unprotect(legacyBlob, entropy);
  assert.deepEqual(recovered, plain); recovered.fill(0);
  const nativeBlob = await native.protect(plain, entropy);
  const backwards = await legacy.unprotect(nativeBlob, entropy);
  assert.deepEqual(backwards, plain); backwards.fill(0);
  assert.equal(nativeBlob.includes(plain), false);
  await assert.rejects(native.unprotect(legacyBlob, randomBytes(32)), { code: 'CREDENTIAL_STORAGE_UNAVAILABLE' });
  await assert.rejects(native.unprotect(Buffer.from('corrupt'), entropy), { code: 'CREDENTIAL_STORAGE_UNAVAILABLE' });
  assert.equal(plain.toString(), 'Synthetic credential — 密码 — no account used');
  plain.fill(0); entropy.fill(0); nativeBlob.fill(0); legacyBlob.fill(0);
});

test('missing native helper keeps legacy encrypted fallback, present invalid helper fails without fallback', windows, async () => {
  const fallback = new WindowsDpapiProtector({ nativeHelper: windowsCredentialHelperPath + '.absent-fixture' });
  const plain = Buffer.from('synthetic fallback'), entropy = randomBytes(32);
  const ciphertext = await fallback.protect(plain, entropy);
  const recovered = await fallback.unprotect(ciphertext, entropy);
  assert.deepEqual(recovered, plain);
  await assert.rejects(new WindowsDpapiProtector({ nativeHelper: process.execPath }).protect(plain, entropy), { code: 'CREDENTIAL_STORAGE_UNAVAILABLE' });
  for (const value of [plain, entropy, ciphertext, recovered]) value.fill(0);
});

const invoke = (request: Buffer, args = ['--dpapi-v1']) => new Promise<{ code: number | null; stdout: Buffer; stderr: Buffer }>((resolve, reject) => {
  const child = spawn(windowsCredentialHelperPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  child.on('error', reject); child.stdin.on('error', () => {});
  child.stdout.on('data', b => stdout.push(b)); child.stderr.on('data', b => stderr.push(b));
  child.once('close', code => resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }));
  child.stdin.end(request);
});
test('credential helper rejects malformed, oversized and trailing input without echoing it', windows, async () => {
  const valid = Buffer.alloc(15);
  valid.write('CND1'); valid[4] = 1; valid.writeUInt32LE(1, 5); valid.writeUInt32LE(1, 9); valid[13] = 83; valid[14] = 69;
  const oversized = Buffer.from(valid); oversized.writeUInt32LE(65537, 5);
  const entropyTooLong = Buffer.from(valid); entropyTooLong.writeUInt32LE(1025, 9);
  const badMode = Buffer.from(valid); badMode[4] = 99;
  for (const request of [Buffer.from('PRIVATE-invalid-frame'), valid.subarray(0, 14), Buffer.concat([valid, Buffer.from('PRIVATE-extra')]), oversized, entropyTooLong, badMode]) {
    const result = await invoke(request);
    assert.equal(result.code, 2); assert.equal(result.stdout.length, 0); assert.equal(result.stderr.length, 0);
  }
  const extraArgs = await invoke(valid, ['--dpapi-v1', 'extra']);
  assert.equal(extraArgs.code, 2); assert.equal(extraArgs.stdout.length, 0);
  const result = await invoke(valid);
  assert.equal(result.code, 0); assert.equal(result.stdout.toString('ascii', 0, 4), 'CNR1');
  assert.equal(result.stdout.readUInt32LE(4), result.stdout.length - 8);
  result.stdout.fill(0);
});
