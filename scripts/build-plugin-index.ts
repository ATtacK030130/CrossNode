import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const DEFAULT_MARKET_REPO = 'ATtacK030130/CrossNode';
export const DEFAULT_MARKET_BRANCH = 'main';
export const DEFAULT_PLUGINS_ROOT = 'plugins';
export const DEFAULT_PREVIEW_FILE = 'PREVIEW.md';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif']);
const TABLE_START = '<!-- PLUGINS_TABLE_START -->';
const TABLE_END = '<!-- PLUGINS_TABLE_END -->';

const text = (max: number) => z.string().trim().min(1).max(max);
const marketManifestSchema = z.looseObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'id 只能用小写字母、数字、- 和 _，最长 64 个字符。'),
  name: text(200),
  version: text(100),
  description: text(2000),
  author: z.union([text(200), z.looseObject({ name: text(200) })]).optional(),
  homepage: text(2000).optional(),
  icon: text(500).optional(),
  cover: text(500).optional(),
  screenshots: z.array(text(500)).max(12).optional(),
  tags: z.array(text(40)).max(8).optional(),
  preview: text(500).optional(),
  min_crossnode: text(50).optional(),
  client: text(500).optional(),
  style: text(500).optional(),
  host: text(500).optional(),
});

export type PluginMarketIndexItem = {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string | null;
  homepage: string | null;
  icon: string | null;
  cover: string | null;
  screenshots: string[];
  tags: string[];
  preview: string;
  min_crossnode: string | null;
  path: string;
  install_source: string;
  web_url: string | null;
};

export type PluginMarketIndexDocument = {
  schema_version: 1;
  repository: string;
  branch: string;
  plugins_root: string;
  plugins: PluginMarketIndexItem[];
};

export function normalizePluginRelativePath(raw: string, label: string): string {
  const normalized = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized))
    throw new Error(`${label} 必须是插件目录内的相对路径：${raw}`);
  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..'))
    throw new Error(`${label} 包含非法路径片段：${raw}`);
  return normalized;
}

export function isRelativeImagePath(value: string): boolean {
  const normalized = value.trim().replaceAll('\\', '/');
  if (!normalized || /^(?:https?:|data:|blob:)/i.test(normalized)) return false;
  const ext = path.extname(normalized).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext) || normalized.includes('/');
}

async function assertFileInDir(rootDir: string, relativePath: string, label: string): Promise<string> {
  const normalized = normalizePluginRelativePath(relativePath, label);
  const full = path.resolve(rootDir, normalized);
  const rootResolved = path.resolve(rootDir);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep))
    throw new Error(`${label} 超出了插件目录：${relativePath}`);
  const stat = await fs.stat(full).catch(() => null);
  if (!stat?.isFile()) throw new Error(`${label} 文件不存在：${normalized}`);
  return normalized;
}

export async function buildPluginIndex(
  pluginsDir: string,
  options: { repository?: string; branch?: string; pluginsRoot?: string } = {},
): Promise<PluginMarketIndexDocument> {
  const repository = options.repository ?? DEFAULT_MARKET_REPO;
  const branch = options.branch ?? DEFAULT_MARKET_BRANCH;
  const pluginsRoot = (options.pluginsRoot ?? DEFAULT_PLUGINS_ROOT).replace(/^\/+|\/+$/g, '');
  const entries = await fs.readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
  const folders = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.startsWith('_'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const plugins: PluginMarketIndexItem[] = [];
  for (const folder of folders) {
    const dir = path.join(pluginsDir, folder);
    const manifestPath = path.join(dir, 'plugin.json');
    const raw = await fs.readFile(manifestPath, 'utf8').catch(() => {
      throw new Error(`plugins/${folder}: 缺少 plugin.json`);
    });
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`plugins/${folder}/plugin.json 不是合法 JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsed = marketManifestSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`).join('；');
      throw new Error(`plugins/${folder}/plugin.json 校验失败：${issues}`);
    }
    const manifest = parsed.data;
    if (manifest.id !== folder)
      throw new Error(`plugins/${folder}/plugin.json 的 id (${manifest.id}) 必须与目录名 (${folder}) 一致。`);

    const previewFile = await assertFileInDir(dir, manifest.preview ?? DEFAULT_PREVIEW_FILE, `plugins/${folder} 专门介绍文件`);
    const previewBody = (await fs.readFile(path.join(dir, previewFile), 'utf8')).trim();
    if (!previewBody) throw new Error(`plugins/${folder}/${previewFile} 不能为空。`);

    for (const [field, value] of [
      ['client', manifest.client],
      ['style', manifest.style],
      ['host', manifest.host],
    ] as const) {
      if (value) await assertFileInDir(dir, value, `plugins/${folder} 的 ${field}`);
    }

    const screenshots: string[] = [];
    for (const shot of manifest.screenshots ?? []) {
      const normalized = await assertFileInDir(dir, shot, `plugins/${folder} 的 screenshots`);
      if (!IMAGE_EXTENSIONS.has(path.extname(normalized).toLowerCase()))
        throw new Error(`plugins/${folder} 的截图不是支持的图片格式：${normalized}`);
      if (!screenshots.includes(normalized)) screenshots.push(normalized);
    }

    let cover: string | null = null;
    if (manifest.cover) {
      cover = await assertFileInDir(dir, manifest.cover, `plugins/${folder} 的 cover`);
      if (!IMAGE_EXTENSIONS.has(path.extname(cover).toLowerCase()))
        throw new Error(`plugins/${folder} 的封面图不是支持的图片格式：${cover}`);
    } else if (screenshots.length > 0) {
      cover = screenshots[0]!;
    }

    let icon: string | null = manifest.icon ?? null;
    if (icon && isRelativeImagePath(icon)) {
      icon = await assertFileInDir(dir, icon, `plugins/${folder} 的 icon`);
      if (!IMAGE_EXTENSIONS.has(path.extname(icon).toLowerCase()))
        throw new Error(`plugins/${folder} 的图标文件不是支持的图片格式：${icon}`);
    }

    const tags = [...new Set((manifest.tags ?? []).map((tag) => tag.trim()).filter(Boolean))];
    const relPath = pluginsRoot ? `${pluginsRoot}/${manifest.id}` : manifest.id;
    const refSuffix = branch && branch !== 'main' ? `#${branch}` : '';
    const installSource = `${repository}/${relPath}${refSuffix}`;
    const webUrl = `https://github.com/${repository}/tree/${encodeURIComponent(branch)}/${relPath}`;

    plugins.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      author: typeof manifest.author === 'object' ? manifest.author.name : manifest.author ?? null,
      homepage: manifest.homepage ?? webUrl,
      icon,
      cover,
      screenshots,
      tags,
      preview: previewFile,
      min_crossnode: manifest.min_crossnode ?? null,
      path: relPath,
      install_source: installSource,
      web_url: webUrl,
    });
  }

  return {
    schema_version: 1,
    repository,
    branch,
    plugins_root: pluginsRoot,
    plugins,
  };
}

