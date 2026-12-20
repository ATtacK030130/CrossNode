import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { backup, type DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { openSqliteDatabase } from '../../platform/src/sqlite.ts';
import { hashFileStreaming } from '../../platform/src/stream-hash.ts';
import { CrossnodeError, publicError } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import { inside } from '../../p0-host/src/files.ts';
import { acquireHostLock, type HostLock } from '../../p0-host/src/lock.ts';

export const UPDATE_SCHEMA_VERSION = 1;
const markerName = 'update-schema.json';
const CHECKPOINT_ID_PATTERN = /^update_[A-Za-z0-9-]{1,120}(?:\.partial)?$/;
const SAFE_CAUSE_CODES = new Set([
  'ERR_FS_FILE_TOO_LARGE',
  'ENOSPC',
  'EACCES',
  'EPERM',
  'EBUSY',
  'EIO',
  'ENOENT',
  'ENOTEMPTY',
  'EEXIST',
  'EMFILE',
  'ENFILE',
  'EINVAL',
  'EROFS',
  'SQLITE_FULL',
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'SQLITE_IOERR',
  'SQLITE_CORRUPT',
  'SQLITE_READONLY',
]);

export type UpdateBlocker = { code: string; count: number; message: string };
export type UpdateTarget = { version: string; schema_version: number };
export type UpdateCleanupStatus = 'not_needed' | 'pending' | 'removed' | 'failed';
export type UpdateErrorStage = 'blockers' | 'backup' | 'checksum' | 'manifest' | 'publish' | 'release';
export type UpdateRetryHint = 'retry_now' | 'free_disk_space' | 'close_other_host' | 'await_fix' | 'report';
export type UpdateCleanupReport = {
  status: UpdateCleanupStatus;
  code?: string;
  residual_paths?: string[];
  residual_bytes?: number;
  cause_code?: string;
};
export type UpdateErrorDetails = {
  stage?: UpdateErrorStage;
  cause_code?: string;
  checkpoint_id?: string;
  database_kind?: 'catalogue' | 'project';
  project_id?: string;
  retryable?: boolean;
  retry_hint?: UpdateRetryHint;
  cleanup?: UpdateCleanupReport;
};
export type UpdatePreparationProgress = {
  attempt_id: string;
  stage: 'blockers' | 'backup' | 'checksum' | 'manifest' | 'publish' | 'cleanup';
  db_kind?: 'catalogue' | 'project';
  db_index?: number;
  db_count?: number;
  bytes_done?: number;
  bytes_total?: number;
  indeterminate?: boolean;
};
export type UpdateOrphanCheckpoint = {
  id: string;
  path: string;
  bytes?: number;
  created_at?: number | null;
  reason: 'missing_manifest' | 'abandoned_staging' | 'unverified';
};
type ProjectDatabase = {
  id: string;
  state_dir: string;
  database?: DatabaseSync;
  binding?: { node_id: string; workspace_root: string };
};
export type UpdatePrepareResult =
  | { ready: false; blockers: UpdateBlocker[] }
  | { ready: true; checkpoint_id: string; expires_at: number };

export interface UpdatePrepareOptions {
  attemptId?: string;
  onProgress?: (progress: UpdatePreparationProgress) => void;
}

const updateCleanupSchema = z.object({
  status: z.enum(['not_needed', 'pending', 'removed', 'failed']),
  code: z.string().min(1).max(80).optional(),
  residual_paths: z.array(z.string().min(1).max(1024)).max(16).optional(),
  residual_bytes: z.number().int().min(0).optional(),
  cause_code: z.string().min(1).max(80).optional(),
}).strict();

const updateErrorDetailsSchema = z.object({
  stage: z.enum(['blockers', 'backup', 'checksum', 'manifest', 'publish', 'release']).optional(),
  cause_code: z.string().min(1).max(80).optional(),
  checkpoint_id: z.string().min(1).max(160).optional(),
  database_kind: z.enum(['catalogue', 'project']).optional(),
  project_id: z.string().min(1).max(100).optional(),
  retryable: z.boolean().optional(),
  retry_hint: z.enum(['retry_now', 'free_disk_space', 'close_other_host', 'await_fix', 'report']).optional(),
  cleanup: updateCleanupSchema.optional(),
}).strict();

export class UpdatePreparationError extends CrossnodeError {
  readonly details: UpdateErrorDetails;
  constructor(code: string, message: string, details: UpdateErrorDetails = {}) {
    super(code, message);
    this.details = details;
  }
}

function extractSafeCauseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const raw = (error as { code?: unknown }).code;
  if (typeof raw === 'string' && SAFE_CAUSE_CODES.has(raw)) return raw;
  const errstr = (error as { errstr?: unknown }).errstr;
  if (typeof errstr === 'string' && SAFE_CAUSE_CODES.has(errstr)) return errstr;
  return undefined;
}

