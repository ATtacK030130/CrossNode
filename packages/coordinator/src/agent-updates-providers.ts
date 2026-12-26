import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { readBoundedRegularText } from '../../agent-host/src/bounded-regular-text.ts';
import { RELEASE_VERSION_PATTERN } from '../../agent-host/src/minimax-launcher.ts';
import {
  compareSemver,
  extractSemver,
  parseGrokUpdateCheckJson,
  publicRegistry,
} from './agent-updates-classify.ts';

export type ProviderCommandRunner = (options: {
  executable: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  onOutput?: (chunk: string) => void;
}) => Promise<{
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  error?: string | null;
}>;

export const NPM_DEFAULT_REGISTRY = 'https://registry.npmjs.org';
export const ANTIGRAVITY_DEFAULT_RELEASE_BASE =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';

const DEFAULT_FETCH_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const VERSION_CHECK_TIMEOUT_MS = 15_000;
const GROK_CHECK_TIMEOUT_MS = 20_000;
const NPM_INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const GIT_CHECK_TIMEOUT_MS = 20_000;
const GIT_PULL_TIMEOUT_MS = 2 * 60 * 1000;
const SOURCE_BUILD_TIMEOUT_MS = 10 * 60 * 1000;
const CONFIG_TEXT_LIMIT = 65_536;

const PRIORITY_NPM_TAGS = ['stable', 'latest', 'next', 'alpha', 'beta'] as const;
const EXCLUDED_NPM_TAG_PATTERN =
  /^(?:release-|(?:win32|windows|linux|darwin|macos|osx|freebsd|android|sunos|aix|openbsd|netbsd)(?:$|[-_.])|win[-_.])/i;
const PLATFORM_VERSION_TOKEN_PATTERN =
  /(?:^|[-.])(?:win32|windows|linux|darwin|macos|osx|freebsd|android|x64|arm64|ia32|x86_64|aarch64|musl|gnu|msvc)(?:$|[-.])/i;
const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;

function pathApi(targetPath: string, platform?: NodeJS.Platform) {
  if (/^[a-z]:[\\/]|^\\\\/i.test(targetPath)) return path.win32;
  if (targetPath.startsWith('/')) return path.posix;
  return (platform ?? process.platform) === 'win32' ? path.win32 : path.posix;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

function normalizeHttpsBaseUrl(value: unknown): string | null {
  const valid = publicRegistry(value);
  if (!valid) return null;
  try {
    const parsed = new URL(valid);
    if (parsed.protocol !== 'https:') return null;
    return stripTrailingSlashes(valid);
  } catch {
    return null;
  }
}

function validateHttpsTarballUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeRegistryBase(value: string | null | undefined): { base: string | null; error: string | null } {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return { base: NPM_DEFAULT_REGISTRY, error: null };
  const valid = publicRegistry(trimmed);
  if (!valid) return { base: null, error: '无效的 npm registry 地址。' };
  return { base: stripTrailingSlashes(valid), error: null };
}

function isCleanSemver(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return extractSemver(trimmed) === trimmed;
}

function hasPlatformSuffix(version: string): boolean {
  const dashIndex = version.indexOf('-');
  const plusIndex = version.indexOf('+');
  const suffixStart =
    dashIndex >= 0 && plusIndex >= 0
      ? Math.min(dashIndex, plusIndex)
      : Math.max(dashIndex, plusIndex);
  if (suffixStart < 0) return false;
  const suffix = version.slice(suffixStart + 1);
  return PLATFORM_VERSION_TOKEN_PATTERN.test(suffix);
}

async function isRegularFile(filename: string): Promise<boolean> {
  return fs.stat(filename).then((stat) => stat.isFile(), () => false);
}

async function isDirectory(dirname: string): Promise<boolean> {
  return fs.stat(dirname).then((stat) => stat.isDirectory(), () => false);
}

async function readJsonObject(filename: string, limit = CONFIG_TEXT_LIMIT): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readBoundedRegularText(filename, limit);
    if (!raw) return null;
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function runCommandSafe(
  runCommand: ProviderCommandRunner,
  options: Parameters<ProviderCommandRunner>[0],
): Promise<Awaited<ReturnType<ProviderCommandRunner>>> {
  try {
    return await runCommand(options);
  } catch (error) {
    return {
      exitCode: null,
      stdout: '',
      stderr: '',
      error: errorMessage(error),
    };
  }
}

function formatCommandFailure(
  label: string,
  result: Awaited<ReturnType<ProviderCommandRunner>>,
): string {
  if (result.timedOut) return `${label}超时。`;
  if (result.error) return `${label}失败：${result.error}`;
  const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
  if (detail) return `${label}失败（退出码 ${result.exitCode ?? '未知'}）：${detail}`;
  return `${label}失败（退出码 ${result.exitCode ?? '未知'}）。`;
}

async function atomicReplaceDirectory(
  stagingDir: string,
  targetDir: string,
  parentDir: string,
  backupPrefix: string,
  paths: typeof path.posix | typeof path.win32,
): Promise<void> {
  const exists = await fs.lstat(targetDir).then(() => true, () => false);
  if (!exists) {
    await fs.rename(stagingDir, targetDir);
    return;
  }
  const backupDir = paths.join(parentDir, `${backupPrefix}-${randomBytes(6).toString('hex')}`);
  await fs.rename(targetDir, backupDir);
  try {
    await fs.rename(stagingDir, targetDir);
  } catch (error) {
    await fs.rename(backupDir, targetDir).catch(() => {});
    throw error;
  }
  await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
}

async function atomicWriteTextFile(
  targetFile: string,
  content: string,
  paths: typeof path.posix | typeof path.win32,
): Promise<void> {
  const dir = paths.dirname(targetFile);
  const base = paths.basename(targetFile);
  const tmpFile = paths.join(dir, `.${base}.tmp-${randomBytes(6).toString('hex')}`);
  try {
    await fs.writeFile(tmpFile, content, 'utf8');
    await fs.rename(tmpFile, targetFile);
  } catch (error) {
    await fs.rm(tmpFile, { force: true }).catch(() => {});
    throw error;
  }
}

export async function fetchNpmDistTags(
  packageName: string,
  options?: {
    registry?: string | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<{ channels: Record<string, string>; error: string | null }> {
  try {
    const pkg = packageName.trim();
    if (!pkg) return { channels: {}, error: '无效的 npm 包名。' };
    const { base: registryBase, error: registryError } = normalizeRegistryBase(options?.registry);
    if (!registryBase) return { channels: {}, error: registryError ?? '无效的 npm registry 地址。' };

    const fetchFn = options?.fetchImpl ?? globalThis.fetch;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    const url = `${registryBase}/-/package/${encodeURIComponent(pkg)}/dist-tags`;
    const response = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return { channels: {}, error: `npm registry 请求失败（HTTP ${response.status}）。` };
    }
    const raw = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { channels: {}, error: 'npm dist-tags 响应不是有效的 JSON。' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { channels: {}, error: 'npm dist-tags 响应格式无效。' };
    }

    const filtered = new Map<string, string>();
    for (const [tag, value] of Object.entries(parsed as Record<string, unknown>)) {
      const cleanTag = tag.trim();
      if (!cleanTag || EXCLUDED_NPM_TAG_PATTERN.test(cleanTag)) continue;
      if (typeof value !== 'string') continue;
      const version = value.trim();
      if (!isCleanSemver(version) || hasPlatformSuffix(version)) continue;
      filtered.set(cleanTag, version);
    }

    const channels: Record<string, string> = {};
    for (const key of PRIORITY_NPM_TAGS) {
      const value = filtered.get(key);
      if (value) {
        channels[key] = value;
        filtered.delete(key);
      }
    }
    for (const [key, value] of filtered) {
      channels[key] = value;
    }

    if (!Object.keys(channels).length) {
      return { channels: {}, error: '未从 npm dist-tags 解析到有效版本。' };
    }
    return { channels, error: null };
  } catch (error) {
    return { channels: {}, error: `获取 npm dist-tags 失败：${errorMessage(error)}` };
  }
}

export async function readAntigravityReleaseBase(executablePath: string | null): Promise<string> {
  const trimmed = executablePath?.trim();
  if (!trimmed) return ANTIGRAVITY_DEFAULT_RELEASE_BASE;
  const paths = pathApi(trimmed);
  const versionFile = paths.join(paths.dirname(trimmed), 'agy.version.json');
  const parsed = await readJsonObject(versionFile, CONFIG_TEXT_LIMIT);
  const validated = normalizeHttpsBaseUrl(parsed?.releaseBaseUrl);
  return validated ?? ANTIGRAVITY_DEFAULT_RELEASE_BASE;
}

function parseAntigravityStableVersion(text: string | null): string | null {
  if (!text) return null;
  const direct = /Stable\s+Version\s*:\s*v?(\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9.-]{1,60})?(?:\+[A-Za-z0-9.-]{1,60})?)/i.exec(text);
  if (direct?.[1]) return extractSemver(direct[1]);
  const stripped = text.replace(/<[^>]+>/g, ' ');
  const fromHtml = /Stable\s+Version\s*:\s*v?(\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9.-]{1,60})?(?:\+[A-Za-z0-9.-]{1,60})?)/i.exec(stripped);
  return fromHtml?.[1] ? extractSemver(fromHtml[1]) : null;
}

