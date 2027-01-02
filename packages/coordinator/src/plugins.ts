import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { z } from 'zod';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import type { Backend } from './backend.ts';
import { pluginIdSchema } from './plugin-contracts.ts';
import { PluginMarket } from './plugin-market.ts';
import { importPlugin } from './plugin-modules.ts';
import { pluginTemplate } from './plugin-template.ts';

const text = (max: number) => z.string().trim().max(max);
/** Unknown keys are kept: a plugin reads its own from `cn.manifest`. */
const manifestSchema = z.looseObject({
  id: text(64).optional(),
  name: text(200).optional(),
  version: text(100).optional(),
  description: text(2000).optional(),
  author: z.union([text(200), z.looseObject({ name: text(200) })]).optional(),
  homepage: text(2000).optional(),
  /** Entry files, relative to the plugin folder. The defaults need no declaration. */
  client: text(500).optional(),
  style: text(500).optional(),
  host: text(500).optional(),
});
export type PluginManifest = z.infer<typeof manifestSchema>;

type PluginRecord = {
  id: string;
  /** What the user typed. */
  source: string;
  kind: 'git' | 'folder';
  /** Only for folders, which are used in place. Git plugins live in `root/<id>`. */
  folder?: string;
  commit?: string;
  enabled: boolean;
  /** Set while host.mjs starts. Still set after a restart: the process died there. */
  starting?: boolean;
  installed_at: string;
  updated_at: string;
};

export type PluginInfo = {
  id: string;
  name: string;
  version: string | null;
  description: string | null;
  author: string | null;
  homepage: string | null;
  source: string;
  kind: 'git' | 'folder';
  path: string;
  commit: string | null;
  enabled: boolean;
  /** Changes whenever pages must load the plugin's files again. */
  revision: string;
  /** Same-origin addresses, or null when the plugin has no such file. */
  client: string | null;
  style: string | null;
  host: 'none' | 'stopped' | 'starting' | 'running' | 'failed';
  error: string | null;
  installed_at: string;
  updated_at: string;
};

export type PluginEvent = {
  source: 'system' | 'project';
  project_id?: string;
  sequence: number;
  kind: string;
  payload: unknown;
  created_at: string;
};
type Dispose = () => unknown;
type Handler = (params: unknown) => unknown;
type Listener = { kind: string; run: (event: PluginEvent) => unknown };
type Run = {
  id: string;
  state: 'starting' | 'running' | 'failed';
  active: boolean;
  /** Why it failed to start, or the first error it did not catch while running. */
  error: string | null;
  /** The last uncaught error that was logged. */
  logged: string | null;
  handlers: Map<string, Handler>;
  listeners: Set<Listener>;
  turnGuidance?: string;
  providesReplyImages?: boolean;
  disposers: Dispose[];
  stopped: Promise<never>;
  stop: (error: Error) => void;
};
type PluginFiles = { dir: string; manifest: PluginManifest; client: string | null; style: string | null; host: string | null };

const START_WAIT_MS = 15_000;
const STOP_WAIT_MS = 3_000;
const GIT_WAIT_MS = 5 * 60_000;
const EVENT_POLL_MS = 500;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 4000);
const details = (error: unknown) => error instanceof Error && error.stack ? error.stack.slice(0, 4000) : message(error);
const within = (work: Promise<unknown>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work.then(() => true),
    new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
  ]).finally(() => clearTimeout(timer));
};
const matches = (pattern: string, kind: string) =>
  pattern === '*' || pattern === kind || (pattern.endsWith('*') && kind.startsWith(pattern.slice(0, -1)));

/**
 * The plugin whose code is running. Everything it starts keeps this, so an error from its timer,
 * promise, socket or child process can be traced to it even when the stack never mentions it.
 */
