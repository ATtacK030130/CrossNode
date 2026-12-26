import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import type { Backend } from './backend.ts';
import { pluginIdSchema } from './plugin-contracts.ts';

export const DEFAULT_PLUGIN_MARKET_SOURCE = 'ATtacK030130/CrossNode';
const DEFAULT_BRANCH = 'main';
const DEFAULT_PLUGINS_ROOT = 'plugins';
const DEFAULT_PREVIEW_FILE = 'PREVIEW.md';
const FETCH_TIMEOUT_MS = 15_000;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 1 * 1024 * 1024;
const MAX_ASSET_BYTES = 10 * 1024 * 1024;
const CACHE_TTL_MS = 60_000;
const MAX_ASSET_CACHE = 64;

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.avif': 'image/avif',
};

const shortText = (max: number) => z.string().trim().max(max);

const rawMarketPluginSchema = z.looseObject({
  id: pluginIdSchema,
  name: shortText(200).optional(),
  version: shortText(100).optional(),
  description: shortText(2000).optional(),
  author: z.union([shortText(200), z.looseObject({ name: shortText(200) })]).optional(),
  homepage: shortText(2000).optional(),
  icon: shortText(500).optional().nullable(),
  cover: shortText(500).optional().nullable(),
  screenshots: z.array(shortText(500)).max(12).optional(),
  tags: z.array(shortText(40)).max(12).optional(),
  preview: shortText(500).optional().nullable(),
  min_crossnode: shortText(50).optional().nullable(),
  path: shortText(500).optional(),
  install_source: shortText(2000).optional(),
  web_url: shortText(2000).optional().nullable(),
});

const rawMarketIndexSchema = z.looseObject({
  schema_version: z.number().int().optional(),
  repository: shortText(300).optional(),
  branch: shortText(200).optional(),
  plugins_root: shortText(300).optional(),
  plugins: z.array(rawMarketPluginSchema),
});

export type PluginMarketSourceInfo = {
  /** User-configured custom source, or null when using the built-in default. */
  source: string | null;
  default_source: string;
  effective_source: string;
};

export type PluginMarketEntry = {
  id: string;
  name: string;
  version: string | null;
  description: string | null;
  author: string | null;
  homepage: string | null;
  icon: string | null;
  icon_url: string | null;
  cover: string | null;
  cover_url: string | null;
  screenshots: string[];
  screenshot_urls: string[];
  tags: string[];
  preview: string;
  min_crossnode: string | null;
  path: string;
  install_source: string;
  web_url: string | null;
};

export type PluginMarketListResult = PluginMarketSourceInfo & {
  repository: string | null;
  branch: string | null;
  plugins: PluginMarketEntry[];
};

export type PluginMarketPreviewResult = {
  plugin: PluginMarketEntry;
  preview_file: string;
  markdown: string | null;
  preview_missing: boolean;
};

export type ParsedMarketSource =
  | { kind: 'folder'; path: string; display: string }
  | {
      kind: 'github';
      repository: string;
      branch: string;
      pluginsRoot: string;
      indexUrl: string;
      rawRootUrl: string;
      webRootUrl: string;
      display: string;
    }
  | {
      kind: 'http';
      indexUrl: string;
      baseUrl: string;
      display: string;
    };

function normalizeSafeSubpath(raw: string): string | null {
  const normalized = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  if (!normalized || /^[a-zA-Z]:/.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('-'))) return null;
  return parts.join('/');
}