function parseAntigravityLatestRelease(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const entries = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).releases)
        ? ((parsed as Record<string, unknown>).releases as unknown[])
        : null;
    if (!entries) return null;
    let best: string | null = null;
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      const versionValue = (item as Record<string, unknown>).version;
      if (typeof versionValue !== 'string') continue;
      const version = versionValue.trim();
      if (!isCleanSemver(version)) continue;
      if (!best || compareSemver(version, best) === 1) {
        best = version;
      }
    }
    return best;
  } catch {
    return null;
  }
}

export async function fetchAntigravityReleaseChannels(options?: {
  executablePath?: string | null;
  releaseBaseUrl?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ channels: Record<string, string>; error: string | null }> {
  try {
    const explicitBase = normalizeHttpsBaseUrl(options?.releaseBaseUrl);
    const base = explicitBase ?? (await readAntigravityReleaseBase(options?.executablePath ?? null));
    const fetchFn = options?.fetchImpl ?? globalThis.fetch;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

    const fetchText = async (url: string): Promise<string | null> => {
      try {
        const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return null;
        return await res.text();
      } catch {
        return null;
      }
    };

    const [indexRaw, releasesRaw] = await Promise.all([
      fetchText(`${base}/`),
      fetchText(`${base}/releases`),
    ]);

    const channels: Record<string, string> = {};
    const stable = parseAntigravityStableVersion(indexRaw);
    const latest = parseAntigravityLatestRelease(releasesRaw);
    if (stable) channels.stable = stable;
    if (latest) channels.latest = latest;

    if (!Object.keys(channels).length) {
      return { channels: {}, error: '无法获取 Antigravity 官方发布通道版本，请检查网络或代理后重试。' };
    }
    return { channels, error: null };
  } catch (error) {
    return { channels: {}, error: `获取 Antigravity 发布通道失败：${errorMessage(error)}` };
  }
}

async function matchGrokHomeCandidate(candidatePath: string, platform: NodeJS.Platform): Promise<string | null> {
  const paths = pathApi(candidatePath, platform);
  const normalized = paths.normalize(candidatePath);
  const base = paths.basename(normalized);
  const isGrokBin = platform === 'win32' ? /^grok(?:\.exe)?$/i.test(base) : base === 'grok';
  if (!isGrokBin) return null;
  const binDir = paths.dirname(normalized);
  const binName = paths.basename(binDir);
  if (platform === 'win32' ? binName.toLowerCase() !== 'bin' : binName !== 'bin') return null;
  const root = paths.dirname(binDir);
  if (!root || root === binDir) return null;
  return (await isRegularFile(paths.join(root, 'config.toml'))) ? root : null;
}

export async function resolveGrokHome(
  executablePath: string | null,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  const trimmed = executablePath?.trim();
  if (!trimmed) return null;
  const direct = await matchGrokHomeCandidate(trimmed, platform);
  if (direct) return direct;
  const real = await fs.realpath(trimmed).catch(() => null);
  if (real && real !== trimmed) {
    return matchGrokHomeCandidate(real, platform);
  }
  return null;
}

export async function readGrokConfiguredChannel(
  grokHome: string | null,
  platform: NodeJS.Platform = process.platform,
): Promise<'stable' | 'alpha' | null> {
  const trimmed = grokHome?.trim();
  if (!trimmed) return null;
  const paths = pathApi(trimmed, platform);
  const configFile = paths.join(trimmed, 'config.toml');
  try {
    const raw = await readBoundedRegularText(configFile, CONFIG_TEXT_LIMIT);
    if (!raw) return null;
    const parsed = parseToml(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const cli = parsed.cli;
    if (!cli || typeof cli !== 'object' || Array.isArray(cli) || cli instanceof Date) return null;
    const channel = (cli as Record<string, unknown>).channel;
    if (typeof channel !== 'string') return null;
    const normalized = channel.trim().toLowerCase();
    return normalized === 'stable' || normalized === 'alpha' ? normalized : null;
  } catch {
    return null;
  }
}

export async function queryGrokReleaseChannels(options: {
  executable: string;
  grokHome?: string | null;
  preferredChannel?: string | null;
  runCommand: ProviderCommandRunner;
  timeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
}): Promise<{
  channels: Record<string, string>;
  activeChannel: 'stable' | 'alpha';
  latestVersion: string | null;
  updateAvailable: boolean | null;
  error: string | null;
}> {
  const activeChannel: 'stable' | 'alpha' = options.preferredChannel === 'alpha' ? 'alpha' : 'stable';
  const timeoutMs = options.timeoutMs ?? GROK_CHECK_TIMEOUT_MS;
  const env: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env) };
  const hasExplicitGrokHome = Object.keys(env).some(
    (key) => key.toUpperCase() === 'GROK_HOME' && Boolean(env[key]?.trim()),
  );
  if (!hasExplicitGrokHome && options.grokHome?.trim()) {
    env.GROK_HOME = options.grokHome.trim();
  }

  const [stableRes, alphaRes] = await Promise.all([
    runCommandSafe(options.runCommand, {
      executable: options.executable,
      args: ['update', '--check', '--json', '--stable'],
      env,
      timeoutMs,
    }),
    runCommandSafe(options.runCommand, {
      executable: options.executable,
      args: ['update', '--check', '--json', '--alpha'],
      env,
      timeoutMs,
    }),
  ]);

  const parseCheck = (res: Awaited<ReturnType<ProviderCommandRunner>>) => {
    if (res.timedOut || res.error || res.exitCode !== 0) return null;
    return parseGrokUpdateCheckJson(res.stdout || res.stderr);
  };

  const stableInfo = parseCheck(stableRes);
  const alphaInfo = parseCheck(alphaRes);
  const channels: Record<string, string> = {};
  if (stableInfo?.latestVersion) channels.stable = stableInfo.latestVersion;
  if (alphaInfo?.latestVersion) channels.alpha = alphaInfo.latestVersion;

  const activeInfo = activeChannel === 'alpha' ? alphaInfo : stableInfo;
  const activeRes = activeChannel === 'alpha' ? alphaRes : stableRes;

  if (!activeInfo) {
    return {
      channels,
      activeChannel,
      latestVersion: null,
      updateAvailable: null,
      error: formatCommandFailure(`检查 Grok ${activeChannel} 通道`, activeRes),
    };
  }

  return {
    channels,
    activeChannel,
    latestVersion: activeInfo.latestVersion,
    updateAvailable: activeInfo.updateAvailable,
    error: null,
  };
}

