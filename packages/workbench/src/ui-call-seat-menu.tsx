import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { effortName, useModelCatalog } from './ui-model-options.tsx';
import { AgentFace } from './ui-pixel-mascot.tsx';
import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import type { Profile } from './lib-types.ts';
import './styles-agent-call.css';

export type CallPermissionMode = 'full_access' | 'auto' | 'ask' | 'read_only';

export const PERMISSION_OPTIONS: {
  id: CallPermissionMode;
  label: () => string;
  description: () => string;
}[] = [
  {
    id: 'full_access',
    label: () => tr('完全权限', 'Full access'),
    description: () => tr('读写文件、执行命令都不再询问', 'Edits files and runs commands without asking'),
  },
  {
    id: 'auto',
    label: () => tr('自动批准', 'Auto approve'),
    description: () => tr('自动批准文件编辑，其余操作会询问', 'Approves file edits; asks for the rest'),
  },
  {
    id: 'ask',
    label: () => tr('每次询问', 'Ask each time'),
    description: () => tr('操作前都先问你', 'Asks you before acting'),
  },
  {
    id: 'read_only',
    label: () => tr('只读', 'Read only'),
    description: () => tr('只能查看，不修改文件、不执行命令', 'Can look, but never edits or runs commands'),
  },
];

export const permissionText = (mode: CallPermissionMode) =>
  PERMISSION_OPTIONS.find((option) => option.id === mode)?.label() ?? mode;

export const CHECK = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 14 14"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 7.4 5.7 10 11 4.2" />
  </svg>
);

const SEAT_MENU_WIDTH = 288;

export interface CallSeatMenuSeat {
  profile: Profile;
  model: string | null;
  modelProvider: string | null;
  effort: string | null;
  permissionMode?: CallPermissionMode;
  reusesContext?: boolean;
}

export interface CallSeatMenuPatch {
  model?: string | null;
  modelProvider?: string | null;
  effort?: string | null;
  permissionMode?: CallPermissionMode;
  reusesContext?: boolean;
}

export type CallSeatMenuAnchor =
  | React.RefObject<HTMLElement | null>
  | (() => HTMLElement | null);

function resolveAnchor(anchor: CallSeatMenuAnchor): HTMLElement | null {
  return typeof anchor === 'function' ? anchor() : anchor.current;
}

