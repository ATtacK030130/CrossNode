import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const LEGACY_PREFIX = 'enc:v1:';
const V2_PREFIX = 'enc:v2:';
const OS_SERVICE_NAME = 'ZCode Credential Encryption';
const ENCODED_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const FINGERPRINT_PATTERN = /^[a-f0-9]{24}$/;
const MAX_JSON_FILE_BYTES = 4 * 1024 * 1024;
const OS_KEY_READ_TIMEOUT_MS = 8_000;

export const ZCODE_SHARED_CREDENTIAL_KEYS = {
  activeProvider: 'oauth:active_provider',
  zaiAccessToken: 'oauth:zai:access_token',
  zaiRefreshToken: 'oauth:zai:refresh_token',
  zaiUserInfo: 'oauth:zai:user_info',
  bigmodelAccessToken: 'oauth:bigmodel:access_token',
  bigmodelRefreshToken: 'oauth:bigmodel:refresh_token',
  bigmodelUserInfo: 'oauth:bigmodel:user_info',
  zaiCnAccessToken: 'oauth:zai_cn:access_token',
  zaiCnRefreshToken: 'oauth:zai_cn:refresh_token',
  zaiCnUserInfo: 'oauth:zai_cn:user_info',
  zcodeJwtToken: 'zcodejwttoken',
} as const;

export interface ZcodeLaunchExecutable {
  executable: string;
  prefixArgs: string[];
  executableArgs: string[];
  scriptPath: string | null;
}

export interface ZcodeUserInfo {
  userId?: string;
  name?: string;
  email?: string;
  avatar?: string;
}

export interface ZcodeCodingPlanKey {
  apiKey: string;
  accountIdentity: string;
  authSource: string | null;
}

export interface ZcodeCredentialsSnapshot {
  credentialsPath: string;
  hasCredentialsFile: boolean;
  hasEncryptedCredentials: boolean;
  decryptError: string | null;
  activeProvider: 'zai' | 'bigmodel' | null;
  userInfo: ZcodeUserInfo | null;
  codingPlanKeys: Record<string, ZcodeCodingPlanKey>;
  oauthAccessTokens: Record<string, string>;
  jwtToken: string | null;
  providerApiKeys: Record<string, string>;
}

export interface ZcodeModelSelectionRef {
  providerId: string;
  modelId: string;
  options?: {
    reasoningLevel?: string;
  };
}

export interface ZcodeProviderConfig {
  filePath: string;
  exists: boolean;
  defaultModelSelection: ZcodeModelSelectionRef | null;
  providerRules: ObjectValue[];
  providerModelRules: ObjectValue[];
  manualProviderModelRules: ObjectValue[];
}

export interface ZcodeBuiltinProviderEntry {
  providerId: string;
  providerName: string;
  group?: string;
  builtinModelIds: string[];
  access?: {
    type?: string;
    mode?: string;
    accountType?: 'zai' | 'bigmodel';
  };
  api?: {
    type?: string;
    baseUrl?: string;
  };
}

export interface ZcodeBuiltinModelRule {
  modelId: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoningLevels: Array<{ value: string; label: string }>;
  defaultReasoningLevel?: string;
}

export interface ZcodeBuiltinConfig {
  filePath: string;
  revision: number | string;
  basedOnZCodeBuiltinRevision: string;
  providerRules: ZcodeBuiltinProviderEntry[];
  templateRules: ObjectValue[];
  modelConfigRules: Record<string, ZcodeBuiltinModelRule>;
  builtinProviderModelRules: Array<{ providerId: string; modelId: string; enabled: boolean }>;
}

export interface ZcodeAccountConfigOverlay {
  revision: string;
  basedOnZCodeBuiltinRevision: string;
  providers: Record<string, { access: { type: 'zhipu-account'; entitled: boolean } }>;
  states: Record<
    string,
    {
      availability: 'available' | 'pending' | 'unavailable' | 'unknown';
      entitled: boolean;
      current: boolean;
      connectionKey?: string;
    }
  >;
}

const osKeyCache = new Map<string, Promise<Buffer | null>>();

function sha256(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest();
}

function keyFingerprint(key: Buffer): string {
  return sha256(key).toString('hex').slice(0, 24);
}

function makeError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function readJsonFileBounded(filePath: string): Promise<unknown | null> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_JSON_FILE_BYTES) return null;
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Resolve base directory that owns `.zcode/v2` and `.zcode/cli`. */
export function zcodeDataBaseDir(
  env: NodeJS.ProcessEnv = process.env,
  dataDir?: string | null,
): string {
  const explicit = dataDir?.trim();
  if (explicit) return path.resolve(explicit);
  const envDir = env.ZCODE_DATA_BASE_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  const home =
    process.platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir()
      : env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  return path.resolve(home);
}

export function zcodeV2Dir(
  env: NodeJS.ProcessEnv = process.env,
  dataDir?: string | null,
): string {
  return path.join(zcodeDataBaseDir(env, dataDir), '.zcode', 'v2');
}

function expandCmdDp0(raw: string, baseDir: string): string {
  const normalizedBase = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  return path.resolve(
    raw
      .replace(/%~dp0/gi, normalizedBase)
      .replace(/%dp0%/gi, normalizedBase)
      .replace(/%0\\\.\.\\/gi, normalizedBase),
  );
}

