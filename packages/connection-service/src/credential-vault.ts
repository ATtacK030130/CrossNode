import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail } from '../../contracts/src/index.ts';
import { secureDirectory } from '../../../scripts/fixture.ts';

export interface CredentialBinding {
  host: string;
  port: number;
  username: string;
  host_key_sha256: string;
  execution_user?: string;
  private_key_file?: string;
}
export interface StoredCredentials {
  password?: string;
  passphrase?: string;
}
export interface CredentialProtector {
  protect(plaintext: Buffer, entropy: Buffer): Promise<Buffer>;
  unprotect(ciphertext: Buffer, entropy: Buffer): Promise<Buffer>;
}
const protection = 'windows-dpapi-current-user' as const;
export interface CredentialStatus {
  available: boolean;
  saved: boolean;
  protection: typeof protection;
  reason?: 'UNSUPPORTED_PLATFORM' | 'NOT_SAVED' | 'BINDING_MISMATCH' | 'CORRUPT';
  updated_at?: string;
  fields?: Array<'password' | 'passphrase'>;
}
const bindingSchema = z
  .object({
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    username: z.string().min(1).max(100),
    host_key_sha256: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
    execution_user: z.string().min(1).max(100).optional(),
    private_key_file: z.string().min(1).max(32768).optional(),
  })
  .strict();
const credentialsSchema = z
  .object({
    password: z.string().min(1).max(1000).optional(),
    passphrase: z.string().min(1).max(1000).optional(),
  })
  .strict()
  .refine((value) => value.password !== undefined || value.passphrase !== undefined);
const envelopeSchema = z
  .object({
    version: z.literal(1),
    protection: z.literal(protection),
    binding_hash: z.string().regex(/^[a-f0-9]{64}$/),
    protected_base64: z
      .string()
      .min(1)
      .max(65536)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    updated_at: z.iso.datetime(),
    fields: z
      .array(z.enum(['password', 'passphrase']))
      .min(1)
      .max(2),
  })
  .strict();
type Envelope = z.infer<typeof envelopeSchema>;
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

