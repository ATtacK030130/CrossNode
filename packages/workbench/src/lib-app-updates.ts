import { useEffect, useSyncExternalStore } from 'react';

export type UpdatePhase = 'disabled' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'deferred' | 'preparing' | 'installing' | 'error';
export type UpdateBlocker = { code?: string; kind?: string; label?: string; count?: number; message?: string };
export type UpdateCleanupStatus = 'not_needed' | 'pending' | 'removed' | 'failed';
export type UpdateErrorStage = 'blockers' | 'backup' | 'checksum' | 'manifest' | 'publish' | 'release';
export type UpdateRetryHint = 'retry_now' | 'free_disk_space' | 'close_other_host' | 'await_fix' | 'report';
export type UpdateErrorDetails = {
  stage?: UpdateErrorStage;
  cause_code?: string;
  checkpoint_id?: string;
  database_kind?: 'catalogue' | 'project';
  project_id?: string;
  retryable?: boolean;
  retry_hint?: UpdateRetryHint;
  cleanup?: { status: UpdateCleanupStatus; code?: string; residual_paths?: string[]; residual_bytes?: number; cause_code?: string };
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
export type AppUpdateStatus = {
  phase: UpdatePhase;
  configured?: boolean;
  current_version: string;
  version?: string | null;
  notes?: string | null;
  downloaded_bytes: number;
  total_bytes?: number | null;
  reason?: string | null;
  checked_at?: number | null;
  /** Native stable-control timestamp survives random Owner ports, including failed checks. */
  last_check_attempt_at?: number | null;
  can_restart?: boolean;
  blockers?: UpdateBlocker[];
  /** A verified package is still on disk, so a failed preparation can retry install without downloading again. */
  has_downloaded_package?: boolean;
  cancelling?: boolean;
  capabilities?: { cancel_prepare?: boolean; reveal_checkpoint?: boolean; list_orphans?: boolean };
  preparation_progress?: UpdatePreparationProgress | null;
  error?: { code: string; message: string; blockers?: UpdateBlocker[]; details?: UpdateErrorDetails } | null;
};
export type UpdateAction = 'check' | 'download' | 'install' | 'cancel' | 'restart';
export type AppUpdateBridge = {
  status(): Promise<AppUpdateStatus>;
  restart?(): Promise<void>;
  revealCheckpoint?(checkpointId: string): Promise<{ ok: boolean; error?: { code: string; message: string } }>;
  listOrphanCheckpoints?(): Promise<UpdateOrphanCheckpoint[]>;
} & Record<Exclude<UpdateAction, 'restart'>, () => Promise<AppUpdateStatus>>;
export type UpdateView = { status: AppUpdateStatus | null; loading: boolean; pending: UpdateAction | null; checked: boolean };

const phases = new Set<UpdatePhase>(['disabled', 'idle', 'checking', 'available', 'downloading', 'ready', 'deferred', 'preparing', 'installing', 'error']);
let view: UpdateView = { status: null, loading: true, pending: null, checked: false };
let initialized: Promise<void> | undefined;
let eventBound = false;
let backgroundScheduled = false;
let eventRevision = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const bridge = () => typeof window !== 'undefined'
  ? (window as Window & { crossnodeUpdates?: AppUpdateBridge }).crossnodeUpdates : undefined;

function accept(value: AppUpdateStatus) {
  if (!value || !phases.has(value.phase) || typeof value.current_version !== 'string') return;
  view = { ...view, loading: false, status: value, checked: view.checked || typeof value.checked_at === 'number' }; emit();
}
function errorStatus(error: unknown) {
  const value = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const code = typeof value.code === 'string' ? value.code : 'UPDATE_REQUEST_FAILED';
  accept({ ...(view.status ?? { current_version: '', downloaded_bytes: 0 }), phase: 'error',
    error: { code, message: typeof value.message === 'string' ? value.message : code } });
}
export function ensureAppUpdates() {
  if (initialized) return initialized;
  const native = bridge();
  if (!native || typeof native.status !== 'function') {
    accept({ phase: 'disabled', reason: 'WEB_UNSUPPORTED', current_version: '', downloaded_bytes: 0, configured: false });
    return initialized = Promise.resolve();
  }
  if (!eventBound) {
    window.addEventListener('crossnode:update', event => { eventRevision++; accept((event as CustomEvent<AppUpdateStatus>).detail); });
    eventBound = true;
  }
  const before = eventRevision;
  initialized = native.status().then(status => { if (before === eventRevision) accept(status); }).catch(errorStatus);
  return initialized;
}
export async function runAppUpdate(action: UpdateAction) {
  const native = bridge();
  if (!native || typeof native[action] !== 'function' || (view.pending && action !== 'cancel')) return;
  view = { ...view, pending: action }; emit();
  try {
    await native[action]!();
    if (action === 'restart') return;
    // Read authoritative native state after a command. A racing progress/cancel event wins.
    const before = eventRevision;
    const current = await native.status();
    if (before === eventRevision) accept(current);
    if (action === 'check' && ['idle', 'available'].includes(view.status?.phase ?? '')) {
      view = { ...view, checked: true }; emit();
    }
  } catch (error) { errorStatus(error); }
  finally {
    if (view.pending === action) { view = { ...view, pending: null }; emit(); }
  }
}
/** Reveals a checkpoint by id only; the native side resolves the path itself. */
export async function revealUpdateCheckpoint(checkpointId: string) {
  const native = bridge();
  if (!native?.revealCheckpoint) return { ok: false };
  try { return await native.revealCheckpoint(checkpointId); } catch (error) {
    return { ok: false, error: { code: 'REVEAL_FAILED', message: error instanceof Error ? error.message : String(error) } };
  }
}
export async function listOrphanUpdateCheckpoints(): Promise<UpdateOrphanCheckpoint[]> {
  const native = bridge();
  if (!native?.listOrphanCheckpoints) return [];
  try { const value = await native.listOrphanCheckpoints(); return Array.isArray(value) ? value : []; } catch { return []; }
}
export function useAppUpdates() {
  useEffect(() => { void ensureAppUpdates(); }, []);
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => view, () => view);
}

/** One quiet check per startup, at most daily. Never downloads or installs. */
export function scheduleAppUpdateCheck() {
  if (backgroundScheduled) return;
  backgroundScheduled = true;
  void ensureAppUpdates().then(() => {
    if (view.status?.configured !== true || view.status.phase !== 'idle') return;
    const lastAttempt = view.status.last_check_attempt_at;
    if (typeof lastAttempt === 'number' && Number.isFinite(lastAttempt) && lastAttempt > 0
      && Date.now() - lastAttempt >= 0 && Date.now() - lastAttempt < 86400000) return;
    if (typeof view.status.checked_at === 'number' && Date.now() - view.status.checked_at >= 0
      && Date.now() - view.status.checked_at < 86400000) return;
    const key = 'crossnode.update.lastBackgroundCheck';
    try {
      const last = Number(localStorage.getItem(key));
      if (Number.isFinite(last) && last > 0 && Date.now() - last >= 0 && Date.now() - last < 86400000) return;
    } catch { /* Per-window guard still prevents duplicate checks. */ }
    window.setTimeout(() => {
      if (view.status?.phase !== 'idle' || view.pending) return;
      try { localStorage.setItem(key, String(Date.now())); } catch { /* Native state remains authoritative. */ }
      void runAppUpdate('check');
    }, 15000);
  });
}
