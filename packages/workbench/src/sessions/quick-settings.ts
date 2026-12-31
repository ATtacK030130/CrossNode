import type { Conversation, Mode } from './session-helpers.tsx';
import type { PermissionMode } from '../ui-permissions.tsx';
import {
  claudeModesPatch,
  codexFastModePatch,
  grokFastModePatch,
  nativePermissionPatch,
  type NativePermissionOption,
} from '../lib-native-controls.ts';
import type { Data, Params } from '../lib-api.ts';
import { modelCatalogKey, sharedModelCatalogCache } from '../lib-model-catalog-cache.ts';
import { modelCatalogLookupProfile } from '../lib-model-catalog-profile.ts';
import { codexFastChoice, selectedCatalogModel } from '../lib-model-display.ts';

export type ClaudeModesPatch = {
  fast_mode?: boolean | null;
  ultracode?: boolean | null;
  output_style?: string | null;
  advisor_model?: string | null;
};

/** Codex and Grok session modes; only Fast (Codex `serviceTier`, Grok `fast`) today. `null` clears the choice. */
export type CodexModesPatch = {
  fast_mode?: boolean | null;
};

export type QuickPatch = {
  modes?: Mode[];
  permission?: PermissionMode;
  nativePermission?: NativePermissionOption;
  claudeModes?: ClaudeModesPatch;
  codexModes?: CodexModesPatch;
  runtime?: {
    model: string | null;
    effort: string | null;
    provider: string | null;
  };
  /** Effort-only tweak; rebases on top of the latest model/provider instead of clobbering them. */
  effort?: string | null;
  /** Antigravity per-conversation subagent strategy override (`null` reverts to profile default). */
  subagentPolicy?: 'off' | 'balanced' | 'aggressive' | null;
  /** Per-conversation native web search override (`null` reverts to profile default). */
  webSearch?: 'disabled' | 'cached' | 'live' | null;
};

export type QuickKind = 'modes' | 'model' | 'permission' | 'claude_modes' | 'codex_modes';

export interface QuickEntry {
  kind: QuickKind;
  patch: QuickPatch;
}

export function isNonPermissionQuickKind(kind: QuickKind): boolean {
  return kind === 'model' || kind === 'claude_modes' || kind === 'codex_modes';
}

/**
 * Coalesce back-to-back model/effort/Claude-mode tweaks into one queued update so rapid clicks
 * (such as dragging effort and immediately toggling fast mode) never race on stale revisions.
 */
export function enqueueQuickEntry(queue: QuickEntry[], next: QuickEntry): QuickEntry[] {
  const tail = queue.at(-1);
  if (tail && isNonPermissionQuickKind(tail.kind) && isNonPermissionQuickKind(next.kind)) {
    const merged: QuickPatch = { ...tail.patch };
    if (next.patch.runtime) {
      merged.runtime = next.patch.runtime;
      delete merged.effort;
    } else if (next.patch.effort !== undefined) {
      if (merged.runtime) merged.runtime = { ...merged.runtime, effort: next.patch.effort };
      else merged.effort = next.patch.effort;
    }
    if (next.patch.claudeModes) {
      merged.claudeModes = { ...merged.claudeModes, ...next.patch.claudeModes };
    }
    if (next.patch.codexModes) {
      merged.codexModes = { ...merged.codexModes, ...next.patch.codexModes };
    }
    if (next.patch.subagentPolicy !== undefined) {
      merged.subagentPolicy = next.patch.subagentPolicy;
    }
    if (next.patch.webSearch !== undefined) {
      merged.webSearch = next.patch.webSearch;
    }
    return [...queue.slice(0, -1), { kind: next.kind, patch: merged }];
  }
  return [...queue, next];
}

/** Recheck the destination model on each save, including queued edits and revision retries. */
function codexFastOverride(c: Conversation, patch: QuickPatch) {
  const requested = patch.codexModes?.fast_mode;
  const profile = c.agent_profile;
  if ((profile?.provider !== 'codex' && profile?.provider !== 'grok') || (!patch.runtime && requested !== true)) return requested;
  const key = modelCatalogKey(modelCatalogLookupProfile(profile));
  const catalog = sharedModelCatalogCache.peek(key)?.value as Data<'agent_profiles.models'> | undefined;
  const previousId = c.runtime_options.model ?? profile.model ?? catalog?.current_model;
  const nextId = patch.runtime ? patch.runtime.model ?? profile.model ?? catalog?.current_model : previousId;
  const nextModel = selectedCatalogModel(catalog, nextId, patch.runtime ? patch.runtime.provider : c.runtime_options.model_provider);
  const { unavailableReason } = codexFastChoice(nextModel, c.settings.native_controls, catalog?.current_fast_mode);
  if (!unavailableReason) return requested;
  if (nextId !== previousId) {
    const previousModel = selectedCatalogModel(catalog, previousId, c.runtime_options.model_provider);
    const previous = codexFastChoice(previousModel, c.settings.native_controls, catalog?.current_fast_mode);
    if (requested === true || (requested === undefined && previous.selected)) return false;
  }
  if (requested === true) throw new Error(unavailableReason);
  return requested;
}