const running = new AsyncLocalStorage<{ plugins: Plugins; run: Run }>();
const instances = new Set<Plugins>();
let guarded = false;
/** Without this, one uncaught error in a plugin ends Crossnode. Errors of Crossnode itself still do. */
function guardProcess() {
  if (guarded) return;
  guarded = true;
  // Node raises unhandled rejections here too.
  process.on('uncaughtException', (error) => {
    try {
      const store = running.getStore();
      if (store) return store.plugins.report(store.run, error);
      // Crossnode can also call into a plugin, for example a listener added through `cn.backend`.
      for (const plugins of instances) {
        const run = plugins.blame(error);
        if (run) return plugins.report(run, error);
      }
    } catch (failure) {
      console.error('[plugins]', failure);
    }
    // As Node does when nobody listens.
    if (process.listenerCount('uncaughtException') > 1) return;
    try { writeSync(2, `Uncaught ${inspect(error)}\n`); } catch { /* Nowhere left to write. */ }
    process.exit(1);
  });
}

/** `D:\x`, `/x` and `~/x` are folders; everything else is fetched with Git (including repository subdirectories). */
export function parsePluginSource(input: string):
  | { kind: 'folder'; path: string }
  | { kind: 'git'; url: string; ref?: string; subpath?: string } {
  const source = input.trim().replace(/^"(.*)"$/, '$1');
  if (/^~[\\/]/.test(source)) return { kind: 'folder', path: path.join(os.homedir(), source.slice(2)) };
  if (path.isAbsolute(source)) return { kind: 'folder', path: path.normalize(source) };

  const normalizeSubpath = (raw: string): string => {
    const clean = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
    const parts = clean.split('/');
    if (!clean || parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('-')))
      fail('PLUGIN_SOURCE_INVALID', `无效的仓库子目录路径：${raw}`);
    return parts.join('/');
  };

  // GitHub browser subdirectory URL: https://github.com/owner/repo/tree/<ref>/<subpath>
  const ghTree = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/tree\/([^/#?]+)\/([^#?]+?)\/?$/i.exec(source);
  if (ghTree) {
    const ref = decodeURIComponent(ghTree[3]!);
    if (ref.startsWith('-')) fail('PLUGIN_SOURCE_INVALID', '分支或标签名不能以 - 开头。');
    const subpath = normalizeSubpath(decodeURIComponent(ghTree[4]!));
    return { kind: 'git', url: `https://github.com/${ghTree[1]}/${ghTree[2]}.git`, ref, subpath };
  }

  // Optional `::subpath` suffix for generic Git URLs (e.g. file:///repo#branch::plugins/foo)
  const sep = source.indexOf('::');
  const mainPart = sep > 0 ? source.slice(0, sep) : source;
  const explicitSubpath = sep > 0 ? normalizeSubpath(source.slice(sep + 2)) : undefined;

  const at = mainPart.lastIndexOf('#');
  const url = at > 0 ? mainPart.slice(0, at) : mainPart;
  const ref = at > 0 ? mainPart.slice(at + 1) : '';
  if (ref.startsWith('-')) fail('PLUGIN_SOURCE_INVALID', '分支或标签名不能以 - 开头。');

  // GitHub shorthand: owner/repo or owner/repo/<subpath>
  if (!/^(https?|ssh|git|file):\/\//.test(url) && !/^[\w.-]+@[\w.-]+:/.test(url)) {
    const ghShort = /^([\w.-]+)\/([\w.-]+?)(?:\/(.+?))?\/?$/.exec(url);
    if (ghShort) {
      const repo = ghShort[2]!.replace(/\.git$/, '');
      const subpath = explicitSubpath ?? (ghShort[3] ? normalizeSubpath(ghShort[3]) : undefined);
      return {
        kind: 'git',
        url: `https://github.com/${ghShort[1]}/${repo}.git`,
        ...(ref ? { ref } : {}),
        ...(subpath ? { subpath } : {}),
      };
    }
    fail('PLUGIN_SOURCE_INVALID', '请填写 Git 地址、GitHub 的 owner/repo（可带子目录或 #分支），或本机文件夹的完整路径。');
  }

  return {
    kind: 'git',
    url,
    ...(ref ? { ref } : {}),
    ...(explicitSubpath ? { subpath: explicitSubpath } : {}),
  };
}

/**
 * User plugins. A plugin is trusted code chosen by the owner: `client.js` runs in the workbench
 * page and `host.mjs` in this process, both with everything Crossnode itself can do. What this
 * class adds is recovery, so a broken plugin can be seen, switched off and fixed.
 */
export class Plugins {
  readonly root: string;
  readonly dataRoot: string;
  /** Set by CROSSNODE_DISABLE_PLUGINS=1 for a start in which no plugin code runs. */
  readonly disabled: boolean;
  readonly market: PluginMarket;
  private readonly backend: Backend;
  private readonly records = new Map<string, PluginRecord>();
  private readonly runs = new Map<string, Run>();
  private readonly revisions = new Map<string, string>();
  private readonly closing = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private poll?: ReturnType<typeof setInterval>;
  private systemCursor = 0;
  private readonly projectCursors = new Map<string, number>();

  constructor(backend: Backend, stateDirectory: string, disabled = process.env.CROSSNODE_DISABLE_PLUGINS === '1') {
    this.backend = backend;
    this.disabled = disabled;
    this.market = new PluginMarket(backend);
    this.root = path.join(stateDirectory, 'plugins');
    this.dataRoot = path.join(stateDirectory, 'plugin-data');
    backend.db.exec('CREATE TABLE IF NOT EXISTS plugins(id TEXT PRIMARY KEY, record_json TEXT NOT NULL)');
    for (const row of backend.db.prepare('SELECT record_json FROM plugins ORDER BY rowid').all()) {
      const record = JSON.parse(String(row.record_json)) as PluginRecord;
      this.records.set(record.id, record);
    }
  }

  /** Whether pages may load plugin code; also decides the page's network policy. */
  get active(): boolean {
    return !this.disabled && [...this.records.values()].some((record) => record.enabled);
  }

  providesReplyImages(): boolean {
    return !this.disabled && [...this.runs.values()].some(run =>
      run.active && run.state === 'running' && this.records.get(run.id)?.enabled && run.providesReplyImages);
  }

  /** Only plain text from live, enabled plugin hosts. No callbacks in the turn path. */
  turnGuidance(): string {
    if (this.disabled) return '';
    let remaining = 1800;
    let result = '';
    for (const run of this.runs.values()) {
      if (!run.active || run.state !== 'running' || !this.records.get(run.id)?.enabled || !run.turnGuidance) continue;
      const block = '\n\n[Plugin guidance, subject to user instructions and current permissions]\n' +
        JSON.stringify({ plugin: run.id, guidance: run.turnGuidance });
      if (block.length > remaining) continue;
      result += block;
      remaining -= block.length;
    }
    return result;
  }

  /** Runs after the Host is up, so a slow or broken plugin never delays the workbench. */
  async start(): Promise<void> {
    if (this.disabled) return;
    // Messages to pages are of no use after a restart. The newest event stays: it holds the stream position.
    if (this.records.size) this.backend.db.exec(
      `DELETE FROM management_events WHERE kind='plugin.event' AND seq<(SELECT MAX(seq) FROM management_events)`);
    await this.serial(() => Promise.all([...this.records.values()].map(async (record) => {
      if (!record.enabled) return;
      if (record.starting) {
        this.save({ ...record, enabled: false, starting: false });
        this.runs.set(record.id, this.failedRun(record.id, '上次启动这个插件时 Crossnode 退出了，已先停用。修好后可以重新启用。'));
        this.changed(record.id);
        return;
      }
      await this.activate(record.id);
    })));
  }

  async list(): Promise<PluginInfo[]> {
    return Promise.all([...this.records.values()].map((record) => this.info(record)));
  }

  install(source: string): Promise<PluginInfo> {
    return this.serial(async () => {
      const parsed = parsePluginSource(source);
      const now = new Date().toISOString();
      if (parsed.kind === 'folder') {
        const folder = await fs.realpath(parsed.path).catch(() => fail('PLUGIN_SOURCE_INVALID', `找不到文件夹：${parsed.path}`));
        const { id } = await this.read(folder);
        this.assertNew(id);
        return this.add({ id, source, kind: 'folder', folder, enabled: true, installed_at: now, updated_at: now });
      }
      const { dir, commit } = await this.clone(parsed.url, parsed.ref, parsed.subpath);
      try {
        const { id } = await this.read(dir);
        this.assertNew(id);
        // Left behind only by an interrupted removal: no record owns it.
        await fs.rm(path.join(this.root, id), { recursive: true, force: true });
        await move(dir, path.join(this.root, id));
        return await this.add({ id, source, kind: 'git', commit, enabled: true, installed_at: now, updated_at: now });
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  create(input: { id: string; name?: string; directory?: string }): Promise<PluginInfo> {
    return this.serial(async () => {
      this.assertNew(input.id);
      const parent = input.directory ?? path.join(os.homedir(), 'CrossnodePlugins');
      if (!path.isAbsolute(parent)) fail('PLUGIN_SOURCE_INVALID', '请填写文件夹的完整路径。');
      const folder = path.join(parent, input.id);
      await fs.mkdir(parent, { recursive: true });
      await fs.mkdir(folder).catch((error: NodeJS.ErrnoException) =>
        fail('PLUGIN_FOLDER_EXISTS', error.code === 'EEXIST' ? `文件夹已存在：${folder}` : message(error)));
      for (const [name, content] of Object.entries(pluginTemplate(input.id, input.name ?? input.id)))
        await fs.writeFile(path.join(folder, name), content);
      const now = new Date().toISOString();
      return this.add({ id: input.id, source: folder, kind: 'folder', folder: await fs.realpath(folder),
        enabled: true, installed_at: now, updated_at: now });
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return this.serial(async () => {
      const record = this.record(id);
      if (enabled) await this.read(this.directory(record), id);
      await this.deactivate(id);
      this.save({ ...record, enabled, starting: false });
      if (enabled) await this.activate(id);
      return this.finish(id);
    });
  }

  /** Picks up edited files, including those host.mjs imports from the plugin folder. */
  reload(id: string): Promise<PluginInfo> {
    return this.serial(async () => {
      const record = this.record(id);
      await this.deactivate(id);
      if (record.enabled) await this.activate(id);
      return this.finish(id);
    });
  }

  async update(id: string): Promise<PluginInfo> {
    if (this.records.get(id)?.kind === 'folder') return this.reload(id);
    return this.serial(async () => {
      const record = this.record(id);
      const parsed = parsePluginSource(record.source);
      if (parsed.kind !== 'git') fail('PLUGIN_SOURCE_INVALID', '这个插件不是从 Git 安装的。');
      const next = await this.clone(parsed.url, parsed.ref, parsed.subpath);
      const current = this.directory(record);
      const previous = path.join(this.root, '.old-' + randomUUID());
      try {
        await this.read(next.dir, id);
        await this.deactivate(id);
        const had = await move(current, previous).then(() => true, (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        try {
          await move(next.dir, current);
        } catch (error) {
          if (had) await move(previous, current);
          throw error;
        }
        this.save({ ...record, commit: next.commit, starting: false, updated_at: new Date().toISOString() });
      } finally {
        if (record.enabled && !this.runs.has(id)) await this.activate(id);
        for (const dir of [next.dir, previous]) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
      return this.finish(id);
    });
  }

  /** A linked folder and the plugin's saved data are the user's own files and stay on disk. */
  remove(id: string): Promise<{ id: string; removed: true }> {
    return this.serial(async () => {
      const record = this.record(id);
      await this.deactivate(id);
      this.records.delete(id);
      this.revisions.delete(id);
      this.backend.db.prepare('DELETE FROM plugins WHERE id=?').run(id);
      this.changed(id);
      if (record.kind === 'git') await fs.rm(path.join(this.root, id), { recursive: true, force: true, maxRetries: 5 });
      return { id, removed: true as const };
    });
  }

  async call(id: string, method: string, params: unknown): Promise<unknown> {
    const record = this.record(id);
    const run = this.runs.get(id);
    if (!run || run.state === 'failed')
      fail('PLUGIN_NOT_RUNNING', run?.error ?? (record.enabled ? '这个插件没有 host.mjs，或还没有启动。' : '这个插件已停用。'));
    const handler = run.handlers.get(method);
    if (!handler) fail('PLUGIN_METHOD_NOT_FOUND', `插件 ${id} 没有注册方法 ${method}。`);
    try {
      // Switching the plugin off or closing Crossnode releases callers of a stuck handler.
      return (await Promise.race([Promise.resolve().then(() => this.inside(run, () => handler(params))), run.stopped])) ?? null;
    } catch (error) {
      if (error instanceof CrossnodeError) throw error;
      throw new CrossnodeError('PLUGIN_ERROR', message(error));
    }
  }

  /** Resolves a page request to a file inside an enabled plugin's folder. */
  file(id: string, relative: string): string {
    const record = this.records.get(id);
    if (!record?.enabled || this.disabled) fail('NOT_FOUND', 'Plugin is not enabled.');
    const dir = this.directory(record);
    const filename = path.resolve(dir, relative);
    const inside = path.relative(dir, filename);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) fail('NOT_FOUND', 'Plugin file not found.');
    return filename;
  }

  async close(): Promise<void> {
    this.closing.abort();
    await Promise.all([...this.runs.keys()].map((id) => this.deactivate(id)));
    clearInterval(this.poll);
    this.poll = undefined;
    instances.delete(this);
    await within(this.queue.catch(() => {}), STOP_WAIT_MS);
  }

  /* ---------- records and files ---------- */

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      try {
        if (this.closing.signal.aborted) fail('CANCELLED', 'Crossnode is closing.');
        return await work();
      } catch (error) {
        // These are raised before anything changed, or after it was put back.
        if (error instanceof CrossnodeError) markRequestRejected(error);
        throw error;
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }
  private record(id: string): PluginRecord {
    return this.records.get(id) ?? fail('NOT_FOUND', `没有安装插件 ${id}。`);
  }
  private assertNew(id: string) {
    if (this.records.has(id)) fail('PLUGIN_EXISTS', `已经安装了 id 为 ${id} 的插件，请先卸载，或在列表里更新它。`);
  }
  private directory(record: PluginRecord) {
    return record.folder ?? path.join(this.root, record.id);
  }
  private save(record: PluginRecord) {
    this.records.set(record.id, record);
    this.backend.db
      .prepare('INSERT INTO plugins(id,record_json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json')
      .run(record.id, JSON.stringify(record));
  }
  private async add(record: PluginRecord): Promise<PluginInfo> {
    this.save(record);
    await this.activate(record.id);
    return this.finish(record.id);
  }
  private finish(id: string): Promise<PluginInfo> {
    this.revisions.set(id, randomUUID().slice(0, 8));
    this.changed(id);
    return this.info(this.record(id));
  }
  private changed(id: string) {
    this.event('plugins.changed', { plugin_id: id });
  }
  private event(kind: string, payload: unknown) {
    if (this.closing.signal.aborted) return;
    this.backend.db
      .prepare('INSERT INTO management_events(kind,payload_json,created_at) VALUES(?,?,?)')
      .run(kind, JSON.stringify(payload), new Date().toISOString());
  }
  private async read(dir: string, expected?: string): Promise<PluginFiles & { id: string }> {
    const source = await fs.readFile(path.join(dir, 'plugin.json'), 'utf8').catch(() =>
      fail('PLUGIN_INVALID', `没有找到 plugin.json：${dir}`));
    let value: unknown;
    try { value = JSON.parse(source.replace(/^\uFEFF/, '')); }
    catch (error) { fail('PLUGIN_INVALID', 'plugin.json 不是有效的 JSON：' + message(error)); }
    const parsed = manifestSchema.safeParse(value);
    if (!parsed.success)
      fail('PLUGIN_INVALID', 'plugin.json 有误：' + parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('；'));
    const manifest = parsed.data;
    const { id } = manifest;
    if (!pluginIdSchema.safeParse(id).success)
      fail('PLUGIN_INVALID', 'plugin.json 需要 id，只能用小写字母、数字、- 和 _，最长 64 个字符。');
    if (expected && id !== expected) fail('PLUGIN_INVALID', `plugin.json 里的 id 变成了 ${id}，原来是 ${expected}。`);
    const entry = async (declared: string | undefined, fallback: string) => {
      const relative = (declared ?? fallback).replaceAll('\\', '/').replace(/^\.\//, '');
      const found = await fs.stat(path.join(dir, relative)).then((stat) => stat.isFile(), () => false);
      if (declared && !found) fail('PLUGIN_INVALID', `plugin.json 指定的文件不存在：${declared}`);
      return found ? relative : null;
    };
    return {
      id: id!, dir, manifest,
      client: await entry(manifest.client, 'client.js'),
      style: await entry(manifest.style, 'client.css'),
      host: await entry(manifest.host, 'host.mjs'),
    };
  }
  private async info(record: PluginRecord): Promise<PluginInfo> {
    const dir = this.directory(record);
    let files: PluginFiles | null = null;
    let problem: string | null = null;
    try { files = await this.read(dir, record.id); } catch (error) { problem = message(error); }
    const run = this.runs.get(record.id);
    const { manifest } = files ?? { manifest: {} as PluginManifest };
    let revision = this.revisions.get(record.id);
    if (!revision) this.revisions.set(record.id, (revision = randomUUID().slice(0, 8)));
    const url = (file: string | null | undefined) => file
      ? `/plugins/${record.id}/${revision}/${file.split('/').map(encodeURIComponent).join('/')}` : null;
    return {
      id: record.id,
      name: manifest.name || record.id,
      version: manifest.version ?? null,
      description: manifest.description ?? null,
      author: typeof manifest.author === 'object' ? manifest.author.name : manifest.author ?? null,
      homepage: manifest.homepage ?? null,
      source: record.source,
      kind: record.kind,
      path: dir,
      commit: record.commit ?? null,
      enabled: record.enabled && !this.disabled,
      revision,
      client: url(files?.client),
      style: url(files?.style),
      host: run?.state ?? (files?.host ? 'stopped' : 'none'),
      error: problem ?? run?.error ?? (this.disabled && record.enabled
        ? '这次启动设置了 CROSSNODE_DISABLE_PLUGINS=1，插件都没有运行。' : null),
      installed_at: record.installed_at,
      updated_at: record.updated_at,
    };
  }
  private async clone(url: string, ref?: string, subpath?: string): Promise<{ dir: string; commit: string }> {
    await fs.mkdir(this.root, { recursive: true });
    const dir = path.join(this.root, '.new-' + randomUUID());
    if (!subpath) {
      try {
        await this.git(['clone', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', url, dir], this.root);
        return { dir, commit: (await this.git(['rev-parse', 'HEAD'], dir)).trim() };
      } catch (error) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }
    const repoDir = path.join(this.root, '.sparse-' + randomUUID());
    try {
      const baseArgs = ['clone', '--depth', '1', '--no-checkout', ...(ref ? ['--branch', ref] : [])];
      if (/^(https?|ssh|git):\/\//i.test(url) || /^[\w.-]+@[\w.-]+:/.test(url)) {
        try {
          await this.git([...baseArgs, '--filter=blob:none', '--', url, repoDir], this.root);
        } catch {
          await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {});
          await this.git([...baseArgs, '--', url, repoDir], this.root);
        }
      } else {
        await this.git([...baseArgs, '--', url, repoDir], this.root);
      }
      await this.git(['sparse-checkout', 'init', '--cone'], repoDir);
      await this.git(['sparse-checkout', 'set', '--', subpath], repoDir);
      await this.git(['checkout'], repoDir);
      const commit = (await this.git(['rev-parse', 'HEAD'], repoDir)).trim();
      const target = path.resolve(repoDir, subpath);
      const repoResolved = path.resolve(repoDir);
      if (target !== repoResolved && !target.startsWith(repoResolved + path.sep))
        fail('PLUGIN_SOURCE_INVALID', `无效的仓库子目录路径：${subpath}`);
      const stat = await fs.stat(target).catch(() => null);
      if (!stat?.isDirectory())
        fail('PLUGIN_INVALID', `仓库中找不到插件子目录：${subpath}`);
      await move(target, dir);
      return { dir, commit };
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  private git(args: string[], cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const timeout = AbortSignal.timeout(GIT_WAIT_MS);
      const child = spawn('git', args, {
        cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        signal: AbortSignal.any([this.closing.signal, timeout]),
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      let output = '', errors = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors = (errors + chunk).slice(-4000); });
      child.once('error', (error: NodeJS.ErrnoException) => reject(new CrossnodeError('PLUGIN_DOWNLOAD_FAILED',
        error.code === 'ENOENT' ? '没有找到 git，请先安装 Git。'
          : timeout.aborted ? '下载超过 5 分钟，已停止。' : message(error))));
      child.once('close', (code) => code === 0 ? resolve(output)
        : reject(new CrossnodeError('PLUGIN_DOWNLOAD_FAILED', errors.trim() || `git 退出码 ${code}`)));
    });
  }

  /* ---------- host.mjs ---------- */

  /** Runs plugin code, so that whatever it leaves behind is known to be the plugin's. */
  private inside<T>(run: Run, work: () => T): T {
    return running.run({ plugins: this, run }, work);
  }
  /** The running plugin whose own files appear in the stack. */
  blame(error: unknown): Run | undefined {
    const stack = error instanceof Error ? String(error.stack) : '';
    return [...this.runs.values()].find(({ id }) => {
      const record = this.records.get(id);
      if (!record) return false;
      const dir = this.directory(record);
      return stack.includes(pathToFileURL(dir).href + '/') || stack.includes(dir + path.sep);
    });
  }
  /**
   * An error nothing in the plugin caught. Only that callback was cut short, so the plugin keeps
   * running. The list shows the first error until the plugin is loaded again: later ones often
   * follow from it, and announcing each would never end for a listener that fails on every event.
   */
  report(run: Run, error: unknown) {
    const text = details(error);
    // A timer can fail the same way every second.
    if (run.logged === text) return;
    run.logged = text;
    console.error(`[plugin ${run.id}]`, error);
    if (run.error !== null || this.runs.get(run.id) !== run) return;
    run.error = text;
    this.changed(run.id);
  }
  private newRun(id: string): Run {
    let stop!: (error: Error) => void;
    const stopped = new Promise<never>((_, reject) => { stop = reject; });
    stopped.catch(() => {});
    return { id, state: 'starting', active: true, error: null, logged: null, handlers: new Map(), listeners: new Set(), disposers: [], stopped, stop };
  }
  private failedRun(id: string, error: string): Run {
    return { ...this.newRun(id), state: 'failed', active: false, error };
  }
  private async activate(id: string): Promise<void> {
    if (this.disabled) return;
    let files: PluginFiles;
    try { files = await this.read(this.directory(this.record(id)), id); }
    catch { return; /* list() reports the same problem from the files themselves. */ }
    if (!files.host) return;
    const run = this.newRun(id);
    this.runs.set(id, run);
    this.save({ ...this.record(id), starting: true });
    instances.add(this);
    guardProcess();
    const started = this.inside(run, () => this.startHost(id, files, run)).then(() => { run.state = 'running'; }, async (error: unknown) => {
      run.error = details(error);
      run.state = 'failed';
      await this.dispose(run);
      console.error(`[plugin ${id}]`, error);
    }).finally(() => {
      const record = this.records.get(id);
      if (record && this.runs.get(id) === run) this.save({ ...record, starting: false });
    });
    // A plugin that is still starting keeps going; it only stops holding up everything else.
    if (!(await within(started, START_WAIT_MS))) void started.then(() => { if (run.active || run.error) this.changed(id); });
  }
  private async startHost(id: string, files: PluginFiles, run: Run) {
    const dataDir = path.join(this.dataRoot, id);
    await fs.mkdir(dataDir, { recursive: true });
    const module = await importPlugin(files.dir, files.host!, randomUUID());
    const setup = module.default ?? module.activate;
    if (typeof setup !== 'function') return;
    const cleanup: unknown = await setup(this.hostApi(id, files, dataDir, run));
    if (typeof cleanup !== 'function') return;
    run.disposers.push(cleanup as Dispose);
    if (!run.active) await this.dispose(run);
  }
  private hostApi(id: string, files: PluginFiles, dataDir: string, run: Run) {
    const { backend } = this;
    return {
      id,
      manifest: files.manifest,
      dir: files.dir,
      /** Survives updates and removal. */
      dataDir,
      /** The whole Host. Internal and unversioned: it can change in any Crossnode release. */
      backend,
      /** Any Crossnode RPC, exactly as the page calls it. */
      rpc: async (method: string, params: unknown = {}) =>
        // Crossnode's own work, which can go on long after this call, is not the plugin's.
        ((await running.exit(() => backend.invoke({ api_version: '1', request_id: randomUUID(), method, params }))) as { data: unknown }).data,
      /** Answers `cn.host(name, params)` from this plugin's client.js. */
      handle: (name: string, handler: Handler) => {
        run.handlers.set(name, handler);
        return () => { if (run.handlers.get(name) === handler) run.handlers.delete(name); };
      },
      /** Crossnode events by kind; `*` and `conversation.*` work too. */
      on: (kind: string, listener: Listener['run']) => {
        const entry = { kind, run: listener };
        if (run.active) run.listeners.add(entry);
        this.watchEvents();
        return () => { run.listeners.delete(entry); };
      },
      /** Reaches `cn.onHost(name, …)` in every open page. */
      emit: (name: string, payload: unknown = null) => this.event('plugin.event', { plugin_id: id, name, payload }),
      provideReplyImages: () => { if (run.active && files.client) run.providesReplyImages = true; },
      setTurnGuidance: (text: string | null) => {
        if (text !== null && (typeof text !== 'string' || text.length > 600)) throw new Error('Invalid plugin guidance');
        if (run.active) run.turnGuidance = text?.trim() || undefined;
      },
      onDispose: (dispose: Dispose) => { run.disposers.push(dispose); },
      log: (...values: unknown[]) => console.log(`[plugin ${id}]`, ...values),
    };
  }
  private async deactivate(id: string) {
    const run = this.runs.get(id);
    if (!run) return;
    this.runs.delete(id);
    const record = this.records.get(id);
    // Stopped on purpose while starting, which is not the crash that `starting` records.
    if (record?.starting) this.save({ ...record, starting: false });
    run.stop(new CrossnodeError('PLUGIN_NOT_RUNNING', '插件已停止。'));
    await this.dispose(run);
  }
  private async dispose(run: Run) {
    run.active = false;
    run.handlers.clear();
    run.listeners.clear();
    for (const dispose of run.disposers.splice(0).reverse())
      await within(Promise.resolve().then(() => this.inside(run, dispose)).catch((error: unknown) => console.error('[plugin]', error)), STOP_WAIT_MS);
  }

  /* ---------- events ---------- */

  private watchEvents() {
    if (this.poll || this.closing.signal.aborted) return;
    this.systemCursor = this.backend.eventState({ source: 'system' }).last_sequence;
    this.projectCursors.clear();
    for (const [id, host] of this.backend.hosts) if (!host.closed) this.projectCursors.set(id, this.projectEnd(id));
    // Shared by all plugins, not owned by the one that listens first.
    this.poll = running.exit(() => setInterval(() => this.deliverEvents(), EVENT_POLL_MS));
    this.poll.unref();
  }
  private projectEnd(id: string) {
    return this.backend.eventState({ source: 'project', project_id: id }).last_sequence;
  }
  private deliverEvents() {
    const listeners = [...this.runs.values()].flatMap((run) => [...run.listeners].map((listener) => ({ run, listener })));
    if (!listeners.length) {
      clearInterval(this.poll);
      this.poll = undefined;
      return;
    }
    const deliver = (event: PluginEvent) => {
      for (const { run, listener } of listeners) {
        if (!matches(listener.kind, event.kind)) continue;
        void Promise.resolve().then(() => this.inside(run, () => listener.run(event))).catch((error: unknown) => this.report(run, error));
      }
    };
    try {
      for (const event of this.backend.managementEvents(this.systemCursor, 200)) {
        this.systemCursor = event.sequence;
        deliver({ source: 'system', ...event });
      }
      for (const [id, host] of this.backend.hosts) {
        if (host.closed) { this.projectCursors.delete(id); continue; }
        const cursor = this.projectCursors.get(id);
        if (cursor === undefined) { this.projectCursors.set(id, this.projectEnd(id)); continue; }
        for (const event of host.store.localEvents(cursor, 200)) {
          this.projectCursors.set(id, event.sequence);
          deliver({ source: 'project', project_id: id, ...event });
        }
      }
    } catch (error) {
      // A project can close between the check and the read; the next round continues.
      if (!this.closing.signal.aborted) console.error('[plugins] events', error);
    }
  }
}

/** Windows virus scanners briefly hold freshly written files, which makes a rename fail. */
async function move(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.rename(from, to); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 9 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}
