import { claudeConfigurationScopeSnapshot, runtimeConfigurationSnapshot } from './runtime-config-stamp.ts';
import type { ModelCatalog } from './model-catalog.ts';
import { codexConfigurationScopeSnapshot, type CodexConfigurationEvidence } from './codex-config-scope.ts';

type Input = Parameters<typeof runtimeConfigurationSnapshot>[0];

/** Reuse the ordinary runtime's configuration scope. The global picker alone
 * excludes project-specific settings because it has no project/cwd identity. */
export async function claudeCatalogScopeStamp(input: Input, options: { includeProjectSettings?: boolean } = {}): Promise<string | null> {
  const scope = await claudeConfigurationScopeSnapshot(input);
  // The global model picker has no project/cwd. Do not leak project-specific
  // provider overrides into it; the ordinary profile probe remains available.
  if (!options.includeProjectSettings && scope.hasProjectSettings) return null;
  return scope.stamp;
}

/** Read the initializer already owned by this exact CLI; never initialize or
 * prompt a replacement. A concurrent runtime replacement invalidates the read. */
export async function readResidentClaudeCatalog(options: {
  input: Input;
  stamp: string;
  scopeStamp: string;
  current: () => boolean;
  catalog: () => ModelCatalog | undefined;
}): Promise<ModelCatalog | null> {
  if (options.input.provider !== 'claude' || !options.current()) return null;
  try {
    const [snapshot, scope] = await Promise.all([
      runtimeConfigurationSnapshot(options.input), claudeCatalogScopeStamp(options.input),
    ]);
    if (!options.current() || snapshot.stamp !== options.stamp || scope !== options.scopeStamp) return null;
    return options.catalog() ?? null;
  } catch { return null; }
}

/** A global picker cannot adopt a directory scoped by a conversation's project. */
export async function codexCatalogScopeStamp(input: Input, options: { includeProjectSettings?: boolean; evidence?:CodexConfigurationEvidence } = {}): Promise<string | null> {
  const scope = await codexConfigurationScopeSnapshot(input, options.evidence);
  return !options.includeProjectSettings && scope.hasProjectSettings ? null : scope.stamp;
}

/** Read only from an already-owned App Server. Native layers/requirements and
 * file metadata are rechecked around the catalog read, including changes that
 * occur while model/list is in flight. No alternate process is launched here. */
export async function readResidentCodexCatalog(options: {
  input: Input;
  stamp: string;
  scopeStamp: string;
  configurationStamp: string;
  current: () => boolean;
  configuration: () => Promise<CodexConfigurationEvidence | undefined>;
  catalog: () => Promise<ModelCatalog | undefined>;
}): Promise<ModelCatalog | null> {
  if (options.input.provider !== 'codex' || !options.current()) return null;
  const valid = async () => {
    const configuration = await options.configuration();
    if (!configuration || configuration.stamp !== options.configurationStamp || configuration.hasProjectSettings) return false;
    const [snapshot, scope] = await Promise.all([
      runtimeConfigurationSnapshot(options.input), codexCatalogScopeStamp(options.input,{evidence:configuration}),
    ]);
    return options.current() && snapshot.stamp === options.stamp && scope === options.scopeStamp &&
      configuration?.stamp === options.configurationStamp && !configuration.hasProjectSettings;
  };
  try {
    if (!await valid()) return null;
    const catalog = await options.catalog();
    if (!catalog || catalog.provider !== 'codex' || !await valid()) return null;
    return catalog;
  } catch { return null; }
}
