import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID, randomBytes, scrypt, createCipheriv, createDecipheriv } from 'node:crypto';
import { emitKeypressEvents, type Key } from 'node:readline';
import { spawn } from 'node:child_process';
import { WindowsDpapiProtector } from '../packages/connection-service/src/credential-vault.ts';
import { secureDirectory } from './fixture.ts';
import { verifyUpdaterSignature } from './validate-release.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'node_modules/@tauri-apps/cli/tauri.js');
const entropy = Buffer.from('Crossnode updater signing vault v1', 'utf8');
const protection = 'windows-dpapi-current-user';
type Options = { directory?: string };
type Material = { private_key: string; password: string };
type Vault = { version: 1; protection: typeof protection; public_key: string; encrypted: string };
const failure = () => new Error('Signing operation failed. Captured child output is withheld because it may contain key material.');
function environment() {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: 'true', NODE_OPTIONS: '' };
  for (const name of ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PATH', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'CROSSNODE_UPDATE_PUBKEY']) delete env[name];
  return env;
}
/** Secrets never enter argv or inherited stdio; even child failure output stays private. */
async function captured(args: string[], env: NodeJS.ProcessEnv, collect = true, timeout = 60000) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', settled = false;
    const timer = setTimeout(() => { child.kill(); finish(false); }, timeout);
    const finish = (success: boolean) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (success) resolve(output); else { output = ''; reject(failure()); }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (collect) output += chunk.toString();
      if (output.length > 65536) { child.kill(); finish(false); }
    });
    child.stderr.resume();
    child.once('error', () => finish(false));
    child.once('close', code => finish(code === 0));
  });
}
function publicFingerprint(publicKey: string) {
  const lines = Buffer.from(publicKey, 'base64').toString('utf8').trim().split(/\r?\n/);
  const bytes = Buffer.from(lines[1] ?? '', 'base64');
  if (bytes.length !== 42 || bytes.subarray(0, 2).toString() !== 'Ed') throw new Error('Invalid updater public key.');
  return 'SHA256:' + createHash('sha256').update(bytes).digest('hex');
}
function directory(options: Options) {
  if (process.platform !== 'win32') throw new Error('Signing vault requires Windows CurrentUser DPAPI.');
  if (!options.directory && !process.env.LOCALAPPDATA) throw new Error('LOCALAPPDATA is required.');
  const value = path.resolve(options.directory ?? path.join(process.env.LOCALAPPDATA!, 'CrossnodeReleaseKeys'));
  const relative = path.relative(root, value);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)))
    throw new Error('Signing keys must be stored outside the source checkout.');
  return value;
}
async function checkRealPath(value: string, allowMissing: boolean) {
  const parsed = path.parse(value); let current = parsed.root;
  for (const part of path.relative(parsed.root, value).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (allowMissing && error.code === 'ENOENT') return null; throw error;
    });
    if (!stat) return;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && current !== value) ||
        (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)))
      throw new Error('Signing vault cannot use linked or special paths.');
  }
  if (path.relative(value, await fs.realpath(value)) !== '') throw new Error('Signing vault path changed.');
}
async function readVault(options: Options) {
  const base = directory(options), file = path.join(base, 'updater.vault.json');
  await checkRealPath(file, false);
  const v = JSON.parse(await fs.readFile(file, 'utf8')) as Vault;
  if (v?.version !== 1 || v.protection !== protection || typeof v.public_key !== 'string' ||
      typeof v.encrypted !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(v.encrypted) || Object.keys(v).length !== 4)
    throw new Error('Signing vault is invalid; it will not be replaced.');
  publicFingerprint(v.public_key);
  return { base, file, vault: v };
}
async function unlock(vault: Vault): Promise<Material> {
  const decrypted = await new WindowsDpapiProtector().unprotect(Buffer.from(vault.encrypted, 'base64'), entropy);
  try {
    const data = JSON.parse(decrypted.toString('utf8')) as Material;
    if (typeof data.private_key !== 'string' || typeof data.password !== 'string') throw failure();
    return data;
  } finally { decrypted.fill(0); }
}
function signedEnvironment(vault: Pick<Vault, 'public_key'>, material: Material) {
  return { ...environment(), CROSSNODE_UPDATE_PUBKEY: vault.public_key,
    TAURI_SIGNING_PRIVATE_KEY: material.private_key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: material.password };
}
async function smoke(base: string, vault: Pick<Vault, 'public_key'>, material: Material) {
  const work = path.join(base, 'smoke-' + randomUUID());
  await fs.mkdir(work, { mode: 0o700 });
  const file = path.join(work, 'signing-smoke.txt'), version = '0.0.0-signing-smoke';
  const bytes = Buffer.from('Crossnode local signing verification; not a release artifact.\n');
  try {
    await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    await captured([cli, 'signer', 'sign', '--app-version', version, file], signedEnvironment(vault, material));
    verifyUpdaterSignature(bytes, vault.public_key, await fs.readFile(file + '.sig', 'utf8'), version);
  } finally {
    // Delete only the two known non-secret smoke artifacts; never recursive-delete a computed directory.
    await fs.rm(file, { force: true }); await fs.rm(file + '.sig', { force: true }); await fs.rmdir(work);
  }
}

