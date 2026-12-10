import {
  useCallback,
  useRef,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { t as tr } from './lib-i18n.ts';
import { memberStateLabel, type SwarmMember } from './lib-swarm.ts';
import {
  menuAnchor,
  selectionAt,
  useContextMenuState,
  type ContextMenuItem,
  type ContextMenuSpec,
} from './ui-context-menu.tsx';
import { Icon } from './ui-icons.tsx';
import './styles-swarm-member-telemetry.css';

/**
 * The native menu a Swarm member avatar opens. It goes through the same context-menu primitive as
 * the rest of the app, so a right-click, the Menu key and Shift+F10 all land in one place, and the
 * element the menu acts on stays marked until the menu closes.
 */

export interface SwarmMemberMenuOptions {
  member: SwarmMember;
  /** The swarm still accepts member actions. */
  open: boolean;
  /** The member may be removed from the swarm. */
  removable?: boolean;
  /** One line naming what the member is doing right now. */
  task?: string | null;
  /** Opens the full live status panel; `origin` is the element focus returns to. */
  onOpenStatus: (origin: HTMLElement | null) => void;
  onOpenChat?: () => void;
  onSwitchModel?: () => void;
  onShowBoard?: () => void;
  onInterrupt?: () => void;
  onRemove?: () => void;
}

/** Builds the menu for one member at the moment of the right-click. */
export type SwarmMemberMenuBuilder = (member: SwarmMember) => SwarmMemberMenuOptions;

/** Where the status panel opens for a menu item: just under the element the menu acted on. */
export function statusAnchorFrom(origin: HTMLElement | null) {
  if (!origin) return { x: 24, y: 24 };
  const rect = origin.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 6 };
}

/** `menuAnchor` reads only these four fields; a keyboard request carries no pointer position. */
function keyboardAnchor(element: HTMLElement) {
  return menuAnchor(
    { button: 0, clientX: 0, clientY: 0, currentTarget: element } as unknown as MouseEvent,
    element,
  );
}

function buildSpec(
  options: SwarmMemberMenuOptions,
  origin: HTMLElement | null,
): ContextMenuSpec {
  const {
    member,
    open,
    removable,
    task,
    onOpenStatus,
    onOpenChat,
    onSwitchModel,
    onShowBoard,
    onInterrupt,
    onRemove,
  } = options;
  const killed = member.member_state === 'killed';
  const running =
    member.member_state === 'working' ||
    member.member_state === 'queued' ||
    member.member_state === 'spawning';
  const model = [member.model, member.reasoning_effort].filter(Boolean).join(' · ');
  const state = memberStateLabel(member.member_state);
  const taskLine = (task ?? '').trim().slice(0, 160);
  const label = tr(`@${member.name} 的操作`, `Actions for @${member.name}`);
  const header = {
    title: '@' + member.name,
    meta: model || undefined,
    preview: taskLine ? `${state} · ${taskLine}` : state,
  };

  const status: ContextMenuItem = {
    id: 'status',
    label: tr('查看状态面板', 'Open status panel'),
    icon: <Icon name='usage' size={15} />,
    onSelect: () => onOpenStatus(origin),
  };
  const board: ContextMenuItem | null = onShowBoard
    ? {
        id: 'board',
        label: killed
          ? tr('只看 TA 的消息', 'Show only this member')
          : tr('只看 TA 的看板消息', 'Show only this member on the board'),
        icon: <Icon name='records' size={15} />,
        onSelect: onShowBoard,
      }
    : null;

  // A removed member keeps only the two read-only entries.
  if (killed) {
    return { label, header, groups: [[status, ...(board ? [board] : [])]] };
  }

  const chat: ContextMenuItem | null = onOpenChat
    ? {
        id: 'chat',
        label: tr('打开对话', 'Open conversation'),
        icon: <Icon name='sideQuestion' size={15} />,
        onSelect: onOpenChat,
      }
    : null;
  const switchModel: ContextMenuItem | null = onSwitchModel && open
    ? {
        id: 'switch-model',
        label: tr('切换模型', 'Switch model'),
        icon: <Icon name='nodes' size={15} />,
        onSelect: onSwitchModel,
      }
    : null;
  const interrupt: ContextMenuItem | null = onInterrupt
    ? {
        id: 'interrupt',
        label: tr('中断当前回合', 'Interrupt the current turn'),
        icon: <Icon name='stop' size={15} />,
        disabled: !running || !open,
        title: running
          ? undefined
          : tr('这个成员当前没有在运行。', 'This member is not running right now.'),
        onSelect: onInterrupt,
      }
    : null;
  const remove: ContextMenuItem | null = onRemove && open && removable
    ? {
        id: 'remove',
        label: tr('移除成员', 'Remove member'),
        icon: <Icon name='trash' size={15} />,
        danger: true,
        // Destructive confirmation lives in a native submenu so there is no menu-reopen flicker
        // and keyboard users can confirm with → / Enter or back out with ← / Esc.
        submenu: [
          {
            id: 'remove-confirm',
            label: tr('确认移除', 'Confirm removal'),
            icon: <Icon name='trash' size={15} />,
            danger: true,
            description: tr(
              '它的本轮会被中止，未合并的改动按工作树规则处理。',
              'Its turn is stopped and its unmerged work follows the worktree rules.',
            ),
            onSelect: onRemove,
          },
        ],
      }
    : null;

  const items = (list: (ContextMenuItem | null)[]) =>
    list.filter((item): item is ContextMenuItem => !!item);

  return {
    label,
    header,
    groups: [items([status, chat]), items([switchModel, board]), items([interrupt, remove])],
  };
}

export function useSwarmMemberMenu(build: SwarmMemberMenuBuilder) {
  const { open, close, element, isOpen } = useContextMenuState();
  const latest = useRef(build);
  latest.current = build;

  const show = useCallback(
    (member: SwarmMember, anchor: { x: number; y: number }, origin: HTMLElement | null) => {
      open(anchor, origin, buildSpec(latest.current(member), origin), origin);
    },
    [open],
  );

  const openFor = useCallback(
    (member: SwarmMember, event: ReactMouseEvent<HTMLElement>) => {
      // Preserve native copy/selection menu when right-clicking highlighted text.
      if (selectionAt(event.clientX, event.clientY, event.currentTarget)) return;
      event.preventDefault();
      event.stopPropagation();
      const origin = event.currentTarget;
      show(member, menuAnchor(event, origin), origin);
    },
    [show],
  );

  const openForKeyboard = useCallback(
    (member: SwarmMember, event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
      event.preventDefault();
      event.stopPropagation();
      const focusTarget =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>('button, a, [tabindex]')
          : null;
      const origin = focusTarget ?? event.currentTarget;
      show(member, keyboardAnchor(origin), origin);
    },
    [show],
  );

  return { openFor, openForKeyboard, element, isOpen, close };
}