export function codexPlatformTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { npmSuffix: string; targetTriple: string; binaryName: string } | null {
  if (platform === 'win32' && arch === 'x64') {
    return { npmSuffix: 'win32-x64', targetTriple: 'x86_64-pc-windows-msvc', binaryName: 'codex.exe' };
  }
  if (platform === 'win32' && arch === 'arm64') {
    return { npmSuffix: 'win32-arm64', targetTriple: 'aarch64-pc-windows-msvc', binaryName: 'codex.exe' };
  }
  if (platform === 'linux' && arch === 'x64') {
    return { npmSuffix: 'linux-x64', targetTriple: 'x86_64-unknown-linux-musl', binaryName: 'codex' };
  }
  if (platform === 'linux' && arch === 'arm64') {
    return { npmSuffix: 'linux-arm64', targetTriple: 'aarch64-unknown-linux-musl', binaryName: 'codex' };
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return { npmSuffix: 'darwin-arm64', targetTriple: 'aarch64-apple-darwin', binaryName: 'codex' };
  }
  if (platform === 'darwin' && arch === 'x64') {
    return { npmSuffix: 'darwin-x64', targetTriple: 'x86_64-apple-darwin', binaryName: 'codex' };
  }
  return null;
}

function verifyTarballIntegrity(buffer: Buffer, integrity: string): { ok: boolean; error?: string } {
  const tokens = integrity.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { ok: false, error: 'tarball 完整性声明为空。' };
  let verifiedAny = false;
  for (const token of tokens) {
    const match = /^(sha512|sha384|sha256)-([A-Za-z0-9+/]+=*)$/.exec(token);
    if (!match) return { ok: false, error: `不支持的 tarball 完整性格式：${token}` };
    const algorithm = match[1]!;
    const expectedBase64 = match[2]!;
    const actualDigest = createHash(algorithm).update(buffer).digest();
    const expectedDigest = Buffer.from(expectedBase64, 'base64');
    if (actualDigest.length !== expectedDigest.length || !timingSafeEqual(actualDigest, expectedDigest)) {
      return { ok: false, error: `tarball ${algorithm} 完整性校验不匹配，已中止安装。` };
    }
    verifiedAny = true;
  }
  return verifiedAny ? { ok: true } : { ok: false, error: 'tarball 完整性声明无效。' };
}

function validateTarEntries(stdout: string): { ok: boolean; error?: string } {
  const entries = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!entries.length) return { ok: false, error: '压缩包内容为空。' };
  for (const entry of entries) {
    if (entry.includes('\0')) return { ok: false, error: '压缩包包含非法空字节路径。' };
    if (/^[\\/]/.test(entry) || /^[a-zA-Z]:/.test(entry)) {
      return { ok: false, error: `压缩包包含不安全的绝对路径条目：${entry}` };
    }
    const segments = entry.split(/[\\/]+/);
    if (segments.some((seg) => seg === '..')) {
      return { ok: false, error: `压缩包包含路径穿越条目：${entry}` };
    }
  }
  return { ok: true };
}