function normalizeRelativeFile(raw: string): string | null {
  const normalized = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

function isRelativeImagePath(value: string): boolean {
  const trimmed = value.trim().replaceAll('\\', '/');
  if (!trimmed || /^(?:https?:|data:|blob:)/i.test(trimmed)) return false;
  const ext = path.extname(trimmed).toLowerCase();
  return ext in IMAGE_CONTENT_TYPES || trimmed.includes('/');
}

function encodePathSegments(relPath: string): string {
  return relPath.split('/').map(encodeURIComponent).join('/');
}

export function buildMarketAssetUrl(id: string, file: string, sourceOverride?: string): string {
  const params = new URLSearchParams({ id, file });
  if (sourceOverride) params.set('source', sourceOverride);
  return `/plugin-market/asset?${params.toString()}`;
}

export function parseMarketSource(input: string): ParsedMarketSource {
  const trimmed = input.trim().replace(/^"(.*)"$/, '$1');
  if (!trimmed) fail('PLUGIN_SOURCE_INVALID', '插件市场源地址不能为空。');

  if (/^~[\\/]/.test(trimmed)) {
    const resolved = path.join(os.homedir(), trimmed.slice(2));
    return { kind: 'folder', path: resolved, display: trimmed };
  }
  if (path.isAbsolute(trimmed)) {
    const resolved = path.normalize(trimmed);
    return { kind: 'folder', path: resolved, display: resolved };
  }

  // GitHub web URL: https://github.com/owner/repo[/tree/branch[/subdir]]
  const ghWeb = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/#?]+)(?:\/([^#?]+))?)?\/?(?:#([^?]+))?$/i.exec(trimmed);
  if (ghWeb) {
    const owner = ghWeb[1]!;
    const repo = ghWeb[2]!;
    const branch = (ghWeb[3] || ghWeb[5] || DEFAULT_BRANCH).trim();
    if (branch.startsWith('-')) fail('PLUGIN_SOURCE_INVALID', '分支或标签名不能以 - 开头。');
    const rawSub = ghWeb[4]?.replace(/\/+$/, '');
    const pluginsRoot = rawSub ? normalizeSafeSubpath(rawSub) : DEFAULT_PLUGINS_ROOT;
    if (rawSub && !pluginsRoot) fail('PLUGIN_SOURCE_INVALID', `无效的市场子目录：${rawSub}`);
    const repository = `${owner}/${repo}`;
    const root = pluginsRoot ?? DEFAULT_PLUGINS_ROOT;
    return {
      kind: 'github',
      repository,
      branch,
      pluginsRoot: root,
      indexUrl: `https://raw.githubusercontent.com/${repository}/${encodeURIComponent(branch)}/${encodePathSegments(root)}/index.json`,
      rawRootUrl: `https://raw.githubusercontent.com/${repository}/${encodeURIComponent(branch)}`,
      webRootUrl: `https://github.com/${repository}/tree/${encodeURIComponent(branch)}`,
      display: root === DEFAULT_PLUGINS_ROOT && branch === DEFAULT_BRANCH
        ? repository
        : `${repository}/${root}${branch !== DEFAULT_BRANCH ? '#' + branch : ''}`,
    };
  }

  // Direct HTTP(S) URL
  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      fail('PLUGIN_SOURCE_INVALID', '无效的 HTTP(S) 市场源地址。');
    }
    const cleanHref = parsedUrl.href.replace(/#.*$/, '');
    if (parsedUrl.pathname.toLowerCase().endsWith('.json')) {
      const baseUrl = new URL('.', cleanHref).href.replace(/\/+$/, '');
      return { kind: 'http', indexUrl: cleanHref, baseUrl, display: cleanHref };
    }
    const baseUrl = cleanHref.replace(/\/+$/, '');
    return { kind: 'http', indexUrl: `${baseUrl}/index.json`, baseUrl, display: baseUrl };
  }

  // GitHub shorthand: owner/repo[/subdir][#branch]
  const at = trimmed.lastIndexOf('#');
  const head = (at > 0 ? trimmed.slice(0, at) : trimmed).replace(/\/+$/, '');
  const ref = (at > 0 ? trimmed.slice(at + 1) : '').trim();
  if (ref.startsWith('-')) fail('PLUGIN_SOURCE_INVALID', '分支或标签名不能以 - 开头。');
  const parts = head.split('/');
  if (parts.length >= 2 && /^[\w.-]+$/.test(parts[0]!) && /^[\w.-]+$/.test(parts[1]!)) {
    const owner = parts[0]!;
    const repo = parts[1]!.replace(/\.git$/, '');
    const subParts = parts.slice(2);
    const pluginsRoot = subParts.length ? normalizeSafeSubpath(subParts.join('/')) : DEFAULT_PLUGINS_ROOT;
    if (subParts.length && !pluginsRoot) fail('PLUGIN_SOURCE_INVALID', `无效的市场子目录：${subParts.join('/')}`);
    const branch = ref || DEFAULT_BRANCH;
    const repository = `${owner}/${repo}`;
    const root = pluginsRoot ?? DEFAULT_PLUGINS_ROOT;
    return {
      kind: 'github',
      repository,
      branch,
      pluginsRoot: root,
      indexUrl: `https://raw.githubusercontent.com/${repository}/${encodeURIComponent(branch)}/${encodePathSegments(root)}/index.json`,
      rawRootUrl: `https://raw.githubusercontent.com/${repository}/${encodeURIComponent(branch)}`,
      webRootUrl: `https://github.com/${repository}/tree/${encodeURIComponent(branch)}`,
      display: root === DEFAULT_PLUGINS_ROOT && branch === DEFAULT_BRANCH
        ? repository
        : `${repository}/${root}${branch !== DEFAULT_BRANCH ? '#' + branch : ''}`,
    };
  }

  fail('PLUGIN_SOURCE_INVALID', '插件市场源请填写 GitHub 的 owner/repo（可带子目录或 #分支）、HTTP(S) 地址，或本机文件夹完整路径。');
}

