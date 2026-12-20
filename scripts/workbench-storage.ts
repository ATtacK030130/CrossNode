import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fail, hostConfigSchema, type HostConfig } from '../packages/contracts/src/index.ts';
import { inside } from '../packages/p0-host/src/files.ts';
import { acquireHostLock, type HostLock } from '../packages/p0-host/src/lock.ts';
import { createFixture, secureDirectory } from './fixture.ts';
import { applicationDataDirectory } from '../packages/platform/src/paths.ts';
import { filesEqualStreaming, hashFileStreaming } from '../packages/platform/src/stream-hash.ts';

type Entry = { relative: string; hash: string };
type Journal = { version: 1; id: string; source: string; destination: string;
  phase: 'copying' | 'prepared' | 'committed'; files: Entry[]; stateDirectories: string[] };
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const exists = async (file: string) => fs.lstat(file).then(() => true, error => {
  if (error.code === 'ENOENT') return false; throw error;
});
const atomicJson = async (file: string, value: unknown) => {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try { await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {flag: 'wx', mode: 0o600}); await fs.rename(temporary, file); }
  finally { await fs.rm(temporary, {force:true}); }
};

export function defaultWorkbenchBase(sourceRoot: string, dataRoot?: string): string {
  const source = path.resolve(sourceRoot);
  const key = digest(process.platform === 'win32' ? source.toLowerCase() : source).slice(0, 24);
  const destination = path.join(dataRoot ?? path.join(applicationDataDirectory(), 'workbenches'), key);
  // Prior Linux source launches used ~/CrossnodeWorkstation. Preserve that
  // checkout's history in place, without migrating or overriding an XDG copy.
  if (process.platform === 'linux' && dataRoot === undefined && !existsSync(destination)) {
    const legacy = path.join(os.homedir(), 'CrossnodeWorkstation', 'workbenches', key);
    if (existsSync(legacy) || existsSync(legacy + '.migration/journal.json')) return legacy;
  }
  return destination;
}