export async function installStandaloneCodexVersion(options: {
  toolsRoot: string;
  targetVersion: string;
  registry?: string | null;
  platform?: NodeJS.Platform;
  arch?: string;
  reinstall?: boolean;
  fetchImpl?: typeof fetch;
  runCommand: ProviderCommandRunner;
  onLog?: (chunk: string) => void;
}): Promise<{
  ok: boolean;
  executablePath: string | null;
  installDir: string | null;
  verifiedVersion: string | null;
  error?: string;
}> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const target = codexPlatformTarget(platform, arch);
  if (!target) {
    return {
      ok: false,
      executablePath: null,
      installDir: null,
      verifiedVersion: null,
      error: `不支持的 Codex 独立安装平台：${platform}/${arch}`,
    };
  }

  const targetVersion = options.targetVersion.trim();
  if (!isCleanSemver(targetVersion) || !RELEASE_VERSION_PATTERN.test(targetVersion) || targetVersion.includes('..')) {
    return {
      ok: false,
      executablePath: null,
      installDir: null,
      verifiedVersion: null,
      error: `无效的 Codex 目标版本号：${options.targetVersion}`,
    };
  }

  const toolsRoot = options.toolsRoot.trim();
  if (!toolsRoot) {
    return {
      ok: false,
      executablePath: null,
      installDir: null,
      verifiedVersion: null,
      error: '缺少 Codex toolsRoot 安装根目录。',
    };
  }

  const { base: registryBase, error: registryError } = normalizeRegistryBase(options.registry);
  if (!registryBase) {
    return {
      ok: false,
      executablePath: null,
      installDir: null,
      verifiedVersion: null,
      error: registryError ?? '无效的 npm registry 地址。',
    };
  }

  const paths = pathApi(toolsRoot, platform);
  const installDir = paths.join(toolsRoot, `codex-cli-${targetVersion}`);
  const executablePath = paths.join(installDir, target.binaryName);

  const probeCodexVersion = async (binaryPath: string): Promise<string | null> => {
    const res = await runCommandSafe(options.runCommand, {
      executable: binaryPath,
      args: ['--version'],
      timeoutMs: VERSION_CHECK_TIMEOUT_MS,
    });
    if (res.timedOut || res.error || res.exitCode !== 0) return null;
    return extractSemver(res.stdout || res.stderr);
  };

  if (!options.reinstall && (await isRegularFile(executablePath))) {
    const existingVersion = await probeCodexVersion(executablePath);
    if (existingVersion === targetVersion) {
      options.onLog?.(`复用已安装的 Codex ${targetVersion}：${executablePath}\n`);
      return { ok: true, executablePath, installDir, verifiedVersion: existingVersion };
    }
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const manifestUrl = `${registryBase}/@openai/codex/${encodeURIComponent(`${targetVersion}-${target.npmSuffix}`)}`;
  options.onLog?.(`正在获取 Codex 平台包元数据：${manifestUrl}\n`);

  let tarballUrl: string;
  let integrity: string | null = null;
  try {
    const manifestRes = await fetchFn(manifestUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
    });
    if (!manifestRes.ok) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion: null,
        error: `获取 Codex 包元数据失败（HTTP ${manifestRes.status}）。`,
      };
    }
    const manifest = (await manifestRes.json()) as Record<string, unknown>;
    const dist = manifest?.dist as Record<string, unknown> | undefined;
    const rawTarball = typeof dist?.tarball === 'string' ? dist.tarball.trim() : '';
    const validatedTarball = validateHttpsTarballUrl(rawTarball);
    if (!validatedTarball) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion: null,
        error: 'Codex 包元数据缺少有效的 https tarball 地址。',
      };
    }
    tarballUrl = validatedTarball;
    if (dist && 'integrity' in dist && dist.integrity !== undefined && dist.integrity !== null) {
      if (typeof dist.integrity !== 'string' || !dist.integrity.trim()) {
        return {
          ok: false,
          executablePath: null,
          installDir: null,
          verifiedVersion: null,
          error: 'Codex 包元数据中的 dist.integrity 格式无效。',
        };
      }
      integrity = dist.integrity.trim();
    }
  } catch (error) {
    return {
      ok: false,
      executablePath: null,
      installDir: null,
      verifiedVersion: null,
      error: `读取 Codex 包元数据失败：${errorMessage(error)}`,
    };
  }

  await fs.mkdir(toolsRoot, { recursive: true });
  const stagingDir = paths.join(
    toolsRoot,
    `.staging-codex-cli-${targetVersion}-${randomBytes(6).toString('hex')}`,
  );
  const extractDir = paths.join(stagingDir, '.extract');
  const tarballPath = paths.join(stagingDir, 'codex.tgz');

  try {
    await fs.mkdir(stagingDir, { recursive: true });
    options.onLog?.(`正在下载 Codex tarball：${tarballUrl}\n`);
    const tarballRes = await fetchFn(tarballUrl, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!tarballRes.ok) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion: null,
        error: `下载 Codex tarball 失败（HTTP ${tarballRes.status}）。`,
      };
    }
    const tarballBuffer = Buffer.from(await tarballRes.arrayBuffer());
    if (integrity !== null) {
      const check = verifyTarballIntegrity(tarballBuffer, integrity);
      if (!check.ok) {
        return {
          ok: false,
          executablePath: null,
          installDir: null,
          verifiedVersion: null,
          error: check.error,
        };
      }
    }

    await fs.writeFile(tarballPath, tarballBuffer);

    const listRes = await runCommandSafe(options.runCommand, {
      executable: 'tar',
      args: ['-tf', tarballPath],
      cwd: stagingDir,
      timeoutMs: 30_000,
    });
    if (listRes.timedOut || listRes.error || listRes.exitCode !== 0) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion: null,
        error: formatCommandFailure('检查 Codex 压缩包目录', listRes),
      };
    }
    const tarCheck = validateTarEntries(listRes.stdout);
    if (!tarCheck.ok) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion: null,
        error: tarCheck.error,
      };
    }

    await fs.mkdir(extractDir, { recursive: true });
    const extractRes = await runCommandSafe(options.runCommand, {
      executable: 'tar',
      args: ['-xzf', tarballPath, '-C', extractDir],
      cwd: stagingDir,
      timeoutMs: 60_000,
    });
    if (extractRes.timedOut || extractRes.error || extractRes.exitCode !== 0) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion: null,
        error: formatCommandFailure('解压 Codex 压缩包', extractRes),
      };
    }

    const vendorBase = paths.join(extractDir, 'package', 'vendor', target.targetTriple);
    for (const sub of ['codex', 'bin'] as const) {
      const sourceDir = paths.join(vendorBase, sub);
      if (!(await isDirectory(sourceDir))) continue;
      const dirEntries = await fs.readdir(sourceDir, { withFileTypes: true });
      for (const entry of dirEntries) {
        if (!entry.isFile()) continue;
        const srcFile = paths.join(sourceDir, entry.name);
        const dstFile = paths.join(stagingDir, entry.name);
        await fs.copyFile(srcFile, dstFile);
        if (platform !== 'win32') {
          await fs.chmod(dstFile, 0o755);
        }
      }
    }

    await fs.rm(extractDir, { recursive: true, force: true });
    await fs.rm(tarballPath, { force: true });

    const stagedBinary = paths.join(stagingDir, target.binaryName);
    if (!(await isRegularFile(stagedBinary))) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion: null,
        error: `解压后未找到目标可执行文件 ${target.binaryName}。`,
      };
    }

    const verifiedVersion = await probeCodexVersion(stagedBinary);
    if (verifiedVersion !== targetVersion) {
      return {
        ok: false,
        executablePath: null,
        installDir: null,
        verifiedVersion,
        error: `Codex 版本校验不匹配：期望 ${targetVersion}，实际 ${verifiedVersion ?? '未知'}。`,
      };
    }

    await atomicReplaceDirectory(stagingDir, installDir, toolsRoot, `.backup-codex-cli-${targetVersion}`, paths);
    options.onLog?.(`已完成 Codex ${targetVersion} 安装：${executablePath}\n`);
    return { ok: true, executablePath, installDir, verifiedVersion };
  } catch (error) {
    return {
      ok: false,
      executablePath: null,
      installDir: null,
      verifiedVersion: null,
      error: `安装 Codex ${targetVersion} 失败：${errorMessage(error)}`,
    };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replaceAll("'", "''");
}

