import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fail, hostConfigSchema, type HostConfig } from '../packages/contracts/src/index.ts';
import { inside } from '../packages/p0-host/src/files.ts';
import { acquireHostLock, type HostLock } from '../packages/p0-host/src/lock.ts';
import { secureDirectory } from './fixture.ts';
import { applicationDataDirectory } from '../packages/platform/src/paths.ts';

export type InstalledStorageOptions = { dataRoot?: string; installRoot?: string };
type Pointer = { version: 1; config: string; state_dir: string; workspace_root: string; workspace_id: string; node_id: string };
const exists = async (name: string) => fs.lstat(name).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false; throw error;
});

/** Stable across versioned installation folders. dataRoot is a complete test/owner override. */
export function installedWorkbenchBase(options: InstalledStorageOptions = {}) {
  if (!options.dataRoot && process.platform === 'win32' && !process.env.LOCALAPPDATA)
    fail('INVALID_CONFIG', 'LOCALAPPDATA is required for installed workbench storage.');
  return path.resolve(options.dataRoot ?? path.join(applicationDataDirectory(), 'installed', 'stable'));
}
function installRoot(options: InstalledStorageOptions) {
  return path.resolve(options.installRoot ?? fileURLToPath(new URL('..', import.meta.url)));
}
function absolute(name: string) {
  if (!path.isAbsolute(name) || name.split(/[\\/]/).includes('..') ||
      (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(name) || /[\x00-\x1f:*?"<>|]/.test(name.slice(3)))))
    fail('INVALID_CONFIG', 'Installed storage requires an absolute local path.');
  return path.resolve(name);
}
/** Check every existing component, including junctions above the selected directory. */
async function checkPath(name: string, kind: 'file' | 'directory', allowMissing = false) {
  const resolved = absolute(name), root = path.parse(resolved).root;
  let current = root;
  const parts = path.relative(root, resolved).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) { if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return resolved; throw error; }
    const last = i === parts.length - 1;
    if (stat.isSymbolicLink() || (last && kind === 'file' ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()))
      fail('PATH_UNSUPPORTED', 'Installed workbench paths must not contain links or special files.');
  }
  if (path.relative(resolved, await fs.realpath(resolved)) !== '')
    fail('PATH_UNSUPPORTED', 'Installed workbench path changed through a link.');
  return resolved;
}
async function validateConfig(file: string, options: InstalledStorageOptions) {
  const filename = await checkPath(file, 'file');
  const config = hostConfigSchema.parse(JSON.parse(await fs.readFile(filename, 'utf8')));
  await validateLocations(config, options);
  if (inside(config.workspace.root, filename) || inside(installRoot(options), filename))
    fail('INVALID_CONFIG', 'Private host configuration must be outside the workspace and installation.');
  return config;
}
async function validateLocations(config: HostConfig, options: InstalledStorageOptions) {
  const state = await checkPath(config.state_dir, 'directory');
  const workspace = await checkPath(config.workspace.root, 'directory');
  const installation = installRoot(options);
  if (inside(workspace, state) || inside(state, workspace) || inside(installation, state) || inside(state, installation))
    fail('INVALID_CONFIG', 'Workbench state must be separate from its workspace and installation.');
}
function pointerFor(file: string, config: HostConfig): Pointer {
  return { version: 1, config: absolute(file), state_dir: config.state_dir,
    workspace_root: config.workspace.root, workspace_id: config.workspace.id, node_id: config.node_id };
}
async function selected(base: string, options: InstalledStorageOptions) {
  const pointerFile = path.join(base, 'installed-config.json');
  await checkPath(pointerFile, 'file');
  const pointer = JSON.parse(await fs.readFile(pointerFile, 'utf8')) as Pointer;
  const keys = ['version', 'config', 'state_dir', 'workspace_root', 'workspace_id', 'node_id'];
  if (!pointer || pointer.version !== 1 || Object.keys(pointer).length !== keys.length ||
      keys.slice(1).some(key => typeof (pointer as unknown as Record<string, unknown>)[key] !== 'string'))
    fail('INVALID_CONFIG', 'Installed workbench adoption pointer is invalid; recover it explicitly.');
  const config = await validateConfig(pointer.config, options);
  if (JSON.stringify(pointerFor(pointer.config, config)) !== JSON.stringify(Object.fromEntries(keys.map(key => [key, (pointer as unknown as Record<string, unknown>)[key]]))))
    fail('INVALID_CONFIG', 'Adopted workbench identity changed; recover the pointer explicitly.');
  return pointer.config;
}
async function publish(base: string, value: Pointer) {
  const destination = path.join(base, 'installed-config.json');
  if (await exists(destination)) fail('VERSION_CONFLICT', 'Installed workbench data already exists.');
  const temporary = path.join(base, 'installed-config.' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, destination);
  } finally { await fs.rm(temporary, { force: true }); }
}
async function controlled<T>(options: InstalledStorageOptions, action: (base: string) => Promise<T>) {
  const base = installedWorkbenchBase(options), installation = installRoot(options);
  if (inside(installation, base) || inside(base, installation))
    fail('INVALID_CONFIG', 'Installed workbench storage must be outside the installation.');
  await checkPath(base, 'directory', true);
  const control = base + '.control';
  await checkPath(control, 'directory', true);
  await fs.mkdir(control, { recursive: true, mode: 0o700 });
  await checkPath(control, 'directory');
  await secureDirectory(control);
  const lock = await acquireHostLock(control);
  try { return await action(base); } finally { await lock.close(); }
}