export async function signingStatus(options: Options = {}) {
  const { file, vault } = await readVault(options);
  return { vault: file, public_key_fingerprint: publicFingerprint(vault.public_key) };
}
/** Explicit only. Never called by build/status; an existing identity is never overwritten. */
async function saveNewIdentity(options: Options, getIdentity: () => Promise<{ publicKey: string; material: Material }>) {
  const base = directory(options);
  await checkRealPath(base, true);
  await fs.mkdir(base, { recursive: true, mode: 0o700 }); await checkRealPath(base, false); await secureDirectory(base);
  const lockFile = path.join(base, 'initialize.lock');
  const lock = await fs.open(lockFile, 'wx', 0o600).catch(() => { throw new Error('Signing initialization is already in progress or requires recovery.'); });
  try {
    const file = path.join(base, 'updater.vault.json');
    const exists = await fs.lstat(file).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; });
    if (exists) throw new Error('A signing identity already exists; it will not be replaced.');
    const { publicKey, material } = await getIdentity();
    publicFingerprint(publicKey);
    await smoke(base, { public_key: publicKey }, material);
    const plaintext = Buffer.from(JSON.stringify(material));
    let encrypted: Buffer;
    try { encrypted = await new WindowsDpapiProtector().protect(plaintext, entropy); }
    finally { plaintext.fill(0); }
    const vault: Vault = { version: 1, protection, public_key: publicKey, encrypted: encrypted.toString('base64') };
    // Verify DPAPI round-trip and official signing before publishing this identity.
    await smoke(base, vault, await unlock(vault));
    const handle = await fs.open(file, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(vault, null, 2) + '\n'); await handle.sync(); }
    finally { await handle.close(); }
    return signingStatus(options);
  } finally { await lock.close(); await fs.unlink(lockFile); }
}
export async function initializeSigning(options: Options = {}) {
  return saveNewIdentity(options, async () => {
    // Official CLI emits keys only to captured stdout; DPAPI protects the persisted key.
    const output = await captured([cli, 'signer', 'generate', '--ci'], environment());
    const privateKey = output.match(/Private:[^\r\n]*\r?\n([A-Za-z0-9+/=]+)/)?.[1];
    const publicKey = output.match(/Public:\s*\r?\n([A-Za-z0-9+/=]+)/)?.[1];
    if (!privateKey || !publicKey) throw failure();
    return { publicKey, material: { private_key: privateKey, password: '' } };
  });
}

const backupKdf = { name: 'scrypt', N: 131072, r: 8, p: 1 } as const;
type Backup = { format: 'crossnode-updater-backup'; version: 1; cipher: 'aes-256-gcm';
  kdf: typeof backupKdf; salt: string; nonce: string; fingerprint: string; ciphertext: string; tag: string };