function escapePosixSingleQuoted(value: string): string {
  return value.replaceAll("'", "'\\''");
}

async function writeMinimaxReleaseLaunchers(
  releaseDir: string,
  nodeExecutable: string,
  platform: NodeJS.Platform,
  paths: typeof path.posix | typeof path.win32,
): Promise<void> {
  if (platform === 'win32') {
    const psNode = escapePowerShellSingleQuoted(nodeExecutable);
    await Promise.all([
      fs.writeFile(
        paths.join(releaseDir, '.mcode-launcher.cmd'),
        `@ECHO off\r\n"${nodeExecutable}" "%~dp0node_modules\\@minimax-ai\\code\\cli.js" %*\r\nEXIT /B %ERRORLEVEL%\r\n`,
        'utf8',
      ),
      fs.writeFile(
        paths.join(releaseDir, '.mcode-launcher.ps1'),
        `#!/usr/bin/env pwsh\r\n& '${psNode}' (Join-Path $PSScriptRoot 'node_modules\\@minimax-ai\\code\\cli.js') @args\r\nexit $LASTEXITCODE\r\n`,
        'utf8',
      ),
      fs.writeFile(
        paths.join(releaseDir, '.mcode-tools-launcher.cmd'),
        `@ECHO off\r\n"${nodeExecutable}" "%~dp0node_modules\\@minimax-ai\\code\\mcode-tools.js" %*\r\nEXIT /B %ERRORLEVEL%\r\n`,
        'utf8',
      ),
      fs.writeFile(
        paths.join(releaseDir, '.mcode-tools-launcher.ps1'),
        `#!/usr/bin/env pwsh\r\n& '${psNode}' (Join-Path $PSScriptRoot 'node_modules\\@minimax-ai\\code\\mcode-tools.js') @args\r\nexit $LASTEXITCODE\r\n`,
        'utf8',
      ),
    ]);
    return;
  }

  const shNode = escapePosixSingleQuoted(nodeExecutable);
  const cliLauncher = paths.join(releaseDir, '.mcode-launcher');
  const toolsLauncher = paths.join(releaseDir, '.mcode-tools-launcher');
  await Promise.all([
    fs.writeFile(
      cliLauncher,
      [
        '#!/bin/sh',
        'set -eu',
        'root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
        `node='${shNode}'`,
        'exec "$node" "$root/lib/node_modules/@minimax-ai/code/cli.js" "$@"',
        '',
      ].join('\n'),
      'utf8',
    ),
    fs.writeFile(
      toolsLauncher,
      [
        '#!/bin/sh',
        'set -eu',
        'root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
        `node='${shNode}'`,
        'exec "$node" "$root/lib/node_modules/@minimax-ai/code/mcode-tools.js" "$@"',
        '',
      ].join('\n'),
      'utf8',
    ),
  ]);
  await Promise.all([fs.chmod(cliLauncher, 0o755), fs.chmod(toolsLauncher, 0o755)]);
}

async function resolveMinimaxNodeExecutable(options: {
  explicitNode?: string;
  installJson: Record<string, unknown> | null;
  npmExecutable: string;
  platform: NodeJS.Platform;
  paths: typeof path.posix | typeof path.win32;
}): Promise<string> {
  const fromOption = options.explicitNode?.trim();
  if (fromOption) return fromOption;
  const fromJson =
    typeof options.installJson?.nodeExecutable === 'string'
      ? options.installJson.nodeExecutable.trim()
      : '';
  if (fromJson) return fromJson;
  if (options.paths.isAbsolute(options.npmExecutable)) {
    const siblingNode = options.paths.join(
      options.paths.dirname(options.npmExecutable),
      options.platform === 'win32' ? 'node.exe' : 'node',
    );
    if (await isRegularFile(siblingNode)) return siblingNode;
  }
  if (options.platform === process.platform) return process.execPath;
  return options.platform === 'win32' ? 'node.exe' : '/usr/bin/node';
}

