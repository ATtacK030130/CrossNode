import { useSyncExternalStore } from 'react';
import { read, toApiError } from './lib-api.ts';
import { takeBootstrap } from './lib-bootstrap.ts';
import type { Resource } from './lib-hooks.ts';
import { SharedReadResource } from './lib-resource-cache.ts';

// Fixed, page-lifetime owner metadata only: separate identities for archived
// filtering. Session/approval/execution state deliberately stays uncached.
const initialProfilesAll = takeBootstrap('agent_profiles_all', 'catalog-resources');
const profiles = [false, true].map(
  (include_archived) =>
    new SharedReadResource(
      (signal) => read('agent_profiles.list', { include_archived }, signal),
      60_000,
      Date.now,
      include_archived
        ? initialProfilesAll
        : initialProfilesAll?.filter((profile) => !profile.archived_at),
    ),
);
const appearances = new SharedReadResource((signal) => read('appearances.list', {}, signal));

function useSharedRead<T>(resource: SharedReadResource<T>): Resource<T> {
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.getSnapshot,
    resource.getSnapshot,
  );
  return {
    ...snapshot,
    error: snapshot.error ? toApiError(snapshot.error) : undefined,
    reload: resource.reload,
  };
}

export function useAgentProfiles(includeArchived: boolean) {
  const resource = profiles[includeArchived ? 1 : 0]!;
  const result = useSharedRead(resource);
  // An edit/archive affects both filters, including a currently mounted picker.
  return { ...result, reload: reloadProfiles };
}

function reloadProfiles() {
  for (const resource of profiles) resource.reload();
}

export function useAppearances() {
  return useSharedRead(appearances);
}
