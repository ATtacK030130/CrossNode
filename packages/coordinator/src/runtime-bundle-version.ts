import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from '../../contracts/src/index.ts';
import { getProtectedArchive } from '../../platform/src/protected-runtime.ts';
import { toolCatalogVersion } from '../../agent-host/src/tool-catalog-version.ts';
import { RUNTIME_BUNDLE_FILES, LEGACY_RUNTIME_BUNDLE_FILES, CONTROL_SERVICE_BUNDLE_FILE } from './runtime-bundle-files.ts';

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const SORTED_RUNTIME_BUNDLE_FILES = [...RUNTIME_BUNDLE_FILES].sort() as Array<typeof RUNTIME_BUNDLE_FILES[number]>;

export interface RuntimeBundleSnapshot {
  readonly files: Record<string, Buffer>;
  readonly hashes: Record<string, string>;
  readonly sizes: Record<string, number>;
  readonly version: string;
  readonly controlVersion: string;
  readonly totalBytes: number;
}

export function snapshotFromBundleFiles(files: Record<string, Buffer>): RuntimeBundleSnapshot {
  const names = Object.keys(files).sort();
  const hashes: Record<string, string> = {};
  const sizes: Record<string, number> = {};
  let totalBytes = 0;
  for (const name of names) {
    const bytes = files[name]!;
    hashes[name] = digest(bytes);
    sizes[name] = bytes.length;
    totalBytes += bytes.length;
  }
  return {
    files,
    hashes,
    sizes,
    version: digest(JSON.stringify(hashes)),
    controlVersion: hashes[CONTROL_SERVICE_BUNDLE_FILE] ?? '',
    totalBytes,
  };
}

/** Reuse bytes and hashes while bundle metadata is unchanged; never read account or session data. */
export class RuntimeBundleVersion {
  private cache = new Map<string, { signature: string; digest: string; bytes: Buffer }>();
  private reading = new Map<string, { signature: string; promise: Promise<{ digest: string; bytes: Buffer }> }>();
  private directory: string;
  constructor(directory: string) {
    this.directory = directory;
  }

  async identity(): Promise<string> {
    const assets = await Promise.all(
      // A control-service upgrade must not evict a healthy conversation CLI.
      // The daemon has its own identity and can coexist with older bindings.
      LEGACY_RUNTIME_BUNDLE_FILES.map(async name => [name, await this.hash(name)]),
    );
    return 'sha256:' + digest(JSON.stringify({ tools: toolCatalogVersion, assets }));
  }

  /** The daemon identity is its own verified executable hash, not a version label. */
  controlIdentity(): Promise<string> {
    return this.hash(CONTROL_SERVICE_BUNDLE_FILE);
  }

  /** Complete deployment identity; deliberately separate from live CLI reuse identity. */
  async preparationIdentity(): Promise<string> {
    const hashes = Object.fromEntries(await Promise.all(SORTED_RUNTIME_BUNDLE_FILES.map(async name => [name, await this.hash(name)])));
    return digest(JSON.stringify(hashes));
  }

  /** Stat-validated snapshot sharing cached bytes and digests across bundle preparation,
   * control readiness, manifest publication and remote bundle verification. */
  async snapshot(): Promise<RuntimeBundleSnapshot> {
    const entries = await Promise.all(
      SORTED_RUNTIME_BUNDLE_FILES.map(async name => [name, await this.readAsset(name)] as const),
    );
    const files: Record<string, Buffer> = {};
    const hashes: Record<string, string> = {};
    const sizes: Record<string, number> = {};
    let totalBytes = 0;
    for (const [name, asset] of entries) {
      files[name] = asset.bytes;
      hashes[name] = asset.digest;
      sizes[name] = asset.bytes.length;
      totalBytes += asset.bytes.length;
    }
    return {
      files,
      hashes,
      sizes,
      version: digest(JSON.stringify(hashes)),
      controlVersion: hashes[CONTROL_SERVICE_BUNDLE_FILE] ?? '',
      totalBytes,
    };
  }

  private async hash(name: typeof RUNTIME_BUNDLE_FILES[number]): Promise<string> {
    return (await this.readAsset(name)).digest;
  }

  private async readAsset(name: typeof RUNTIME_BUNDLE_FILES[number]): Promise<{ digest: string; bytes: Buffer }> {
    const archive = await getProtectedArchive();
    if (archive) {
      const packKey = 'remote/' + name;
      const meta = archive.stat(packKey);
      if (!meta || meta.size > 32 * 1024 * 1024)
        fail('RUNTIME_BUNDLE_UNAVAILABLE', 'A required runtime bundle is unavailable. Rebuild the Agent runtime.');
      const sig = 'cnpk:' + meta.sha256 + ':' + meta.size;
      const cached = this.cache.get(name);
      if (cached?.signature === sig) return { digest: cached.digest, bytes: cached.bytes };
      const bytes = await archive.readEntry(packKey);
      const hash = digest(bytes);
      this.cache.set(name, { signature: sig, digest: hash, bytes });
      return { digest: hash, bytes };
    }
    const filename = path.join(this.directory, name);
    const signature = async () => {
      const stat = await fs.stat(filename, { bigint: true });
      if (!stat.isFile() || stat.size > 32n * 1024n * 1024n)
        fail('RUNTIME_BUNDLE_UNAVAILABLE', 'A required runtime bundle is unavailable. Rebuild the Agent runtime.');
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(':');
    };
    try {
      const before = await signature();
      const cached = this.cache.get(name);
      if (cached?.signature === before) return { digest: cached.digest, bytes: cached.bytes };
      const pending = this.reading.get(name);
      if (pending?.signature === before) return await pending.promise;
      // Only equal metadata snapshots share work; a rebuild gets its own
      // read and the same before/after validation as an unshared request.
      const promise = (async () => {
        const bytes = await fs.readFile(filename);
        if ((await signature()) !== before)
          fail('RUNTIME_BUNDLE_CHANGED', 'The Agent runtime is being updated. Retry this message after the build finishes.');
        const hash = digest(bytes);
        this.cache.set(name, { signature: before, digest: hash, bytes });
        return { digest: hash, bytes };
      })();
      const task = { signature: before, promise };
      this.reading.set(name, task);
      const release = () => { if (this.reading.get(name) === task) this.reading.delete(name); };
      void promise.then(release, release);
      return await promise;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        fail('RUNTIME_BUNDLE_UNAVAILABLE', 'A required runtime bundle is unavailable. Rebuild the Agent runtime.');
      throw error;
    }
  }
}
