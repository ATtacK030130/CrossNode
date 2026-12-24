import { useEffect, useSyncExternalStore } from 'react';
import type { AgentUpdateChannel, AgentUpdateInstallation, AgentUpdateJob } from '../../coordinator/src/agent-updates-types.ts';
import { mutate, read, toApiError, type ApiError, type Data } from './lib-api.ts';
import { t } from './lib-i18n.ts';
import { toast } from './lib-store.ts';

export type { AgentUpdateChannel };
export type ExtendedAgentUpdateCheckMode = AgentUpdateInstallation['check_mode'];
export type ExtendedAgentUpdateInstallation = AgentUpdateInstallation;

export type AgentUpdatesInventoryData = Data<'agent_updates.inventory'>;
export type AgentUpdateInstallationItem = AgentUpdateInstallation;
export type AgentUpdateJobState = AgentUpdateJob;

interface StoreState {
  inventory: AgentUpdatesInventoryData | null;
  activeJob: AgentUpdateJob | null;
  loading: boolean;
  checkingNodes: Set<string>;
  checkingKeys: Set<string>;
  startingKeys: Set<string>;
  error: ApiError | null;
  loadedOnce: boolean;
}

let state: StoreState = {
  inventory: null,
  activeJob: null,
  loading: false,
  checkingNodes: new Set(),
  checkingKeys: new Set(),
  startingKeys: new Set(),
  error: null,
  loadedOnce: false,
};

const listeners = new Set<() => void>();
let inFlightLoad: Promise<void> | null = null;
let pollTimer: number | null = null;
let refreshDebounce: number | null = null;

function setState(patch: Partial<StoreState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function setBusy(field: 'checkingNodes' | 'checkingKeys' | 'startingKeys', ids: string[], busy: boolean) {
  const next = new Set(state[field]);
  for (const id of ids) {
    if (busy) next.add(id);
    else next.delete(id);
  }
  setState({ [field]: next });
}

export async function loadAgentUpdatesInventory(silent = false): Promise<void> {
  if (inFlightLoad) return inFlightLoad;
  if (!silent) setState({ loading: true, error: null });
  const task = read('agent_updates.inventory', {})
    .then((data) => {
      setState({
        inventory: data,
        activeJob: data.latest_job ?? data.active_job,
        loading: false,
        error: null,
        loadedOnce: true,
      });
      // A single snapshot covers all queues, including jobs started in another window.
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (data.active_jobs?.length || data.active_job?.state === 'running') {
        pollTimer = window.setTimeout(() => void loadAgentUpdatesInventory(true), 1100);
      }
    })
    .catch((error) => {
      setState({ loading: false, error: toApiError(error), loadedOnce: true });
    })
    .finally(() => {
      inFlightLoad = null;
    });
  inFlightLoad = task;
  return task;
}

// A snapshot requested before this operation finished may not include its result.
async function refreshAfterChange() {
  if (inFlightLoad) await inFlightLoad;
  await loadAgentUpdatesInventory(true);
}

export async function checkAgentUpdates(options: {
  installation_key?: string;
  node_id?: string;
  force?: boolean;
} = {}): Promise<void> {
  const field = options.installation_key ? 'checkingKeys' : 'checkingNodes';
  const ids = options.installation_key ? [options.installation_key]
    : options.node_id ? [options.node_id]
      : [...new Set(state.inventory?.installations.map((item) => item.node_id))];
  setBusy(field, ids, true);
  try {
    await mutate(
      'agent_updates.check',
      { ...options, force: options.force ?? true },
      t('检查 Agent 更新', 'Check Agent updates'),
    );
    await refreshAfterChange();
  } catch (error) {
    setState({ error: toApiError(error) });
    toast(t('检查 Agent 更新失败', 'Failed to check Agent updates'), 'bad');
  } finally {
    setBusy(field, ids, false);
  }
}

export async function startAgentUpdate(options: {
  installation_keys: string[];
  skip_busy?: boolean;
  reinstall?: boolean;
  target_channel?: AgentUpdateChannel;
  target_version?: string;
}): Promise<AgentUpdateJob | null> {
  if (!options.installation_keys.length) return null;
  setBusy('startingKeys', options.installation_keys, true);
  try {
    const label = options.reinstall
      ? t('重新安装 Agent', 'Reinstall Agent')
      : options.target_version
        ? t('安装指定版本 Agent', 'Install Agent version')
        : options.target_channel
          ? t('切换 Agent 更新通道', 'Switch Agent update channel')
          : t('更新 Agent', 'Update Agent');
    const job = await mutate(
      'agent_updates.start',
      {
        installation_keys: options.installation_keys,
        skip_busy: options.skip_busy ?? true,
        reinstall: options.reinstall ?? false,
        ...(options.target_channel ? { target_channel: options.target_channel } : {}),
        ...(options.target_version ? { target_version: options.target_version } : {}),
      },
      label,
    );
    setState({ activeJob: job });
    await refreshAfterChange();
    return job;
  } catch (error) {
    const apiErr = toApiError(error);
    setState({ error: apiErr });
    toast(apiErr.message || t('无法启动更新任务', 'Could not start update job'), 'bad');
    return null;
  } finally {
    setBusy('startingKeys', options.installation_keys, false);
  }
}

export async function cancelAgentUpdateJob(jobId: string): Promise<void> {
  try {
    const job = await mutate('agent_updates.cancel', { id: jobId }, t('取消 Agent 更新', 'Cancel Agent update'));
    setState({ activeJob: job });
    await refreshAfterChange();
  } catch (error) {
    setState({ error: toApiError(error) });
  }
}

export function handleAgentUpdateEvent(event: { kind?: string }): void {
  if (event.kind !== 'agent_update.changed') return;
  if (!state.loadedOnce && listeners.size === 0) return;
  if (refreshDebounce !== null) window.clearTimeout(refreshDebounce);
  refreshDebounce = window.setTimeout(() => {
    refreshDebounce = null;
    void refreshAfterChange();
  }, 250);
}

export function useAgentUpdates(autoLoad = true): StoreState {
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
  useEffect(() => {
    if (autoLoad && !state.loadedOnce && !inFlightLoad) {
      void loadAgentUpdatesInventory(false);
    }
  }, [autoLoad]);
  return snapshot;
}

export function findInstallationForProfile(
  inventory: AgentUpdatesInventoryData | null,
  profileId: string,
): AgentUpdateInstallationItem | null {
  if (!inventory) return null;
  return inventory.installations.find((item) => item.profiles.some((p) => p.id === profileId)) ?? null;
}

export function installationStatus(item: AgentUpdateInstallation) {
  if (item.last_update_result?.status === 'uncertain') return 'uncertain';
  if (item.check_status === 'offline' || item.check_status === 'unchecked') return item.check_status;
  if (item.health === 'broken') return 'broken';
  return item.check_status ?? (item.check_error ? 'error' : item.checked_at ? 'ok' : 'unchecked');
}