/** Shared model + reasoning-effort popover used by both Collaborator Call seats and `/swarm` inline `@Agent` pills. */
export function CallSeatMenu({
  seat,
  anchor,
  canReuse = false,
  mode = 'call',
  onUpdate,
  onRemove,
  onClose,
}: {
  seat: CallSeatMenuSeat;
  anchor: CallSeatMenuAnchor;
  canReuse?: boolean;
  mode?: 'call' | 'swarm';
  onUpdate: (patch: CallSeatMenuPatch) => void;
  /** Left out where the collaborator itself is not up for removal. */
  onRemove?: () => void;
  onClose: () => void;
}) {
  useChatLocale();
  const node = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const [position, setPosition] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  } | null>(null);
  const { catalog, loading, error } = useModelCatalog(seat.profile, { enabled: true, cache: true });

  // Placed when opened and anchored by the edge nearest the token, so later choices never move it.
  useLayoutEffect(() => {
    let retryFrame = 0;
    const place = () => {
      const box = resolveAnchor(anchorRef.current)?.getBoundingClientRect();
      if (!box) {
        if (!retryFrame) {
          retryFrame = requestAnimationFrame(() => {
            retryFrame = 0;
            place();
          });
        }
        return;
      }
      const left = Math.max(8, Math.min(box.left, window.innerWidth - SEAT_MENU_WIDTH - 8));
      const above = box.top > window.innerHeight - box.bottom;
      const next = above
        ? { left, bottom: window.innerHeight - box.top + 6, maxHeight: box.top - 14 }
        : { left, top: box.bottom + 6, maxHeight: window.innerHeight - box.bottom - 14 };
      setPosition((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.maxHeight === next.maxHeight
          ? prev
          : next,
      );
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      if (retryFrame) cancelAnimationFrame(retryFrame);
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchor]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      const anchorEl = resolveAnchor(anchorRef.current);
      if (node.current?.contains(target) || anchorEl?.contains(target)) return;
      close.current();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close.current();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const models = catalog?.models ?? [];
  const route = seat.modelProvider ?? catalog?.current_model_provider ?? undefined;
  const matches = (m: (typeof models)[number], id: string | null | undefined) =>
    m.id === id && (!route || !m.provider || m.provider === route);
  const current = seat.model
    ? models.find((m) => matches(m, seat.model))
    : (models.find((m) => matches(m, seat.profile.model ?? catalog?.current_model)) ??
      models.find((m) => m.is_default));
  const efforts = current?.reasoning_efforts ?? [];
  // With nothing picked the seat runs the profile's / Agent's model and level: show those directly.
  const inheritedModel = seat.profile.model ?? catalog?.current_model ?? null;
  const modelText = seat.model ? (current?.name ?? seat.model) : (current?.name ?? inheritedModel);
  const inheritedEffort = seat.model
    ? undefined
    : (seat.profile.reasoning_effort ?? catalog?.current_reasoning_effort);
  const shownEffort = seat.effort ?? inheritedEffort ?? current?.default_reasoning_effort ?? null;
  const effortText = (id: string) => effortName(id, efforts);
  const summary = [
    modelText,
    shownEffort ? tr('推理', 'Effort ') + effortText(shownEffort) : null,
    mode === 'call' && seat.permissionMode ? permissionText(seat.permissionMode) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const option = (
    key: string,
    label: string,
    description: string | null | undefined,
    checked: boolean,
    pick: () => void,
    className = '',
  ) => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className={'csm-opt ' + className}
      onClick={pick}
    >
      <span className="csm-opt-text">
        <span>{label}</span>
        {description ? <small>{description}</small> : null}
      </span>
      <span className="csm-check">{checked ? CHECK : null}</span>
    </button>
  );

  const customModel = seat.model && !models.some((m) => matches(m, seat.model)) ? seat.model : null;
  const reuseVisible = mode === 'call' && (canReuse || !!seat.reusesContext);

  return createPortal(
    <div
      ref={node}
      className="call-seat-menu"
      data-mode={mode}
      role="menu"
      aria-label={tr('{0} 的设置', '{0} settings', { 0: seat.profile.name })}
      style={{
        left: position?.left ?? 0,
        top: position?.top,
        bottom: position?.bottom,
        maxHeight: position?.maxHeight,
        visibility: position ? 'visible' : 'hidden',
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="csm-head">
        <AgentFace profile={seat.profile} size={40} />
        <div>
          <b>{seat.profile.name}</b>
          <small>{summary}</small>
        </div>
      </div>
      <div className="csm-sep" />
      <div className="csm-label">{tr('模型', 'Model')}</div>
      <div className="csm-models">
        {!seat.model && inheritedModel && !current
          ? option('inherited', inheritedModel, null, true, () => {})
          : null}
        {customModel ? option('custom', customModel, tr('手动指定', 'Custom'), true, () => {}) : null}
        {models.map((m) =>
          option(
            (m.provider ?? '') + ':' + m.id,
            m.name,
            null,
            seat.model ? matches(m, seat.model) : m === current,
            () =>
              onUpdate({
                model: m.id,
                effort:
                  seat.effort && m.reasoning_efforts?.some((e) => e.id === seat.effort)
                    ? seat.effort
                    : null,
                modelProvider: seat.profile.provider === 'dsh' ? (m.provider ?? null) : null,
              }),
          ),
        )}
        {!models.length ? (
          <div className="csm-note">
            {loading
              ? tr('正在读取模型列表…', 'Loading models…')
              : error || catalog?.reason
                ? tr('未读到模型列表', 'Model list unavailable')
                : null}
          </div>
        ) : null}
      </div>
      <div className="csm-sep" />
      <div className="csm-label">{tr('推理强度', 'Effort')}</div>
      {efforts.length ? (
        <div className="csm-segs" role="radiogroup" aria-label={tr('推理强度', 'Effort')}>
          {efforts.map((e) => {
            const on = shownEffort === e.id;
            return (
              <button
                key={e.id}
                type="button"
                role="radio"
                aria-checked={on}
                className={on ? 'on' : ''}
                onClick={() => onUpdate({ effort: e.id })}
              >
                {effortText(e.id)}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="csm-note">
          {loading
            ? tr('读取强度选项…', 'Loading effort levels…')
            : tr('当前模型没有强度选项', 'This model has no effort levels')}
        </div>
      )}
      {mode === 'call' ? (
        <>
          <div className="csm-sep" />
          <div className="csm-label">{tr('权限', 'Permission')}</div>
          {PERMISSION_OPTIONS.map((p) =>
            option(
              p.id,
              p.label(),
              p.description(),
              seat.permissionMode === p.id,
              () => onUpdate({ permissionMode: p.id }),
            ),
          )}
        </>
      ) : null}
      {reuseVisible ? (
        <>
          <div className="csm-sep" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={!!seat.reusesContext}
            className="csm-opt"
            onClick={() => onUpdate({ reusesContext: !seat.reusesContext })}
          >
            <span className="csm-opt-text">
              <span>{tr('续接之前的对话', 'Resume earlier context')}</span>
              <small>
                {seat.reusesContext
                  ? tr('带上它在本对话里的上下文', 'Brings its context from this conversation')
                  : tr('作为全新的会话开始', 'Starts as a fresh session')}
              </small>
            </span>
            <span
              className="csm-switch"
              data-on={seat.reusesContext ? '1' : '0'}
              aria-hidden="true"
            />
          </button>
        </>
      ) : null}
      {onRemove ? (
        <>
          <div className="csm-sep" />
          <button type="button" role="menuitem" className="csm-opt csm-danger" onClick={onRemove}>
            <span className="csm-opt-text">
              <span>{tr('移除协作者', 'Remove collaborator')}</span>
              <small>
                {mode === 'swarm'
                  ? tr('从本次编队指令中移除该授权', 'Removes this collaborator token from the prompt')
                  : tr('它的内容并入上一段', 'Its content joins the line above')}
              </small>
            </span>
            <kbd>⌫</kbd>
          </button>
        </>
      ) : null}
    </div>,
    document.body,
  );
}