// This fixed script never accepts executable text from the request. Secrets travel only
// in captured private pipes as base64, never command arguments, environment or logs.
const dpapiScript = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
  Add-Type -AssemblyName System.Security
  $inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $bytes = [Convert]::FromBase64String($inputData.data)
  $entropy = [Convert]::FromBase64String($inputData.entropy)
  if ($inputData.mode -eq 'protect') {
    $result = [Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  } elseif ($inputData.mode -eq 'unprotect') {
    $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  } else { exit 2 }
  [Console]::Out.Write([Convert]::ToBase64String($result))
  [Array]::Clear($bytes,0,$bytes.Length)
  [Array]::Clear($result,0,$result.Length)
} catch { exit 2 }
`;

export const windowsCredentialHelperPath = fileURLToPath(new URL('../../../dist/native/crossnode-credentials.exe', import.meta.url));

export class WindowsDpapiProtector implements CredentialProtector {
  private readonly nativeHelper: string | null;
  constructor(options: { nativeHelper?: string | null } = {}) {
    this.nativeHelper = options.nativeHelper === undefined ? windowsCredentialHelperPath : options.nativeHelper;
    if (this.nativeHelper !== null && !path.isAbsolute(this.nativeHelper))
      fail('INVALID_CONFIG', 'Credential helper path must be absolute.');
  }
  private native(mode: 'protect' | 'unprotect', bytes: Buffer, entropy: Buffer) {
    if (!bytes.length || bytes.length > 65536 || entropy.length > 1024)
      fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Credential protection input exceeds the supported size.');
    const request = Buffer.alloc(13 + bytes.length + entropy.length);
    request.write('CND1'); request[4] = mode === 'protect' ? 1 : 2;
    request.writeUInt32LE(bytes.length, 5); request.writeUInt32LE(entropy.length, 9);
    bytes.copy(request, 13); entropy.copy(request, 13 + bytes.length);
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn(this.nativeHelper!, ['--dpapi-v1'], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
      let settled = false, total = 0;
      const chunks: Buffer[] = [];
      const wipe = () => { request.fill(0); for (const chunk of chunks) chunk.fill(0); chunks.length = 0; };
      const failure = () => {
        if (settled) return;
        settled = true; clearTimeout(timer); child.kill(); wipe();
        reject(Object.assign(new Error('Windows could not protect or unlock the saved credential.'), { code: 'CREDENTIAL_STORAGE_UNAVAILABLE' }));
      };
      const timer = setTimeout(failure, 15000);
      child.once('error', failure); child.stdin.on('error', failure); child.stderr.resume();
      child.stdout.on('data', (chunk: Buffer) => {
        if (settled) { chunk.fill(0); return; }
        chunks.push(chunk); total += chunk.length;
        if (total > 65544) failure();
      });
      child.once('close', code => {
        if (settled) return;
        const output = Buffer.concat(chunks);
        if (code !== 0 || output.length < 9 || output.toString('ascii', 0, 4) !== 'CNR1' || output.readUInt32LE(4) !== output.length - 8) {
          output.fill(0); failure(); return;
        }
        const result = Buffer.from(output.subarray(8));
        output.fill(0); wipe(); settled = true; clearTimeout(timer); resolve(result);
      });
      child.stdin.end(request, () => request.fill(0));
    });
  }
  private async run(mode: 'protect' | 'unprotect', bytes: Buffer, entropy: Buffer) {
    if (process.platform !== 'win32')
      fail(
        'CREDENTIAL_STORAGE_UNSUPPORTED',
        'Encrypted credential storage requires Windows DPAPI.',
      );
    // Older installations may not contain the helper. Keep their established
    // DPAPI implementation, but never retry a present helper's failed result.
    if (this.nativeHelper && existsSync(this.nativeHelper)) return this.native(mode, bytes, entropy);
    const powershell = path.join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn(
        powershell,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', dpapiScript],
        {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
        },
      );
      let output = '';
      let settled = false;
      const failure = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        reject(
          Object.assign(new Error('Windows could not protect or unlock the saved credential.'), {
            code: 'CREDENTIAL_STORAGE_UNAVAILABLE',
          }),
        );
      };
      const timer = setTimeout(failure, 15000);
      child.once('error', failure);
      child.stdin.on('error', failure);
      child.stderr.resume();
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString('ascii');
        if (output.length > 65536) failure();
      });
      child.once('close', (code) => {
        if (settled) return;
        if (
          code !== 0 ||
          !output.length ||
          output.length % 4 !== 0 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(output)
        ) {
          failure();
          return;
        }
        const result = Buffer.from(output, 'base64');
        if (result.toString('base64') !== output) {
          result.fill(0);
          failure();
          return;
        }
        settled = true;
        clearTimeout(timer);
        output = '';
        resolve(result);
      });
      child.stdin.end(
        JSON.stringify({
          mode,
          data: bytes.toString('base64'),
          entropy: entropy.toString('base64'),
        }),
      );
    });
  }
  protect(plaintext: Buffer, entropy: Buffer) {
    return this.run('protect', plaintext, entropy);
  }
  unprotect(ciphertext: Buffer, entropy: Buffer) {
    return this.run('unprotect', ciphertext, entropy);
  }
}

// One queue per exact file also orders separately constructed instances in this process.
const writes = new Map<string, Promise<unknown>>();
export class CredentialVault {
  readonly directory: string;
  readonly available: boolean;
  private readonly protector: CredentialProtector;
  constructor(directory: string, options: { protector?: CredentialProtector } = {}) {
    if (!path.isAbsolute(directory))
      fail('INVALID_CONFIG', 'Credential directory must be absolute.');
    this.directory = path.resolve(directory);
    this.available = options.protector !== undefined || process.platform === 'win32';
    this.protector = options.protector ?? new WindowsDpapiProtector();
  }
  private identity(key: string, input: CredentialBinding) {
    if (typeof key !== 'string' || key.length < 1 || key.length > 1000 || /[\x00-\x1f]/.test(key))
      fail('INVALID_REQUEST', 'Invalid credential namespace.');
    const b = bindingSchema.safeParse(input);
    if (!b.success) fail('INVALID_REQUEST', 'Invalid SSH credential binding.');
    const binding = b.data;
    const identity = JSON.stringify({
      version: 1,
      namespace: key,
      host: binding.host.toLowerCase(),
      port: binding.port,
      username: binding.username,
      host_key_sha256: binding.host_key_sha256,
      execution_user: binding.execution_user ?? null,
      private_key_file: binding.private_key_file ?? null,
    });
    const bindingHash = digest(identity);
    return {
      bindingHash,
      filename: path.join(this.directory, digest(key) + '.json'),
      entropy: Buffer.from(bindingHash, 'hex'),
    };
  }
  private requireAvailable() {
    if (!this.available)
      fail(
        'CREDENTIAL_STORAGE_UNSUPPORTED',
        'Encrypted credential storage requires Windows DPAPI.',
      );
  }
  private async ensureDirectory(create: boolean) {
    if (create) await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    let stat;
    try {
      stat = await fs.lstat(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !create) return false;
      fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Credential storage is unavailable.');
    }
    if (
      !stat!.isDirectory() ||
      stat!.isSymbolicLink() ||
      path.relative(this.directory, await fs.realpath(this.directory)) !== ''
    )
      fail(
        'CREDENTIAL_STORAGE_UNAVAILABLE',
        'Credential storage must be a real private directory.',
      );
    if (create) {
      try {
        await secureDirectory(this.directory);
      } catch {
        fail(
          'CREDENTIAL_STORAGE_UNAVAILABLE',
          'Credential storage permissions could not be secured.',
        );
      }
    }
    return true;
  }
  private async read(filename: string): Promise<Envelope | null> {
    if (!(await this.ensureDirectory(false))) return null;
    try {
      const stat = await fs.lstat(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536)
        fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Saved credential data is invalid.');
      const bytes = await fs.readFile(filename);
      if (bytes.length > 65536)
        fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Saved credential data is invalid.');
      return envelopeSchema.parse(JSON.parse(bytes.toString('utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Saved credential data could not be read.');
    }
  }
  private serialized<T>(filename: string, action: () => Promise<T>): Promise<T> {
    const result = (writes.get(filename) ?? Promise.resolve()).catch(() => {}).then(action);
    writes.set(filename, result);
    void result
      .finally(() => {
        if (writes.get(filename) === result) writes.delete(filename);
      })
      .catch(() => {});
    return result;
  }
  async status(key: string, binding: CredentialBinding): Promise<CredentialStatus> {
    const id = this.identity(key, binding);
    if (!this.available)
      return { available: false, saved: false, protection, reason: 'UNSUPPORTED_PLATFORM' };
    let record;
    try {
      record = await this.read(id.filename);
    } catch {
      return { available: true, saved: false, protection, reason: 'CORRUPT' };
    }
    if (!record) return { available: true, saved: false, protection, reason: 'NOT_SAVED' };
    if (record.binding_hash !== id.bindingHash)
      return { available: true, saved: false, protection, reason: 'BINDING_MISMATCH' };
    return {
      available: true,
      saved: true,
      protection,
      updated_at: record.updated_at,
      fields: record.fields,
    };
  }
  async save(
    key: string,
    binding: CredentialBinding,
    input: StoredCredentials,
  ): Promise<CredentialStatus> {
    this.requireAvailable();
    const id = this.identity(key, binding);
    const parsed = credentialsSchema.safeParse(input);
    if (!parsed.success)
      fail('INVALID_REQUEST', 'Provide a nonempty password or private key passphrase.');
    return this.serialized(id.filename, async () => {
      await this.ensureDirectory(true);
      const plaintext = Buffer.from(
        JSON.stringify({ version: 1, binding_hash: id.bindingHash, credentials: parsed.data }),
        'utf8',
      );
      let encrypted: Buffer;
      try {
        encrypted = await this.protector.protect(plaintext, id.entropy);
      } catch {
        fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Credential encryption failed. Nothing was saved.');
      } finally {
        plaintext.fill(0);
      }
      if (!encrypted!.length || encrypted!.length > 32768)
        fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Credential encryption returned invalid data.');
      const updated_at = new Date().toISOString();
      const fields = Object.keys(parsed.data) as Array<'password' | 'passphrase'>;
      const envelope: Envelope = {
        version: 1,
        protection,
        binding_hash: id.bindingHash,
        protected_base64: encrypted!.toString('base64'),
        updated_at,
        fields,
      };
      encrypted!.fill(0);
      const temporary = path.join(this.directory, '.credential-' + randomUUID() + '.tmp');
      try {
        await fs.writeFile(temporary, JSON.stringify(envelope), { flag: 'wx', mode: 0o600 });
        // Recheck before replacement; never follow an existing file link.
        try {
          const existing = await fs.lstat(id.filename);
          if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)
            fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Saved credential path is invalid.');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        await fs.rename(temporary, id.filename);
      } catch {
        fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Encrypted credential could not be saved.');
      } finally {
        await fs.unlink(temporary).catch(() => {});
      }
      return { available: true, saved: true, protection, updated_at, fields };
    });
  }
  async resolve(key: string, binding: CredentialBinding): Promise<StoredCredentials | null> {
    this.requireAvailable();
    const id = this.identity(key, binding);
    // Read after any in-process write/forget has completed.
    return this.serialized(id.filename, async () => {
      const record = await this.read(id.filename);
      if (!record) return null;
      if (record.binding_hash !== id.bindingHash)
        fail(
          'CREDENTIAL_BINDING_MISMATCH',
          'Saved authentication belongs to a different SSH identity.',
        );
      let plaintext: Buffer | undefined;
      try {
        const ciphertext = Buffer.from(record.protected_base64, 'base64');
        if (ciphertext.toString('base64') !== record.protected_base64)
          throw new Error('Invalid encoded credential');
        plaintext = await this.protector.unprotect(ciphertext, id.entropy);
        const payload = JSON.parse(plaintext.toString('utf8'));
        if (payload.version !== 1 || payload.binding_hash !== id.bindingHash)
          throw new Error('Invalid binding');
        return credentialsSchema.parse(payload.credentials);
      } catch {
        fail(
          'CREDENTIAL_STORAGE_UNAVAILABLE',
          'Saved authentication could not be unlocked by this Windows user.',
        );
      } finally {
        plaintext?.fill(0);
      }
    });
  }
  async forget(key: string, binding: CredentialBinding): Promise<{ forgotten: boolean }> {
    const id = this.identity(key, binding);
    return this.serialized(id.filename, async () => {
      // Forgetting is an explicit Owner action, even after an identity edit or
      // corrupt record. It never decrypts or authorizes reuse of the old secret.
      if (!(await this.ensureDirectory(false))) return { forgotten: false };
      try {
        const existing = await fs.lstat(id.filename);
        if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)
          fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Saved credential path is invalid.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { forgotten: false };
        fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Saved authentication could not be removed.');
      }
      try {
        await fs.unlink(id.filename);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { forgotten: false };
        fail('CREDENTIAL_STORAGE_UNAVAILABLE', 'Saved authentication could not be removed.');
      }
      return { forgotten: true };
    });
  }
}
