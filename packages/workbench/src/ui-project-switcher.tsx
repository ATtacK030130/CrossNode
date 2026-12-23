import { useLocale, t } from './lib-i18n.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { Project } from './lib-types.ts';
import { Pebble } from './ui-avatar.tsx';
import { useProjectColors } from './lib-project-colors.ts';
import { claimContextMenu } from './ui-context-menu.tsx';
import { Icon } from './ui-icons.tsx';
import { ProjectRowMenu, type ProjectAction } from './ui-project-actions.tsx';
import './styles-projects.css';

/**
 * Project switcher: a button + two-column grid (selection and project actions).
 * Focus moves into the grid while open; the active row is announced through
 * aria-activedescendant. Arrow keys, Home/End, typeahead, Enter/Space, Esc and Tab behave
 * like a native select, but the popover follows the app theme instead of the OS menu.
 * The popover is fixed-positioned from the trigger so the scrolling rail never clips it.
 */
export function ProjectSwitcher({
  projects,
  current,
  unread = {},
  onSelect,
  manageHref,
  openHref,
  onProjectAction,
  actionsBusy,
}: {
  projects: Project[];
  current: Project | null;
  unread?: Record<string, number>;
  onSelect: (projectId: string) => void;
  manageHref: string;
  openHref?: string;
  onProjectAction?: (project: Project, action: ProjectAction) => void;
  actionsBusy?: boolean;
}) {
  useLocale();
  const projectColors = useProjectColors(projects);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const foot = useRef<HTMLAnchorElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const menuOpen = useRef(false);
  const base = useId().replace(/:/g, '');
  const listId = base + '-list';
  const labelId = base + '-label';
  const optionId = (index: number) => base + '-opt-' + index;
  const currentIndex = Math.max(0, projects.findIndex((p) => p.id === current?.id));

  const measure = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 360), window.innerWidth - 16);
    setPlace({ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), width });
  };
  const show = (index = currentIndex) => {
    setActive(Math.min(Math.max(0, index), Math.max(0, projects.length - 1)));
    measure();
    setOpen(true);
  };
  const hide = (restore = true) => {
    setOpen(false);
    if (restore) trigger.current?.focus();
  };
  const choose = (index: number) => {
    const project = projects[index];
    hide();
    if (project && project.id !== current?.id) onSelect(project.id);
  };

  useEffect(() => {
    if (!open) return;
    (list.current ?? foot.current)?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuOpen.current && target instanceof Element && target.closest('.context-menu')) return;
      if (!root.current?.contains(target) && !pop.current?.contains(target)) setOpen(false);
    };
    const resize = () => measure();
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', resize);
    };
  }, [open]);
  // Keep the active row visible by scrolling only the list, never the rail or the page.
  useLayoutEffect(() => {
    const ul = list.current;
    const row = open ? (document.getElementById(optionId(active)) as HTMLElement | null) : null;
    if (!ul || !row) return;
    if (row.offsetTop < ul.scrollTop) ul.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > ul.scrollTop + ul.clientHeight)
      ul.scrollTop = row.offsetTop + row.offsetHeight - ul.clientHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  const onTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      show(currentIndex);
    }
  };
  const onPopKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hide();
    }
  };
  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.target !== list.current) return;
    const last = projects.length - 1;
    const move = (index: number) => {
      event.preventDefault();
      setActive(Math.min(Math.max(0, index), Math.max(0, last)));
    };
    switch (event.key) {
      case 'ArrowDown':
        return move(active + 1);
      case 'ArrowUp':
        return move(active - 1);
      case 'Home':
        return move(0);
      case 'End':
        return move(last);
      case 'PageDown':
        return move(active + 6);
      case 'PageUp':
        return move(active - 6);
      case 'ArrowRight':
        event.preventDefault();
        return document.getElementById(optionId(active))?.querySelector<HTMLButtonElement>('.project-more')?.focus();
      case 'ContextMenu':
        event.preventDefault();
        return document.getElementById(optionId(active))?.querySelector<HTMLButtonElement>('.project-more')?.click();
      case 'Enter':
      case ' ':
        event.preventDefault();
        return choose(active);
      case 'Tab':
        event.preventDefault();
        if (event.shiftKey) return hide();
        return foot.current?.focus();
    }
    if (event.shiftKey && event.key === 'F10') {
      event.preventDefault();
      document.getElementById(optionId(active))?.querySelector<HTMLButtonElement>('.project-more')?.click();
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      typed.current = {
        text: (now - typed.current.at > 700 ? '' : typed.current.text) + event.key.toLowerCase(),
        at: now,
      };
      const query = typed.current.text;
      const order = projects.map((_, i) => (active + 1 + i) % projects.length);
      const hit =
        order.find((i) => projects[i].name.toLowerCase().startsWith(query)) ??
        order.find((i) => projects[i].name.toLowerCase().includes(query));
      if (hit !== undefined) move(hit);
    }
  };

  return (
    <div className="proj psw" ref={root} data-open={open ? '1' : '0'}>
      <span className="psw-label" id={labelId}>{t("当前项目", "Current")}</span>
      <button
        ref={trigger}
        type="button"
        className="psw-trigger"
        aria-haspopup="grid"
        aria-expanded={open}
        aria-controls={open && projects.length ? listId : undefined}
        aria-labelledby={labelId + ' ' + base + '-value'}
        title={current ? current.name + ' · ' + current.root : undefined}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onTriggerKey}
      >
        <span className="psw-pebble" aria-hidden="true">
          <Pebble
            seedId={current?.id ?? 'crossnode'}
            tone={current ? projectColors[current.id] : undefined}
            state={current ? (current.open ? 'standby' : 'paused') : 'disconnected'}
            size={24}
          />
        </span>
        <span className="psw-text" id={base + '-value'}>
          <b className="psw-name">{current?.name ?? (projects.length ? t("选择项目", "Select project") : t("尚未登记项目", "No projects yet"))}</b>

        </span>
        {current && unread[current.id] ? (
          <span className="psw-unread" aria-label={t('未读', 'Unread')}>{unread[current.id]}</span>
        ) : null}
        <Icon name="chev" size={15} className="psw-chev" />
      </button>
      {open ? (
        <div className="psw-pop" ref={pop} style={place} onKeyDown={onPopKey}
          onBlur={(event) => {
            if (menuOpen.current) return;
            if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
          }}>
          <div className="psw-head" aria-hidden="true">
            <span>{t("切换项目", "Switch project")}</span>
            <span className="psw-count">{projects.length}</span>
            <span className="psw-keys">{t("↑↓ 选择 · → 操作 · Enter 确认", "↑↓ Select · → Actions · Enter Confirm")}</span>
          </div>
          {projects.length ? (
            <ul
              ref={list}
              id={listId}
              role="grid"
              tabIndex={-1}
              aria-labelledby={labelId}
              aria-activedescendant={optionId(active)}
              onKeyDown={onListKey}
            >
              {projects.map((project, index) => {
                const selected = project.id === current?.id;
                return (
                  <li
                    key={project.id}
                    id={optionId(index)}
                    role="row"
                    aria-selected={selected}
                    data-active={index === active ? '1' : '0'}
                    onPointerMove={() => index !== active && setActive(index)}
                    onFocus={() => index !== active && setActive(index)}
                    onClick={() => choose(index)}
                    onContextMenu={event => {
                      // The row's “⋯” button owns the menu; a right-click on the row presses it.
                      const more = event.currentTarget.querySelector<HTMLButtonElement>('.project-more:not(:disabled)');
                      if (more && event.currentTarget.contains(event.target as Node) && claimContextMenu(event)) more.click();
                    }}
                  >
                    <div role="gridcell" className="psw-select-cell">
                    <button type="button" className="psw-row-select" tabIndex={-1}
                      aria-label={project.name} onClick={event => { event.stopPropagation(); choose(index); }}>
                    <Pebble seedId={project.id} tone={projectColors[project.id]} state={project.open ? 'standby' : 'paused'} size={26} />
                    <span className="psw-opt">
                      <span className="psw-opt-name">
                        <span className="ellipsis">{project.name}</span>
                      </span>
                      <span className="psw-opt-root mono" title={project.root}>
                        {project.node_id} · {project.root}
                      </span>
                    </span>
                    {unread[project.id] ? (
                      <span className="psw-unread" aria-label={t('未读', 'Unread')}>{unread[project.id]}</span>
                    ) : null}
                    <span className="psw-check" aria-hidden="true">
                      {selected ? <Icon name="check" size={15} /> : null}
                    </span>
                    </button>
                    </div>
                    <div role="gridcell" className="psw-action-cell">
                      {onProjectAction && <ProjectRowMenu project={project} disabled={actionsBusy}
                        onOpenChange={value => { menuOpen.current = value; }} onBack={() => list.current?.focus()}
                        menu={{ onAction: (target, action) => { hide(); onProjectAction(target, action); } }}/>}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="psw-empty">{t("还没有登记项目。", "No projects yet.")}</p>
          )}
          <a ref={foot} className="psw-foot" href={openHref ?? manageHref} onClick={() => setOpen(false)}
            onKeyDown={(event) => {
              if (event.key === 'Tab' && event.shiftKey && list.current) {
                event.preventDefault();
                list.current.focus();
              }
            }}>
            <Icon name="plus" size={14} />{t("打开项目", "Open project")}</a>
          <a className="psw-foot psw-manage" href={manageHref} onClick={() => setOpen(false)}>
            <Icon name="records" size={14} />{t("管理项目", "Manage projects")}</a>
        </div>
      ) : null}
    </div>
  );
}