export async function installMinimaxPrefixRelease(options: {
  installRoot: string;
  targetVersion: string;
  packageName: string;
  registry?: string | null;
  nodeExecutable?: string;
  npmExecutable?: string;
  platform?: NodeJS.Platform;
  reinstall?: boolean;
  runCommand: ProviderCommandRunner;
  onLog?: (chunk: string) => void;
}): Promise<{
  ok: boolean;
  releaseDir: string | null;
  cliScriptPath: string | null;
  verifiedVersion: string | null;
  error?: string;
}> {
  if (options.packageName !== '@minimax-ai/code') {
    return {
      ok: false,
      releaseDir: null,
      cliScriptPath: null,
      verifiedVersion: null,
      error: `不支持的 MiniMax 包名：${options.packageName}`,
    };
  }

  const targetVersion = options.targetVersion.trim();
  if (!targetVersion || !RELEASE_VERSION_PATTERN.test(targetVersion) || targetVersion.includes('..') || !isCleanSemver(targetVersion)) {
    return {
      ok: false,
      releaseDir: null,
      cliScriptPath: null,
      verifiedVersion: null,
      error: `无效的 MiniMax 目标版本号：${options.targetVersion}`,
    };
  }

  const installRoot = options.installRoot.trim();
  if (!installRoot) {
    return {
      ok: false,
      releaseDir: null,
      cliScriptPath: null,
      verifiedVersion: null,
      error: '缺少 MiniMax 安装根目录。',
    };
  }

  const platform = options.platform ?? process.platform;
  const paths = pathApi(installRoot, platform);
  const installJson = await readJsonObject(paths.join(installRoot, 'install.json'), CONFIG_TEXT_LIMIT);

  let registry: string | null = null;
  if (options.registry !== undefined && options.registry !== null && options.registry.trim()) {
    registry = publicRegistry(options.registry);
    if (!registry) {
      return {
        ok: false,
        releaseDir: null,
        cliScriptPath: null,
        verifiedVersion: null,
        error: '无效的 npm registry 地址。',
      };
    }
  } else if (installJson?.registry) {
    registry = publicRegistry(installJson.registry);
  }

  const npmExecutable =
    options.npmExecutable?.trim() ||
    (typeof installJson?.npmExecutable === 'string' ? installJson.npmExecutable.trim() : '') ||
    (platform === 'win32' ? 'npm.cmd' : 'npm');

  const nodeExecutable = await resolveMinimaxNodeExecutable({
    explicitNode: options.nodeExecutable,
    installJson,
    npmExecutable,
    platform,
    paths,
  });

  if (/[\r\n\0]/.test(nodeExecutable) || (platform === 'win32' && nodeExecutable.includes('"'))) {
    return {
      ok: false,
      releaseDir: null,
      cliScriptPath: null,
      verifiedVersion: null,
      error: '无效的 Node 可执行文件路径。',
    };
  }

  const releasesDir = paths.join(installRoot, 'releases');
  const releaseDir = paths.join(releasesDir, targetVersion);
  const relCliParts =
    platform === 'win32'
      ? (['node_modules', '@minimax-ai', 'code', 'cli.js'] as const)
      : (['lib', 'node_modules', '@minimax-ai', 'code', 'cli.js'] as const);
  const cliScriptPath = paths.join(releaseDir, ...relCliParts);
  const currentFile = paths.join(installRoot, 'current');

  const probeCliVersion = async (scriptPath: string): Promise<string | null> => {
    const res = await runCommandSafe(options.runCommand, {
      executable: nodeExecutable,
      args: [scriptPath, '--version'],
      timeoutMs: VERSION_CHECK_TIMEOUT_MS,
    });
    if (res.timedOut || res.error || res.exitCode !== 0) return null;
    return extractSemver(res.stdout || res.stderr);
  };

  if (!options.reinstall && (await isRegularFile(cliScriptPath))) {
    const existingVersion = await probeCliVersion(cliScriptPath);
    if (existingVersion === targetVersion) {
      const mainLauncher = paths.join(
        releaseDir,
        platform === 'win32' ? '.mcode-launcher.cmd' : '.mcode-launcher',
      );
      if (!(await isRegularFile(mainLauncher))) {
        await writeMinimaxReleaseLaunchers(releaseDir, nodeExecutable, platform, paths);
      }
      await atomicWriteTextFile(currentFile, `${targetVersion}\n`, paths);
      options.onLog?.(`复用已安装的 MiniMax ${targetVersion} 并切换 current。\n`);
      return { ok: true, releaseDir, cliScriptPath, verifiedVersion: existingVersion };
    }
  }

  await fs.mkdir(releasesDir, { recursive: true });
  const stagingDir = paths.join(
    releasesDir,
    `.staging-${targetVersion}-${randomBytes(6).toString('hex')}`,
  );

  try {
    await fs.mkdir(stagingDir, { recursive: true });
    const installArgs = ['install', '-g', '--prefix', stagingDir, `${options.packageName}@${targetVersion}`];
    if (registry) installArgs.push('--registry', registry);

    options.onLog?.(`$ ${npmExecutable} ${installArgs.join(' ')}\n`);
    const installRes = await runCommandSafe(options.runCommand, {
      executable: npmExecutable,
      args: installArgs,
      timeoutMs: NPM_INSTALL_TIMEOUT_MS,
      onOutput: options.onLog,
    });
    if (installRes.timedOut || installRes.error || installRes.exitCode !== 0) {
      return {
        ok: false,
        releaseDir: null,
        cliScriptPath: null,
        verifiedVersion: null,
        error: formatCommandFailure('安装 MiniMax 版本', installRes),
      };
    }

    const stagingCliPath = paths.join(stagingDir, ...relCliParts);
    if (!(await isRegularFile(stagingCliPath))) {
      return {
        ok: false,
        releaseDir: null,
        cliScriptPath: null,
        verifiedVersion: null,
        error: `安装完成后未找到预期入口文件：${relCliParts.join('/')}`,
      };
    }

    await writeMinimaxReleaseLaunchers(stagingDir, nodeExecutable, platform, paths);

    const verifiedVersion = await probeCliVersion(stagingCliPath);
    if (verifiedVersion !== targetVersion) {
      return {
        ok: false,
        releaseDir: null,
        cliScriptPath: null,
        verifiedVersion,
        error: `MiniMax 版本校验不匹配：期望 ${targetVersion}，实际 ${verifiedVersion ?? '未知'}。`,
      };
    }

    await atomicReplaceDirectory(stagingDir, releaseDir, releasesDir, `.backup-${targetVersion}`, paths);
    await atomicWriteTextFile(currentFile, `${targetVersion}\n`, paths);
    options.onLog?.(`已安装并激活 MiniMax ${targetVersion}。\n`);
    return { ok: true, releaseDir, cliScriptPath, verifiedVersion };
  } catch (error) {
    return {
      ok: false,
      releaseDir: null,
      cliScriptPath: null,
      verifiedVersion: null,
      error: `安装 MiniMax ${targetVersion} 失败：${errorMessage(error)}`,
    };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface GitSourceCheckResult {
  branch: string | null;
  upstream: string | null;
  localCommit: string | null;
  remoteCommit: string | null;
  dirty: boolean;
  updateAvailable: boolean | null;
  error: string | null;
}

function parseFullCommitHash(stdout: string): string | null {
  const token = stdout.trim().split(/\s+/)[0] ?? '';
  return COMMIT_HASH_PATTERN.test(token) ? token.toLowerCase() : null;
}

function parseLsRemoteCommit(stdout: string, refName: string): string | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length >= 2 && parts[1] === refName && COMMIT_HASH_PATTERN.test(parts[0]!)) {
      return parts[0]!.toLowerCase();
    }
  }
  const first = lines[0]?.split(/\s+/)[0] ?? '';
  return COMMIT_HASH_PATTERN.test(first) ? first.toLowerCase() : null;
}

