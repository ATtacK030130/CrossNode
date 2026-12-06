import { randomUUID } from 'node:crypto';
import type { SFTPWrapper } from 'ssh2';

export interface RemoteAttributes {
  uid: number;
  gid: number;
  mode: number;
  size: number;
}
export interface RemoteFiles {
  stat(path: string): Promise<RemoteAttributes | null>;
  mkdir(path: string): Promise<void>;
  read(path: string): Promise<Buffer>;
  write(path: string, bytes: Buffer): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  own(path: string, attrs: RemoteAttributes): Promise<void>;
}
export function sftpFiles(sftp: SFTPWrapper): RemoteFiles {
  return {
    stat: (path) =>
      new Promise((resolve, reject) =>
        sftp.lstat(path, (error, attrs) =>
          error
            ? Number((error as { code?: number }).code) === 2
              ? resolve(null)
              : reject(error)
            : resolve(attrs),
        ),
      ),
    mkdir: (path) =>
      new Promise((resolve, reject) =>
        sftp.mkdir(path, { mode: 0o700 }, (error) => (error ? reject(error) : resolve())),
      ),
    read: (path) =>
      new Promise((resolve, reject) =>
        sftp.readFile(path, (error, bytes) => (error ? reject(error) : resolve(bytes))),
      ),
    write: (path, bytes) =>
      new Promise((resolve, reject) =>
        sftp.writeFile(path, bytes, { mode: 0o600 }, (error) =>
          error ? reject(error) : resolve(),
        ),
      ),
    rename: (from, to) =>
      new Promise((resolve, reject) =>
        sftp.rename(from, to, (error) => (error ? reject(error) : resolve())),
      ),
    own: async (path, attrs) => {
      await new Promise<void>((resolve, reject) =>
        sftp.chown(path, attrs.uid, attrs.gid, (error) => (error ? reject(error) : resolve())),
      );
      await new Promise<void>((resolve, reject) =>
        sftp.chmod(path, 0o600, (error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

/** Retains originals before activation; rollback never deletes credentials belonging to the old connection. */
export class RemoteDeployment {
  readonly backup: string;
  private records: Array<{
    name: string;
    originalMoved: boolean;
    installed: boolean;
    bytes: Buffer;
  }> = [];
  private committed = false;
  constructor(privateIo: RemoteFiles, directory: string) {
    this.io = privateIo;
    if (!/^\/[a-zA-Z0-9_./-]+$/.test(directory) || directory.split('/').includes('..'))
      throw new Error('Invalid remote deployment directory');
    this.directory = directory;
    this.backup = directory + '/.deploy-' + randomUUID();
  }
  private io: RemoteFiles;
  private directory: string;
  async install(files: Record<string, Buffer | string>) {
    const dir = await this.io.stat(this.directory);
    if (!dir || (dir.mode & 0o170000) !== 0o040000)
      throw new Error('Remote runtime must be a real directory');
    await this.io.mkdir(this.backup);
    for (const [name, raw] of Object.entries(files)) {
      if (!/^[a-zA-Z0-9_.-]+$/.test(name) || name.startsWith('.'))
        throw new Error('Invalid runtime filename');
      const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const current = await this.io.stat(this.directory + '/' + name);
      if (current && ((current.mode & 0o170000) !== 0o100000 || current.size > 8 * 1024 * 1024))
        throw new Error('Remote runtime file must be an ordinary bounded file');
      const staged = this.backup + '/new-' + name;
      await this.io.write(staged, bytes);
      await this.io.own(staged, current ?? dir);
      const attrs = await this.io.stat(staged);
      if (
        !attrs ||
        attrs.uid !== (current ?? dir).uid ||
        attrs.gid !== (current ?? dir).gid ||
        (attrs.mode & 0o777) !== 0o600 ||
        !(await this.io.read(staged)).equals(bytes)
      )
        throw new Error('Staged runtime verification failed');
      this.records.push({ name, bytes, originalMoved: false, installed: false });
    }
    await this.record('prepared');
    for (const item of this.records) {
      const target = this.directory + '/' + item.name;
      if (await this.io.stat(target)) {
        await this.io.rename(target, this.backup + '/old-' + item.name);
        item.originalMoved = true;
        await this.record('installing');
      }
      await this.io.rename(this.backup + '/new-' + item.name, target);
      item.installed = true;
      await this.record('installing');
    }
    await this.record('installed');
  }
  async rollback() {
    if (this.committed) return;
    for (const item of [...this.records].reverse()) {
      const target = this.directory + '/' + item.name;
      if (item.installed) {
        if (!(await this.io.read(target)).equals(item.bytes))
          throw new Error(
            'Runtime changed during deployment; originals retained for explicit recovery',
          );
        await this.io.rename(target, this.backup + '/rejected-' + item.name);
        item.installed = false;
      }
      if (item.originalMoved) {
        await this.io.rename(this.backup + '/old-' + item.name, target);
        item.originalMoved = false;
      }
    }
    if (this.records.length) await this.record('rolled-back');
  }
  async commit() {
    await this.record('committed');
    this.committed = true;
  }
  private record(phase: string) {
    return this.io.write(
      this.backup + '/deployment.json',
      Buffer.from(
        JSON.stringify({
          phase,
          files: this.records.map(({ name, originalMoved, installed }) => ({
            name,
            originalMoved,
            installed,
          })),
        }),
      ),
    );
  }
}
