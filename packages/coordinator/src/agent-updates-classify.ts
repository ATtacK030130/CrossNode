import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AgentProvider } from '../../agent-host/src/profile.ts';
import { managedClaudeInstallation } from '../../agent-host/src/agent-executable-update.ts';
import { readBoundedRegularText } from '../../agent-host/src/bounded-regular-text.ts';
import { minimaxCurrentScriptForRelease } from '../../agent-host/src/minimax-launcher.ts';
import { DISCOVERY_ADAPTERS } from './agent-discovery-adapters.ts';
import type {
  AgentUpdateChannel, AgentUpdateLastKnownMeta, AgentUpdateOwner, InstallationClassification, UpdateCommandPlan,
} from './agent-updates-types.ts';
export type * from './agent-updates-types.ts';

export const CLAUDE_NATIVE_RELEASE_BASE =
  'https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases';
export const CLAUDE_NPM_DIST_TAGS_URL =
  'https://registry.npmjs.org/-/package/@anthropic-ai/claude-code/dist-tags';

export function claudeSettingsPath(options: {
  configDir?: string | null;
  homeDir?: string;
  platform?: NodeJS.Platform;
} = {}): string {
  const platform = options.platform ?? process.platform;
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const explicit = options.configDir?.trim();
  if (explicit && paths.isAbsolute(explicit)) return paths.join(explicit, 'settings.json');
  const home = options.homeDir ?? os.homedir();
  return paths.join(home, '.claude', 'settings.json');
}

export async function readClaudeUpdateChannel(options: {
  configDir?: string | null;
  homeDir?: string;
  platform?: NodeJS.Platform;
} = {}): Promise<'stable' | 'latest'> {
  const file = claudeSettingsPath(options);
  try {
    const raw = await readBoundedRegularText(file, 65536);
    if (!raw) return 'latest';
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>;
    return parsed?.autoUpdatesChannel === 'stable' ? 'stable' : 'latest';
  } catch {
    return 'latest';
  }
}

export async function writeClaudeUpdateChannel(
  channel: 'stable' | 'latest',
  options: { configDir?: string | null; homeDir?: string; platform?: NodeJS.Platform } = {},
): Promise<string> {
  const file = claudeSettingsPath(options);
  const paths = (options.platform ?? process.platform) === 'win32' ? path.win32 : path.posix;
  let data: Record<string, unknown> = {};
  const existing = await readBoundedRegularText(file, 262144).catch(() => null);
  if (existing !== null && existing.trim()) {
    const parsed = JSON.parse(existing.replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Claude settings.json is not a JSON object.');
    }
    data = parsed as Record<string, unknown>;
  }
  data.autoUpdatesChannel = channel;
  await fs.mkdir(paths.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return file;
}

export async function fetchClaudeReleaseChannels(options: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): Promise<{ channels: Record<string, string>; error: string | null }> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12000;
  const fetchText = async (url: string): Promise<string | null> => {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  };
  const [gcsLatestRaw, gcsStableRaw, npmTagsRaw] = await Promise.all([
    fetchText(`${CLAUDE_NATIVE_RELEASE_BASE}/latest`),
    fetchText(`${CLAUDE_NATIVE_RELEASE_BASE}/stable`),
    fetchText(CLAUDE_NPM_DIST_TAGS_URL),
  ]);
  const channels: Record<string, string> = {};
  const gcsLatest = extractSemver(gcsLatestRaw);
  const gcsStable = extractSemver(gcsStableRaw);
  let npmLatest: string | null = null;
  let npmStable: string | null = null;
  let npmNext: string | null = null;
  if (npmTagsRaw) {
    try {
      const parsed = JSON.parse(npmTagsRaw) as Record<string, unknown>;
      npmLatest = typeof parsed.latest === 'string' ? extractSemver(parsed.latest) : null;
      npmStable = typeof parsed.stable === 'string' ? extractSemver(parsed.stable) : null;
      npmNext = typeof parsed.next === 'string' ? extractSemver(parsed.next) : null;
    } catch { /* Ignore invalid JSON from fallback source. */ }
  }
  if (gcsStable ?? npmStable) channels.stable = (gcsStable ?? npmStable)!;
  if (gcsLatest ?? npmLatest) channels.latest = (gcsLatest ?? npmLatest)!;
  if (npmNext) channels.next = npmNext;
  if (!Object.keys(channels).length) {
    return { channels, error: '无法获取 Claude 官方发布通道版本，请检查网络或代理后重试。' };
  }
  return { channels, error: null };
}