async function findExecutableOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const hasSep = name.includes('/') || name.includes('\\');
  const pathEntries = hasSep
    ? ['']
    : (env.PATH ?? env.Path ?? '')
        .split(path.delimiter)
        .map((entry) => entry.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);
  const hasExt = /\.[A-Za-z0-9]{1,8}$/.test(name);
  const extensions =
    process.platform === 'win32'
      ? hasExt
        ? ['']
        : ['.cmd', '.exe', '.bat', '.cjs', '.js', '.mjs', '']
      : [''];
  for (const dir of pathEntries) {
    for (const ext of extensions) {
      const candidate = hasSep ? `${name}${ext}` : path.join(dir, `${name}${ext}`);
      if (await isExistingFile(candidate)) return path.resolve(candidate);
    }
  }
  return null;
}

async function parseZcodeLauncherCmd(
  cmdPath: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ nodePath: string; scriptPath: string } | null> {
  let content: string;
  try {
    content = await fs.readFile(cmdPath, 'utf8');
  } catch {
    return null;
  }
  const cmdDir = path.dirname(cmdPath);
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^@?rem\b/i.test(line) || /^::/.test(line) || /^@?echo\b/i.test(line) || /^setlocal\b/i.test(line)) {
      continue;
    }
    // Pattern 1: `"C:\...\node.exe" "%~dp0...\zcode.cjs" %*`
    const quotedPair = /^"([^"]+)"\s+"([^"]+\.(?:cjs|js|mjs))"/i.exec(line);
    if (quotedPair) {
      const candidateNode = expandCmdDp0(quotedPair[1]!, cmdDir);
      const candidateScript = expandCmdDp0(quotedPair[2]!, cmdDir);
      if (await isExistingFile(candidateScript)) {
        const nodePath = (await isExistingFile(candidateNode)) ? candidateNode : process.execPath;
        return { nodePath, scriptPath: candidateScript };
      }
    }
    // Pattern 2: `node "%~dp0repo\apps\zcode-cli\packages\cli\dist\zcode.cjs" %*`
    const bareNodeQuoted = /^(?:call\s+)?node(?:\.exe)?\s+"([^"]+\.(?:cjs|js|mjs))"/i.exec(line);
    if (bareNodeQuoted) {
      const candidateScript = expandCmdDp0(bareNodeQuoted[1]!, cmdDir);
      if (await isExistingFile(candidateScript)) {
        const resolvedNode = (await findExecutableOnPath('node', env)) ?? process.execPath;
        return { nodePath: resolvedNode, scriptPath: candidateScript };
      }
    }
    // Pattern 3: generic npm/pnpm `.cmd` shim with `%~dp0` or `%dp0%`
    const shimMatch = /"([^"]*(?:%~dp0|%dp0%)[^"]+\.(?:cjs|js|mjs))"/i.exec(line);
    if (shimMatch) {
      const candidateScript = expandCmdDp0(shimMatch[1]!, cmdDir);
      if (await isExistingFile(candidateScript)) {
        return { nodePath: process.execPath, scriptPath: candidateScript };
      }
    }
  }
  // Fallback: standard repo layout next to zcode.cmd
  const siblingScript = path.join(cmdDir, 'repo', 'apps', 'zcode-cli', 'packages', 'cli', 'dist', 'zcode.cjs');
  if (await isExistingFile(siblingScript)) {
    return { nodePath: process.execPath, scriptPath: siblingScript };
  }
  return null;
}

/**
 * Unwrap Windows `.cmd`/`.bat` wrappers and `.cjs`/`.js`/`.mjs` entrypoints
 * so Crossnode spawns ZCode with `shell: false` safely on every platform.
 */
export async function resolveZcodeLaunchExecutable(
  executable: string,
  executableArgs: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): Promise<ZcodeLaunchExecutable> {
  const baseArgs = [...executableArgs];
  const trimmed = executable.trim();
  if (!trimmed) {
    throw makeError('EXECUTABLE_REQUIRED', 'ZCode executable path is required.');
  }

  const found =
    process.platform === 'win32' || /\.(?:cmd|bat|cjs|js|mjs)$/i.test(trimmed)
      ? await findExecutableOnPath(trimmed, env)
      : null;
  const resolvedPath = found ?? trimmed;

  if (/\.(?:cmd|bat)$/i.test(resolvedPath)) {
    const parsed = await parseZcodeLauncherCmd(resolvedPath, env);
    if (parsed) {
      return {
        executable: parsed.nodePath,
        prefixArgs: [parsed.scriptPath],
        executableArgs: [parsed.scriptPath, ...baseArgs],
        scriptPath: parsed.scriptPath,
      };
    }
  }

  if (/\.(?:cjs|js|mjs)$/i.test(resolvedPath)) {
    const resolvedScript = path.resolve(resolvedPath);
    return {
      executable: process.execPath,
      prefixArgs: [resolvedScript],
      executableArgs: [resolvedScript, ...baseArgs],
      scriptPath: resolvedScript,
    };
  }

  // On POSIX, resolve symlinks to detect `.cjs`/`.js`/`.mjs` script paths for builtin discovery.
  let scriptPath: string | null = null;
  try {
    const real = await fs.realpath(resolvedPath);
    if (/\.(?:cjs|js|mjs)$/i.test(real)) {
      scriptPath = real;
    }
  } catch {
    /* Binary might be resolved from PATH by OS spawn. */
  }

  return {
    executable: resolvedPath,
    prefixArgs: [],
    executableArgs: baseArgs,
    scriptPath,
  };
}

async function findCachedBuiltinConfig(runtimeProviderDir: string): Promise<string | null> {
  const candidates: Array<{ filePath: string; mtimeMs: number }> = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === 'zcode-builtin.json') {
        try {
          const st = await fs.stat(full);
          candidates.push({ filePath: full, mtimeMs: st.mtimeMs });
        } catch {
          /* Ignore transient cache files. */
        }
      } else if (entry.isDirectory()) {
        await walk(full, depth + 1);
      }
    }
  };
  await walk(runtimeProviderDir, 0);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]!.filePath;
}