async function realDirectory(directory: string) {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(directory, await fs.realpath(directory)) !== '')
    fail('PATH_UNSUPPORTED', 'Workbench storage must be a real directory.');
}
function remap(value: string, source: string, destination: string): string {
  return path.isAbsolute(value) && inside(source, value) ? path.join(destination, path.relative(source, value)) : value;
}
function mappedConfig(config: HostConfig, source: string, destination: string): HostConfig {
  return {...config, state_dir: remap(config.state_dir, source, destination),
    workspace: {...config.workspace, root: remap(config.workspace.root, source, destination)},
    command_profiles: config.command_profiles.map(profile => ({...profile,
      executable: remap(profile.executable, source, destination),
      args: profile.args.map(arg => remap(arg, source, destination)),
    }))};
}
function table(db: DatabaseSync, name: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function column(db: DatabaseSync, name: string, field: string) {
  return db.prepare('PRAGMA table_info(' + name + ')').all().some(row => row.name === field);
}
async function readConfig(file: string) {
  return hostConfigSchema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
}
function checkedPath(base: string, relative: string) {
  const target = path.resolve(base, relative);
  if (!relative || path.isAbsolute(relative) || !inside(base, target) || target === base)
    fail('INVALID_CONFIG', 'Invalid workbench migration path.');
  return target;
}

async function snapshot(source: string, stage: string, excluded: Set<string>): Promise<Entry[]> {
  const files: Entry[] = [];
  const copy = async (directory: string) => {
    for (const item of await fs.readdir(directory, {withFileTypes:true})) {
      const input = path.join(directory, item.name), relative = path.relative(source, input);
      if (excluded.has(input)) continue;
      const stat = await fs.lstat(input);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
        fail('PATH_UNSUPPORTED', 'Linked or special files cannot be relocated as workbench storage.');
      const output = checkedPath(stage, relative);
      if (stat.isDirectory()) { await fs.mkdir(output, {mode:0o700}); await copy(input); }
      else {
        await fs.copyFile(input, output, fs.constants.COPYFILE_EXCL);
        const compared = await filesEqualStreaming(input, output);
        if (!compared.equal || !compared.sha256) fail('STATE_UNKNOWN', 'Workbench storage changed while copying.');
        files.push({relative,hash:compared.sha256});
      }
    }
  };
  await copy(source);
  return files;
}

/** Rewrite only live locations. Signed requests, events, approvals and backup snapshots stay unchanged. */
async function relocateReferences(source: string, stage: string, destination: string, original: HostConfig) {
  const projectConfigs: HostConfig[] = [];
  const catalogue = path.join(remap(original.state_dir, source, stage), 'catalogue.sqlite');
  if (await exists(catalogue)) {
    const db = new DatabaseSync(catalogue);
    try {
      db.exec('BEGIN IMMEDIATE');
      if (table(db, 'projects')) for (const row of db.prepare('SELECT id,config_json FROM projects').all()) {
        const config = hostConfigSchema.parse(JSON.parse(String(row.config_json)));
        projectConfigs.push(config);
        db.prepare('UPDATE projects SET config_json=? WHERE id=?').run(JSON.stringify(mappedConfig(config, source, destination)), row.id);
      }
      if (table(db, 'agent_sessions') && column(db, 'agent_sessions', 'runtime_directory'))
        for (const row of db.prepare("SELECT id,runtime_directory FROM agent_sessions WHERE node_id='local' AND runtime_directory IS NOT NULL").all()) {
          const old = String(row.runtime_directory), next = remap(old, source, destination);
          if (old !== next) db.prepare('UPDATE agent_sessions SET runtime_directory=? WHERE id=?').run(next, row.id);
        }
      if (table(db, 'backups')) for (const row of db.prepare('SELECT id,directory FROM backups').all()) {
        const old = String(row.directory), next = remap(old, source, destination);
        if (old !== next) db.prepare('UPDATE backups SET directory=? WHERE id=?').run(next, row.id);
      }
      // This is a current root lookup for file-change previews, not a historical receipt.
      if (table(db, 'conversation_change_roots')) for (const row of db.prepare('SELECT project_id,root FROM conversation_change_roots').all()) {
        const old = String(row.root), next = remap(old, source, destination);
        if (old !== next) db.prepare('UPDATE conversation_change_roots SET root=? WHERE project_id=?').run(next, row.project_id);
      }
      db.exec('COMMIT');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { db.close(); }
  }
  if (!projectConfigs.some(config => config.workspace.id === original.workspace.id)) projectConfigs.push(original);
  for (const config of projectConfigs) {
    if (!inside(source, config.workspace.root)) continue;
    if (!inside(source, config.state_dir)) fail('INVALID_CONFIG', 'Cannot relocate a project bound to an external state directory.');
    const operations = path.join(remap(config.state_dir, source, stage), 'operations.sqlite');
    if (!await exists(operations)) continue;
    const root = await fs.stat(remap(config.workspace.root, source, stage));
    const db = new DatabaseSync(operations);
    try {
      if (table(db, 'metadata')) {
        db.prepare("UPDATE metadata SET value=? WHERE key='path'").run(remap(config.workspace.root, source, destination));
        db.prepare("UPDATE metadata SET value=? WHERE key='root'").run(`${root.dev}:${root.ino}`);
      }
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { db.close(); }
  }
  await atomicJson(path.join(stage, 'host.json'), mappedConfig(original, source, destination));
  const bridgeFile = path.join(stage, 'bridge.json');
  if (await exists(bridgeFile)) {
    const bridge = JSON.parse(await fs.readFile(bridgeFile, 'utf8'));
    for (const name of ['endpoint_file','token_file']) if (typeof bridge[name] === 'string') bridge[name] = remap(bridge[name], source, destination);
    await atomicJson(bridgeFile, bridge);
  }
}

async function cleanLegacy(journal: Journal, excluded: Set<string>) {
  const {source} = journal;
  // Keep old launchers from opening either history while legacy cleanup is incomplete.
  await atomicJson(path.join(source, 'host.json'), {storage_migration: 'in_progress'});
  for (const item of journal.files) {
    if (item.relative === 'host.json') continue;
    const filename = checkedPath(source, item.relative);
    if (!await exists(filename)) continue;
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || (await hashFileStreaming(filename)).sha256 !== item.hash)
      fail('STATE_UNKNOWN', 'Legacy workbench data changed after relocation; preserved for recovery.');
    await fs.unlink(filename);
  }
  const prune = async (directory: string) => {
    for (const item of await fs.readdir(directory, {withFileTypes:true})) {
      const filename = path.join(directory, item.name);
      if (item.isDirectory() && !item.isSymbolicLink()) await prune(filename);
      else if (filename !== path.join(source, 'host.json') && !excluded.has(filename))
        fail('STATE_UNKNOWN', 'Unexpected legacy workbench data remains after relocation.');
    }
    if (directory !== source) await fs.rmdir(directory).catch(error => {if (!['ENOTEMPTY','EEXIST'].includes(error.code)) throw error;});
  };
  await prune(source);
  // Only publish the compatible entry point once no legacy private data remains.
  await atomicJson(path.join(source, 'host.json'), await readConfig(path.join(journal.destination, 'host.json')));
}

/** Default application data lives outside development projects. Explicit --config never calls this helper. */
export async function resolveDefaultWorkbenchConfig(sourceRoot: string, options: {dataRoot?: string} = {}): Promise<string> {
  const source = path.join(path.resolve(sourceRoot), '.crossnode', 'workbench');
  const destination = path.resolve(defaultWorkbenchBase(sourceRoot, options.dataRoot));
  if (inside(path.resolve(sourceRoot), destination) || inside(destination, source))
    fail('INVALID_CONFIG', 'Default workbench data must stay outside the source project.');
  const control = destination + '.migration';
  const journalFile = path.join(control, 'journal.json'), stage = destination + '.staging';
  const configFile = path.join(destination, 'host.json');
  // The origin marker is published after a fresh fixture is complete (or with the
  // migrated directory). Do not bypass the lock for a partly created host.json.
  if (await exists(path.join(destination, '.storage-origin.json')) && !await exists(journalFile)) {
    await realDirectory(destination);
    return configFile;
  }
  await fs.mkdir(control, {recursive:true,mode:0o700});
  await realDirectory(control);
  await secureDirectory(control);
  const migrationLock = await acquireHostLock(control);
  const locks: HostLock[] = [], excluded = new Set<string>();
  let journal: Journal | undefined;
  try {
    if (await exists(journalFile)) {
      journal = JSON.parse(await fs.readFile(journalFile, 'utf8'));
      if (!journal || journal.version !== 1 || journal.source !== source || journal.destination !== destination ||
        !['copying','prepared','committed'].includes(journal.phase) || !Array.isArray(journal.files) || !Array.isArray(journal.stateDirectories))
        fail('INVALID_CONFIG', 'Workbench migration journal does not match this application.');
    } else if (await exists(configFile)) { await realDirectory(destination); return configFile; }
    else if (!await exists(path.join(source, 'host.json'))) {
      if (await exists(destination) || await exists(stage)) fail('STATE_UNKNOWN', 'Incomplete workbench storage requires recovery.');
      await createFixture(destination);
      await atomicJson(path.join(destination, '.storage-origin.json'), {version: 1, source});
      return configFile;
    }
    await realDirectory(source);
    const original = journal && await exists(path.join(control, 'original-host.json'))
      ? await readConfig(path.join(control, 'original-host.json')) : await readConfig(path.join(source, 'host.json'));
    if (!inside(source, original.state_dir) || !inside(source, original.workspace.root))
      fail('INVALID_CONFIG', 'Legacy default workbench configuration is not contained in its storage directory.');
    const lockDirectory = async (directory: string) => {
      if (excluded.has(path.join(directory, 'host.lock'))) return;
      await realDirectory(directory);
      locks.push(await acquireHostLock(directory));
      excluded.add(path.join(directory, 'host.lock'));
    };
    const application = path.join(original.state_dir, 'workbench-runtime');
    await fs.mkdir(application,{recursive:true,mode:0o700});
    await lockDirectory(application);
    await lockDirectory(original.state_dir);
    if (journal) for (const directory of journal.stateDirectories) {
      if (!path.isAbsolute(directory)) fail('INVALID_CONFIG', 'Invalid migration state directory.');
      await lockDirectory(directory);
    }
    const catalogue = path.join(original.state_dir, 'catalogue.sqlite');
    if (await exists(catalogue)) {
      const db = new DatabaseSync(catalogue,{readOnly:true});
      try {
        if (table(db,'projects')) for (const row of db.prepare('SELECT config_json FROM projects').all()) {
          const config = hostConfigSchema.parse(JSON.parse(String(row.config_json)));
          await lockDirectory(config.state_dir);
        }
      } finally {db.close();}
    }
    if (!journal) {
      journal = {version:1,id:randomUUID(),source,destination,phase:'copying',files:[],stateDirectories:[...excluded].map(file=>path.dirname(file))};
      await atomicJson(path.join(control, 'original-host.json'), original);
      await atomicJson(journalFile, journal);
    }
    if (await exists(destination)) {
      await realDirectory(destination);
      const receipt = JSON.parse(await fs.readFile(path.join(destination,'.storage-origin.json'),'utf8'));
      if (receipt.id !== journal.id || receipt.source !== source) fail('STATE_UNKNOWN','Migration destination belongs to another operation.');
      journal.phase = 'committed';
    } else {
      if (await exists(stage)) {
        await realDirectory(stage);
        // This exact staging path is owned by the validated journal; never remove a computed outside path.
        await fs.rm(stage,{recursive:true});
      }
      await fs.mkdir(stage,{mode:0o700}); await secureDirectory(stage);
      journal.files = await snapshot(source,stage,excluded);
      await relocateReferences(source,stage,destination,original);
      await atomicJson(path.join(stage,'.storage-origin.json'),{version:1,id:journal.id,source});
      journal.phase = 'prepared'; await atomicJson(journalFile,journal);
      await fs.rename(stage,destination);
      journal.phase = 'committed';
    }
    await atomicJson(journalFile,journal);
    await cleanLegacy(journal,excluded);
    await fs.unlink(journalFile);
    return configFile;
  } finally {
    for (const lock of locks.reverse()) await lock.close();
    await migrationLock.close();
  }
}
