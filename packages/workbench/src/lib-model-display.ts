import type { CatalogModel, ModelCatalog } from '../../agent-host/src/model-catalog.ts';
import { t as tr } from './lib-i18n.ts';
import type { NativeControls } from './lib-native-controls.ts';

/** A manual model absent from the catalog cannot borrow the default model's capabilities. */
export function selectedCatalogModel(
  catalog: ModelCatalog | null | undefined,
  model: string | null | undefined,
  modelProvider?: string | null,
) {
  const id = model ?? catalog?.current_model;
  const route = modelProvider ?? catalog?.current_model_provider;
  return catalog?.models.find(
    (entry) => (id ? entry.id === id : entry.is_default) && (!route || !entry.provider || entry.provider === route),
  );
}

/** Fast mode for the providers whose catalog says which models have it: Codex and Grok. */
export function codexFastChoice(model: CatalogModel | undefined, controls: NativeControls | undefined, configured?: boolean) {
  const saved = !controls?.provider || controls.provider === 'codex' || controls.provider === 'grok'
    ? controls?.fast_mode : undefined;
  const supported = model?.supports_fast_mode;
  return {
    selected: saved ?? (supported === true && configured === true),
    unavailableReason: supported === true ? null : supported === false
      ? tr('此模型不支持快速模式', 'This model does not support fast mode')
      : tr('模型目录尚未确认此模型支持快速模式', 'Fast mode support is unknown for this model'),
  };
}

/**
 * Format a native model ID for display. MiniMax-owned models omit the redundant
 * `minimax/` prefix (e.g. `minimax/MiniMax-M4` -> `MiniMax-M4`), and ZCode models
 * strip leading `account:<provider>/` or `<providerId>/` display noise (e.g.
 * `account:zai-individual-coding-plan/GLM-5.4` -> `GLM-5.4`), while third-party
 * routed models keep their provider prefix intact.
 */
export function formatDisplayModel(
  model: string | null | undefined,
  provider?: string | null,
): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  if (provider === 'minimax' || /^minimax\//i.test(trimmed)) {
    const match = /^minimax\/(.+)$/i.exec(trimmed);
    if (match) {
      const bare = match[1]!.trim();
      if (!bare) return trimmed;
      return /^minimax(?=[-_\s.]|[A-Z0-9])/i.test(bare) ? bare : `MiniMax-${bare}`;
    }
  }
  if (provider === 'zcode' || /^account:[^/\s]+\//i.test(trimmed)) {
    const accountMatch = /^account:[^/\s]+\/(.+)$/i.exec(trimmed);
    if (accountMatch) {
      const bare = accountMatch[1]!.trim();
      if (bare) return bare;
    }
    if (provider === 'zcode') {
      const slashMatch = /^[^/\s]+\/(.+)$/.exec(trimmed);
      if (slashMatch) {
        const bare = slashMatch[1]!.trim();
        if (bare) return bare;
      }
    }
  }
  return trimmed;
}

/** Preserve the selectable native value; a resolved ID is display metadata only. */
export function modelOptionDescription(model: CatalogModel): string {
  const identifiers = [
    ...new Set(
      [model.resolved_model, model.id]
        .filter((id): id is string => !!id)
        .map((id) => formatDisplayModel(id, model.provider) ?? id),
    ),
  ];
  return [...identifiers, model.description].filter(Boolean).join(' · ');
}

export function modelOptionLabel(model: CatalogModel): string {
  return model.resolved_model && model.resolved_model !== model.name
    ? `${model.name} · ${model.resolved_model}`
    : model.name;
}