/** Never silently replace a broken selection or incomplete initialization with an empty workbench. */
export async function resolveInstalledWorkbenchConfig(options: InstalledStorageOptions = {}): Promise<string> {
  return controlled(options, async base => {
    let baseReady = false;
    if (await exists(base)) {
      await checkPath(base, 'directory');
      const entries = await fs.readdir(base);
      if (entries.length === 1 && entries[0] === 'webview') {
        // Earlier 0.1.0 packaged builds could pre-create `stable/webview` before the Host
        // initialized `stable/`. Reclaim only that cache-only directory so affected installs
        // recover cleanly while any real or incomplete storage still fails closed.
        const orphanedWebview = await checkPath(path.join(base, 'webview'), 'directory');
        await fs.rm(orphanedWebview, { recursive: true, force: true });
        baseReady = true;
      } else {
        return selected(base, options);
      }
    }
    if (!baseReady) await fs.mkdir(base, { mode: 0o700 });
    await secureDirectory(base);
    const workspace = path.join(base, 'project'), state = path.join(base, 'state');
    await fs.mkdir(workspace, { mode: 0o700 }); await fs.mkdir(state, { mode: 0o700 });
    const config = hostConfigSchema.parse({ protocol_version: '0.1', node_id: process.platform === 'linux' ? 'linux-local' : 'windows-local',
      workspace: { id: 'installed-project', root: workspace }, state_dir: state, port: 0,
      acknowledge_p0_limits: true, grants: [], command_profiles: [], command_slots: 2 });
    const file = path.join(base, 'host.json');
    await fs.writeFile(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await validateConfig(file, options);
    await publish(base, pointerFor(file, config));
    return file;
  });
}

/** Explicitly select an existing workbench in place; never copy credentials or rewrite evidence. */
export async function adoptInstalledWorkbenchConfig(file: string, options: InstalledStorageOptions = {}): Promise<string> {
  return controlled(options, async base => {
    if (await exists(base)) fail('VERSION_CONFLICT', 'Installed workbench data already exists; adoption cannot overwrite it.');
    const filename = absolute(file);
    const original = await validateConfig(filename, options);
    if (inside(original.workspace.root, base) || inside(base, original.workspace.root))
      fail('INVALID_CONFIG', 'The adoption pointer must be outside the existing workspace.');
    const originalBytes = await fs.readFile(filename);
    const locks: HostLock[] = [], directories = new Set<string>();
    const take = async (directory: string) => {
      const checked = await checkPath(directory, 'directory');
      const key = process.platform === 'win32' ? checked.toLowerCase() : checked;
      if (directories.has(key)) return;
      locks.push(await acquireHostLock(checked)); directories.add(key);
    };
    try {
      const application = path.join(original.state_dir, 'workbench-runtime');
      await checkPath(application, 'directory', true);
      await fs.mkdir(application, { recursive: true, mode: 0o700 });
      await take(application); await take(original.state_dir);
      const catalogue = path.join(original.state_dir, 'catalogue.sqlite');
      if (await exists(catalogue)) {
        await checkPath(catalogue, 'file');
        const db = new DatabaseSync(catalogue, { readOnly: true });
        try {
          if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").get()) {
            for (const row of db.prepare('SELECT config_json FROM projects').all()) {
              const project = hostConfigSchema.parse(JSON.parse(String(row.config_json)));
              await validateLocations(project, options); await take(project.state_dir);
            }
          }
        } finally { db.close(); }
      }
      if (!(await fs.readFile(filename)).equals(originalBytes)) fail('VERSION_CONFLICT', 'Source configuration changed during adoption.');
      await validateConfig(filename, options);
      await fs.mkdir(base, { mode: 0o700 }); await secureDirectory(base);
      await publish(base, pointerFor(filename, original));
      return filename;
    } finally { for (const lock of locks.reverse()) await lock.close(); }
  });
}