export async function inspectGitSourceRepo(options: {
  installDir: string;
  runCommand: ProviderCommandRunner;
  timeoutMs?: number;
}): Promise<GitSourceCheckResult> {
  const timeoutMs = options.timeoutMs ?? GIT_CHECK_TIMEOUT_MS;
  const runGit = (args: string[]) =>
    runCommandSafe(options.runCommand, {
      executable: 'git',
      args,
      cwd: options.installDir,
      timeoutMs,
    });

  const [headRes, branchRes, upstreamRes, statusRes] = await Promise.all([
    runGit(['rev-parse', 'HEAD']),
    runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
    runGit(['status', '--porcelain']),
  ]);

  const rawBranch = branchRes.exitCode === 0 && !branchRes.timedOut && !branchRes.error
    ? branchRes.stdout.trim()
    : '';
  const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : null;

  const rawUpstream = upstreamRes.exitCode === 0 && !upstreamRes.timedOut && !upstreamRes.error
    ? upstreamRes.stdout.trim()
    : '';
  const upstream = rawUpstream || null;

  const statusOk = statusRes.exitCode === 0 && !statusRes.timedOut && !statusRes.error;
  const dirty = statusOk ? statusRes.stdout.trim().length > 0 : false;

  const localFull =
    headRes.exitCode === 0 && !headRes.timedOut && !headRes.error
      ? parseFullCommitHash(headRes.stdout)
      : null;
  const localCommit = localFull ? localFull.slice(0, 7) : null;

  if (!localFull) {
    return {
      branch,
      upstream,
      localCommit: null,
      remoteCommit: null,
      dirty,
      updateAvailable: null,
      error: formatCommandFailure('读取本地 Git HEAD', headRes),
    };
  }

  if (!statusOk) {
    return {
      branch,
      upstream,
      localCommit,
      remoteCommit: null,
      dirty: false,
      updateAvailable: null,
      error: formatCommandFailure('检查源码仓库工作区状态', statusRes),
    };
  }

  if (!upstream) {
    return {
      branch,
      upstream: null,
      localCommit,
      remoteCommit: null,
      dirty,
      updateAvailable: null,
      error: '当前分支未配置上游跟踪分支（upstream）。',
    };
  }

  const slashIndex = upstream.indexOf('/');
  const remote = slashIndex > 0 ? upstream.slice(0, slashIndex) : '';
  const remoteBranch = slashIndex > 0 ? upstream.slice(slashIndex + 1) : '';
  if (!remote || !remoteBranch) {
    return {
      branch,
      upstream,
      localCommit,
      remoteCommit: null,
      dirty,
      updateAvailable: null,
      error: `无法解析上游分支：${upstream}`,
    };
  }

  const refName = `refs/heads/${remoteBranch}`;
  const lsRemoteRes = await runGit(['ls-remote', remote, refName]);
  if (lsRemoteRes.timedOut || lsRemoteRes.error || lsRemoteRes.exitCode !== 0) {
    return {
      branch,
      upstream,
      localCommit,
      remoteCommit: null,
      dirty,
      updateAvailable: null,
      error: formatCommandFailure('查询远端 Git 提交', lsRemoteRes),
    };
  }

  const remoteFull = parseLsRemoteCommit(lsRemoteRes.stdout, refName);
  if (!remoteFull) {
    return {
      branch,
      upstream,
      localCommit,
      remoteCommit: null,
      dirty,
      updateAvailable: null,
      error: `未在远端 ${remote} 找到分支 ${refName}。`,
    };
  }

  return {
    branch,
    upstream,
    localCommit,
    remoteCommit: remoteFull.slice(0, 7),
    dirty,
    updateAvailable: localFull !== remoteFull,
    error: null,
  };
}

const CUA_TOOLCHAIN_CHECK_TIMEOUT_MS = 15_000;

function isMissingCommandFailure(
  result: Awaited<ReturnType<ProviderCommandRunner>>,
): boolean {
  const combined = `${result.error ?? ''}\n${result.stderr}\n${result.stdout}`;
  return /\bENOENT\b|is not recognized as an internal or external command|不是内部或外部命令/i.test(combined);
}

function isCuaHelperOnlyBuildFailure(
  result: Awaited<ReturnType<ProviderCommandRunner>>,
): boolean {
  const combined = `${result.stdout}\n${result.stderr}`;
  return /\bbuild:native-cua\b|FAILED Computer Use helper/i.test(combined)
    && /run-gates:\s+\d+\s+passed,\s+1\s+failed\b/i.test(combined);
}

async function detectDshNativeCuaToolchain(options: {
  platform: NodeJS.Platform;
  installDir: string;
  baseEnv: NodeJS.ProcessEnv;
  runCommand: ProviderCommandRunner;
}): Promise<{ available: boolean; alreadySkipped: boolean; missingLabel: string | null }> {
  if (options.baseEnv.DSH_SKIP_CUA_HELPER_BUILD === '1') {
    return { available: false, alreadySkipped: true, missingLabel: null };
  }
  if (options.platform === 'win32') {
    const res = await runCommandSafe(options.runCommand, {
      executable: 'dotnet',
      args: ['--list-sdks'],
      cwd: options.installDir,
      env: options.baseEnv,
      timeoutMs: CUA_TOOLCHAIN_CHECK_TIMEOUT_MS,
    });
    const hasSdk = res.exitCode === 0 && !res.timedOut && !res.error && /^\s*\d+\.\d+/m.test(res.stdout);
    return { available: hasSdk, alreadySkipped: false, missingLabel: hasSdk ? null : '.NET SDK' };
  }
  if (options.platform === 'darwin') {
    const res = await runCommandSafe(options.runCommand, {
      executable: '/usr/bin/xcrun',
      args: ['--find', 'swift'],
      cwd: options.installDir,
      env: options.baseEnv,
      timeoutMs: CUA_TOOLCHAIN_CHECK_TIMEOUT_MS,
    });
    const hasSwift = res.exitCode === 0 && !res.timedOut && !res.error && res.stdout.trim().length > 0;
    return { available: hasSwift, alreadySkipped: false, missingLabel: hasSwift ? null : 'Xcode / Swift 工具链' };
  }
  return { available: true, alreadySkipped: false, missingLabel: null };
}