async function fetchBounded(url: string, maxBytes: number): Promise<{ bytes: Buffer; contentType: string | null; status: number }> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': 'Crossnode' },
    });
  } catch (error) {
    throw new CrossnodeError(
      'PLUGIN_MARKET_FAILED',
      `无法连接插件市场源（${url}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (response.status === 404) return { bytes: Buffer.alloc(0), contentType: null, status: 404 };
  if (!response.ok) {
    throw new CrossnodeError('PLUGIN_MARKET_FAILED', `读取插件市场失败（HTTP ${response.status}）：${url}`);
  }
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > maxBytes) {
    throw new CrossnodeError('PLUGIN_MARKET_FAILED', `插件市场资源超过大小限制（${maxBytes} 字节）：${url}`);
  }
  const arrayBuffer = await response.arrayBuffer();
  const bytes = Buffer.from(arrayBuffer);
  if (bytes.length > maxBytes) {
    throw new CrossnodeError('PLUGIN_MARKET_FAILED', `插件市场资源超过大小限制（${maxBytes} 字节）：${url}`);
  }
  return { bytes, contentType: response.headers.get('content-type'), status: response.status };
}

type CachedList = {
  fetchedAt: number;
  result: PluginMarketListResult;
  /** Resolved base directory for folder sources, or URL resolvers for remote entries. */
  localDirs: Map<string, string>;
  remoteBases: Map<string, string>;
};

export class PluginMarket {
  private readonly backend: Backend;
  private readonly defaultSource: string;
  private readonly listCache = new Map<string, CachedList>();
  private readonly assetCache = new Map<string, { bytes: Buffer; contentType: string }>();

  constructor(backend: Backend, defaultSource = process.env.CROSSNODE_PLUGIN_MARKET_SOURCE?.trim() || DEFAULT_PLUGIN_MARKET_SOURCE) {
    this.backend = backend;
    this.defaultSource = defaultSource;
    backend.db.exec('CREATE TABLE IF NOT EXISTS plugin_market_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }

  getSource(): PluginMarketSourceInfo {
    const row = this.backend.db
      .prepare('SELECT value FROM plugin_market_settings WHERE key=?')
      .get('source') as { value?: string } | undefined;
    const saved = row?.value?.trim() || null;
    return {
      source: saved,
      default_source: this.defaultSource,
      effective_source: saved ?? this.defaultSource,
    };
  }

  setSource(raw: string | null | undefined): PluginMarketSourceInfo {
    const trimmed = raw?.trim() || null;
    if (trimmed) parseMarketSource(trimmed);
    if (trimmed) {
      this.backend.db
        .prepare('INSERT INTO plugin_market_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run('source', trimmed);
    } else {
      this.backend.db.prepare('DELETE FROM plugin_market_settings WHERE key=?').run('source');
    }
    this.listCache.clear();
    this.assetCache.clear();
    return this.getSource();
  }

  async list(options: { source?: string; refresh?: boolean } = {}): Promise<PluginMarketListResult> {
    const entry = await this.load(options.source, options.refresh);
    return entry.result;
  }

  async preview(options: { id: string; source?: string }): Promise<PluginMarketPreviewResult> {
    const loaded = await this.load(options.source, false);
    const plugin = loaded.result.plugins.find((item) => item.id === options.id);
    if (!plugin) fail('NOT_FOUND', `插件市场里没有找到 ${options.id}。`);

    const previewFile = normalizeRelativeFile(plugin.preview) ?? DEFAULT_PREVIEW_FILE;
    const localDir = loaded.localDirs.get(plugin.id);
    if (localDir) {
      const full = path.resolve(localDir, previewFile);
      const resolvedDir = path.resolve(localDir);
      if (full !== resolvedDir && !full.startsWith(resolvedDir + path.sep))
        fail('PLUGIN_INVALID', `无效的预览文件路径：${previewFile}`);
      const markdown = await fs.readFile(full, 'utf8').catch(() => null);
      if (markdown === null) {
        return { plugin, preview_file: previewFile, markdown: null, preview_missing: true };
      }
      return { plugin, preview_file: previewFile, markdown: markdown.replace(/^\uFEFF/, ''), preview_missing: false };
    }

    const remoteBase = loaded.remoteBases.get(plugin.id);
    if (!remoteBase) fail('PLUGIN_MARKET_FAILED', `无法解析插件 ${plugin.id} 的预览地址。`);
    const url = `${remoteBase}/${encodePathSegments(previewFile)}`;
    const fetched = await fetchBounded(url, MAX_PREVIEW_BYTES);
    if (fetched.status === 404) {
      return { plugin, preview_file: previewFile, markdown: null, preview_missing: true };
    }
    return {
      plugin,
      preview_file: previewFile,
      markdown: fetched.bytes.toString('utf8').replace(/^\uFEFF/, ''),
      preview_missing: false,
    };
  }

  async readAsset(options: { id: string; file: string; source?: string }): Promise<{ bytes: Buffer; contentType: string }> {
    const relative = normalizeRelativeFile(options.file);
    if (!relative) fail('NOT_FOUND', '无效的预览资源路径。');
    const ext = path.extname(relative).toLowerCase();
    const contentType = IMAGE_CONTENT_TYPES[ext];
    if (!contentType) fail('NOT_FOUND', '不支持的预览图片格式。');

    const sourceKey = options.source?.trim() || this.getSource().effective_source;
    const cacheKey = `${sourceKey}\0${options.id}\0${relative}`;
    const cached = this.assetCache.get(cacheKey);
    if (cached) return cached;

    const loaded = await this.load(options.source, false);
    const localDir = loaded.localDirs.get(options.id);
    if (localDir) {
      const full = path.resolve(localDir, relative);
      const resolvedDir = path.resolve(localDir);
      if (full !== resolvedDir && !full.startsWith(resolvedDir + path.sep))
        fail('NOT_FOUND', '预览图片路径超出了插件目录。');
      const bytes = await fs.readFile(full).catch(() => fail('NOT_FOUND', '找不到预览图片。'));
      if (bytes.length > MAX_ASSET_BYTES) fail('PLUGIN_MARKET_FAILED', '预览图片过大。');
      const item = { bytes, contentType };
      this.rememberAsset(cacheKey, item);
      return item;
    }

    const remoteBase = loaded.remoteBases.get(options.id);
    if (!remoteBase) fail('NOT_FOUND', `插件市场里没有找到 ${options.id}。`);
    const url = `${remoteBase}/${encodePathSegments(relative)}`;
    const fetched = await fetchBounded(url, MAX_ASSET_BYTES);
    if (fetched.status === 404) fail('NOT_FOUND', '找不到预览图片。');
    const item = { bytes: fetched.bytes, contentType };
    this.rememberAsset(cacheKey, item);
    return item;
  }

  private rememberAsset(key: string, value: { bytes: Buffer; contentType: string }) {
    if (this.assetCache.size >= MAX_ASSET_CACHE) {
      const oldest = this.assetCache.keys().next().value;
      if (oldest !== undefined) this.assetCache.delete(oldest);
    }
    this.assetCache.set(key, value);
  }

  private async load(sourceOverride?: string, refresh = false): Promise<CachedList> {
    const info = this.getSource();
    const override = sourceOverride?.trim() || undefined;
    const effective = override ?? info.effective_source;
    const parsed = parseMarketSource(effective);

    if (refresh) {
      this.listCache.delete(effective);
      this.assetCache.clear();
    } else {
      const existing = this.listCache.get(effective);
      if (existing && (parsed.kind !== 'folder' ? Date.now() - existing.fetchedAt < CACHE_TTL_MS : Date.now() - existing.fetchedAt < 3_000)) {
        return existing;
      }
    }

    const loaded = parsed.kind === 'folder'
      ? await this.loadFolder(parsed, info, override)
      : await this.loadRemote(parsed, info, override);
    this.listCache.set(effective, loaded);
    return loaded;
  }

  private async loadFolder(
    parsed: Extract<ParsedMarketSource, { kind: 'folder' }>,
    info: PluginMarketSourceInfo,
    override?: string,
  ): Promise<CachedList> {
    const rootDir = await fs.realpath(parsed.path).catch(() =>
      fail('PLUGIN_MARKET_FAILED', `找不到本地插件市场目录：${parsed.path}`));

    // Accept either a plugins/ folder containing index.json, a repo root containing plugins/index.json, or a plain folder of plugins.
    const directIndex = path.join(rootDir, 'index.json');
    const nestedIndex = path.join(rootDir, DEFAULT_PLUGINS_ROOT, 'index.json');
    let indexPath: string | null = null;
    let indexBase = rootDir;
    if (await fs.stat(directIndex).then((stat) => stat.isFile(), () => false)) {
      indexPath = directIndex;
      indexBase = rootDir;
    } else if (await fs.stat(nestedIndex).then((stat) => stat.isFile(), () => false)) {
      indexPath = nestedIndex;
      indexBase = rootDir;
    }

    const localDirs = new Map<string, string>();
    const plugins: PluginMarketEntry[] = [];
    let repository: string | null = null;
    let branch: string | null = null;

    if (indexPath) {
      const text = await fs.readFile(indexPath, 'utf8').catch((error) =>
        fail('PLUGIN_MARKET_FAILED', `读取本地市场索引失败：${error instanceof Error ? error.message : String(error)}`));
      const doc = this.parseIndexJson(text, indexPath);
      repository = doc.repository ?? null;
      branch = doc.branch ?? null;
      const indexDir = path.dirname(indexPath);

      for (const raw of doc.plugins) {
        const candidates = [
          raw.path ? path.resolve(indexBase, raw.path) : null,
          path.resolve(indexDir, raw.id),
          raw.path ? path.resolve(indexDir, raw.path) : null,
        ].filter((candidate): candidate is string => !!candidate);
        let pluginDir = candidates[0]!;
        for (const candidate of candidates) {
          if (await fs.stat(path.join(candidate, 'plugin.json')).then((stat) => stat.isFile(), () => false)) {
            pluginDir = candidate;
            break;
          }
        }
        localDirs.set(raw.id, pluginDir);
        plugins.push(this.normalizeEntry(raw, {
          installSource: pluginDir,
          webUrl: raw.web_url ?? null,
          sourceOverride: override,
        }));
      }
    } else {
      const scanDir = await fs.stat(path.join(rootDir, DEFAULT_PLUGINS_ROOT)).then((stat) => stat.isDirectory(), () => false)
        ? path.join(rootDir, DEFAULT_PLUGINS_ROOT)
        : rootDir;
      const entries = await fs.readdir(scanDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
        const pluginDir = path.join(scanDir, entry.name);
        const manifestRaw = await fs.readFile(path.join(pluginDir, 'plugin.json'), 'utf8').catch(() => null);
        if (!manifestRaw) continue;
        try {
          const parsedManifest = rawMarketPluginSchema.safeParse(JSON.parse(manifestRaw.replace(/^\uFEFF/, '')));
          if (!parsedManifest.success) continue;
          localDirs.set(parsedManifest.data.id, pluginDir);
          plugins.push(this.normalizeEntry(parsedManifest.data, {
            installSource: pluginDir,
            webUrl: null,
            sourceOverride: override,
          }));
        } catch {
          // Ignore malformed local directories when auto-discovering.
        }
      }
    }

    return {
      fetchedAt: Date.now(),
      result: {
        ...info,
        effective_source: override ?? info.effective_source,
        repository,
        branch,
        plugins,
      },
      localDirs,
      remoteBases: new Map(),
    };
  }

  private async loadRemote(
    parsed: Extract<ParsedMarketSource, { kind: 'github' | 'http' }>,
    info: PluginMarketSourceInfo,
    override?: string,
  ): Promise<CachedList> {
    const fetched = await fetchBounded(parsed.indexUrl, MAX_INDEX_BYTES);
    if (fetched.status === 404) {
      fail('PLUGIN_MARKET_FAILED', `找不到插件市场索引文件（${parsed.indexUrl}）。`);
    }
    const doc = this.parseIndexJson(fetched.bytes.toString('utf8'), parsed.indexUrl);
    const remoteBases = new Map<string, string>();
    const plugins: PluginMarketEntry[] = [];

    for (const raw of doc.plugins) {
      const rawRelPath = raw.path ? normalizeSafeSubpath(raw.path) : null;
      let remoteBase: string;
      let installSource: string;
      let webUrl: string | null = raw.web_url ?? null;

      if (parsed.kind === 'github') {
        const pluginRel = rawRelPath ?? `${parsed.pluginsRoot}/${raw.id}`;
        remoteBase = `${parsed.rawRootUrl}/${encodePathSegments(pluginRel)}`;
        const branchSuffix = parsed.branch !== DEFAULT_BRANCH ? `#${parsed.branch}` : '';
        installSource = raw.install_source?.trim() || `${parsed.repository}/${pluginRel}${branchSuffix}`;
        webUrl = webUrl ?? `${parsed.webRootUrl}/${encodePathSegments(pluginRel)}`;
      } else {
        const prefix = (doc.plugins_root ?? DEFAULT_PLUGINS_ROOT).replace(/^\/+|\/+$/g, '');
        const subRel = rawRelPath
          ? (prefix && rawRelPath.startsWith(prefix + '/') ? rawRelPath.slice(prefix.length + 1) : rawRelPath)
          : raw.id;
        remoteBase = `${parsed.baseUrl}/${encodePathSegments(subRel)}`;
        installSource = raw.install_source?.trim()
          || (doc.repository
            ? `${doc.repository}/${rawRelPath ?? `${prefix}/${raw.id}`}${doc.branch && doc.branch !== DEFAULT_BRANCH ? '#' + doc.branch : ''}`
            : `${remoteBase}`);
      }

      remoteBases.set(raw.id, remoteBase);
      plugins.push(this.normalizeEntry(raw, {
        installSource,
        webUrl,
        sourceOverride: override,
      }));
    }

    return {
      fetchedAt: Date.now(),
      result: {
        ...info,
        effective_source: override ?? info.effective_source,
        repository: parsed.kind === 'github' ? parsed.repository : doc.repository ?? null,
        branch: parsed.kind === 'github' ? parsed.branch : doc.branch ?? null,
        plugins,
      },
      localDirs: new Map(),
      remoteBases,
    };
  }

  private parseIndexJson(text: string, label: string): z.infer<typeof rawMarketIndexSchema> {
    let value: unknown;
    try {
      value = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
      fail('PLUGIN_MARKET_FAILED', `插件市场索引不是有效的 JSON（${label}）：${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = rawMarketIndexSchema.safeParse(value);
    if (!parsed.success) {
      fail('PLUGIN_MARKET_FAILED', `插件市场索引格式有误（${label}）：${parsed.error.issues.map((i) => i.message).join('；')}`);
    }
    return parsed.data;
  }

  private normalizeEntry(
    raw: z.infer<typeof rawMarketPluginSchema>,
    resolved: { installSource: string; webUrl: string | null; sourceOverride?: string },
  ): PluginMarketEntry {
    const screenshots = [...new Set((raw.screenshots ?? [])
      .map((item) => normalizeRelativeFile(item))
      .filter((item): item is string => !!item && path.extname(item).toLowerCase() in IMAGE_CONTENT_TYPES))];
    const rawCover = raw.cover ? normalizeRelativeFile(raw.cover) : null;
    const cover = (rawCover && path.extname(rawCover).toLowerCase() in IMAGE_CONTENT_TYPES ? rawCover : null)
      ?? screenshots[0]
      ?? null;
    const rawIcon = raw.icon?.trim() || null;
    const iconFile = rawIcon && isRelativeImagePath(rawIcon) ? normalizeRelativeFile(rawIcon) : null;
    const iconUrl = iconFile && path.extname(iconFile).toLowerCase() in IMAGE_CONTENT_TYPES
      ? buildMarketAssetUrl(raw.id, iconFile, resolved.sourceOverride)
      : null;
    const coverUrl = cover ? buildMarketAssetUrl(raw.id, cover, resolved.sourceOverride) : null;
    const screenshotUrls = screenshots.map((file) => buildMarketAssetUrl(raw.id, file, resolved.sourceOverride));
    const preview = (raw.preview ? normalizeRelativeFile(raw.preview) : null) ?? DEFAULT_PREVIEW_FILE;

    return {
      id: raw.id,
      name: raw.name?.trim() || raw.id,
      version: raw.version?.trim() || null,
      description: raw.description?.trim() || null,
      author: typeof raw.author === 'object' ? raw.author.name?.trim() || null : raw.author?.trim() || null,
      homepage: raw.homepage?.trim() || resolved.webUrl,
      icon: iconUrl ? null : rawIcon,
      icon_url: iconUrl,
      cover,
      cover_url: coverUrl,
      screenshots,
      screenshot_urls: screenshotUrls,
      tags: [...new Set((raw.tags ?? []).map((tag) => tag.trim()).filter(Boolean))],
      preview,
      min_crossnode: raw.min_crossnode?.trim() || null,
      path: raw.path?.trim() || `${DEFAULT_PLUGINS_ROOT}/${raw.id}`,
      install_source: resolved.installSource,
      web_url: resolved.webUrl,
    };
  }
}
