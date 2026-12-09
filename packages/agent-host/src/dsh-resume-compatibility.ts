import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import { fail } from '../../contracts/src/index.ts';
import {
  dshProviderReferenceSchema, nativeContentHash, readDshProviderCatalogue,
  readDshProviderReference, resolveDshRuntimeReference,
} from './native-config.ts';
import type { DshProviderReference } from './native-config.ts';
import { dshNativeResolutionOptions } from './dsh-native.ts';
import type { RuntimeSettings } from './runtime-settings.ts';

const fingerprint = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const dshResumeEvidenceSchema = z.object({
  version: z.literal(1),
  route: z.string().min(1),
  model: z.string().min(1),
  connection_hash: fingerprint,
  model_hash: fingerprint,
  effective_environment_keys: z.array(z.string()),
  reasoning_effort: z.string().nullable(),
  snapshot_hash: fingerprint,
  source: z.enum(['current_pin', 'legacy_pin']),
}).strict();
export type DshResumeEvidence = z.infer<typeof dshResumeEvidenceSchema>;
export interface DshResumeSnapshot {
  model?: string | null;
  runtime: RuntimeSettings;
  executable?: string;
  executable_args?: readonly string[];
}
interface ReadOptions { signal?: AbortSignal }
interface Defaults { model?: string; reasoningEffort?: string }
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const semanticHash = (value: unknown) => hash(canonical(json(value)));

/** Evidence is tied to the immutable settings, including the originally recorded native pins. */
export function dshResumeSnapshotHash(snapshot: DshResumeSnapshot) {
  return semanticHash({ model: snapshot.model ?? null, runtime: snapshot.runtime });
}

function selectedEvidence(
  snapshot: DshResumeSnapshot,
  provider: DshProviderReference,
  defaults: Defaults,
  routeKeys: ReadonlySet<string> | undefined,
  source: DshResumeEvidence['source'],
): DshResumeEvidence {
  const native = snapshot.runtime.native_config;
  if (native?.kind !== 'dsh') fail('INVALID_CONFIG', 'DSH context requires its native configuration reference.');
  const route = snapshot.runtime.model_provider ?? native.provider;
  const model = snapshot.model ?? defaults.model;
  if (!model) fail('NATIVE_CONFIG_UNAVAILABLE', 'The previous DSH model cannot be determined.');
  const selected = provider.models.find(entry => entry.id === model);
  if (!selected) fail('NATIVE_PROVIDER_UNAVAILABLE', 'The selected DSH model is absent from the configured route.');
  if (!snapshot.runtime.environment_keys.includes(provider.apiKeyEnv))
    fail('ENVIRONMENT_UNAVAILABLE', 'The selected DSH credential reference is not available in this runtime.');

  const { displayName: _display, models: _models, native_options: nativeOptions, ...connection } = provider;
  const { name: _name, ...selectedModel } = selected;
  // Native adapter settings can change actual execution. Retain all except the complete
  // model catalogue, which is compared per selected model.
  let options: Record<string, unknown> | undefined;
  let nativeModel: Record<string, unknown> | undefined;
  if (nativeOptions) {
    const { models, ...rest } = nativeOptions;
    options = { ...rest };
    const matched = models.find(entry => entry.id === model);
    if (!matched) fail('NATIVE_PROVIDER_UNAVAILABLE', 'The selected native DSH model is unavailable.');
    const { name: _nativeName, description: _description, ...metadata } = matched;
    nativeModel = metadata;
  }
  const environment = snapshot.runtime.environment_keys.filter(key =>
    !routeKeys || !routeKeys.has(key) || key === provider.apiKeyEnv);
  return {
    version: 1, route, model,
    connection_hash: semanticHash({ ...connection, ...(options ? { native_options: options } : {}) }),
    model_hash: semanticHash({ model: selectedModel, ...(nativeModel ? { native_model: nativeModel } : {}) }),
    effective_environment_keys: [...new Set(environment)].sort(),
    reasoning_effort: snapshot.runtime.reasoning_effort ??
      (!snapshot.model || snapshot.model === defaults.model ? defaults.reasoningEffort ?? null : null),
    snapshot_hash: dshResumeSnapshotHash(snapshot), source,
  };
}

/** Resolve on the Agent's execution node. This reads configuration, never credential values. */
export async function captureDshResumeEvidence(snapshot: DshResumeSnapshot, options: ReadOptions = {}): Promise<DshResumeEvidence> {
  options.signal?.throwIfAborted();
  const native = snapshot.runtime.native_config;
  if (native?.kind !== 'dsh') fail('INVALID_CONFIG', 'A DSH native reference is required.');
  const dshOptions = dshNativeResolutionOptions(snapshot);
  const effective = await resolveDshRuntimeReference(
    native,
    snapshot.runtime.model_provider,
    dshOptions,
  );
  options.signal?.throwIfAborted();
  const selected = await readDshProviderReference(effective, true, dshOptions);
  let routeKeys: Set<string> | undefined;
  if (effective.catalog_sha256) {
    const catalog = await readDshProviderCatalogue(effective, dshOptions);
    if (catalog.contentHash !== effective.catalog_sha256) fail('NATIVE_CONFIG_CHANGED', 'The DSH model catalogue changed.');
    routeKeys = new Set(Object.values(catalog.providers).map(provider => provider.apiKeyEnv));
  }
  options.signal?.throwIfAborted();
  return selectedEvidence(snapshot, selected.provider, selected.defaults, routeKeys, 'current_pin');
}

