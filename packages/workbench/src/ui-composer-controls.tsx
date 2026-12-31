import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { liveLabels } from './lib-chat-i18n.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { read, type Data } from "./lib-api.ts";
import { useResource } from "./lib-hooks.ts";
import { MenuButton, type MenuItem, type MenuSection } from "./ui-menu.tsx";
import { effortName, useModelCatalog } from "./ui-model-options.tsx";
import { EffortControl, type EffortStop } from "./ui-effort-slider.tsx";
import { ClaudeEffortControl } from "./ui-claude-effort.tsx";
import { AntigravityEffortControl } from "./ui-antigravity-effort.tsx";
import { ModeButtons } from "./ui-composer-modes.tsx";
import { useAdvancedEffort } from './lib-effort-style.ts';
import { Button, Dialog, Field } from "./ui-kit.tsx";
import { codexFastChoice, formatDisplayModel, modelOptionDescription, selectedCatalogModel } from './lib-model-display.ts';
import { modelIdentifier } from '../../contracts/src/model-identifier-pattern.ts';
import type { Profile } from './lib-types.ts';
import type { ClaudeModeCapabilities, CodexModeCapabilities, NativeControls } from './lib-native-controls.ts';

export type Mode = "read" | "edit" | "execute";
type AgentProfile = NonNullable<Data<"conversations.get">["agent_profile"]> | Profile;
const EMPTY_MODELS: Data<'agent_profiles.models'>['models'] = [];

const PRESETS: Array<{
  id: string;
  modes: Mode[];
  label: string;
  description: string;
}> = liveLabels(() => ([
  {
    id: "read",
    modes: ["read"],
    label: tr("只读", "Read only"),
    description: tr("只读取项目文件，不做修改", "Read project files without changes"),
  },
  {
    id: "edit",
    modes: ["read", "edit"],
    label: tr("可改文件", "Edit files"),
    description: tr("在会话授权范围内写入和恢复文件", "Write and restore files within the session's authorized scope"),
  },
  {
    id: "execute",
    modes: ["read", "edit", "execute"],
    label: tr("改文件并运行命令", "Edit files and run commands"),
    description: tr("还可以运行已登记的命令", "Also run registered commands"),
  },
]));
const same = (a: Mode[], b: Mode[]) =>
  a.length === b.length && a.every((mode) => b.includes(mode));

export function permissionLabel(modes: Mode[]) {
  return (
    PRESETS.find((preset) => same(preset.modes, modes))?.label ?? tr("自定义权限", "Custom permissions")
  );
}

/**
 * File access for the next turns. The three common combinations are one keypress away;
 * running commands also needs registered commands chosen, which happens in the full
 * settings layer (`onMore`) rather than by silently allowing every command.
 */
export function PermissionMenu({
  projectId,
  modes,
  commands,
  disabled,
  busy,
  onChoose,
  onMore,
}: {
  projectId: string;
  modes: Mode[];
  /** Command profiles currently allowed for this conversation. */
  commands: string[];
  disabled?: boolean;
  busy?: boolean;
  onChoose: (modes: Mode[]) => void;
  onMore: (presetModes?: Mode[]) => void;
}) {
  useChatLocale();
  const [opened, setOpened] = useState(false);
  const registered = useResource(
    opened ? "commands:" + projectId : null,
    (signal) => read("commands.list", { project_id: projectId }, signal),
  );
  const none = registered.data !== undefined && registered.data.length === 0;
  const items: MenuItem[] = PRESETS.map((preset) => ({
    id: preset.id,
    label: preset.label,
    description:
      preset.id === "execute" && none
        ? tr("这个项目还没有登记命令", "No commands registered for this project")
        : preset.id === "execute" && !commands.length
          ? preset.description + tr("，接下来选择允许的命令", "; choose allowed commands next")
          : preset.description,
    checked: same(preset.modes, modes),
    disabled: preset.id === "execute" && none,
    onSelect: () => {
      if (same(preset.modes, modes)) return;
      if (preset.id === "execute" && !commands.length) onMore(preset.modes);
      else onChoose(preset.modes);
    },
  }));
  return (
    <MenuButton
      title={tr("文件权限", "File permissions")}
      icon="shield"
      label={permissionLabel(modes)}
      disabled={disabled}
      busy={busy}
      onOpen={() => setOpened(true)}
      sections={[
        { label: tr("文件权限", "File permissions"), items },
        {
          items: [
            {
              id: "more",
              label: tr("命令与其他设置…", "Commands and more…"),
              onSelect: () => onMore(),
            },
          ],
        },
      ]}
    />
  );
}