function retryGuidance(causeCode?: string): { retryable: boolean; retry_hint: UpdateRetryHint } {
  if (causeCode === 'ENOSPC') return { retryable: true, retry_hint: 'free_disk_space' };
  if (causeCode === 'EBUSY' || causeCode === 'SQLITE_BUSY' || causeCode === 'SQLITE_LOCKED')
    return { retryable: true, retry_hint: 'close_other_host' };
  if (causeCode === 'ERR_FS_FILE_TOO_LARGE') return { retryable: false, retry_hint: 'await_fix' };
  if (causeCode === 'EACCES' || causeCode === 'EPERM' || causeCode === 'EROFS')
    return { retryable: false, retry_hint: 'report' };
  return { retryable: true, retry_hint: 'retry_now' };
}

/** Update-pipe-only serializer: preserves validated UpdateErrorDetails without widening global publicError. */
export function serializeUpdateError(error: unknown): { code: string; message: string; details?: UpdateErrorDetails } {
  if (error instanceof UpdatePreparationError) {
    const parsed = updateErrorDetailsSchema.safeParse(error.details);
    return {
      code: error.code,
      message: error.message,
      ...(parsed.success && Object.keys(parsed.data).length > 0 ? { details: parsed.data } : {}),
    };
  }
  const base = publicError(error);
  const causeCode = extractSafeCauseCode(error);
  if (causeCode && base.code === 'INTERNAL_ERROR') {
    const guidance = retryGuidance(causeCode);
    return {
      code: 'UPDATE_CHECKPOINT_BACKUP_FAILED',
      message: 'Update checkpoint preparation failed.',
      details: { cause_code: causeCode, ...guidance },
    };
  }
  return { code: base.code, message: base.message };
}

