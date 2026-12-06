import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { backup, type DatabaseSync } from 'node:sqlite';
import { openSqliteDatabase } from '../../platform/src/sqlite.ts';
import { z } from 'zod';
import { hash } from '../../p0-host/src/hash.ts';
import { Files, inside } from '../../p0-host/src/files.ts';
import { fail, hostConfigSchema, id } from '../../contracts/src/index.ts';
import type { HostConfig } from '../../contracts/src/index.ts';
import type { Host } from '../../p0-host/src/host.ts';
import { eventEpoch } from '../../p0-host/src/event-cursor.ts';
const manifestSchema = z.object({
  version: z.literal(1),
  id,
  primary: id,
  created_at: z.string(),
  contains_project_files: z.literal(false),
  contains_capability_secrets: z.literal(false),
  projects: z.array(z.object({ id, config: hostConfigSchema })),
  files: z.array(
    z.object({
      path: z
        .string()
        .regex(/^[a-zA-Z0-9_./-]+$/)
        .refine((s) => !s.split('/').includes('..') && !s.startsWith('/')),
      hash: z.string(),
      bytes: z.number().int().min(0),
    }),
  ),
});
export class Backups {
  db: DatabaseSync;
  stateDirectory: string;
  constructor(db: DatabaseSync, stateDirectory: string) {
    this.db = db;
    this.stateDirectory = stateDirectory;
    db.exec(
      'CREATE TABLE IF NOT EXISTS backups(id TEXT PRIMARY KEY,directory TEXT NOT NULL,manifest_hash TEXT NOT NULL,created_at TEXT NOT NULL)',
    );
  }
  list() {
    return this.db
      .prepare('SELECT id,manifest_hash,created_at FROM backups ORDER BY created_at DESC LIMIT 100')
      .all()
      .map((row) => ({
        id: String(row.id),
        manifest_hash: String(row.manifest_hash),
        created_at: String(row.created_at),
      }));
  }
  async create(primary: string, hosts: Host[], closedProjects: HostConfig[] = []) {
    if (hosts.some((h) => h.busy || h.commands.running.size || h.maintenance))
      fail('BUSY', 'Stop active operations before a state backup.');
    for (const host of hosts) host.maintenance = true;
    const backupId = 'backup_' + randomUUID(),
      directory = path.join(this.stateDirectory, 'backups', backupId),
      files: Array<{ path: string; hash: string; bytes: number }> = [];
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await backup(this.db, path.join(directory, 'catalogue.sqlite'));
      const record = async (relative: string) => {
        const bytes = await fs.readFile(path.join(directory, relative));
        files.push({ path: relative, hash: hash(bytes), bytes: bytes.length });
      };
      await record('catalogue.sqlite');
      const projects = [...hosts.map(host => ({ config: host.config, db: host.store.db })),
        ...closedProjects.map(config => ({ config, db: undefined }))];
      for (const project of projects) {
        const prefix = 'projects/' + project.config.workspace.id,
          destination = path.join(directory, prefix);
        await fs.mkdir(destination, { recursive: true, mode: 0o700 });
        // Retained projects are backed up without opening a Host, recovering
        // operations, listening on a port, or restoring their registration.
        const owned = project.db ? undefined : openSqliteDatabase(path.join(project.config.state_dir, 'operations.sqlite'), { profile: 'readonly' });
        try { await backup(project.db ?? owned!, path.join(destination, 'operations.sqlite')); }
        finally { owned?.close(); }
        await record(prefix + '/operations.sqlite');
        const artifacts = path.join(project.config.state_dir, 'artifacts');
        for (const entry of await fs.readdir(artifacts, { withFileTypes: true }).catch(() => [])) {
          if (!entry.isFile() || !/^artifact_[a-zA-Z0-9_-]+$/.test(entry.name))
            fail('PATH_UNSUPPORTED', 'Unexpected artifact entry in state.');
          await fs.mkdir(path.join(destination, 'artifacts'), { recursive: true, mode: 0o700 });
          await fs.copyFile(
            path.join(artifacts, entry.name),
            path.join(destination, 'artifacts', entry.name),
          );
          await record(prefix + '/artifacts/' + entry.name);
        }
      }
      const manifest = {
        version: 1 as const,
        id: backupId,
        primary,
        created_at: new Date().toISOString(),
        contains_project_files: false as const,
        contains_capability_secrets: false as const,
        projects: projects.map(({ config }) => ({ id: config.workspace.id, config })),
        files,
      };
      const bytes = Buffer.from(JSON.stringify(manifest, null, 2));
      await fs.writeFile(path.join(directory, 'manifest.json'), bytes, { mode: 0o600, flag: 'wx' });
      this.db
        .prepare('INSERT INTO backups VALUES(?,?,?,?)')
        .run(backupId, directory, hash(bytes), manifest.created_at);
      return {
        id: backupId,
        files: files.length,
        bytes: files.reduce((n, f) => n + f.bytes, 0),
        manifest_hash: hash(bytes),
        contains_project_files: false,
        contains_capability_secrets: false,
      };
    } finally {
      for (const host of hosts) host.maintenance = false;
    }
  }
  async restore(backupId: string, target: string) {
    const row = this.db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);
    if (!row) fail('NOT_FOUND', 'Backup not found.');
    if (!path.isAbsolute(target)) fail('INVALID_CONFIG', 'Restore destination must be absolute.');
    const source = String(row.directory),
      destination = path.resolve(target);
    await Files.open(path.dirname(destination));
    if (
      await fs.lstat(destination).then(
        () => true,
        () => false,
      )
    )
      fail('VERSION_CONFLICT', 'Restore destination must be a new directory.');
    const bytes = await fs.readFile(path.join(source, 'manifest.json'));
    if (hash(bytes) !== row.manifest_hash)
      fail('VERSION_CONFLICT', 'Backup manifest integrity check failed.');
    const manifest = manifestSchema.parse(JSON.parse(bytes.toString('utf8')));
    if (
      manifest.projects.some((p) =>
        [p.config.state_dir, p.config.workspace.root].some(
          (root) => inside(root, destination) || inside(destination, root),
        ),
      )
    )
      fail('SCOPE_DENIED', 'Restore into a separate directory outside live projects and state.');
    for (const file of manifest.files) {
      const saved = path.join(source, file.path);
      const stat = await fs.lstat(saved);
      if (!stat.isFile() || stat.isSymbolicLink() || hash(await fs.readFile(saved)) !== file.hash)
        fail('VERSION_CONFLICT', 'Backup file integrity check failed.');
    }
    await fs.mkdir(destination, { mode: 0o700 });
    // New local state stays private. Project source files are intentionally not restored.
    const { secureDirectory } = await import('../../../scripts/fixture.ts');
    await secureDirectory(destination);
    for (const file of manifest.files) {
      const to = path.join(destination, file.path);
      await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
      await fs.copyFile(path.join(source, file.path), to);
    }
    const primary = manifest.projects.find((p) => p.id === manifest.primary);
    if (!primary) fail('INVALID_CONFIG', 'Backup has no primary project.');
    const primaryState = path.join(destination, 'projects', primary.id);
    await fs.rename(
      path.join(destination, 'catalogue.sqlite'),
      path.join(primaryState, 'catalogue.sqlite'),
    );
    const catalogue = openSqliteDatabase(path.join(primaryState, 'catalogue.sqlite'), { profile: 'catalogue' });
    try {
      eventEpoch(catalogue, true);
      // Native runtimes are deliberately excluded from a state backup. Restored
      // records may retain IDs for history, but must never reopen the source copy.
      if (
        catalogue
          .prepare('PRAGMA table_info(agent_sessions)')
          .all()
          .some((column) => column.name === 'runtime_directory')
      )
        catalogue.exec('UPDATE agent_sessions SET runtime_directory=NULL');
      for (const project of manifest.projects) {
        const config = {
          ...project.config,
          port: 0,
          state_dir: path.join(destination, 'projects', project.id),
        };
        catalogue
          .prepare('UPDATE projects SET config_json=? WHERE id=?')
          .run(JSON.stringify(config), project.id);
        const store = openSqliteDatabase(path.join(config.state_dir, 'operations.sqlite'), { profile: 'ledger' });
        try {
          eventEpoch(store, true);
          for (const grant of config.grants)
            store.prepare('INSERT OR IGNORE INTO revoked VALUES(?)').run(grant.id);
        } finally {
          store.close();
        }
        if (project.id === primary.id)
          await fs.writeFile(path.join(destination, 'host.json'), JSON.stringify(config, null, 2), {
            mode: 0o600,
          });
      }
    } finally {
      catalogue.close();
    }
    return {
      restored: true,
      host_config: path.join(destination, 'host.json'),
      all_old_grants_revoked: true,
      projects_restored: false,
      started: false,
    };
  }
}