/**
 * Locate ZCode's `zcode-builtin.json` release file:
 * 1. Explicit `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE`
 * 2. Bundled `provider/zcode-builtin.json` next to the resolved `zcode.cjs` entrypoint
 * 3. Cached `<baseDir>/.zcode/v2/runtime/provider/.../zcode-builtin.json`
 */
export async function resolveZcodeBuiltinConfigPath(
  executable?: string | null,
  dataBaseDir?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const explicit = env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE?.trim();
  if (explicit && (await isExistingFile(explicit))) {
    return path.resolve(explicit);
  }

  const baseDir = zcodeDataBaseDir(env, dataBaseDir);
  if (executable?.trim()) {
    try {
      const launch = await resolveZcodeLaunchExecutable(executable, [], env);
      const anchor = launch.scriptPath ?? launch.executable;
      let realAnchor = anchor;
      try {
        realAnchor = await fs.realpath(anchor);
      } catch {
        /* Use unresolved anchor. */
      }
      const anchorDir = path.dirname(realAnchor);
      const bundledCandidates = [
        path.join(anchorDir, 'provider', 'zcode-builtin.json'),
        path.resolve(anchorDir, '../../../../../config/provider/zcode-builtin.json'),
      ];
      for (const candidate of bundledCandidates) {
        if (await isExistingFile(candidate)) return candidate;
      }
    } catch {
      /* Fall through to cached runtime provider directory. */
    }
  }

  const cachedDir = path.join(baseDir, '.zcode', 'v2', 'runtime', 'provider');
  return await findCachedBuiltinConfig(cachedDir);
}

function legacyKeyCandidates(env: NodeJS.ProcessEnv): Buffer[] {
  let username = 'unknown';
  try {
    username = os.userInfo().username;
  } catch {
    /* Match ZCode's fallback username rule. */
  }
  const fallback = `zcode-credential-fallback:${os.platform()}:${os.homedir()}:${username}`;
  const secret = env.ZCODE_CREDENTIAL_SECRET;
  const unique = [...new Set([secret || fallback, secret?.trim() || fallback, fallback])];
  return unique.map((candidate) => sha256(candidate));
}

function openAesGcm(payload: string, key: Buffer): string {
  const parts = payload.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]*$/.test(part))) {
    throw makeError('CREDENTIAL_DECRYPT_ERROR', 'Invalid encrypted credential payload.');
  }
  const iv = Buffer.from(parts[0]!, 'base64url');
  const tag = Buffer.from(parts[1]!, 'base64url');
  const ciphertext = Buffer.from(parts[2]!, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw makeError('CREDENTIAL_DECRYPT_ERROR', 'Invalid encrypted credential lengths.');
  }
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function sealAesGcm(plaintext: string, key: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext]
    .map((part) => part.toString('base64url'))
    .join('.');
}

async function resolveEnvKeyMaterial(
  credentialsFilePath: string,
  env: NodeJS.ProcessEnv,
): Promise<Buffer | null> {
  if (env.ZCODE_CREDENTIAL_SECRET) {
    return sha256(env.ZCODE_CREDENTIAL_SECRET);
  }
  const explicitFile = env.ZCODE_CREDENTIAL_SECRET_FILE?.trim();
  const secretPath =
    explicitFile || path.join(path.dirname(path.resolve(credentialsFilePath)), 'credential-secret');
  try {
    const content = await fs.readFile(secretPath, 'utf8');
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes >= 32 && bytes <= 4096) {
      return sha256(content);
    }
  } catch {
    /* Secret file not present or unreadable. */
  }
  return null;
}

function decodeEncodedOsKeyBlob(rawBytes: Buffer): Buffer | null {
  const candidates: string[] = [];
  const utf8 = rawBytes.toString('utf8').replace(/\0+$/g, '').trim();
  if (utf8) candidates.push(utf8);
  if (rawBytes.length >= 2 && rawBytes.length % 2 === 0) {
    const utf16 = rawBytes.toString('utf16le').replace(/\0+$/g, '').trim();
    if (utf16) candidates.push(utf16);
  }
  for (const candidate of candidates) {
    if (ENCODED_KEY_PATTERN.test(candidate)) {
      const decoded = Buffer.from(candidate, 'base64url');
      if (decoded.length === KEY_BYTES) return decoded;
    }
  }
  if (rawBytes.length === KEY_BYTES) return rawBytes;
  return null;
}

async function readWindowsGenericCredential(targetName: string): Promise<Buffer | null> {
  // Pass target name via env var to prevent any PowerShell quoting/injection edge cases.
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$code = @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class ZcodeCredReader {',
    '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
    '  public struct CREDENTIAL {',
    '    public uint Flags;',
    '    public uint Type;',
    '    public string TargetName;',
    '    public string Comment;',
    '    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;',
    '    public uint CredentialBlobSize;',
    '    public IntPtr CredentialBlob;',
    '    public uint Persist;',
    '    public uint AttributeCount;',
    '    public IntPtr Attributes;',
    '    public string TargetAlias;',
    '    public string UserName;',
    '  }',
    '  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]',
    '  public static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);',
    '  [DllImport("advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]',
    '  public static extern void CredFree(IntPtr cred);',
    '  public static string ReadBase64(string target) {',
    '    IntPtr ptr;',
    '    if (!CredRead(target, 1, 0, out ptr)) return "";',
    '    try {',
    '      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));',
    '      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return "";',
    '      byte[] bytes = new byte[cred.CredentialBlobSize];',
    '      Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);',
    '      return Convert.ToBase64String(bytes);',
    '    } finally {',
    '      CredFree(ptr);',
    '    }',
    '  }',
    '}',
    '"@',
    'Add-Type -TypeDefinition $code -Language CSharp | Out-Null',
    '[Console]::Out.Write([ZcodeCredReader]::ReadBase64($env:CROSSNODE_ZCODE_CRED_TARGET))',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        env: { ...process.env, CROSSNODE_ZCODE_CRED_TARGET: targetName },
        timeout: OS_KEY_READ_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    return decodeEncodedOsKeyBlob(Buffer.from(trimmed, 'base64'));
  } catch {
    return null;
  }
}

