import { useEffect, useSyncExternalStore } from 'react';
import { read, toApiError, type ApiError, type Data } from './lib-api.ts';
import { createStore } from './lib-store.ts';

type Capabilities = Data<'system.capabilities'>;
type State = { data?: Capabilities; error?: ApiError; loading: boolean; at: number };

/**
 * One shared read of `system.capabilities`. Synchronized SDK sources do not prove the
 * running backend loaded them, so every new interaction checks the live flag first.
 */
const store = createStore<State>({ loading: false, at: 0 });
let pending: Promise<void> | null = null;

export function reloadCapabilities() {
  if (pending) return pending;
  store.set({ ...store.get(), loading: true });
  pending = read('system.capabilities', {})
    .then(
      (data) => store.set({ data, loading: false, at: Date.now() }),
      (error) => store.set({ ...store.get(), error: toApiError(error), loading: false, at: Date.now() }),
    )
    .finally(() => {
      pending = null;
    });
  return pending;
}

export function useCapabilities() {
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    if (!state.at && !state.loading) void reloadCapabilities();
  }, [state.at, state.loading]);
  return state;
}

/** true = advertised, false = explicitly off, null = old backend without the flag or unread. */
export function featureFlag(state: State, name: string): boolean | null {
  const features = (state.data as { features?: Record<string, unknown> } | undefined)?.features;
  if (!features) return null;
  const value = features[name];
  return typeof value === 'boolean' ? value : null;
}

export function useFeature(name: string) {
  const state = useCapabilities();
  return { flag: featureFlag(state, name), loading: !state.data && (state.loading || !state.at), error: state.error };
}