function passwordCheck(password: string) {
  if (typeof password !== 'string' || [...password].length < 12 || Buffer.byteLength(password) > 1024)
    throw new Error('Use a backup password of at least 12 characters and at most 1024 UTF-8 bytes.');
}
function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 32,
    { N: backupKdf.N, r: backupKdf.r, p: backupKdf.p, maxmem: 256 * 1024 * 1024 },
    (error, key) => error ? reject(new Error('Backup key derivation failed.')) : resolve(key)));
}
function backupAAD(backup: Omit<Backup, 'ciphertext' | 'tag'>) {
  return Buffer.from(JSON.stringify({ format: backup.format, version: backup.version, cipher: backup.cipher,
    kdf: backupKdf, salt: backup.salt, nonce: backup.nonce, fingerprint: backup.fingerprint }));
}
function backupPath(file: string) {
  const value = path.resolve(file), relative = path.relative(root, value);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)))
    throw new Error('Signing backups must be stored outside the source checkout.');
  return value;
}
function decodeField(value: unknown, bytes?: number) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Invalid encrypted backup.');
  const buffer = Buffer.from(value, 'base64');
  if (buffer.toString('base64') !== value || (bytes !== undefined && buffer.length !== bytes))
    throw new Error('Invalid encrypted backup.');
  return buffer;
}
/** Portable password-encrypted artifact; only ciphertext and a public fingerprint are written. */
export async function exportSigningBackup(file: string, password: string, options: Options = {}) {
  passwordCheck(password);
  const target = backupPath(file); await checkRealPath(path.dirname(target), false); await checkRealPath(target, true);
  const { base, vault } = await readVault(options), material = await unlock(vault);
  await smoke(base, vault, material);
  const header = { format: 'crossnode-updater-backup' as const, version: 1 as const, cipher: 'aes-256-gcm' as const,
    kdf: backupKdf, salt: randomBytes(16).toString('base64'), nonce: randomBytes(12).toString('base64'),
    fingerprint: publicFingerprint(vault.public_key) };
  const key = await derive(password, Buffer.from(header.salt, 'base64'));
  const plaintext = Buffer.from(JSON.stringify({ publicKey: vault.public_key, material }));
  let backup: Backup;
  try {
    const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(header.nonce, 'base64'));
    cipher.setAAD(backupAAD(header));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    backup = { ...header, ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  } finally { key.fill(0); plaintext.fill(0); }
  const handle = await fs.open(target, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(backup, null, 2) + '\n'); await handle.sync(); }
  finally { await handle.close(); }
  return { backup: target, public_key_fingerprint: header.fingerprint };
}
/** Authenticate the entire portable envelope before creating a new DPAPI identity. */
export async function importSigningBackup(file: string, password: string, options: Options = {}) {
  passwordCheck(password);
  const source = backupPath(file); await checkRealPath(source, false);
  if ((await fs.stat(source)).size > 65536) throw new Error('Invalid encrypted backup.');
  const b = JSON.parse(await fs.readFile(source, 'utf8')) as Backup;
  if (!b || b.format !== 'crossnode-updater-backup' || b.version !== 1 || b.cipher !== 'aes-256-gcm' ||
      JSON.stringify(b.kdf) !== JSON.stringify(backupKdf) || typeof b.fingerprint !== 'string' ||
      !/^SHA256:[a-f0-9]{64}$/.test(b.fingerprint) || Object.keys(b).length !== 9)
    throw new Error('Invalid encrypted backup.');
  const salt = decodeField(b.salt, 16), nonce = decodeField(b.nonce, 12), tag = decodeField(b.tag, 16);
  const ciphertext = decodeField(b.ciphertext);
  const key = await derive(password, salt);
  let plaintext: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce); decipher.setAAD(backupAAD(b)); decipher.setAuthTag(tag);
    const chunks: Buffer[] = [];
    try { chunks.push(decipher.update(ciphertext)); chunks.push(decipher.final()); plaintext = Buffer.concat(chunks); }
    finally { for (const chunk of chunks) chunk.fill(0); }
  } catch { throw new Error('Backup password is incorrect or the encrypted backup was modified.'); }
  finally { key.fill(0); }
  try {
    const value = JSON.parse(plaintext.toString('utf8')) as { publicKey: string; material: Material };
    if (typeof value.publicKey !== 'string' || publicFingerprint(value.publicKey) !== b.fingerprint ||
        typeof value.material?.private_key !== 'string' || typeof value.material.password !== 'string')
      throw new Error('Backup identity does not match its public fingerprint.');
    // saveNewIdentity rejects existing vaults and checks the actual key pair with the official signer.
    return await saveNewIdentity(options, async () => value);
  } finally { plaintext.fill(0); }
}