export async function updateGitSourceRepo(options: {
  provider: 'dsh' | 'zcode';
  installDir: string;
  platform?: NodeJS.Platform;
  baseEnv?: NodeJS.ProcessEnv;
  runCommand: ProviderCommandRunner;
  onLog?: (chunk: string) => void;
}): Promise<{
  ok: boolean;
  blockedDirty?: boolean;
  skippedCuaHelper?: boolean;
  note?: string | null;
  beforeCommit: string | null;
  afterCommit: string | null;
  error?: string;
}> {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.baseEnv ?? process.env;
  let pnpmExecutable = platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

  const readShortHead = async (): Promise<string | null> => {
    const res = await runCommandSafe(options.runCommand, {
      executable: 'git',
      args: ['rev-parse', 'HEAD'],
      cwd: options.installDir,
      timeoutMs: GIT_CHECK_TIMEOUT_MS,
    });
    if (res.timedOut || res.error || res.exitCode !== 0) return null;
    const full = parseFullCommitHash(res.stdout);
    return full ? full.slice(0, 7) : null;
  };

  const beforeCommit = await readShortHead();

  const statusRes = await runCommandSafe(options.runCommand, {
    executable: 'git',
    args: ['status', '--porcelain'],
    cwd: options.installDir,
    timeoutMs: GIT_CHECK_TIMEOUT_MS,
  });
  if (statusRes.timedOut || statusRes.error || statusRes.exitCode !== 0) {
    return {
      ok: false,
      beforeCommit,
      afterCommit: beforeCommit,
      error: formatCommandFailure('检查源码仓库工作区状态', statusRes),
    };
  }
  if (statusRes.stdout.trim().length > 0) {
    return {
      ok: false,
      blockedDirty: true,
      beforeCommit,
      afterCommit: beforeCommit,
      error: '源码仓库存在未提交改动，未执行自动更新。请先提交或暂存本地改动后重试。',
    };
  }

  options.onLog?.('$ git pull --ff-only\n');
  const pullRes = await runCommandSafe(options.runCommand, {
    executable: 'git',
    args: ['pull', '--ff-only'],
    cwd: options.installDir,
    timeoutMs: GIT_PULL_TIMEOUT_MS,
    onOutput: options.onLog,
  });
  if (pullRes.timedOut || pullRes.error || pullRes.exitCode !== 0) {
    const afterCommit = (await readShortHead()) ?? beforeCommit;
    return {
      ok: false,
      beforeCommit,
      afterCommit,
      error: formatCommandFailure('执行 git pull --ff-only', pullRes),
    };
  }

  options.onLog?.(`$ ${pnpmExecutable} install\n`);
  let installRes = await runCommandSafe(options.runCommand, {
    executable: pnpmExecutable,
    args: ['install'],
    cwd: options.installDir,
    env: options.baseEnv,
    timeoutMs: SOURCE_BUILD_TIMEOUT_MS,
    onOutput: options.onLog,
  });
  if (
    platform === 'win32'
    && pnpmExecutable === 'pnpm.cmd'
    && (installRes.error || installRes.exitCode !== 0)
    && !installRes.timedOut
    && isMissingCommandFailure(installRes)
  ) {
    pnpmExecutable = 'pnpm.exe';
    options.onLog?.(`$ ${pnpmExecutable} install\n`);
    installRes = await runCommandSafe(options.runCommand, {
      executable: pnpmExecutable,
      args: ['install'],
      cwd: options.installDir,
      env: options.baseEnv,
      timeoutMs: SOURCE_BUILD_TIMEOUT_MS,
      onOutput: options.onLog,
    });
  }
  if (installRes.timedOut || installRes.error || installRes.exitCode !== 0) {
    const afterCommit = (await readShortHead()) ?? beforeCommit;
    return {
      ok: false,
      beforeCommit,
      afterCommit,
      error: formatCommandFailure(`执行 ${pnpmExecutable} install`, installRes),
    };
  }

  const buildArgs =
    options.provider === 'dsh'
      ? ['run', 'build:artifacts']
      : ['--filter', '@zcode/cli', 'run', 'build'];
  let skippedCuaHelper = false;
  let buildEnv: NodeJS.ProcessEnv | undefined = options.baseEnv;
  if (options.provider === 'dsh' && (platform === 'win32' || platform === 'darwin')) {
    const cuaToolchain = await detectDshNativeCuaToolchain({
      platform,
      installDir: options.installDir,
      baseEnv,
      runCommand: options.runCommand,
    });
    if (!cuaToolchain.available) {
      skippedCuaHelper = true;
      buildEnv = { ...baseEnv, DSH_SKIP_CUA_HELPER_BUILD: '1' };
      if (!cuaToolchain.alreadySkipped) {
        options.onLog?.(
          `[Crossnode] 未检测到 ${cuaToolchain.missingLabel}，自动设置 DSH_SKIP_CUA_HELPER_BUILD=1 跳过原生 Computer Use helper 构建。\n`,
        );
      }
    }
  }

  options.onLog?.(`$ ${pnpmExecutable} ${buildArgs.join(' ')}\n`);
  let buildRes = await runCommandSafe(options.runCommand, {
    executable: pnpmExecutable,
    args: buildArgs,
    cwd: options.installDir,
    env: buildEnv,
    timeoutMs: SOURCE_BUILD_TIMEOUT_MS,
    onOutput: options.onLog,
  });
  if (
    options.provider === 'dsh'
    && (platform === 'win32' || platform === 'darwin')
    && !skippedCuaHelper
    && !buildRes.timedOut
    && !buildRes.error
    && buildRes.exitCode !== 0
    && isCuaHelperOnlyBuildFailure(buildRes)
  ) {
    skippedCuaHelper = true;
    buildEnv = { ...baseEnv, DSH_SKIP_CUA_HELPER_BUILD: '1' };
    options.onLog?.(
      '[Crossnode] 检测到仅原生 Computer Use helper 构建失败（可能缺少对应版本工具链），自动设置 DSH_SKIP_CUA_HELPER_BUILD=1 重试构建。\n',
    );
    options.onLog?.(`$ ${pnpmExecutable} ${buildArgs.join(' ')}\n`);
    buildRes = await runCommandSafe(options.runCommand, {
      executable: pnpmExecutable,
      args: buildArgs,
      cwd: options.installDir,
      env: buildEnv,
      timeoutMs: SOURCE_BUILD_TIMEOUT_MS,
      onOutput: options.onLog,
    });
  }
  const afterCommit = (await readShortHead()) ?? beforeCommit;
  if (buildRes.timedOut || buildRes.error || buildRes.exitCode !== 0) {
    return {
      ok: false,
      skippedCuaHelper,
      beforeCommit,
      afterCommit,
      error: formatCommandFailure(`执行 ${pnpmExecutable} ${buildArgs.join(' ')}`, buildRes),
    };
  }

  return {
    ok: true,
    skippedCuaHelper,
    note: skippedCuaHelper ? '已跳过原生 Computer Use helper 构建' : null,
    beforeCommit,
    afterCommit,
  };
}
