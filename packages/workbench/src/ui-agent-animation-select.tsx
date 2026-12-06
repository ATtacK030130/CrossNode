import { t as agentT, useLocale } from './lib-i18n.ts';
import { useState } from 'react';
import type { AnimationPack, AnimationPackDefinition } from '../../teams/src/animation-contracts.ts';
import { read } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { animationProviderKey, resolveAnimationBinding } from './lib-animation-player.ts';
import { characterLabelForProvider } from './lib-agent-character.ts';
import { CharacterAnimationPreview } from './ui-avatar.tsx';
import { Button, Field } from './ui-kit.tsx';
import './styles-agent-animation-select.css';
import { Select } from './ui-select.tsx';

export interface AgentAnimationSelection { pack_id: string; pack_revision: number }
export function useAgentAnimationDraft(enabled: boolean) {
  useLocale();
  const [selection, updateSelection] = useState<AgentAnimationSelection | null>(null);
  const [selectedSnapshot, setSelectedSnapshot] = useState<AnimationPack | undefined>();
  const catalogue = useResource(enabled ? 'new-agent-animation-packs' : null,
    signal => read('character_animations.catalogue', {}, signal));
  const available = catalogue.data?.packs.filter(pack => !pack.archived_at) ?? [];
  const setSelection = (next: AgentAnimationSelection | null) => {
    updateSelection(next);
    setSelectedSnapshot(next ? [...available, ...(catalogue.data?.pack_versions ?? [])]
      .find(pack => pack.id === next.pack_id && pack.revision === next.pack_revision) : undefined);
  };
  const activeHead = selection ? available.find(pack => pack.id === selection.pack_id) : undefined;
  const selected = selection && activeHead ? [activeHead, ...(catalogue.data?.pack_versions ?? []), selectedSnapshot]
    .find(pack => pack?.id === selection.pack_id && pack.revision === selection.pack_revision && !pack.archived_at) : undefined;
  const problem = !selection ? null : catalogue.loading ? agentT("正在核对所选动画…", "Checking the selected animation…")
    : catalogue.error ? agentT("暂时无法核对动画，可刷新或使用默认角色。", "Cannot verify this animation. Refresh or use the default character.")
    : !selected ? agentT("这套动画已归档或不可用，请重新选择。", "This animation set is archived or unavailable. Choose another.") : null;
  return { selection, setSelection, catalogue, available, selected, problem };
}
export type AgentAnimationDraft = ReturnType<typeof useAgentAnimationDraft>;

/** Draft-only selection. Binding is committed atomically with the new Agent profile. */
export function AgentAnimationSelect({ provider, draft, disabled = false }: {
  provider: string; draft: AgentAnimationDraft; disabled?: boolean;
}) {
  useLocale();
  const { selection, setSelection, catalogue, available, selected, problem } = draft;
  const inherited = resolveAnimationBinding(catalogue.data, '', provider)?.pack;
  const builtin = animationProviderKey(provider);
  const preview: AnimationPackDefinition = selected ?? inherited ?? {
    name: characterLabelForProvider(provider), base: 'builtin', builtin_provider: builtin,
    poster_media_id: null, slots: {},
  };
  const value = selection ? `${selection.pack_id}@${selection.pack_revision}` : '';
  return <section className="agent-animation-choice" aria-label={agentT("角色与动画设置", "Character and animation settings")}>
    <div className="agent-animation-preview" aria-hidden="true">
      <CharacterAnimationPreview pack={preview} media={catalogue.data?.media ?? []} slot="daily" size={64} playing={false} />
    </div>
    <div className="agent-animation-content">
      <Field label={agentT("角色与动画", "Characters & animations")} error={problem}>
        <Select className="select" value={value} disabled={disabled} onChange={event => {
          const pack = available.find(item => `${item.id}@${item.revision}` === event.target.value);
          setSelection(pack ? { pack_id: pack.id, pack_revision: pack.revision } : null);
        }}>
          <option value="">{agentT("跟随默认角色", "Use default character")}</option>
          {selection && !available.some(pack => `${pack.id}@${pack.revision}` === value) &&
            <option value={value}>{selected ? `${selected.name} · r${selected.revision}` : agentT("所选动画 · 待核对", "Selected animation · Pending verification")}</option>}
          {available.map(pack => <option key={pack.id} value={`${pack.id}@${pack.revision}`}>{pack.name} · r{pack.revision}</option>)}
        </Select>
      </Field>
      <div className="agent-animation-foot">
        <span>{catalogue.loading ? agentT("正在读取素材…", "Loading media…") : catalogue.error ? agentT("素材暂不可用，仍可使用默认角色。", "Media unavailable. You can still use the default character.")
          : available.length ? selection ? agentT("仅用于这个 Agent", "Only for this Agent") : inherited?.name ?? characterLabelForProvider(provider)
          : agentT("可先在设置 → 管理 → 角色与动画中保存一套动画。", "Save an animation set in Settings → Manage → Characters & animations first.")}</span>
        <Button small variant="quiet" disabled={disabled || catalogue.loading} onClick={catalogue.reload}>{agentT("刷新素材", "Refresh media")}</Button>
      </div>
    </div>
  </section>;
}