async function readOsKeyUncached(credentialsFilePath: string): Promise<Buffer | null> {
  const account = sha256(path.resolve(credentialsFilePath)).toString('hex');

  if (process.platform === 'win32') {
    const primaryTarget = `${account}.${OS_SERVICE_NAME}`;
    const primary = await readWindowsGenericCredential(primaryTarget);
    if (primary) return primary;
    const altTarget = `${OS_SERVICE_NAME}:${account}`;
    return await readWindowsGenericCredential(altTarget);
  }

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync(
        'security',
        ['find-generic-password', '-s', OS_SERVICE_NAME, '-a', account, '-w'],
        { timeout: OS_KEY_READ_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      );
      return decodeEncodedOsKeyBlob(Buffer.from(stdout.trim(), 'utf8'));
    } catch {
      return null;
    }
  }

  // Linux Secret Service (`secret-tool`)
  try {
    const { stdout } = await execFileAsync(
      'secret-tool',
      ['lookup', 'service', OS_SERVICE_NAME, 'username', account],
      { timeout: OS_KEY_READ_TIMEOUT_MS, maxBuffer: 64 * 1024 },
    );
    return decodeEncodedOsKeyBlob(Buffer.from(stdout.trim(), 'utf8'));
  } catch {
    return null;
  }
}

async function resolveOsKeyMaterial(credentialsFilePath: string): Promise<Buffer | null> {
  const normalized = path.resolve(credentialsFilePath);
  const cached = osKeyCache.get(normalized);
  if (cached) return await cached;
  const promise = readOsKeyUncached(normalized).then((key) => {
    if (!key) {
      // Do not permanently cache transient failures so a subsequent retry can succeed.
      if (osKeyCache.get(normalized) === promise) osKeyCache.delete(normalized);
    }
    return key;
  });
  osKeyCache.set(normalized, promise);
  return await promise;
}

/** Clear cached OS credential encryption keys (primarily for tests). */
export function clearZcodeOsKeyCache(): void {
  osKeyCache.clear();
}

/** Decrypt one ZCode credential entry (plaintext, `enc:v1:...`, or `enc:v2:<source>:<fp>:...`). */
export async function decryptZcodeCredentialValue(
  value: string,
  options: {
    credentialsFilePath: string;
    env?: NodeJS.ProcessEnv;
    osKeyOverride?: Buffer | null;
  },
): Promise<string> {
  const env = options.env ?? process.env;
  if (!value.startsWith('enc:')) return value;

  if (value.startsWith(LEGACY_PREFIX)) {
    const payload = value.slice(LEGACY_PREFIX.length);
    for (const candidateKey of legacyKeyCandidates(env)) {
      try {
        return openAesGcm(payload, candidateKey);
      } catch {
        /* Try next legacy key derivation candidate. */
      }
    }
    throw makeError('CREDENTIAL_DECRYPT_ERROR', 'Failed to decrypt enc:v1 ZCode credential.');
  }

  if (value.startsWith(V2_PREFIX)) {
    const rest = value.slice(V2_PREFIX.length);
    const firstColon = rest.indexOf(':');
    const secondColon = firstColon >= 0 ? rest.indexOf(':', firstColon + 1) : -1;
    if (firstColon <= 0 || secondColon <= firstColon + 1) {
      throw makeError('CREDENTIAL_DECRYPT_ERROR', 'Malformed enc:v2 ZCode credential.');
    }
    const source = rest.slice(0, firstColon);
    const expectedFingerprint = rest.slice(firstColon + 1, secondColon);
    const payload = rest.slice(secondColon + 1);
    if (!FINGERPRINT_PATTERN.test(expectedFingerprint)) {
      throw makeError('CREDENTIAL_DECRYPT_ERROR', 'Invalid enc:v2 credential fingerprint.');
    }

    let key: Buffer | null = null;
    if (source === 'env') {
      key = await resolveEnvKeyMaterial(options.credentialsFilePath, env);
    } else if (source === 'os') {
      key =
        options.osKeyOverride !== undefined
          ? options.osKeyOverride
          : await resolveOsKeyMaterial(options.credentialsFilePath);
    } else {
      throw makeError('CREDENTIAL_DECRYPT_ERROR', `Unsupported enc:v2 credential source: ${source}.`);
    }

    if (!key) {
      throw makeError(
        'CREDENTIAL_SECURE_STORAGE_UNAVAILABLE',
        `Unable to read ZCode ${source} credential encryption key.`,
      );
    }
    if (keyFingerprint(key) !== expectedFingerprint) {
      throw makeError(
        'CREDENTIAL_KEY_MISMATCH',
        `ZCode ${source} credential key fingerprint did not match encrypted entry.`,
      );
    }
    return openAesGcm(payload, key);
  }

  throw makeError('CREDENTIAL_DECRYPT_ERROR', 'Unsupported encrypted ZCode credential format.');
}