function reject(code: string, message: string, details?: UpdateErrorDetails): never {
  const error = details ? new UpdatePreparationError(code, message, details) : new CrossnodeError(code, message);
  markRequestRejected(error);
  throw error;
}
async function realDirectory(directory: string) {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(path.resolve(directory), await fs.realpath(directory)) !== '')
    reject('UPDATE_STATE_UNSAFE', 'Update state must be a real local directory.');
}
async function regular(file: string) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    reject('UPDATE_STATE_UNSAFE', 'Update state contains a linked or special file.');
  return stat;
}
async function unlinkWithRetry(file: string): Promise<void> {
  const delays = [0, 80, 160];
  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await new Promise(resolve => setTimeout(resolve, delays[i]));
    try {
      await fs.unlink(file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (i === delays.length - 1 || !['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '')) throw error;
    }
  }
}
async function rmdirWithRetry(dir: string): Promise<void> {
  const delays = [0, 80, 160];
  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await new Promise(resolve => setTimeout(resolve, delays[i]));
    try {
      await fs.rmdir(dir);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (i === delays.length - 1 || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(code ?? '')) throw error;
    }
  }
}
async function logicalBytesOfFiles(files: string[]): Promise<number | undefined> {
  let total = 0;
  let counted = false;
  for (const file of files) {
    try {
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink()) return undefined;
      if (stat.isFile() && Number.isSafeInteger(stat.size) && stat.size >= 0) {
        total += stat.size;
        counted = true;
      } else if (stat.isDirectory()) {
        const entries = await fs.readdir(file, { withFileTypes: true });
        for (const entry of entries) {
          const child = path.join(file, entry.name);
          const childStat = await fs.lstat(child);
          if (childStat.isSymbolicLink() || !childStat.isFile()) return undefined;
          total += childStat.size;
          counted = true;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
    }
  }
  return counted ? total : undefined;
}

/** Call before constructing a Host/Backend: legacy unmarked state is schema 1. Never writes. */
export async function assertUpdateSchemaCompatible(stateDirectory: string, supported = UPDATE_SCHEMA_VERSION) {
  if (!Number.isSafeInteger(supported) || supported < 1) reject('UPDATE_SCHEMA_UNSUPPORTED', 'Unsupported application data schema.');
  await realDirectory(stateDirectory);
  const filename = path.join(stateDirectory, markerName);
  const exists = await fs.lstat(filename).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
  if (!exists) return { schema_version: 1, legacy: true };
  const stat = await regular(filename);
  if (stat.size > 4096) reject('UPDATE_SCHEMA_UNSUPPORTED', 'State version marker is invalid.');
  let marker: any;
  try { marker = JSON.parse(await fs.readFile(filename, 'utf8')); } catch { reject('UPDATE_SCHEMA_UNSUPPORTED', 'State version marker is invalid.'); }
  if (marker.format !== 1 || !Number.isSafeInteger(marker.schema_version) || marker.schema_version < 1 || marker.schema_version > supported)
    reject('UPDATE_SCHEMA_UNSUPPORTED', 'This version cannot open the newer workbench data.');
  return { schema_version: marker.schema_version as number, legacy: false };
}

/** Private native-install coordination. No updater mutation is exposed through Owner RPC. */
export class UpdateCoordinator {
  private phase: 'idle' | 'checking' | 'prepared' = 'idle';
  private generation = 0;
  private attemptId?: string;
  private checkpoint?: string;
  private target?: UpdateTarget;
  private lastBlockers: UpdateBlocker[] = [];
  private lastCleanup?: UpdateCleanupReport;
  private pending?: Promise<UpdatePrepareResult>;
  private expiry?: ReturnType<typeof setTimeout>;
  private expiresAt?: number;
  private cancelling?: Promise<ReturnType<UpdateCoordinator['status']>>;
  private projectLocks = new Map<string, HostLock>();
  private closed = false;
  readonly ports: {
    stateDirectory: string; catalogue: DatabaseSync;
    projects(): ProjectDatabase[];
    blockers(): UpdateBlocker[];
    externalBlockers?(): Promise<UpdateBlocker[]>;
    releaseExternal?(): Promise<void>;
    /** Test-only seam to inject failure or verify streaming chunk sizes. */
    hashChunkBytes?: number;
  };
  constructor(ports: UpdateCoordinator['ports']) { this.ports = ports; }
  get gated() { return this.phase !== 'idle'; }
  status() {
    return {
      phase: this.phase,
      target_version: this.target?.version ?? null,
      checkpoint_id: this.checkpoint ?? null,
      expires_at: this.expiresAt ?? null,
      blockers: [...this.lastBlockers],
      schema_version: UPDATE_SCHEMA_VERSION,
      ...(this.lastCleanup ? { last_cleanup: this.lastCleanup } : {}),
    };
  }
  assertAvailable() {
    if (this.gated) reject('UPDATE_IN_PROGRESS', 'Crossnode is preparing an update. This request was not started; keep the draft and retry after restart.');
  }
  prepare(target: UpdateTarget, options: UpdatePrepareOptions = {}): Promise<UpdatePrepareResult> {
    if (this.closed) reject('UPDATE_HOST_CLOSING', 'Desktop Host is closing.');
    if (this.cancelling) reject('UPDATE_IN_PROGRESS', 'Previous update preparation is still being released.');
    if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,79}$/.test(target.version) || target.schema_version !== UPDATE_SCHEMA_VERSION)
      reject('UPDATE_SCHEMA_UNSUPPORTED', 'This installer supports only data schema 1.');
    if (this.pending || this.gated) {
      if (this.target?.version !== target.version || this.target.schema_version !== target.schema_version)
        reject('UPDATE_IN_PROGRESS', 'Another update is being prepared.');
      if (!this.pending && this.phase !== 'prepared')
        reject('UPDATE_IN_PROGRESS', 'Previous update preparation has not finished releasing its resources.');
      if (this.phase === 'prepared' && (this.expiresAt ?? 0) <= Date.now())
        reject('UPDATE_PREPARATION_EXPIRED', 'Update preparation expired. Cancel and prepare the update again.');
      return this.pending ?? Promise.resolve({ ready: true, checkpoint_id: this.checkpoint!, expires_at: this.expiresAt! });
    }
    // Claim before the first await. Busy attempts immediately release the claim.
    this.phase = 'checking'; this.target = { ...target }; this.lastBlockers = []; this.lastCleanup = undefined;
    const generation = ++this.generation;
    let immediate: UpdateBlocker[];
    try { immediate = this.ports.blockers(); } catch (error) { this.phase = 'idle'; throw error; }
    if (immediate.length) { this.lastBlockers = immediate; this.phase = 'idle'; return Promise.resolve({ ready: false, blockers: immediate }); }
    const attemptId = options.attemptId ?? ('attempt_' + randomUUID());
    this.attemptId = attemptId;
    const pending = this.prepareOwned(target, generation, attemptId, options.onProgress);
    this.pending = pending;
    void pending.finally(() => { if (this.pending === pending) this.pending = undefined; }).catch(() => {});
    return pending;
  }
  cancel(attemptId?: string): Promise<ReturnType<UpdateCoordinator['status']>> {
    // An old pipe request must not release the gate of a later installation.
    if (attemptId !== undefined && (attemptId !== this.attemptId || !this.gated)) return Promise.resolve(this.status());
    if (this.cancelling) return this.cancelling;
    ++this.generation; clearTimeout(this.expiry); this.expiresAt = undefined;
    // Even an idle cancellation owns the gate until release has finished. This
    // prevents a new prepare from being accidentally cleared by an older cancel.
    this.phase = 'checking';
    const pending = (async () => {
      await this.pending?.catch(() => {});
      await this.releaseResources();
      this.phase = 'idle'; this.checkpoint = undefined; this.target = undefined;
      return this.status();
    })();
    this.cancelling = pending;
    void pending.finally(() => { if (this.cancelling === pending) this.cancelling = undefined; }).catch(() => {});
    return pending;
  }
  async close() { this.closed = true; await this.cancel(); }

  /** Read-only shallow scan of unverified/abandoned checkpoint directories. Never mutates or deletes. */
  async listOrphanCheckpoints(): Promise<UpdateOrphanCheckpoint[]> {
    if (this.gated || this.cancelling || this.closed) return [];
    const generation = this.generation;
    const parent = path.join(this.ports.stateDirectory, 'update-checkpoints');
    try {
      const parentStat = await fs.lstat(parent);
      if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) return [];
      if (path.relative(path.resolve(parent), await fs.realpath(parent)) !== '') return [];
    } catch {
      return [];
    }
    const entries = await fs.readdir(parent, { withFileTypes: true }).catch(() => []);
    const orphans: UpdateOrphanCheckpoint[] = [];
    for (const entry of entries) {
      if (generation !== this.generation || orphans.length >= 100) break;
      if (!CHECKPOINT_ID_PATTERN.test(entry.name)) continue;
      if (entry.name === this.checkpoint) continue;
      const fullPath = path.join(parent, entry.name);
      if (!inside(parent, fullPath)) continue;
      const stat = await fs.lstat(fullPath).catch(() => null);
      if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) continue;
      const isPartial = entry.name.endsWith('.partial');
      if (!isPartial) {
        const hasManifest = await fs.lstat(path.join(fullPath, 'manifest.json')).then(
          m => m.isFile() && !m.isSymbolicLink(),
          error => error.code === 'ENOENT' ? false : undefined,
        );
        if (hasManifest !== false) continue;
      }
      const bytes = await logicalBytesOfFiles([fullPath]);
      orphans.push({
        id: entry.name,
        path: fullPath,
        ...(bytes !== undefined ? { bytes } : {}),
        created_at: Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? Math.trunc(stat.birthtimeMs) : null,
        reason: isPartial ? 'abandoned_staging' : 'missing_manifest',
      });
    }
    return orphans;
  }

  /** Validate checkpoint ID and return its real local path inside update-checkpoints. Never accepts arbitrary paths. */
  async resolveCheckpointPath(checkpointId: string): Promise<string | null> {
    if (!CHECKPOINT_ID_PATTERN.test(checkpointId)) return null;
    const parent = path.join(this.ports.stateDirectory, 'update-checkpoints');
    try {
      await realDirectory(parent);
      const candidate = path.join(parent, checkpointId);
      if (!inside(parent, candidate)) return null;
      const stat = await fs.lstat(candidate);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
      const real = await fs.realpath(candidate);
      if (!inside(await fs.realpath(parent), real)) return null;
      return real;
    } catch {
      return null;
    }
  }

  private async releaseResources() {
    for (const [key, lock] of this.projectLocks) {
      await lock.close(); this.projectLocks.delete(key);
    }
    await this.ports.releaseExternal?.();
  }

  private async prepareOwned(
    target: UpdateTarget,
    generation: number,
    attemptId: string,
    onProgress?: (progress: UpdatePreparationProgress) => void,
  ): Promise<UpdatePrepareResult> {
    const emit = (progress: Omit<UpdatePreparationProgress, 'attempt_id'>) => {
      if (generation !== this.generation || !onProgress) return;
      try { onProgress({ attempt_id: attemptId, ...progress }); } catch { /* Progress observers must never abort backup. */ }
    };
    const current = () => { if (generation !== this.generation) reject('UPDATE_CANCELLED', 'Update preparation was cancelled.'); };

    const id = 'update_' + randomUUID();
    const stagingId = id + '.partial';
    let stagingDir: string | undefined;
    let published = false;
    const ownedFiles = new Set<string>();
    let ownedMarkerTmp: string | undefined;

    const cleanupIncomplete = async (): Promise<UpdateCleanupReport> => {
      const residualPaths: string[] = [];
      let failureCause: string | undefined;
      let needed = false;

      if (!published && stagingDir) {
        needed = true;
        emit({ stage: 'cleanup', indeterminate: true });
        for (const file of ownedFiles) {
          try { await unlinkWithRetry(file); } catch (err) {
            residualPaths.push(file);
            failureCause ??= extractSafeCauseCode(err);
          }
        }
        try {
          await rmdirWithRetry(stagingDir);
        } catch (err) {
          // The directory covers its remaining files. Count them only once and
          // keep the report bounded even when many databases could not be removed.
          residualPaths.splice(0, residualPaths.length, stagingDir);
          failureCause ??= extractSafeCauseCode(err);
        }
      }
      if (ownedMarkerTmp) {
        const markerTmp = ownedMarkerTmp;
        needed = true;
        try {
          await unlinkWithRetry(markerTmp);
          ownedMarkerTmp = undefined;
        } catch (err) {
          residualPaths.push(markerTmp);
          failureCause ??= extractSafeCauseCode(err);
        }
      }
      if (!needed) {
        const report: UpdateCleanupReport = { status: 'not_needed' };
        this.lastCleanup = report;
        return report;
      }
      if (residualPaths.length === 0) {
        const report: UpdateCleanupReport = { status: 'removed' };
        this.lastCleanup = report;
        return report;
      }
      const residualBytes = await logicalBytesOfFiles(residualPaths);
      const report: UpdateCleanupReport = {
        status: 'failed',
        code: 'UPDATE_CHECKPOINT_CLEANUP_FAILED',
        residual_paths: residualPaths,
        ...(residualBytes !== undefined ? { residual_bytes: residualBytes } : {}),
        ...(failureCause ? { cause_code: failureCause } : {}),
      };
      this.lastCleanup = report;
      return report;
    };

    const abortWithBlockers = async (blockers: UpdateBlocker[]): Promise<UpdatePrepareResult> => {
      const cleanup = await cleanupIncomplete();
      this.lastBlockers = blockers;
      if (cleanup.status === 'failed') {
        reject('UPDATE_CHECKPOINT_CLEANUP_FAILED', 'Update preparation stopped due to active tasks, and incomplete backup cleanup failed.', {
          stage: 'blockers',
          checkpoint_id: stagingId,
          retryable: false,
          retry_hint: 'report',
          cleanup,
        });
      }
      if (!this.cancelling) await this.releaseResources();
      if (!this.cancelling) this.phase = 'idle';
      return { ready: false, blockers };
    };

    try {
      emit({ stage: 'blockers', indeterminate: true });
      current();
      const external = await this.ports.externalBlockers?.() ?? [];
      current();
      const blockers = [...this.ports.blockers(), ...external];
      if (blockers.length) return await abortWithBlockers(blockers);
      await assertUpdateSchemaCompatible(this.ports.stateDirectory);

      const parent = path.join(this.ports.stateDirectory, 'update-checkpoints');
      await fs.mkdir(parent, { recursive: true, mode: 0o700 });
      await realDirectory(parent);
      const candidateStaging = path.join(parent, stagingId);
      const finalDir = path.join(parent, id);
      await fs.mkdir(candidateStaging, { mode: 0o700 });
      stagingDir = candidateStaging;

      const projects = this.ports.projects();
      const dbCount = 1 + projects.length;
      const files: Array<{ file: string; sha256: string; bytes: number }> = [];

      const copy = async (
        db: DatabaseSync,
        name: string,
        dbKind: 'catalogue' | 'project',
        dbIndex: number,
        projectId?: string,
      ) => {
        current();
        const dest = path.join(candidateStaging, name);
        ownedFiles.add(dest);
        emit({ stage: 'backup', db_kind: dbKind, db_index: dbIndex, db_count: dbCount, indeterminate: true });
        let lastBackupProgressAt = 0;
        try {
          await backup(db, dest, {
            rate: 1000,
            progress: ({ totalPages, remainingPages }) => {
              if (generation !== this.generation || !onProgress) return;
              const now = Date.now();
              if (remainingPages > 0 && now - lastBackupProgressAt < 250) return;
              lastBackupProgressAt = now;
              if (totalPages > 0) {
                emit({
                  stage: 'backup',
                  db_kind: dbKind,
                  db_index: dbIndex,
                  db_count: dbCount,
                  indeterminate: true,
                });
              }
            },
          });
        } catch (error) {
          if (error instanceof CrossnodeError) throw error;
          const causeCode = extractSafeCauseCode(error);
          reject('UPDATE_CHECKPOINT_BACKUP_FAILED', 'Failed to back up the database for update checkpoint.', {
            stage: 'backup',
            checkpoint_id: stagingId,
            database_kind: dbKind,
            ...(projectId ? { project_id: projectId } : {}),
            ...(causeCode ? { cause_code: causeCode } : {}),
            ...retryGuidance(causeCode),
          });
        }
        current();
        emit({ stage: 'checksum', db_kind: dbKind, db_index: dbIndex, db_count: dbCount, bytes_done: 0 });
        let digest: { sha256: string; bytes: number };
        try {
          digest = await hashFileStreaming(dest, {
            chunkSize: this.ports.hashChunkBytes,
            verifyRegular: true,
            checkCancelled: current,
            onProgress(bytesDone, bytesTotal) {
              emit({
                stage: 'checksum',
                db_kind: dbKind,
                db_index: dbIndex,
                db_count: dbCount,
                bytes_done: bytesDone,
                bytes_total: bytesTotal,
              });
            },
          });
        } catch (error) {
          if (error instanceof CrossnodeError) throw error;
          const causeCode = extractSafeCauseCode(error);
          reject('UPDATE_CHECKPOINT_VERIFY_FAILED', 'Failed to verify the database backup checksum.', {
            stage: 'checksum',
            checkpoint_id: stagingId,
            database_kind: dbKind,
            ...(projectId ? { project_id: projectId } : {}),
            ...(causeCode ? { cause_code: causeCode } : {}),
            ...retryGuidance(causeCode),
          });
        }
        files.push({ file: name, sha256: digest.sha256, bytes: digest.bytes });
      };

      await copy(this.ports.catalogue, 'catalogue.sqlite', 'catalogue', 0);
      const projectBindings = [];
      const identities = new Set<string>();
      for (let idx = 0; idx < projects.length; idx++) {
        const project = projects[idx];
        if (!/^[a-zA-Z0-9_-]{1,100}$/.test(project.id) || !path.isAbsolute(project.state_dir) ||
            (!inside(this.ports.stateDirectory, project.state_dir) && !project.binding) || identities.has(project.id))
          reject('UPDATE_STATE_UNSAFE', 'A project database has no verified workbench binding.');
        identities.add(project.id);
        await realDirectory(project.state_dir);
        const filename = path.join(project.state_dir, 'operations.sqlite'); await regular(filename);
        if (!project.database && !this.projectLocks.has(project.state_dir)) {
          try {
            const lock = await acquireHostLock(project.state_dir); this.projectLocks.set(project.state_dir, lock);
            void lock.lost?.then(() => this.cancel()).catch(() => {});
          } catch (error) {
            if ((error as { code?: string }).code !== 'BUSY') throw error;
            return await abortWithBlockers([{ code: 'PROJECT_STATE_IN_USE', count: 1, message: '另一个 Host 正在使用保留项目，请停止后重试。' }]);
          }
        }
        const owned = project.database ? undefined : openSqliteDatabase(filename, { profile: 'readonly' });
        let pendingBlockers: UpdateBlocker[] | undefined;
        try {
          const database = project.database ?? owned!;
          if (project.binding) {
            if (!path.isAbsolute(project.binding.workspace_root))
              reject('UPDATE_STATE_UNSAFE', 'Project catalogue workspace path is invalid.');
            if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metadata'").get())
              reject('UPDATE_STATE_UNSAFE', 'Project database ownership metadata is missing.');
            for (const [key, expected] of Object.entries({ schema: '1', workspace: project.id,
              node: project.binding.node_id, path: path.resolve(project.binding.workspace_root) }))
              if (database.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value !== expected)
                reject('UPDATE_STATE_UNSAFE', 'Project database ownership metadata does not match its catalogue.');
          }
          if (database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operations'").get() &&
              database.prepare("SELECT 1 FROM operations WHERE status IN ('accepted','running','awaiting_approval') LIMIT 1").get()) {
            pendingBlockers = [{ code: 'OPERATIONS_PENDING', count: 1, message: '保留项目中仍有未结束的执行或审批。' }];
          } else {
            await copy(database, 'project-' + project.id + '.sqlite', 'project', idx + 1, project.id);
          }
        } finally {
          owned?.close();
        }
        if (pendingBlockers) return await abortWithBlockers(pendingBlockers);
        projectBindings.push({ id: project.id, database_file: 'project-' + project.id + '.sqlite', state_binding: 'catalogue' });
      }
      current();
      const late = this.ports.blockers();
      if (late.length) return await abortWithBlockers(late);

      emit({ stage: 'manifest', indeterminate: true });
      const manifestPath = path.join(candidateStaging, 'manifest.json');
      ownedFiles.add(manifestPath);
      try {
        await fs.writeFile(manifestPath, JSON.stringify({ format: 1, id,
          target_version: target.version, schema_version: target.schema_version, created_at: new Date().toISOString(),
          phase: 'prepared', automatic_restore: false, contains_project_files: false,
          credentials: 'kept-in-original-vault', projects: projectBindings, files }), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        const causeCode = extractSafeCauseCode(error);
        reject('UPDATE_CHECKPOINT_WRITE_FAILED', 'Failed to write the update checkpoint manifest.', {
          stage: 'manifest',
          checkpoint_id: stagingId,
          ...(causeCode ? { cause_code: causeCode } : {}),
          ...retryGuidance(causeCode),
        });
      }

      current();
      emit({ stage: 'publish', indeterminate: true });
      current();
      try {
        await fs.rename(candidateStaging, finalDir);
        published = true;
      } catch (error) {
        const causeCode = extractSafeCauseCode(error);
        reject('UPDATE_CHECKPOINT_WRITE_FAILED', 'Failed to finalize the update checkpoint directory.', {
          stage: 'publish',
          checkpoint_id: stagingId,
          ...(causeCode ? { cause_code: causeCode } : {}),
          ...retryGuidance(causeCode),
        });
      }

      current();
      const temporary = path.join(this.ports.stateDirectory, markerName + '.' + id + '.tmp');
      ownedMarkerTmp = temporary;
      try {
        await fs.writeFile(temporary, JSON.stringify({ format: 1, schema_version: UPDATE_SCHEMA_VERSION }), { flag: 'wx', mode: 0o600 });
        current();
        await fs.rename(temporary, path.join(this.ports.stateDirectory, markerName));
        ownedMarkerTmp = undefined;
      } catch (error) {
        if (error instanceof CrossnodeError) throw error;
        const causeCode = extractSafeCauseCode(error);
        reject('UPDATE_CHECKPOINT_WRITE_FAILED', 'Failed to update the schema compatibility marker.', {
          stage: 'publish',
          checkpoint_id: id,
          ...(causeCode ? { cause_code: causeCode } : {}),
          ...retryGuidance(causeCode),
        });
      }

      current();
      this.checkpoint = id; this.phase = 'prepared';
      this.expiresAt = Date.now() + 120000;
      this.expiry = setTimeout(() => { void this.cancel().catch(() => {}); }, 120000); this.expiry.unref();
      return { ready: true, checkpoint_id: id, expires_at: this.expiresAt };
    } catch (error) {
      const cleanup = this.lastCleanup ?? await cleanupIncomplete();
      let releaseFailed = false;
      try {
        // A concurrent cancel joins this preparation and owns the release.
        if (!this.cancelling) await this.releaseResources();
      } catch {
        releaseFailed = true;
      }
      if (!releaseFailed && !this.cancelling) this.phase = 'idle';
      this.checkpoint = undefined; this.expiresAt = undefined;
      if (error instanceof UpdatePreparationError) {
        const merged = new UpdatePreparationError(error.code, error.message, {
          ...error.details,
          cleanup,
          ...(cleanup.status === 'failed' ? { retryable: false } : {}),
        });
        markRequestRejected(merged);
        throw merged;
      }
      if (error instanceof CrossnodeError) {
        if (cleanup.status !== 'not_needed') {
          const wrapped = new UpdatePreparationError(error.code, error.message, {
            checkpoint_id: published ? id : stagingId,
            cleanup,
            ...(cleanup.status === 'failed' ? { retryable: false } : {}),
          });
          markRequestRejected(wrapped);
          throw wrapped;
        }
        throw error;
      }
      const causeCode = extractSafeCauseCode(error);
      const wrapped = new UpdatePreparationError(
        'UPDATE_CHECKPOINT_BACKUP_FAILED',
        'Update checkpoint preparation failed.',
        {
          checkpoint_id: published ? id : stagingId,
          ...(causeCode ? { cause_code: causeCode } : {}),
          ...retryGuidance(causeCode),
          cleanup,
          ...(cleanup.status === 'failed' ? { retryable: false } : {}),
        },
      );
      markRequestRejected(wrapped);
      throw wrapped;
    }
  }
}