export function buildConversationUpdateParams(
  c: Conversation,
  patch: QuickPatch,
  options: { dshNativePlan?: boolean } = {},
): Params<'conversations.update'> {
  const nativePatch = patch.nativePermission
    ? {
        ...nativePermissionPatch(patch.nativePermission, c.settings),
        ...(c.agent_profile?.provider === 'dsh' && options.dshNativePlan
          ? { work_mode: c.settings.work_mode }
          : {}),
      }
    : null;
  const preservedSubagentPolicy =
    patch.subagentPolicy !== undefined
      ? patch.subagentPolicy
      : c.runtime_options.subagent_policy;
  const preservedWebSearch =
    patch.webSearch !== undefined
      ? patch.webSearch
      : c.runtime_options.web_search;
  const runtimeOptions = patch.runtime
    ? {
        model: patch.runtime.model,
        model_provider: patch.runtime.provider,
        reasoning_effort: patch.runtime.effort,
        ...(preservedSubagentPolicy !== undefined ? { subagent_policy: preservedSubagentPolicy } : {}),
        ...(preservedWebSearch !== undefined ? { web_search: preservedWebSearch } : {}),
      }
    : patch.effort !== undefined || patch.subagentPolicy !== undefined || patch.webSearch !== undefined
      ? {
          ...(c.runtime_options.model !== undefined ? { model: c.runtime_options.model } : {}),
          ...(c.runtime_options.model_provider !== undefined
            ? { model_provider: c.runtime_options.model_provider }
            : {}),
          ...(patch.effort !== undefined
            ? { reasoning_effort: patch.effort }
            : c.runtime_options.reasoning_effort !== undefined
              ? { reasoning_effort: c.runtime_options.reasoning_effort }
              : {}),
          ...(preservedSubagentPolicy !== undefined ? { subagent_policy: preservedSubagentPolicy } : {}),
          ...(preservedWebSearch !== undefined ? { web_search: preservedWebSearch } : {}),
        }
      : undefined;
  let settings: Params<'conversations.update'>['settings'];
  const fastMode = codexFastOverride(c, patch);
  if (patch.modes) {
    settings = {
      ...c.settings,
      authorization: {
        ...c.settings.authorization,
        modes: patch.modes,
        command_profiles: patch.modes.includes('execute')
          ? c.settings.authorization.command_profiles
          : [],
      },
      expected_extensions_hash: undefined,
    };
  } else if (patch.permission) {
    settings = {
      ...c.settings,
      authorization: {
        ...c.settings.authorization,
        permission_mode: patch.permission,
        full_access_confirmed: patch.permission === 'full_access',
      },
      expected_extensions_hash: undefined,
    };
  } else if (nativePatch) {
    settings = {
      ...c.settings,
      ...nativePatch,
      authorization: { ...c.settings.authorization, ...nativePatch.authorization },
      expected_extensions_hash: undefined,
    };
  } else if (patch.claudeModes) {
    settings = {
      ...c.settings,
      native_controls: claudeModesPatch(c.settings.native_controls, patch.claudeModes),
      expected_extensions_hash: undefined,
    };
  } else if (fastMode !== undefined) {
    settings = {
      ...c.settings,
      native_controls: (c.agent_profile?.provider === 'grok' ? grokFastModePatch : codexFastModePatch)(
        c.settings.native_controls,
        fastMode,
        c.settings.authorization.permission_mode,
      ),
      expected_extensions_hash: undefined,
    };
  }
  return {
    conversation_id: c.id,
    expected_revision: c.revision,
    ...(patch.nativePermission && c.agent_profile?.provider === 'dsh'
      ? { dsh_control_selection: ['native_controls' as const] }
      : {}),
    ...(runtimeOptions ? { runtime_options: runtimeOptions } : {}),
    ...(settings ? { settings } : {}),
  };
}

export function isConfirmedVersionConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; uncertain?: unknown };
  return candidate.code === 'VERSION_CONFLICT' && candidate.uncertain === false;
}

/**
 * Applies a scoped conversation update. When `allowRebase` is enabled and the server proves no
 * side effect occurred (`uncertain === false` with `VERSION_CONFLICT`), reloads the latest
 * conversation and replays the scoped patch on top of it.
 */
export async function updateConversationWithRebase(options: {
  initial: Conversation;
  allowRebase: boolean;
  maxRetries?: number;
  buildParams: (current: Conversation) => Params<'conversations.update'>;
  update: (params: Params<'conversations.update'>) => Promise<Conversation>;
  reload: () => Promise<Conversation>;
  onAccepted?: (conversation: Conversation) => void;
}): Promise<Conversation> {
  const maxRetries = options.allowRebase ? (options.maxRetries ?? 2) : 0;
  let current = options.initial;
  for (let attempt = 0; ; attempt++) {
    try {
      const updated = await options.update(options.buildParams(current));
      options.onAccepted?.(updated);
      return updated;
    } catch (error) {
      if (!options.allowRebase || attempt >= maxRetries || !isConfirmedVersionConflict(error)) {
        throw error;
      }
      const latest = await options.reload();
      options.onAccepted?.(latest);
      if (latest.archived || latest.deleted) throw error;
      current = latest;
    }
  }
}