/** Encrypt one ZCode credential value using the currently available v2 key material. */
export async function encryptZcodeCredentialValue(
  plaintext: string,
  options: {
    credentialsFilePath: string;
    env?: NodeJS.ProcessEnv;
    osKeyOverride?: Buffer | null;
  },
): Promise<string> {
  const env = options.env ?? process.env;
  const envKey = await resolveEnvKeyMaterial(options.credentialsFilePath, env);
  if (envKey) {
    return `${V2_PREFIX}env:${keyFingerprint(envKey)}:${sealAesGcm(plaintext, envKey)}`;
  }
  const osKey =
    options.osKeyOverride !== undefined
      ? options.osKeyOverride
      : await resolveOsKeyMaterial(options.credentialsFilePath);
  if (osKey) {
    return `${V2_PREFIX}os:${keyFingerprint(osKey)}:${sealAesGcm(plaintext, osKey)}`;
  }
  throw makeError(
    'CREDENTIAL_SECURE_STORAGE_UNAVAILABLE',
    'No ZCode credential encryption key is available.',
  );
}

function parseUserInfo(raw: string | null): ZcodeUserInfo | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!record(parsed)) return null;
    const userId =
      typeof parsed.user_id === 'string' && parsed.user_id.trim()
        ? parsed.user_id.trim()
        : typeof parsed.userId === 'string' && parsed.userId.trim()
          ? parsed.userId.trim()
          : undefined;
    const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : undefined;
    const email =
      typeof parsed.email === 'string' && parsed.email.trim() ? parsed.email.trim() : undefined;
    const avatar =
      typeof parsed.avatar === 'string' && parsed.avatar.trim() ? parsed.avatar.trim() : undefined;
    if (!userId && !name && !email) return null;
    return {
      ...(userId ? { userId } : {}),
      ...(name ? { name } : {}),
      ...(email ? { email } : {}),
      ...(avatar ? { avatar } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Read and decrypt local ZCode credentials from `<baseDir>/.zcode/v2/credentials.json`.
 * Callers must NEVER log or expose returned secret fields (`apiKey`, `oauthAccessTokens`, `jwtToken`).
 */
export async function readZcodeCredentials(
  env: NodeJS.ProcessEnv = process.env,
  dataDir?: string | null,
): Promise<ZcodeCredentialsSnapshot> {
  const credentialsPath = path.join(zcodeV2Dir(env, dataDir), 'credentials.json');
  const rawJson = await readJsonFileBounded(credentialsPath);
  const empty: ZcodeCredentialsSnapshot = {
    credentialsPath,
    hasCredentialsFile: rawJson !== null,
    hasEncryptedCredentials: false,
    decryptError: null,
    activeProvider: null,
    userInfo: null,
    codingPlanKeys: {},
    oauthAccessTokens: {},
    jwtToken: null,
    providerApiKeys: {},
  };
  if (!record(rawJson)) return empty;

  let hasEncryptedCredentials = false;
  let decryptError: string | null = null;
  const decrypted = new Map<string, string>();

  for (const [key, rawValue] of Object.entries(rawJson)) {
    if (typeof rawValue !== 'string' || !rawValue) continue;
    if (rawValue.startsWith('enc:')) hasEncryptedCredentials = true;
    try {
      const plain = await decryptZcodeCredentialValue(rawValue, { credentialsFilePath: credentialsPath, env });
      decrypted.set(key, plain);
    } catch (cause) {
      if (!decryptError) {
        decryptError =
          cause instanceof Error && cause.message
            ? cause.message.slice(0, 240)
            : 'Failed to decrypt ZCode credentials.';
      }
    }
  }

  const rawActive = decrypted.get(ZCODE_SHARED_CREDENTIAL_KEYS.activeProvider)?.trim();
  const activeProvider: 'zai' | 'bigmodel' | null =
    rawActive === 'zai' || rawActive === 'bigmodel' ? rawActive : null;

  const oauthAccessTokens: Record<string, string> = {};
  const zaiToken = decrypted.get(ZCODE_SHARED_CREDENTIAL_KEYS.zaiAccessToken)?.trim();
  if (zaiToken) oauthAccessTokens.zai = zaiToken;
  const bmToken = decrypted.get(ZCODE_SHARED_CREDENTIAL_KEYS.bigmodelAccessToken)?.trim();
  if (bmToken) oauthAccessTokens.bigmodel = bmToken;
  const zaiCnToken = decrypted.get(ZCODE_SHARED_CREDENTIAL_KEYS.zaiCnAccessToken)?.trim();
  if (zaiCnToken) oauthAccessTokens.zai_cn = zaiCnToken;

  const userInfoCandidates =
    activeProvider === 'bigmodel'
      ? [
          ZCODE_SHARED_CREDENTIAL_KEYS.bigmodelUserInfo,
          ZCODE_SHARED_CREDENTIAL_KEYS.zaiUserInfo,
          ZCODE_SHARED_CREDENTIAL_KEYS.zaiCnUserInfo,
        ]
      : [
          ZCODE_SHARED_CREDENTIAL_KEYS.zaiUserInfo,
          ZCODE_SHARED_CREDENTIAL_KEYS.bigmodelUserInfo,
          ZCODE_SHARED_CREDENTIAL_KEYS.zaiCnUserInfo,
        ];
  let userInfo: ZcodeUserInfo | null = null;
  for (const key of userInfoCandidates) {
    userInfo = parseUserInfo(decrypted.get(key) ?? null);
    if (userInfo) break;
  }

  const jwtToken = decrypted.get(ZCODE_SHARED_CREDENTIAL_KEYS.zcodeJwtToken)?.trim() || null;

  // Parse standalone account provider identities, auth sources, and coding-plan API keys.
  const identities = new Map<string, string>();
  const authSources = new Map<string, string>();
  const codingPlanKeys: Record<string, ZcodeCodingPlanKey> = {};
  const providerApiKeys: Record<string, string> = {};

  for (const [key, value] of decrypted.entries()) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const identityMatch = /^account-provider:(.+):identity$/.exec(key);
    if (identityMatch) {
      identities.set(identityMatch[1]!, trimmed);
      continue;
    }
    const authSourceMatch = /^account-provider:(.+):auth-source$/.exec(key);
    if (authSourceMatch) {
      authSources.set(authSourceMatch[1]!, trimmed);
      continue;
    }
    const providerKeyMatch = /^provider:([^:]+):api-key$/.exec(key);
    if (providerKeyMatch) {
      providerApiKeys[providerKeyMatch[1]!] = trimmed;
    }
  }

  for (const [key, value] of decrypted.entries()) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const codingPlanMatch = /^account-provider:coding-plan:(.+):account:([^:]+):api-key$/.exec(key);
    if (codingPlanMatch) {
      const providerId = codingPlanMatch[1]!;
      const encodedIdentity = codingPlanMatch[2]!;
      let decodedIdentity = encodedIdentity;
      try {
        decodedIdentity = decodeURIComponent(encodedIdentity);
      } catch {
        /* Keep raw identity segment. */
      }
      const activeIdentity = identities.get(providerId);
      if (!activeIdentity || activeIdentity === decodedIdentity || !codingPlanKeys[providerId]) {
        codingPlanKeys[providerId] = {
          apiKey: trimmed,
          accountIdentity: decodedIdentity,
          authSource: authSources.get(providerId) ?? null,
        };
      }
    }
  }

  // Also allow identity-linked OAuth account providers even when no cached coding-plan api-key exists yet.
  for (const [providerId, accountIdentity] of identities.entries()) {
    if (codingPlanKeys[providerId]) continue;
    const authSource = authSources.get(providerId) ?? null;
    if (authSource === 'manual') continue;
    const oauthToken = providerId.includes('bigmodel')
      ? oauthAccessTokens.bigmodel
      : providerId.includes('zai')
        ? oauthAccessTokens.zai
        : undefined;
    if (oauthToken) {
      codingPlanKeys[providerId] = {
        apiKey: oauthToken,
        accountIdentity,
        authSource,
      };
    }
  }

  return {
    credentialsPath,
    hasCredentialsFile: true,
    hasEncryptedCredentials,
    decryptError,
    activeProvider,
    userInfo,
    codingPlanKeys,
    oauthAccessTokens,
    jwtToken,
    providerApiKeys,
  };
}