const ADAPTER_BY_PROVIDER = new Map(DISCOVERY_ADAPTERS.map((adapter) => [adapter.provider, adapter]));

export function providerDisplayLabel(provider: AgentProvider): string {
  return ADAPTER_BY_PROVIDER.get(provider)?.label ?? provider;
}

export function knownProviderPackages(provider: AgentProvider): readonly string[] {
  const adapter = ADAPTER_BY_PROVIDER.get(provider);
  return adapter ? [...adapter.packages] : [];
}

/** Extract the first SemVer-like token from arbitrary CLI text. */
export function extractSemver(text: string | null | undefined): string | null {
  return text?.match(/\bv?(\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9.-]{1,60})?(?:\+[A-Za-z0-9.-]{1,60})?)\b/)?.[1] ?? null;
}

function parseSemver(value: string) {
  const clean = extractSemver(value);
  if (!clean) return null;
  const [withoutBuild] = clean.split('+');
  const dashIndex = withoutBuild.indexOf('-');
  const core = dashIndex >= 0 ? withoutBuild.slice(0, dashIndex) : withoutBuild;
  const pre = dashIndex >= 0 ? withoutBuild.slice(dashIndex + 1) : '';
  const parts = core.split('.').map(Number);
  return { major: parts[0]!, minor: parts[1]!, patch: parts[2]!, prerelease: pre ? pre.split('.') : [] };
}

/** Standard SemVer 2.0 comparison: returns -1 if a < b, 0 if equal, 1 if a > b, null if incomparable. */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): -1 | 0 | 1 | null {
  if (!a || !b) return null;
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return null;
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const maxLen = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < maxLen; i++) {
    const lp = left.prerelease[i];
    const rp = right.prerelease[i];
    if (lp === undefined) return -1;
    if (rp === undefined) return 1;
    if (lp === rp) continue;
    const lNum = /^\d+$/.test(lp);
    const rNum = /^\d+$/.test(rp);
    if (lNum && rNum) {
      const diff = Number(lp) - Number(rp);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (lNum !== rNum) {
      return lNum ? -1 : 1;
    } else {
      return lp < rp ? -1 : 1;
    }
  }
  return 0;
}

export function normalizePathForKey(
  input: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  const forward = (input ?? '').trim().replaceAll('\\', '/').replace(/\/+$/, '');
  return platform === 'win32' ? forward.toLowerCase() : forward;
}

export function makeInstallationKey(
  nodeId: string,
  provider: AgentProvider,
  canonicalTarget: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const normalized = normalizePathForKey(canonicalTarget, platform) || '__default__';
  const digest = createHash('sha256')
    .update(`${nodeId}\0${provider}\0${normalized}`)
    .digest('hex')
    .slice(0, 16);
  return `${nodeId}:${provider}:${digest}`;
}

export function resolveCommandOnPath(commandName: string, platform: NodeJS.Platform): Promise<string | null> {
  return new Promise((resolve) => {
    const tool = platform === 'win32' ? 'where.exe' : 'which';
    execFile(tool, [commandName], { timeout: 5000, maxBuffer: 16384, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        if (error || !stdout) return resolve(null);
        const candidates = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (platform === 'win32') {
          const preferred = candidates.find((c) => /\.exe$/i.test(c)) ??
            candidates.find((c) => /\.(?:cmd|bat)$/i.test(c));
          if (preferred) return resolve(preferred);
        }
        resolve(candidates[0] ?? null);
      });
  });
}

async function fileExists(filename: string): Promise<boolean> {
  return fs.access(filename).then(() => true, () => false);
}