function escapeCell(value: string): string {
  return value.replaceAll('|', '\\|').replace(/\r?\n/g, ' ').trim();
}

export function renderPluginsTable(index: PluginMarketIndexDocument): string {
  if (!index.plugins.length) return '暂未收录插件。欢迎按照下方规范提 PR 提交第一个插件！';
  const rows = [
    '| 插件 | 版本 | 简介 | 作者 | 安装地址 |',
    '| --- | --- | --- | --- | --- |',
    ...index.plugins.map((plugin) => {
      const link = `[${escapeCell(plugin.name)}](./${plugin.id}/${plugin.preview})`;
      const author = plugin.author ? escapeCell(plugin.author) : '-';
      return `| ${link} | \`${escapeCell(plugin.version)}\` | ${escapeCell(plugin.description)} | ${author} | \`${escapeCell(plugin.install_source)}\` |`;
    }),
  ];
  return rows.join('\n');
}

export function updatePluginsReadme(readmeContent: string, index: PluginMarketIndexDocument): string {
  const start = readmeContent.indexOf(TABLE_START);
  const end = readmeContent.indexOf(TABLE_END);
  if (start < 0 || end < 0 || end < start) return readmeContent;
  const before = readmeContent.slice(0, start + TABLE_START.length);
  const after = readmeContent.slice(end);
  return `${before}\n${renderPluginsTable(index)}\n${after}`;
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const dirIndex = args.indexOf('--dir');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pluginsDir = dirIndex >= 0 && args[dirIndex + 1] ? path.resolve(args[dirIndex + 1]!) : path.join(root, 'plugins');

  const index = await buildPluginIndex(pluginsDir);
  const serialized = JSON.stringify(index, null, 2) + '\n';
  const indexPath = path.join(pluginsDir, 'index.json');
  const readmePath = path.join(pluginsDir, 'README.md');
  const currentIndex = await fs.readFile(indexPath, 'utf8').catch(() => null);
  const currentReadme = await fs.readFile(readmePath, 'utf8').catch(() => null);
  const nextReadme = currentReadme !== null ? updatePluginsReadme(currentReadme, index) : null;

  if (checkOnly) {
    if (currentIndex !== serialized)
      throw new Error('plugins/index.json 已过期，请运行 npm run plugins:index 重新生成。');
    if (currentReadme !== null && nextReadme !== currentReadme)
      throw new Error('plugins/README.md 中的插件目录表已过期，请运行 npm run plugins:index 重新生成。');
    console.log(`Plugin marketplace index OK (${index.plugins.length} plugin(s)).`);
    return;
  }

  await fs.writeFile(indexPath, serialized, 'utf8');
  if (nextReadme !== null && nextReadme !== currentReadme)
    await fs.writeFile(readmePath, nextReadme, 'utf8');
  console.log(`Updated ${path.relative(root, indexPath)} (${index.plugins.length} plugin(s)).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