function parseModelSelectionRef(value: unknown): ZcodeModelSelectionRef | null {
  if (!record(value)) return null;
  const providerId = typeof value.providerId === 'string' ? value.providerId.trim() : '';
  const modelId = typeof value.modelId === 'string' ? value.modelId.trim() : '';
  if (!providerId || !modelId) return null;
  const reasoningLevel =
    record(value.options) &&
    typeof value.options.reasoningLevel === 'string' &&
    value.options.reasoningLevel.trim()
      ? value.options.reasoningLevel.trim()
      : undefined;
  return {
    providerId,
    modelId,
    ...(reasoningLevel ? { options: { reasoningLevel } } : {}),
  };
}

/** Read `<baseDir>/.zcode/v2/provider_config.json`. */
export async function readZcodeProviderConfig(
  env: NodeJS.ProcessEnv = process.env,
  dataDir?: string | null,
): Promise<ZcodeProviderConfig> {
  const filePath = path.join(zcodeV2Dir(env, dataDir), 'provider_config.json');
  const raw = await readJsonFileBounded(filePath);
  if (!record(raw)) {
    return {
      filePath,
      exists: false,
      defaultModelSelection: null,
      providerRules: [],
      providerModelRules: [],
      manualProviderModelRules: [],
    };
  }
  const config = record(raw.config) ? raw.config : raw;
  const providerConfigRules = record(config.providerConfigRules) ? config.providerConfigRules : {};
  const modelSelection =
    parseModelSelectionRef(raw.defaultModelSelection) ??
    parseModelSelectionRef(config.defaultModelSelection);

  return {
    filePath,
    exists: true,
    defaultModelSelection: modelSelection,
    providerRules: Array.isArray(providerConfigRules.providerRules)
      ? providerConfigRules.providerRules.filter(record)
      : Array.isArray(raw.providerRules)
        ? raw.providerRules.filter(record)
        : [],
    providerModelRules: Array.isArray(providerConfigRules.providerModelRules)
      ? providerConfigRules.providerModelRules.filter(record)
      : Array.isArray(raw.providerModelRules)
        ? raw.providerModelRules.filter(record)
        : [],
    manualProviderModelRules: Array.isArray(providerConfigRules.manualProviderModelRules)
      ? providerConfigRules.manualProviderModelRules.filter(record)
      : Array.isArray(raw.manualProviderModelRules)
        ? raw.manualProviderModelRules.filter(record)
        : [],
  };
}