async function readJsonFile(filename: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = (await fs.readFile(filename, 'utf8')).replace(/^﻿/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function pathApi(entry: string) {
  return /^[a-z]:[\\/]|^\\\\/i.test(entry) ? path.win32 : path.posix;
}

export function installationEntry(executable: string | null, args: readonly string[]): string | null {
  return args[0] && /\.[cm]?js$/i.test(args[0]) && pathApi(args[0]).isAbsolute(args[0])
    ? args[0] : executable;
}

export function classifyRemoteInstallation(displayPath: string | null = null): InstallationClassification {
  return {
    owner: 'unknown', capability: 'unsupported', check_mode: 'none', package_name: null,
    install_dir: null, registry: null, dist_tag: null, display_path: displayPath, update_executable: null,
  };
}

export function publicRegistry(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash
      ? value.trim() : null;
  } catch {
    return null;
  }
}

async function inspectMinimaxInstallJson(entry: string, platform: NodeJS.Platform): Promise<InstallationClassification | null> {
  const paths = pathApi(entry);
  let cursor = paths.dirname(entry);
  for (let depth = 0; depth < 10; depth++) {
    const relative = paths.relative(cursor, entry).replaceAll('\\', '/');
    if (/^(?:mcode\.cmd|bin\/mcode|(?:releases\/[\w.-]+\/)?(?:lib\/)?node_modules\/@minimax-ai\/code\/cli\.js)$/i.test(relative)) {
      const json = await readJsonFile(paths.join(cursor, 'install.json'));
      if (json?.updateOwner === 'npm-prefix' && json.packageName === '@minimax-ai/code') {
        const shim = paths.join(cursor, platform === 'win32' ? 'mcode.cmd' : 'bin/mcode');
        const canUpdate = await fileExists(shim);
        const active = await minimaxCurrentScriptForRelease(entry, platform);
        return {
          owner: 'npm_prefix', package_name: json.packageName, install_dir: cursor,
          capability: canUpdate ? 'auto_update' : 'check_only', check_mode: 'npm_registry',
          display_path: active && await fileExists(active) ? active : entry,
          update_executable: canUpdate ? shim : null,
          registry: publicRegistry(json.registry),
          dist_tag: typeof json.distTag === 'string' ? json.distTag.trim() || null : null,
        };
      }
    }
    const parent = paths.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

async function isProviderSourceRepo(provider: AgentProvider, gitDir: string): Promise<boolean> {
  const paths = pathApi(gitDir);
  if (provider === 'dsh') {
    if (await fileExists(paths.join(gitDir, 'apps', 'cli'))) return true;
    const pkg = await readJsonFile(paths.join(gitDir, 'package.json'));
    const name = typeof pkg?.name === 'string' ? pkg.name : '';
    const scripts = pkg?.scripts as Record<string, unknown> | undefined;
    return name.startsWith('@deepseek-ai/') || typeof scripts?.['build:artifacts'] === 'string';
  }
  if (provider === 'zcode') {
    if (await fileExists(paths.join(gitDir, 'packages', 'cli'))) return true;
    const pkg = await readJsonFile(paths.join(gitDir, 'package.json'));
    const name = typeof pkg?.name === 'string' ? pkg.name : '';
    return /zcode/i.test(name);
  }
  return true;
}

async function findGitRoot(startDir: string): Promise<string | null> {
  const paths = pathApi(startDir);
  let cursor = startDir;
  while (paths.basename(cursor).toLowerCase() !== 'node_modules') {
    if (await fileExists(paths.join(cursor, '.git'))) return cursor;
    const parent = paths.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

export function isPackageOwner(owner: AgentUpdateOwner): boolean {
  return owner === 'npm_global' || owner === 'pnpm_global' || owner === 'bun_global' || owner === 'npm_local_dir';
}

export function isBrokenProbe(reason: string | null): boolean {
  return reason === 'EXECUTABLE_CHECK_FAILED' || reason === 'EXECUTABLE_NOT_FOUND' || reason === 'ENOENT';
}

function isBin(provider: AgentProvider, entry: string) {
  const bin = pathApi(entry).basename(entry).replace(/\.(?:cmd|bat|ps1|exe)$/i, '').toLowerCase();
  return ADAPTER_BY_PROVIDER.get(provider)?.binaries.includes(bin) ?? false;
}

function declaresDependency(project: Record<string, unknown>, pkg: string) {
  return ['dependencies', 'devDependencies', 'optionalDependencies'].some((key) => {
    const dependencies = project[key] as Record<string, unknown> | undefined;
    return typeof dependencies?.[pkg] === 'string';
  });
}

/** Derive the package tree from the entry, not the Node interpreter or an unrelated parent project. */
function packageLayout(entry: string, pkg: string, platform: NodeJS.Platform) {
  const paths = pathApi(entry);
  const normalized = normalizePathForKey(entry, platform);
  const marker = `/node_modules/${pkg}/`;
  const index = normalized.indexOf(marker);
  const bin = paths.dirname(entry);
  const base = index >= 0 ? entry.slice(0, index)
    : normalized.includes('/node_modules/.bin/') ? paths.dirname(paths.dirname(bin)) : bin;
  const root = base.replaceAll('\\', '/');
  const pnpm = /^(.*?\/(?:pnpm|pnpm-home)\/global)(?:\/[^/]+)?(?:\/node_modules\/.*)?$/i.exec(root);
  if (pnpm) return { owner: 'pnpm_global', dir: paths.normalize(pnpm[1]!), base } as const;
  if (/\/\.bun\/install\/global$/i.test(root)) return { owner: 'bun_global', dir: base, base } as const;
  if (/\/\.bun\/bin$/i.test(root)) {
    const dir = paths.join(paths.dirname(base), 'install', 'global');
    return { owner: 'bun_global', dir, base: dir } as const;
  }
  if (index < 0 && /\/(?:pnpm|pnpm-home)$/i.test(root)) {
    return { owner: 'pnpm_global', dir: paths.join(base, 'global'), base } as const;
  }
  if (index >= 0 && /\/lib$/i.test(root)) return { owner: 'npm_global', dir: paths.dirname(base), base } as const;
  if (/\/npm$/i.test(root)) return { owner: 'npm_global', dir: base, base } as const;
  return { owner: 'npm_local_dir', dir: base, base } as const;
}

async function inspectPackage(provider: AgentProvider, entry: string, platform: NodeJS.Platform) {
  const paths = pathApi(entry);
  const normalized = normalizePathForKey(entry, platform);
  for (const pkg of knownProviderPackages(provider)) {
    const direct = normalized.includes(`/node_modules/${pkg}/`);
    if (!direct && !isBin(provider, entry)) continue;
    const layout = packageLayout(entry, pkg, platform);
    let base = layout.base;
    if (layout.owner === 'pnpm_global' && !direct && paths.dirname(layout.dir) === base) {
      // A pnpm shim selects a specific global/<layout> tree; don't pick a sibling release.
      const shim = await readBoundedRegularText(entry, 32768).catch(() => null);
      const text = shim?.replaceAll('\\', '/') ?? '';
      const tree = /(?:\/|%~dp0)global\/(\d+)\/node_modules\/(?:\.pnpm\/([^/\s"']+)\/node_modules\/)?/i.exec(text);
      if (!tree || !text.includes(`/node_modules/${pkg}/`)) continue;
      base = paths.join(layout.dir, tree[1]!);
      if (tree[2] && tree[2] !== '..') base = paths.join(base, 'node_modules', '.pnpm', tree[2]);
    }
    const json = await readJsonFile(paths.join(base, 'node_modules', pkg, 'package.json'));
    if (json?.name !== pkg) continue;
    if (layout.owner === 'npm_local_dir' || layout.owner === 'npm_global') {
      const project = await readJsonFile(paths.join(base, 'package.json'));
      if (await fileExists(paths.join(base, '.git'))) continue;
      if (project && declaresDependency(project, pkg)) {
        return { owner: 'npm_local_dir' as const, package_name: pkg, install_dir: base };
      }
      if (layout.owner === 'npm_local_dir' || project) continue;
    }
    return { owner: layout.owner, package_name: pkg, install_dir: layout.dir };
  }
  return null;
}

/** A failed npm replacement may remove the package itself. Only reuse the original installation root. */
export async function resolveReinstallMeta(
  provider: AgentProvider, entryPath: string | null, meta: AgentUpdateLastKnownMeta,
  platform: NodeJS.Platform = process.platform,
): Promise<AgentUpdateLastKnownMeta | null> {
  const pkg = meta.package_name;
  if (!entryPath || !meta.install_dir || !pkg || !knownProviderPackages(provider).includes(pkg) || !isPackageOwner(meta.owner)) return null;
  const paths = pathApi(entryPath);
  const norm = (p: string) => normalizePathForKey(paths.normalize(p), platform);
  if (!paths.isAbsolute(entryPath) || (!norm(entryPath).includes(`/node_modules/${pkg}/`) && !isBin(provider, entryPath))) return null;
  let layout = packageLayout(paths.normalize(entryPath), pkg, platform);
  // A missing POSIX npm symlink no longer resolves into <prefix>/lib/node_modules.
  if (meta.owner === 'npm_local_dir' && norm(layout.base) === norm(meta.install_dir)) {
    layout = { owner: 'npm_local_dir', dir: meta.install_dir, base: meta.install_dir };
  } else if (meta.owner === 'npm_global' && norm(paths.dirname(entryPath)) === norm(paths.join(meta.install_dir, 'bin'))) {
    layout = { owner: 'npm_global', dir: meta.install_dir, base: paths.join(meta.install_dir, 'lib') };
  }
  // Previous npm_global records stored the entry's parent rather than the prefix.
  const legacy = !meta.verified && meta.owner === 'npm_global' && norm(meta.install_dir) === norm(paths.dirname(entryPath));
  if (meta.owner !== layout.owner || (!legacy && norm(meta.install_dir) !== norm(layout.dir))) return null;
  if (!(await fs.stat(layout.dir).catch(() => null))?.isDirectory()) return null;
  // Verified roots came from the resolved package entry. Don't redirect a repair into a replacement link.
  if (meta.verified && norm(await fs.realpath(layout.dir)) !== norm(layout.dir)) return null;
  if (await fileExists(paths.join(layout.base, '.git'))) return null;
  return { ...meta, registry: publicRegistry(meta.registry), install_dir: layout.dir };
}

export function standaloneCodexToolsRoot(entry: string | null, platform: NodeJS.Platform = process.platform): string | null {
  if (!entry) return null;
  const normalized = entry.replaceAll('\\', '/');
  if (!/\/Crossnode\/tools\/codex-cli-\d+\.\d+\.\d+(?:[-+][\w.-]+)?\/codex(?:\.exe)?$/i.test(normalized) || /\.partial\//i.test(normalized)) {
    return null;
  }
  const paths = platform === 'win32' ? path.win32 : path.posix;
  return paths.dirname(paths.dirname(entry));
}

const STANDARD_CHANNELS: readonly AgentUpdateChannel[] = ['stable', 'latest', 'next', 'alpha', 'beta'];

export function computeInstallationCapabilities(
  provider: AgentProvider,
  classification: Pick<InstallationClassification, 'owner' | 'capability' | 'package_name'>,
  channelVersions?: Record<string, string> | null,
): { supported_channels: AgentUpdateChannel[]; supports_version_pin: boolean } {
  if (classification.capability !== 'auto_update') {
    return { supported_channels: [], supports_version_pin: false };
  }
  if (provider === 'claude' && classification.owner === 'native_self_updater') {
    return { supported_channels: ['stable', 'latest', 'next'], supports_version_pin: true };
  }
  if (provider === 'grok' && classification.owner === 'native_self_updater') {
    return { supported_channels: ['stable', 'alpha'], supports_version_pin: true };
  }
  if (provider === 'codex' && classification.owner === 'standalone_versioned') {
    return { supported_channels: ['latest', 'alpha'], supports_version_pin: true };
  }
  if (provider === 'minimax' && classification.owner === 'npm_prefix') {
    const discovered = STANDARD_CHANNELS.filter((ch) => Boolean(channelVersions?.[ch]));
    return {
      supported_channels: discovered.length ? discovered : ['latest'],
      supports_version_pin: true,
    };
  }
  if (isPackageOwner(classification.owner)) {
    if (provider === 'claude') return { supported_channels: ['stable', 'latest', 'next'], supports_version_pin: true };
    if (provider === 'codex') return { supported_channels: ['latest', 'alpha'], supports_version_pin: true };
    const discovered = STANDARD_CHANNELS.filter((ch) => Boolean(channelVersions?.[ch]));
    return {
      supported_channels: discovered.length ? discovered : ['latest'],
      supports_version_pin: true,
    };
  }
  return { supported_channels: [], supports_version_pin: false };
}

export async function classifyLocalInstallation(options: {
  provider: AgentProvider;
  executable: string | null;
  executableArgs: readonly string[];
  resolvedPath: string | null;
  platform?: NodeJS.Platform;
  configDir?: string | null;
  homeDir?: string;
}): Promise<InstallationClassification> {
  const { provider, executableArgs } = options;
  const platform = options.platform ?? process.platform;
  const entry = installationEntry(options.resolvedPath ?? options.executable, executableArgs);
  const base = classifyRemoteInstallation(entry);
  if (!entry || !pathApi(entry).isAbsolute(entry)) return base;
  const paths = pathApi(entry);
  const real = await fs.realpath(entry).catch(() => entry);
  const normalized = real.replaceAll('\\', '/');
  const candidates = [entry.replaceAll('\\', '/'), normalized];
  if (candidates.some((p) => /\/openai\/codex\/bin\/|\/windowsapps\/|\.app\/contents\/|\/applications\/[^/]+\.app\//i.test(p))) {
    return { ...base, owner: 'desktop_managed', capability: 'managed_externally' };
  }
  if (candidates.some((p) => /\/(?:\.vscode|\.vscode-insiders|\.cursor|\.windsurf|\.antigravity)\/extensions\//i.test(p))) {
    return { ...base, owner: 'vscode_extension', capability: 'managed_externally' };
  }
  if (provider === 'codex' && /\/Crossnode\/tools\/codex-cli-\d+\.\d+\.\d+(?:[-+][\w.-]+)?\/codex(?:\.exe)?$/i.test(normalized) && !/\.partial\//i.test(normalized)) {
    return { ...base, owner: 'standalone_versioned', capability: 'auto_update', check_mode: 'npm_registry',
      package_name: '@openai/codex', install_dir: paths.dirname(real), dist_tag: 'latest' };
  }
  if (provider === 'minimax') {
    const prefix = await inspectMinimaxInstallJson(real, platform);
    if (prefix) return prefix;
  }
  if (/\/\.volta\/(?:tools\/image\/packages|bin)\//i.test(normalized)) return { ...base, owner: 'volta', capability: 'managed_externally' };
  if (/\/(?:opt\/homebrew|usr\/local)\/cellar\//i.test(normalized)) return { ...base, owner: 'homebrew', capability: 'managed_externally' };
  const pkg = await inspectPackage(provider, real, platform);
  if (pkg) return { ...base, ...pkg, capability: 'auto_update', check_mode: 'npm_registry' };
  if (!/\/node_modules\//i.test(normalized)) {
    let git = await findGitRoot(paths.dirname(real));
    if (!git && provider === 'zcode' && /\.cmd$/i.test(real)) {
      const repo = paths.join(paths.dirname(real), 'repo');
      if (await fileExists(paths.join(repo, '.git')) && /%~dp0repo[\\/]/i.test((await readBoundedRegularText(real, 32768).catch(() => null)) ?? '')) git = repo;
    }
    if (git && await isProviderSourceRepo(provider, git)) {
      const managedSource = provider === 'dsh' || provider === 'zcode';
      return {
        ...base,
        owner: 'source_checkout',
        capability: managedSource ? 'auto_update' : 'source_checkout',
        check_mode: 'git_source',
        install_dir: git,
      };
    }
  }
  if (executableArgs.length || /\/node_modules\/|\/(?:pnpm|pnpm-home|npm)\/[^/]+$|\/\.bun\/bin\/|\.[cm]?js$/i.test(normalized)) return base;
  const managed = provider === 'claude' ? managedClaudeInstallation(entry, platform) : undefined;
  const updateExecutable = managed?.stableExecutable ?? entry;
  if (!managed && (!isBin(provider, entry) || /\.(?:cmd|bat|ps1)$/i.test(entry))) return base;
  const plan = buildUpdateCommandPlan({ provider, owner: 'native_self_updater', executable: updateExecutable,
    packageName: null, installDir: null, registry: null, exactVersion: null, platform });
  if (!plan) return base;
  const distTag = provider === 'claude'
    ? await readClaudeUpdateChannel({ configDir: options.configDir, homeDir: options.homeDir, platform })
    : provider === 'antigravity'
      ? 'stable'
      : base.dist_tag;
  const checkMode = provider === 'grok'
    ? 'grok_cli_json'
    : provider === 'claude'
      ? 'claude_native_release'
      : provider === 'antigravity'
        ? 'antigravity_release'
        : provider === 'pi'
          ? 'npm_registry'
          : 'update_only';
  return { ...base, owner: 'native_self_updater', capability: 'auto_update',
    check_mode: checkMode,
    package_name: provider === 'pi' ? '@earendil-works/pi-coding-agent' : base.package_name,
    dist_tag: distTag,
    install_dir: managed?.installationRoot ?? paths.dirname(entry), update_executable: updateExecutable };
}

function managerExecutable(owner: AgentUpdateOwner, platform: NodeJS.Platform): string {
  if (owner === 'bun_global') return platform === 'win32' ? 'bun.exe' : 'bun';
  const manager = owner === 'pnpm_global' ? 'pnpm' : 'npm';
  return platform === 'win32' ? `${manager}.cmd` : manager;
}

export function buildRegistryCheckPlan(
  installation: Pick<InstallationClassification, 'owner' | 'package_name' | 'registry' | 'dist_tag' | 'install_dir'>,
  platform: NodeJS.Platform = process.platform,
): Pick<UpdateCommandPlan, 'executable' | 'args' | 'cwd'> | null {
  const { owner, package_name: pkg, registry, dist_tag: tag, install_dir: dir } = installation;
  if (!pkg) return null;
  const args = ['view', tag && tag !== 'latest' ? `${pkg}@${tag}` : pkg, 'version'];
  if (registry) args.push('--registry', registry);
  return { executable: managerExecutable(owner, platform), args, ...(owner === 'npm_local_dir' && dir ? { cwd: dir } : {}) };
}

/** Only server-inspected owners and provider packages may produce write commands. */
export function buildUpdateCommandPlan(options: {
  provider: AgentProvider;
  owner: AgentUpdateOwner;
  executable: string | null;
  updateExecutable?: string | null;
  packageName: string | null;
  installDir: string | null;
  registry: string | null;
  distTag?: string | null;
  targetChannel?: AgentUpdateChannel | null;
  exactVersion: string | null;
  reinstall?: boolean;
  platform?: NodeJS.Platform;
}): UpdateCommandPlan | null {
  const platform = options.platform ?? process.platform;
  const { owner, provider, packageName, exactVersion, installDir } = options;
  if (exactVersion !== null && (!exactVersion || exactVersion !== extractSemver(exactVersion))) return null;
  if (isPackageOwner(owner)) {
    if (!packageName || !knownProviderPackages(provider).includes(packageName) || !exactVersion) return null;
    if (owner === 'npm_local_dir' && !installDir) return null;
    const executable = managerExecutable(owner, platform);
    const spec = `${packageName}@${exactVersion}`;
    const args = owner === 'npm_local_dir' ? ['install', spec]
      : [owner === 'npm_global' ? 'install' : 'add', '-g', spec];
    if (owner === 'npm_global' && installDir) args.push('--prefix', installDir);
    if (owner === 'pnpm_global' && installDir) args.push('--global-dir', installDir);
    const displayCommand = `${executable} ${args.join(' ')}`;
    if (options.registry) args.push('--registry', options.registry);
    const extraEnv = (owner === 'npm_global' || owner === 'npm_local_dir') && packageName === '@anthropic-ai/claude-code'
      ? { npm_config_allow_scripts: packageName }
      : undefined;
    return { executable, args, ...(owner === 'npm_local_dir' && installDir ? { cwd: installDir } : {}),
      ...(extraEnv ? { extraEnv } : {}),
      displayCommand, targetVersion: exactVersion, inPlace: true };
  }
  const executable = options.updateExecutable ?? options.executable;
  if (!executable) return null;
  if (owner === 'npm_prefix' && provider === 'minimax') {
    if (!/^mcode(?:\.cmd)?$/i.test(pathApi(executable).basename(executable))) return null;
    return { executable, args: ['update'], displayCommand: 'mcode update', targetVersion: exactVersion, inPlace: false };
  }
  if (owner !== 'native_self_updater') return null;
  if (provider === 'grok') {
    const args = ['update'];
    const ch = options.targetChannel === 'stable' || options.targetChannel === 'alpha'
      ? options.targetChannel
      : options.distTag === 'stable' || options.distTag === 'alpha'
        ? options.distTag
        : null;
    if (ch) args.push(`--${ch}`);
    if (options.reinstall) args.push('--force-reinstall');
    if (exactVersion) args.push('--version', exactVersion);
    return { executable, args, displayCommand: `grok ${args.join(' ')}`, targetVersion: exactVersion, inPlace: true };
  }
  if (provider === 'antigravity') {
    return { executable, args: ['update'], stripEnvKeys: ['AGY_CLI_DISABLE_AUTO_UPDATE'],
      displayCommand: 'agy update', targetVersion: null, inPlace: true };
  }
  if (provider === 'claude') {
    const inPlace = !managedClaudeInstallation(executable, platform);
    if (exactVersion) {
      const args = options.reinstall ? ['install', '--force', exactVersion] : ['install', exactVersion];
      return { executable, args, stripEnvKeys: ['DISABLE_AUTOUPDATER'],
        displayCommand: `claude ${args.join(' ')}`, targetVersion: exactVersion, inPlace };
    }
    if (options.targetChannel === 'stable' || options.targetChannel === 'latest') {
      const args = options.reinstall
        ? ['install', '--force', options.targetChannel]
        : ['install', options.targetChannel];
      return { executable, args, stripEnvKeys: ['DISABLE_AUTOUPDATER'],
        displayCommand: `claude ${args.join(' ')}`, targetVersion: null, inPlace };
    }
    return { executable, args: ['update'], stripEnvKeys: ['DISABLE_AUTOUPDATER'],
      displayCommand: 'claude update', targetVersion: null, inPlace };
  }
  if (provider === 'pi') {
    return { executable, args: ['update', 'self', '--no-approve'], displayCommand: 'pi update self --no-approve',
      targetVersion: null, inPlace: true };
  }
  return null;
}

export function parseGrokUpdateCheckJson(stdout: string): {
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean | null;
} | null {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
    if ('error' in parsed) return null;
    const pickVersion = (...keys: string[]) => {
      for (const k of keys) {
        const v = parsed[k];
        if (typeof v === 'string' && v.trim()) return extractSemver(v);
      }
      return null;
    };
    const currentVersion = pickVersion('current_version', 'currentVersion', 'current', 'installed_version', 'installedVersion', 'installed');
    const latestVersion = pickVersion('latest_version', 'latestVersion', 'latest', 'available_version', 'target_version', 'version');
    let updateAvailable: boolean | null = null;
    for (const k of ['update_available', 'updateAvailable', 'has_update', 'hasUpdate', 'outdated']) {
      if (typeof parsed[k] === 'boolean') {
        updateAvailable = parsed[k] as boolean;
        break;
      }
    }
    if (updateAvailable === null && !currentVersion && !latestVersion) return null;
    if (updateAvailable === null && currentVersion && latestVersion) {
      updateAvailable = compareSemver(currentVersion, latestVersion) === -1;
    }
    return { currentVersion, latestVersion, updateAvailable };
  } catch {
    return null;
  }
}

export function parseGrokLeaderList(stdout: string, _stderr = '', exitCode: number | null = 0): { active: boolean; summary: string | null } {
  if (exitCode !== 0) return { active: false, summary: null };
  const active = stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) =>
    !/\b(?:inactive|stopped|dead|stale|not (?:running|active)|no running)\b/i.test(line) &&
    /\b(?:running|active)\b/i.test(line) && /\b(?:pid\s*[:=]?\s*[1-9]\d*|leader\.sock)\b|^[1-9]\d*\s/i.test(line));
  return { active: active.length > 0, summary: active.slice(0, 3).join('; ') || null };
}