function defaultCandidates(snapshot: DshResumeSnapshot, current?: Defaults): Defaults[] {
  // These candidates are only inputs to a cryptographic equality check, not assumed defaults.
  const models = new Set([undefined, snapshot.model ?? undefined, current?.model]);
  const efforts = new Set([undefined, snapshot.runtime.reasoning_effort, current?.reasoningEffort]);
  const result: Defaults[] = [];
  for (const model of models) for (const reasoningEffort of efforts)
    result.push({ ...(model === undefined ? {} : { model }), ...(reasoningEffort === undefined ? {} : { reasoningEffort }) });
  return result;
}

function verifiedLegacyProvider(snapshot: DshResumeSnapshot, raw: unknown, currentDefaults?: Defaults) {
  const native = snapshot.runtime.native_config;
  if (native?.kind !== 'dsh' || !native.home || !native.provider_sha256) return null;
  if (snapshot.runtime.model_provider && snapshot.runtime.model_provider !== native.provider) return null;
  const parsed = dshProviderReferenceSchema.safeParse({ providers: { [native.provider]: raw } });
  if (!parsed.success) return null;
  const provider = parsed.data.providers[native.provider];
  // Raw serialization preserves the producer's key order; parsing also covers previous
  // projections that serialized schema order. Both must match the exact recorded pin.
  for (const defaults of defaultCandidates(snapshot, currentDefaults))
    for (const serialized of [provider, raw])
      if (nativeContentHash(JSON.stringify({ provider: serialized, defaults })) === native.provider_sha256)
        return { provider, defaults };
  return null;
}

async function safeJsonFile(filename: string, sizeLimit = 4 * 1024 * 1024) {
  try {
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > sizeLimit) return null;
    const handle = await fs.open(filename, 'r');
    try {
      const bytes = Buffer.alloc(sizeLimit + 1);
      const result = await handle.read(bytes, 0, bytes.length, 0);
      if (result.bytesRead > sizeLimit) return null;
      return JSON.parse(bytes.subarray(0, result.bytesRead).toString('utf8'));
    } finally { await handle.close(); }
  } catch { return null; }
}
async function directDirectory(directory: string) {
  try {
    const stat = await fs.lstat(directory);
    return stat.isDirectory() && !stat.isSymbolicLink() && path.resolve(directory) === await fs.realpath(directory);
  } catch { return false; }
}

/**
 * Migrate a historical DSH snapshot only from data that reproduces its recorded provider
 * fingerprint. Failure returns no evidence. No settings, accounts or history are rewritten.
 */
export async function restoreLegacyDshResumeEvidence(
  snapshot: DshResumeSnapshot,
  options: ReadOptions & { currentEvidence?: DshResumeEvidence } = {},
): Promise<DshResumeEvidence | null> {
  options.signal?.throwIfAborted();
  const native = snapshot.runtime.native_config;
  if (native?.kind !== 'dsh' || !native.provider_sha256) return null;
  // An unchanged source can still prove a legacy runtime directly, including provider JSON.
  try { return { ...await captureDshResumeEvidence(snapshot, options), source: 'legacy_pin' }; }
  catch (error) { if (options.signal?.aborted) throw error; }
  if (!native.home) return null;

  const dshOptions = dshNativeResolutionOptions(snapshot);
  let live: Awaited<ReturnType<typeof readDshProviderReference>> | undefined;
  try { live = await readDshProviderReference(native, false, dshOptions); } catch {}
  options.signal?.throwIfAborted();
  let routeKeys: Set<string> | undefined;
  if (native.catalog_sha256) {
    try {
      const catalog = await readDshProviderCatalogue(native, dshOptions);
      if (catalog.contentHash === native.catalog_sha256)
        routeKeys = new Set(Object.values(catalog.providers).map(provider => provider.apiKeyEnv));
    } catch {}
    // Without the old catalogue we cannot prove which environment references were filtered.
    if (!routeKeys) return null;
  }
  const make = (raw: unknown) => {
    const recovered = verifiedLegacyProvider(snapshot, raw, live?.defaults);
    if (!recovered) return null;
    try { return selectedEvidence(snapshot, recovered.provider, recovered.defaults, routeKeys, 'legacy_pin'); }
    catch { return null; }
  };
  if (live) { const proof = make(live.provider); if (proof) return proof; }

  const home = snapshot.runtime.dsh?.home;
  if (!home || !path.isAbsolute(home) || !await directDirectory(home)) return null;
  const marker = path.join(home, '.crossnode-home');
  try {
    const stat = await fs.lstat(marker);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 ||
      await fs.readFile(marker, 'utf8') !== 'crossnode-dsh-controlled-home-v1\n') return null;
  } catch { return null; }
  const profiles = path.join(home, 'profiles');
  if (!await directDirectory(profiles)) return null;
  let directory;
  try { directory = await fs.opendir(profiles); } catch { return null; }
  for await (const entry of directory) {
    options.signal?.throwIfAborted();
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^crossnode-[a-f0-9-]+$/i.test(entry.name)) continue;
    const folder = path.join(profiles, entry.name);
    if (!await directDirectory(folder)) continue;
    const rows = await safeJsonFile(path.join(folder, 'cordis.patch.yml'));
    if (!Array.isArray(rows)) continue;
    // Controlled adapter writes only a JSON insertion list. Never evaluate plugins or YAML.
    for (const row of rows) if (Array.isArray(row?.insert)) for (const child of row.insert) {
      if (child?.id !== 'llm-selected-provider' || child?.name !== '@deepseek-ai/dsh-llm-pi-ai') continue;
      const proof = make(child.config?.providers?.[native.provider]);
      if (proof) return proof;
    }
  }
  return null;
}