function parseReasoningLevelsFromRule(ruleConfig: ObjectValue): {
  levels: Array<{ value: string; label: string }>;
  defaultLevel?: string;
} {
  const options = record(ruleConfig.options) ? ruleConfig.options : {};
  const reasoning = record(options.reasoning)
    ? options.reasoning
    : record(ruleConfig.reasoning)
      ? ruleConfig.reasoning
      : null;
  if (!reasoning) return { levels: [] };

  const rawLevels = Array.isArray(reasoning.levels) ? reasoning.levels : [];
  const levels: Array<{ value: string; label: string }> = [];
  const seen = new Set<string>();
  for (const item of rawLevels) {
    if (typeof item === 'string' && item.trim()) {
      const value = item.trim();
      if (!seen.has(value)) {
        seen.add(value);
        levels.push({ value, label: value.slice(0, 1).toUpperCase() + value.slice(1) });
      }
    } else if (record(item)) {
      const value =
        typeof item.value === 'string'
          ? item.value.trim()
          : typeof item.id === 'string'
            ? item.id.trim()
            : '';
      if (!value || seen.has(value)) continue;
      seen.add(value);
      const label =
        typeof item.label === 'string' && item.label.trim()
          ? item.label.trim()
          : value.slice(0, 1).toUpperCase() + value.slice(1);
      levels.push({ value, label });
    }
  }
  const defaultLevel =
    typeof reasoning.defaultLevel === 'string' && reasoning.defaultLevel.trim()
      ? reasoning.defaultLevel.trim()
      : typeof reasoning.default === 'string' && reasoning.default.trim()
        ? reasoning.default.trim()
        : undefined;
  return { levels, ...(defaultLevel ? { defaultLevel } : {}) };
}