/**
 * Model and reasoning effort for the next turns, as a pair: the model menu, and next to it (after
 * the subagent and web search buttons, see ModeButtons) a compact effort chip that opens a slider (the menu itself only picks models). Mounting reads
 * only the Host's saved directory; opening either may request its first directory, without
 * blocking saved choices.
 */
export function ModelMenu({
  profile,
  model,
  modelProvider,
  effort,
  subagentPolicy,
  onChangeSubagentPolicy,
  webSearch,
  onChangeWebSearch,
  claudeModes,
  claudeNativeControls: nativeControls,
  onChangeClaudeModes,
  codexModes,
  onChangeCodexModes,
  disabled,
  busy,
  running,
  onChange,
  onChangeEffort,
}: {
  profile: AgentProfile;
  model: string | null;
  modelProvider: string | null;
  effort: string | null;
  subagentPolicy?: 'off' | 'balanced' | 'aggressive' | null;
  onChangeSubagentPolicy?: (policy: 'off' | 'balanced' | 'aggressive' | null) => void;
  webSearch?: 'disabled' | 'cached' | 'live' | null;
  onChangeWebSearch?: (mode: 'disabled' | 'cached' | 'live' | null) => void;
  claudeModes?: ClaudeModeCapabilities;
  /** The conversation's saved native controls (Claude modes, or Codex and Grok Fast mode). */
  claudeNativeControls?: NativeControls;
  onChangeClaudeModes?: (patch: {
    fast_mode?: boolean | null;
    ultracode?: boolean | null;
    output_style?: string | null;
    advisor_model?: string | null;
  }) => void;
  /** Codex or Grok session modes; Fast shows in the effort control only when the Host supports it. */
  codexModes?: CodexModeCapabilities;
  onChangeCodexModes?: (patch: { fast_mode?: boolean | null }) => void;
  disabled?: boolean;
  busy?: boolean;
  /** A reply is in progress; model and effort controls are disabled until it finishes. */
  running?: boolean;
  onChange: (
    model: string | null,
    effort: string | null,
    provider: string | null,
  ) => void;
  onChangeEffort?: (effort: string | null) => void;
}) {
  const locale = useChatLocale();
  const [opened, setOpened] = useState(false);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    if (disabled && manual) setManual(false);
  }, [disabled, manual]);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const change = useCallback((...args: Parameters<typeof onChange>) => changeRef.current(...args), []);
  const { catalog, loading, error, reload } = useModelCatalog(profile, {
    enabled: opened,
    cache: true,
  });
  const choices = catalog?.models ?? EMPTY_MODELS;
  const route = modelProvider ?? catalog?.current_model_provider ?? undefined;
  const matches = (
    m: (typeof choices)[number],
    id: string | null | undefined,
  ) => m.id === id && (!route || !m.provider || m.provider === route);
  const current = selectedCatalogModel(catalog, model ?? profile.model, modelProvider) ??
    (!model && profile.provider !== 'codex' ? choices.find(entry => entry.is_default) : undefined);
  const efforts = useMemo(
    () => (current?.reasoning_efforts ?? []).filter((e) => e.id.toLowerCase() !== 'default'),
    [current?.reasoning_efforts],
  );
  const effortText = (id: string) => effortName(id, efforts);
  const effortDescription = (id: string) => {
    switch (id) {
      case 'none':
        return tr('不做额外推理，直接回复', 'No extra reasoning; answers directly');
      case 'minimal':
        return tr('极少推理，响应最快', 'Minimal reasoning for the fastest replies');
      case 'low':
        return tr('简单问题快速回复', 'Quick replies to simple questions');
      case 'medium':
        return tr('轻度、日常任务', 'Light, casual tasks');
      case 'high':
        return tr('均衡的日常开发', 'Balanced for everyday work');
      case 'xhigh':
        return tr('复杂、细致的工作', 'Complex, detailed work');
      case 'max':
        return tr('最棘手的问题，耗时最长', 'The hardest problems. Takes longest.');
      default:
        return undefined;
    }
  };
  const isClaude = profile.provider === 'claude';
  const isCodex = profile.provider === 'codex';
  const isAntigravity = profile.provider === 'antigravity';
  // Grok offers Fast per model and plan, so its switch appears only where the catalog lists it
  // (or while a saved choice still needs a way to be turned off).
  const codexFast =
    (isCodex || (profile.provider === 'grok' &&
      (current?.supports_fast_mode === true || nativeControls?.fast_mode === true))) &&
    codexModes?.fast_mode.supported === true && !!onChangeCodexModes;
  // The member's own choice: its provider's effort panel, or the plain slider.
  const advancedEffort = useAdvancedEffort(profile.id);
  const profileSubagentPolicy: 'off' | 'balanced' | 'aggressive' =
    profile.subagent_policy === 'off' || profile.subagent_policy === 'aggressive'
      ? profile.subagent_policy
      : 'balanced';
  const effectiveSubagentPolicy: 'off' | 'balanced' | 'aggressive' =
    subagentPolicy ?? profileSubagentPolicy;
  const profileWebSearch: 'disabled' | 'cached' | 'live' =
    profile.web_search === 'live'
      ? 'live'
      : profile.web_search === 'cached' && isCodex
        ? 'cached'
        : 'disabled';
  const effectiveWebSearch: 'disabled' | 'cached' | 'live' =
    webSearch === 'live'
      ? 'live'
      : webSearch === 'cached' && isCodex
        ? 'cached'
        : webSearch === 'disabled'
          ? 'disabled'
          : profileWebSearch;
  const codexChoice = codexFastChoice(current, nativeControls, catalog?.current_fast_mode);
  const fastOn = codexFast ? codexChoice.selected : isClaude && nativeControls?.fast_mode === true;
  const ultracodeOn = isClaude && nativeControls?.ultracode === true;
  const ultracodeUnsupported =
    isClaude && efforts.length > 0 && !efforts.some((item) => item.id === 'xhigh' || item.id === 'max');
  const activeStyle =
    isClaude && nativeControls?.output_style && nativeControls.output_style !== 'default'
      ? nativeControls.output_style
      : null;
  const activeAdvisor =
    isClaude && nativeControls?.advisor_model ? nativeControls.advisor_model : null;
  // With no explicit pick the conversation launches with the profile's saved model first,
  // then the Agent's native current model; show that effective model by name.
  const modelText = model
    ? (current?.name ?? formatDisplayModel(model, profile.provider) ?? model)
    : (current?.name ??
        formatDisplayModel(profile.model ?? catalog?.current_model, profile.provider) ??
        tr("模型", "Model"));
  const realEffort = (id: string | null | undefined): string | null =>
    id && id.toLowerCase() !== 'default' ? id : null;
  // What "Default" resolves to: the profile / Agent current level when no model is picked,
  // otherwise the picked model's own default.
  const modelDefault = realEffort(current?.default_reasoning_effort);
  const defaultEffort =
    (!model ? (realEffort(profile.reasoning_effort) ?? realEffort(catalog?.current_reasoning_effort)) : null) ??
    modelDefault ??
    null;
  const triggerTitleParts = [
    tr("模型：", "Model: ") + modelText,
    ...(activeStyle ? [tr("输出风格：", "Style: ") + activeStyle] : []),
    ...(activeAdvisor
      ? [
          tr("顾问模型：", "Advisor: ") +
            (activeAdvisor === 'off' ? tr("已关闭", "Off") : activeAdvisor),
        ]
      : []),
    ...(running
      ? [tr("回复进行中，结束后可更改", "Reply in progress; wait to finish before changing")]
      : []),
  ];
  const label = (
    <span className="model-trigger-inline">
      <span className="model-trigger-name">{modelText}</span>
      {activeStyle ? (
        <span className="model-trigger-tag">
          <OutputStyleMark />
          <span className="model-trigger-tag-text">{activeStyle}</span>
        </span>
      ) : null}
      {activeAdvisor ? (
        <span className="model-trigger-tag">
          <AdvisorMark off={activeAdvisor === 'off'} />
          <span className="model-trigger-tag-text">
            {activeAdvisor === 'off' ? tr("无顾问", "No advisor") : activeAdvisor}
          </span>
        </span>
      ) : null}
    </span>
  );
  const providerLabels: Record<string, string> = {
    "deepseek-official": tr("DeepSeek 官方 API", "DeepSeek official API"),
    "deepseek-account": tr("DeepSeek 账号", "DeepSeek account"),
    minimax: "MiniMax",
    zcode: "ZCode",
    grok: "Grok",
    pi: "Pi",
    xai: "xAI",
    opencodego: "OpenCode Go",
  };
  const routeLabel = (provider: string) =>
    providerLabels[provider] ??
    (provider ||
      (profile.provider === "codex"
        ? "Codex"
        : profile.provider === "claude"
          ? "Claude Code"
          : profile.provider === "antigravity"
            ? "Antigravity"
            : profile.provider === "minimax"
              ? "MiniMax"
              : profile.provider === "zcode"
                ? "ZCode"
                : profile.provider === "grok"
                  ? "Grok"
                  : profile.provider === "pi"
                    ? "Pi"
                    : "Agent"));

  const groups = useMemo(() => {
    const groups = new Map<string, MenuItem[]>();
    for (const m of choices) {
      const key = m.provider ?? "";
      const items = groups.get(key) ?? [];
      items.push({
        id: "m:" + (m.provider ?? "") + ":" + m.id,
        label: m.name,
        // One line per model; the ID and description stay available on hover.
        title: modelOptionDescription(m),
        // No explicit pick yet: tick the model that is actually in effect.
        checked: model
          ? m.id === model && (!route || !m.provider || m.provider === route)
          : !!current && m.id === current.id && (m.provider ?? null) === (current.provider ?? null),
        onSelect: () => change(m.id,
          effort && m.reasoning_efforts?.some((e) => e.id === effort) ? effort : null,
          profile.provider === 'dsh' ? (m.provider ?? null) : null),
      });
      groups.set(key, items);
    }
    return groups;
  }, [choices, model, route, effort, profile.provider, change, current]);
  const customItems: MenuItem[] = [];
  if (model && !choices.some((m) => matches(m, model)))
    customItems.push({
      id: "m:" + (modelProvider ?? "") + ":" + model,
      label: model,
      description: tr("手动指定", "Custom"),
      checked: true,
      onSelect: () => {},
    });
  const actionItems: MenuItem[] = [];
  if (opened)
    actionItems.push({
      id: "reload",
      label: loading
        ? choices.length ? tr("更新中…", "Updating models…") : tr("读取中…", "Loading models…")
        : tr("刷新模型列表", "Reload models"),
      description: loading ? undefined : error || (catalog?.reason === 'MODEL_CATALOG_PENDING'
        ? tr("尚无已保存的模型列表", "No saved model list yet")
        : catalog?.reason ? tr("未读到模型列表", "Model list unavailable") : undefined),
      disabled: loading,
      closeOnSelect: false,
      onSelect: reload,
    });
  actionItems.push({
    id: "manual",
    label: tr("手动指定…", "Enter manually…"),
    onSelect: () => setManual(true),
  });

  const effortStops: EffortStop[] = useMemo(() => {
    void locale;
    // Only real levels: no "Default" stop. A conversation that never picked one sits on the
    // level actually in effect (see EffortControl's stopIndexFor).
    return efforts.map((e) => ({ id: e.id, label: effortText(e.id), description: effortDescription(e.id) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [efforts, locale]);
  const effortPlaceholder = loading
    ? tr("读取强度选项…", "Loading reasoning levels…")
    : error || catalog?.reason
      ? tr("模型列表读取后显示强度选项", "Reasoning levels appear after models load")
      : catalog
        ? tr("当前模型没有强度选项", "This model has no reasoning level options")
        : tr("正在读取强度选项…", "Loading reasoning levels…");
  // One provider needs no folding: its list sits cleanly in a compact scrollable pane.
  const single = groups.size === 1 ? [...groups][0] : null;
  const styleDescription = (style: string) => {
    switch (style) {
      case 'Concise':
        return tr('精炼直给，减少铺垫', 'Brief and direct answers');
      case 'Explanatory':
        return tr('附带思路与原因解释', 'Explains reasoning and choices');
      case 'Proactive':
        return tr('主动提示后续步骤与隐患', 'Anticipates follow-ups and edge cases');
      case 'Learning':
        return tr('偏教学引导，帮助理解细节', 'Interactive learning-oriented guidance');
      default:
        return undefined;
    }
  };
  // Fast mode sits with the effort slider (it is about how hard and how fast to think).
  const fastToggle =
    isClaude && claudeModes && onChangeClaudeModes
      ? {
          on: fastOn,
          label: tr('快速模式', 'Fast mode'),
          description:
            current?.supports_fast_mode === false
              ? tr('当前模型可能不支持快速模式', 'Selected model may not support fast mode')
              : tr('低延迟推理 · /fast', 'Lower-latency inference · /fast'),
          onToggle: (next?: boolean) => {
            const want = next ?? !fastOn;
            onChangeClaudeModes({ fast_mode: want ? true : null });
          },
        }
      : codexFast
        ? {
            on: fastOn,
            canEnable: !codexChoice.unavailableReason,
            label: tr('快速模式', 'Fast mode'),
            description: codexChoice.unavailableReason ??
              tr('更快推理，套餐用量消耗更高 · /fast', 'Faster inference at higher plan usage · /fast'),
            onToggle: (next?: boolean) => {
              const want = next ?? !fastOn;
              onChangeCodexModes!({ fast_mode: want });
            },
          }
        : null;
  const ultracodeToggle =
    isClaude && claudeModes && claudeModes.ultracode?.supported !== false && onChangeClaudeModes
      ? {
          on: ultracodeOn,
          label: 'Ultracode',
          description: ultracodeUnsupported
            ? tr('当前模型可能不支持 Ultracode 动态工作流', 'Selected model may not support Ultracode workflows')
            : tr('自动编排并行子代理工作流 · 仅本次会话，Token 消耗较高', 'Auto-orchestrate parallel workflow subagents · session-only, higher token use'),
          onToggle: (next?: boolean) => {
            const want = next ?? !ultracodeOn;
            onChangeClaudeModes({ ultracode: want ? true : null });
          },
        }
      : null;
  const showEffort =
    efforts.length > 0 || !!effort || !!fastToggle || !!ultracodeToggle || (!catalog && !!defaultEffort);
  const effortProps = {
    stops: effortStops,
    value: realEffort(effort),
    defaultEffort,
    modelDefault,
    labelOf: effortText,
    modelName: modelText,
    placeholder: effortPlaceholder,
    running,
    disabled,
    busy,
    onOpen: () => setOpened(true),
    onChange: (next: string | null) => {
      if (onChangeEffort) onChangeEffort(next);
      else change(model, next, modelProvider);
    },
  };

  const controlItems: MenuItem[] = [
    ...(isClaude && claudeModes && onChangeClaudeModes
      ? [
          {
            id: 'submenu:style',
            label: tr('输出风格', 'Output style'),
            value: activeStyle ? (
              <span className="menu-value-accent">{activeStyle}</span>
            ) : (
              tr('默认', 'Default')
            ),
            submenu: {
              items: [
                {
                  id: 'style:follow',
                  label: tr('默认', 'Default'),
                  description: tr('遵循 Claude 默认回复风格', 'Use Claude default response style'),
                  checked: !activeStyle,
                  onSelect: () => onChangeClaudeModes({ output_style: null }),
                },
                ...claudeModes.output_styles
                  .filter((style) => style !== 'default')
                  .map((style) => ({
                    id: 'style:' + style,
                    label: style,
                    description: styleDescription(style),
                    checked: activeStyle === style,
                    onSelect: () => onChangeClaudeModes({ output_style: style }),
                  })),
              ],
            },
            onSelect: () => {},
          },
          {
            id: 'submenu:advisor',
            label: tr('顾问模型', 'Advisor'),
            value: activeAdvisor ? (
              <span className="menu-value-accent">
                {activeAdvisor === 'off' ? tr('已关闭', 'Off') : activeAdvisor}
              </span>
            ) : (
              tr('默认', 'Default')
            ),
            submenu: {
              caption: tr(
                '在关键决策节点向更强模型请求二次把关。',
                'Consult a stronger advisor model at key decision points.',
              ),
              items: [
                {
                  id: 'advisor:follow',
                  label: tr('跟随默认', 'Default'),
                  checked: !activeAdvisor,
                  onSelect: () => onChangeClaudeModes({ advisor_model: null }),
                },
                ...claudeModes.advisor_models.map((advisor) => ({
                  id: 'advisor:' + advisor,
                  label: advisor === 'off' ? tr('关闭（off）', 'Off') : advisor,
                  checked: activeAdvisor === advisor,
                  onSelect: () => onChangeClaudeModes({ advisor_model: advisor }),
                })),
              ],
            },
            onSelect: () => {},
          },
        ]
      : []),
  ];

  const sections: MenuSection[] = [
    ...(single
      ? [
          {
            id: "models",
            items: [...customItems, ...single[1]],
            scroll: true,
          },
        ]
      : [
          ...(customItems.length
            ? [{ id: "custom", label: tr("模型", "Model"), items: customItems }]
            : []),
          ...[...groups].map(([provider, items]) => ({
            id: "provider:" + provider,
            label: routeLabel(provider),
            items,
            collapsible: true,
            defaultExpanded: provider === (route ?? current?.provider ?? ""),
            current: provider === (current?.provider ?? route ?? ""),
          })),
        ]),
    ...(controlItems.length ? [{ id: "controls", items: controlItems }] : []),
    { id: "actions", layout: "actions", items: actionItems },
  ];
  return (
    <>
      <span className="model-effort-pair">
        <MenuButton
          title={triggerTitleParts.join(' · ')}
          label={label}
          align="end"
          menuClassName="menu-pop-model"
          disabled={disabled}
          busy={busy}
          quiet
          chevron={false}
          onOpen={() => setOpened(true)}
          sections={sections}
        />
        <ModeButtons
          provider={profile.provider}
          subagent={{
            mode: effectiveSubagentPolicy,
            fallback: profileSubagentPolicy,
            onChange: onChangeSubagentPolicy,
          }}
          web={{ mode: effectiveWebSearch, fallback: profileWebSearch, onChange: onChangeWebSearch }}
          disabled={disabled}
          busy={busy}
          running={running}
        />
        {/* Claude and Antigravity have panels of their own unless the member turned them off;
            all three controls take the same contract. */}
        {!showEffort ? null : advancedEffort && isClaude ? (
          <ClaudeEffortControl
            {...effortProps}
            fast={fastToggle && { ...fastToggle, unsupported: current?.supports_fast_mode === false }}
            ultracode={ultracodeToggle && { ...ultracodeToggle, unsupported: ultracodeUnsupported }}
          />
        ) : advancedEffort && isAntigravity ? (
          <AntigravityEffortControl {...effortProps} modelId={current?.id ?? model} />
        ) : (
          <EffortControl {...effortProps} fast={fastToggle} ultracode={ultracodeToggle} />
        )}
      </span>
      {manual ? (
        <ManualModel
          initial={model ?? ""}
          onClose={() => setManual(false)}
          onSave={(value) => {
            setManual(false);
            change(value, null, modelProvider);
          }}
        />
      ) : null}
    </>
  );
}

/** A pen: stands in for the output style's name when the toolbar is short of room. */
function OutputStyleMark() {
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="m3 13 .75-3.1 6.9-6.9a1.35 1.35 0 0 1 1.9 0l.45.45a1.35 1.35 0 0 1 0 1.9l-6.9 6.9L3 13ZM9.4 4.3l2.3 2.3"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A light bulb for the advisor model, struck through when the advisor is off. */
function AdvisorMark({ off }: { off: boolean }) {
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6 11.2c0-1.3-2-2.2-2-4.7a4 4 0 0 1 8 0c0 2.5-2 3.4-2 4.7H6ZM6.6 13.7h2.8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {off ? (
        <path d="M3 13 13 3" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
      ) : null}
    </svg>
  );
}

function ManualModel({
  initial,
  onClose,
  onSave,
}: {
  initial: string;
  onClose: () => void;
  onSave: (model: string) => void;
}) {
  useChatLocale();
  const [value, setValue] = useState(initial);
  const valid = modelIdentifier.test(value.trim());
  return (
    <Dialog
      open
      title={tr("手动指定模型", "Enter model name")}
      onClose={onClose}
      onSubmit={() => valid && onSave(value.trim())}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {tr("取消", "Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!valid}>
            {tr("使用这个模型", "Use model")}</Button>
        </>
      }
    >
      <Field label={tr("模型名称", "Model name")}>
        <input
          className="input mono"
          autoFocus
          value={value}
          maxLength={200}
          aria-invalid={!!value.trim() && !valid}
          onChange={(event) => setValue(event.target.value)}
        />
        {value.trim() && !valid ? <span className="hint">{tr('请输入有效的模型名称，可包含原生 [1m] 后缀。', 'Enter a valid model name; the native [1m] suffix is supported.')}</span> : null}
      </Field>
    </Dialog>
  );
}
