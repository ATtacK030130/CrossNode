import type { CodexPermissionProfile, CodexPermissionProfiles } from '../../contracts/src/codex-permission-profiles.ts';
export { codexPermissionProfileSchema, codexPermissionProfilesSchema } from '../../contracts/src/codex-permission-profiles.ts';
export type { CodexPermissionProfile, CodexPermissionProfiles } from '../../contracts/src/codex-permission-profiles.ts';

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const unavailable = (reason: NonNullable<CodexPermissionProfiles['reason']>): CodexPermissionProfiles =>
  ({ status: 'unavailable', profiles: [], reason });

function observe<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

/** Use the selected, already-owned App Server and its actual cwd. Reads only:
 * no thread start, profile selection, config write or project authorization. */
export async function readCodexPermissionProfiles(rpc: Rpc, cwd: string, signal?: AbortSignal): Promise<CodexPermissionProfiles> {
  signal?.throwIfAborted();
  const profiles: CodexPermissionProfile[] = [];
  const ids = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const value = await observe(rpc('permissionProfile/list', { cwd, limit: 100, ...(cursor ? { cursor } : {}) }), signal);
      signal?.throwIfAborted();
      if (!record(value) || !Array.isArray(value.data)) return unavailable('NATIVE_PERMISSION_PROFILES_INVALID');
      for (const row of value.data) {
        if (!record(row) || typeof row.id !== 'string' || typeof row.allowed !== 'boolean' ||
            !(row.description == null || typeof row.description === 'string') || ids.has(row.id))
          return unavailable('NATIVE_PERMISSION_PROFILES_INVALID');
        profiles.push({ id: row.id, allowed: row.allowed,
          ...(typeof row.description === 'string' ? { description: row.description } : {}) });
        ids.add(row.id);
      }
      if (value.nextCursor == null) return { status: 'available', profiles };
      if (typeof value.nextCursor !== 'string' || !value.nextCursor || cursors.has(value.nextCursor))
        return unavailable('NATIVE_PERMISSION_PROFILES_INVALID');
      cursor = value.nextCursor;
      cursors.add(cursor);
    }
  } catch (error) {
    signal?.throwIfAborted();
    return unavailable(record(error) && (error.rpcCode === -32601 || error.code === -32601)
      ? 'NATIVE_PERMISSION_PROFILES_UNSUPPORTED' : 'NATIVE_PERMISSION_PROFILES_UNAVAILABLE');
  }
}