/** Read ZCode builtin provider/model definitions from `zcode-builtin.json`. */
export async function readZcodeBuiltinConfig(
  executable?: string | null,
  env: NodeJS.ProcessEnv = process.env,
  dataDir?: string | null,
): Promise<ZcodeBuiltinConfig | null> {
  const filePath = await resolveZcodeBuiltinConfigPath(executable, dataDir, env);
  if (!filePath) return null;
  const raw = await readJsonFileBounded(filePath);
  if (!record(raw)) return null;

  const revision =
    typeof raw.revision === 'number' || typeof raw.revision === 'string' ? raw.revision : 1;
  const sourceKey = sha256(path.resolve(filePath)).toString('hex');
  const basedOnZCodeBuiltinRevision = `zcode-builtin:${revision}:${sourceKey}`;

  const config = record(raw.config) ? raw.config : {};
  const pRules = record(config.providerConfigRules) ? config.providerConfigRules : {};
  const rawProviders = Array.isArray(pRules.providerRules) ? pRules.providerRules : [];
  const rawTemplates = Array.isArray(pRules.templateRules) ? pRules.templateRules : [];
  const rawModelRules = Array.isArray(config.modelConfigRules) ? config.modelConfigRules : [];
  const rawBuiltinProviderModelRules = Array.isArray(pRules.builtinProviderModelRules)
    ? pRules.builtinProviderModelRules
    : [];

  const providerRules: ZcodeBuiltinProviderEntry[] = [];
  for (const item of rawProviders) {
    if (!record(item)) continue;
    const providerId = typeof item.providerId === 'string' ? item.providerId.trim() : '';
    if (!providerId) continue;
    const providerName =
      typeof item.providerName === 'string' && item.providerName.trim()
        ? item.providerName.trim()
        : providerId;
    const cfg = record(item.config) ? item.config : {};
    const builtinModelIds = Array.isArray(cfg.builtinModelIds)
      ? cfg.builtinModelIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
    const accessCfg = record(cfg.access) ? cfg.access : undefined;
    const apiCfg = record(cfg.api) ? cfg.api : undefined;
    const accountType =
      accessCfg?.accountType === 'zai' || accessCfg?.accountType === 'bigmodel'
        ? accessCfg.accountType
        : undefined;
    providerRules.push({
      providerId,
      providerName,
      ...(typeof cfg.group === 'string' ? { group: cfg.group } : {}),
      builtinModelIds,
      ...(accessCfg
        ? {
            access: {
              ...(typeof accessCfg.type === 'string' ? { type: accessCfg.type } : {}),
              ...(typeof accessCfg.mode === 'string' ? { mode: accessCfg.mode } : {}),
              ...(accountType ? { accountType } : {}),
            },
          }
        : {}),
      ...(apiCfg
        ? {
            api: {
              ...(typeof apiCfg.type === 'string' ? { type: apiCfg.type } : {}),
              ...(typeof apiCfg.baseUrl === 'string' ? { baseUrl: apiCfg.baseUrl } : {}),
            },
          }
        : {}),
    });
  }

  const modelConfigRules: Record<string, ZcodeBuiltinModelRule> = {};
  for (const item of rawModelRules) {
    if (!record(item)) continue;
    const modelId = typeof item.modelId === 'string' ? item.modelId.trim() : '';
    if (!modelId) continue;
    const cfg = record(item.config) ? item.config : item;
    const displayName =
      typeof cfg.displayName === 'string' && cfg.displayName.trim()
        ? cfg.displayName.trim()
        : typeof item.modelName === 'string' && item.modelName.trim()
          ? item.modelName.trim()
          : undefined;
    const limits = record(cfg.limits) ? cfg.limits : {};
    const contextWindow =
      typeof cfg.contextWindow === 'number' && cfg.contextWindow > 0
        ? cfg.contextWindow
        : typeof limits.contextWindow === 'number' && limits.contextWindow > 0
          ? limits.contextWindow
          : undefined;
    const maxOutputTokens =
      typeof cfg.maxOutputTokens === 'number' && cfg.maxOutputTokens > 0
        ? cfg.maxOutputTokens
        : typeof limits.maxOutputTokens === 'number' && limits.maxOutputTokens > 0
          ? limits.maxOutputTokens
          : undefined;
    const parsedReasoning = parseReasoningLevelsFromRule(cfg);
    modelConfigRules[modelId] = {
      modelId,
      ...(displayName ? { displayName } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      reasoningLevels: parsedReasoning.levels,
      ...(parsedReasoning.defaultLevel ? { defaultReasoningLevel: parsedReasoning.defaultLevel } : {}),
    };
  }

  const builtinProviderModelRules: Array<{ providerId: string; modelId: string; enabled: boolean }> = [];
  for (const item of rawBuiltinProviderModelRules) {
    if (!record(item)) continue;
    const providerId = typeof item.providerId === 'string' ? item.providerId.trim() : '';
    const modelId = typeof item.modelId === 'string' ? item.modelId.trim() : '';
    if (!providerId || !modelId) continue;
    const cfg = record(item.config) ? item.config : {};
    builtinProviderModelRules.push({
      providerId,
      modelId,
      enabled: cfg.enabled !== false,
    });
  }

  return {
    filePath,
    revision,
    basedOnZCodeBuiltinRevision,
    providerRules,
    templateRules: rawTemplates.filter(record),
    modelConfigRules,
    builtinProviderModelRules,
  };
}

/**
 * Build the `provider/updateAccountConfig` overlay payload from local credentials
 * and builtin provider rules so `app-server` activates entitled Coding Plan models.
 */
export function buildZcodeAccountConfigOverlay(
  creds: ZcodeCredentialsSnapshot,
  builtin: ZcodeBuiltinConfig | null,
): ZcodeAccountConfigOverlay | null {
  if (!builtin) return null;

  const accountProviders = builtin.providerRules.filter(
    (entry) =>
      entry.access?.type === 'zhipu-account' &&
      entry.access.mode === 'individual-coding-plan',
  );
  if (accountProviders.length === 0) return null;

  const entitledEntries: Array<{
    providerId: string;
    accountType?: 'zai' | 'bigmodel';
    connectionKey?: string;
  }> = [];

  for (const entry of accountProviders) {
    const keyEntry = creds.codingPlanKeys[entry.providerId];
    const familyToken =
      entry.access?.accountType === 'zai'
        ? creds.oauthAccessTokens.zai
        : entry.access?.accountType === 'bigmodel'
          ? creds.oauthAccessTokens.bigmodel
          : undefined;
    if (keyEntry?.apiKey || familyToken) {
      entitledEntries.push({
        providerId: entry.providerId,
        accountType: entry.access?.accountType,
        connectionKey: keyEntry?.accountIdentity,
      });
    }
  }

  if (entitledEntries.length === 0) return null;

  const currentProviderId =
    entitledEntries.find((entry) => entry.accountType && entry.accountType === creds.activeProvider)
      ?.providerId ?? entitledEntries[0]!.providerId;

  const providers: ZcodeAccountConfigOverlay['providers'] = {};
  const states: ZcodeAccountConfigOverlay['states'] = {};
  const entitledMap = new Map(entitledEntries.map((entry) => [entry.providerId, entry]));

  for (const entry of accountProviders) {
    const entitled = entitledMap.get(entry.providerId);
    if (entitled) {
      providers[entry.providerId] = {
        access: { type: 'zhipu-account', entitled: true },
      };
      states[entry.providerId] = {
        availability: 'available',
        entitled: true,
        current: entry.providerId === currentProviderId,
        ...(entitled.connectionKey ? { connectionKey: entitled.connectionKey } : {}),
      };
    } else {
      providers[entry.providerId] = {
        access: { type: 'zhipu-account', entitled: false },
      };
      states[entry.providerId] = {
        availability: 'unavailable',
        entitled: false,
        current: false,
      };
    }
  }

  const revisionDigest = sha256(
    JSON.stringify({
      base: builtin.basedOnZCodeBuiltinRevision,
      currentProviderId,
      entitled: entitledEntries.map((e) => [e.providerId, e.connectionKey ?? '']),
    }),
  )
    .toString('hex')
    .slice(0, 16);

  return {
    revision: `crossnode-account-${revisionDigest}`,
    basedOnZCodeBuiltinRevision: builtin.basedOnZCodeBuiltinRevision,
    providers,
    states,
  };
}

/**
 * Resolve the runtime API key for answering `interaction/requestProviderRuntimeHeaders`.
 * Returns `null` when no matching credential or environment variable is available.
 */
export function resolveZcodeRuntimeApiKey(
  providerId: string,
  creds: ZcodeCredentialsSnapshot,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const normalized = providerId.trim();
  if (!normalized) return null;

  const codingPlan = creds.codingPlanKeys[normalized];
  if (codingPlan?.apiKey?.trim()) {
    return codingPlan.apiKey.trim();
  }

  const directProviderKey = creds.providerApiKeys[normalized];
  if (directProviderKey?.trim()) {
    return directProviderKey.trim();
  }

  const lower = normalized.toLowerCase();
  if (lower.includes('bigmodel')) {
    const envKey = env.BIGMODEL_API_KEY?.trim() || env.ZHIPU_API_KEY?.trim() || env.ZCODE_API_KEY?.trim();
    if (envKey) return envKey;
    if (creds.oauthAccessTokens.bigmodel?.trim()) return creds.oauthAccessTokens.bigmodel.trim();
  } else if (lower.includes('zai')) {
    const envKey = env.ZAI_API_KEY?.trim() || env.ZCODE_API_KEY?.trim();
    if (envKey) return envKey;
    if (creds.oauthAccessTokens.zai?.trim()) return creds.oauthAccessTokens.zai.trim();
  }

  const genericEnvKey =
    env.ZCODE_API_KEY?.trim() ||
    env.ZAI_API_KEY?.trim() ||
    env.BIGMODEL_API_KEY?.trim() ||
    env.ZHIPU_API_KEY?.trim();
  if (genericEnvKey) return genericEnvKey;

  if (creds.activeProvider === 'bigmodel' && creds.oauthAccessTokens.bigmodel?.trim()) {
    return creds.oauthAccessTokens.bigmodel.trim();
  }
  if (creds.oauthAccessTokens.zai?.trim()) {
    return creds.oauthAccessTokens.zai.trim();
  }
  return null;
}