/** Passwords enter only through an attached terminal in raw mode, with no echo. */
export async function hiddenPassword(prompt: string, input = process.stdin, output = process.stderr): Promise<string> {
  if (!input.isTTY || !output.isTTY) throw new Error('Backup passwords require an interactive terminal; argv, environment and piped input are not accepted.');
  const wasRaw = input.isRaw, wasFlowing = input.readableFlowing;
  emitKeypressEvents(input); output.write(prompt);
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error?: Error) => {
      input.off('keypress', pressed); input.off('end', ended); input.setRawMode(wasRaw);
      // A fresh terminal has readableFlowing=null while isPaused() is false.
      // Restore that non-flowing state too, or the resumed TTY keeps failed CLI commands alive.
      if (wasFlowing !== true) input.pause(); output.write('\n');
      if (error) { value = ''; reject(error); } else resolve(value);
    };
    const ended = () => finish(new Error('Password entry cancelled.'));
    const pressed = (text: string | undefined, key: Key) => {
      if (key.ctrl && ['c', 'd'].includes(key.name ?? '')) return ended();
      if (key.name === 'return' || key.name === 'enter') return finish();
      if (key.name === 'backspace') { value = [...value].slice(0, -1).join(''); return; }
      if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(text)) value += text;
      if (Buffer.byteLength(value) > 1024) finish(new Error('Backup password exceeds the supported length.'));
    };
    input.on('keypress', pressed); input.once('end', ended); input.setRawMode(true); input.resume();
  });
}
export async function smokeSigning(options: Options = {}) {
  const { base, vault } = await readVault(options);
  await smoke(base, vault, await unlock(vault));
  return signingStatus(options);
}
/** Only the fixed installer builder receives decrypted material; no global environment mutation. */
export async function buildSignedInstaller(args: string[], options: Options = {}) {
  if (args.length % 2 || args.some((value, i) => i % 2 === 0 ? !['--runtime', '--out'].includes(value) : !value || value.startsWith('--')))
    throw new Error('Signed build accepts only --runtime <directory> and --out <directory>.');
  const { base, vault } = await readVault(options), material = await unlock(vault);
  await smoke(base, vault, material);
  await captured([path.join(root, 'scripts/build-installer.ts'), ...args], signedEnvironment(vault, material), false, 90 * 60 * 1000);
  return signingStatus(options);
}
async function main() {
  const [action, ...args] = process.argv.slice(2);
  const options: Options = {};
  const at = args.indexOf('--directory');
  if (at >= 0) {
    if (!args[at + 1] || !path.isAbsolute(args[at + 1]) || args.lastIndexOf('--directory') !== at)
      throw new Error('--directory requires one absolute vault directory outside the source checkout.');
    options.directory = args[at + 1]; args.splice(at, 2);
  }
  if (action === 'init' && !args.length) return initializeSigning(options);
  if (action === 'status' && !args.length) return signingStatus(options);
  if (action === 'smoke' && !args.length) return smokeSigning(options);
  if (action === 'build') return buildSignedInstaller(args, options);
  if (action === 'export' && args.length === 2 && args[0] === '--out') {
    const password = await hiddenPassword('Backup password (hidden): '); passwordCheck(password);
    if (password !== await hiddenPassword('Confirm backup password (hidden): ')) throw new Error('Backup passwords do not match.');
    return exportSigningBackup(args[1], password, options);
  }
  if (action === 'import' && args.length === 2 && args[0] === '--file')
    return importSigningBackup(args[1], await hiddenPassword('Backup password (hidden): '), options);
  throw new Error('Usage: node scripts/update-signing.ts init|status|smoke|build [--runtime <directory>] [--out <directory>]|export --out <backup-file>|import --file <backup-file> [--directory <absolute-vault-directory>]. Existing keys are never replaced.');
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { console.log(JSON.stringify(await main())); }
  catch (error) { console.error(error instanceof Error ? error.message : 'Signing operation failed.'); process.exitCode = 1; }
}
