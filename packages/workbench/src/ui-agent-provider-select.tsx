import { t as agentT, useLocale } from './lib-i18n.ts';
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent,
} from 'react';
import { Icon } from './ui-icons.tsx';
import { agentProviderOptions, matchesAgentProvider } from './lib-agent-providers.ts';
import type { AgentProvider, AgentProviderOption } from './lib-agent-providers.ts';
import './styles-agent-provider-select.css';

export function ProviderSelect<T extends string = AgentProvider>({
  value, onChange, disabled = false, label = agentT("Agent 类型", "Agent type"), options,
}: {
  value: T;
  onChange: (provider: T) => void;
  disabled?: boolean;
  label?: string;
  options?: readonly AgentProviderOption<T>[];
}) {
  useLocale();
  const entries = options ?? (agentProviderOptions as readonly AgentProviderOption<T>[]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden' });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId().replace(/:/g, '');
  const listId = id + '-options';
  const selected = entries.find(option => option.id === value);
  const filtered = useMemo(() => entries.filter(option => matchesAgentProvider(option, query)), [entries, query]);
  const activeIndex = Math.min(Math.max(active, 0), Math.max(filtered.length - 1, 0));
  const optionId = useCallback((index: number) => id + '-option-' + index, [id]);

  const hide = useCallback((restore = false) => {
    setOpen(false);
    if (restore && !disabled) trigger.current?.focus({ preventScroll: true });
  }, [disabled]);
  const show = (initialQuery = '') => {
    if (disabled) return;
    setQuery(initialQuery);
    setActive(initialQuery ? 0 : Math.max(0, entries.findIndex(option => option.id === value)));
    setPosition({ visibility: 'hidden' });
    setOpen(true);
  };
  const choose = (option: AgentProviderOption<T> | undefined) => {
    if (disabled || !option) return;
    hide(true);
    if (option.id !== value) onChange(option.id);
  };

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current;
    if (!button) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const dialog = button.closest('dialog')?.getBoundingClientRect();
      const viewport = window.visualViewport;
      const leftEdge = Math.max(viewport?.offsetLeft ?? 0, dialog?.left ?? 0) + 8;
      const topEdge = Math.max(viewport?.offsetTop ?? 0, dialog?.top ?? 0) + 8;
      const rightEdge = Math.min((viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth), dialog?.right ?? Infinity) - 8;
      const bottomEdge = Math.min((viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight), dialog?.bottom ?? Infinity) - 8;
      const width = Math.max(0, Math.min(Math.max(rect.width, 260), rightEdge - leftEdge));
      const below = Math.max(0, bottomEdge - rect.bottom - 5);
      const above = Math.max(0, rect.top - topEdge - 5);
      const wanted = Math.min(338, 54 + Math.max(1, filtered.length) * 48);
      const flip = below < wanted && above > below;
      const height = Math.min(wanted, flip ? above : below);
      const left = Math.max(leftEdge, Math.min(rect.left, rightEdge - width));
      const top = flip ? rect.top - 5 - height : rect.bottom + 5;
      setPosition({ left, top, width, maxHeight: height, visibility: 'visible' });
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(button);
    const ownerDialog = button.closest('dialog');
    if (ownerDialog) resize.observe(ownerDialog);
    const scroll = (event: Event) => {
      if (event.target instanceof Node && popup.current?.contains(event.target)) return;
      place();
    };
    window.addEventListener('resize', place);
    document.addEventListener('scroll', scroll, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', scroll, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
  }, [open, filtered.length]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) hide();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, hide]);

  useLayoutEffect(() => {
    if (open && position.visibility === 'visible') search.current?.focus({ preventScroll: true });
  }, [open, position.visibility]);

  useLayoutEffect(() => {
    if (!open) return;
    const row = document.getElementById(optionId(activeIndex));
    const container = list.current;
    if (!row || !container) return;
    const top = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (top + row.offsetHeight > container.scrollTop + container.clientHeight)
      container.scrollTop = top + row.offsetHeight - container.clientHeight;
  }, [open, activeIndex, query, position.maxHeight, position.visibility, optionId]);

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter') event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(Math.min(Math.max(activeIndex + (event.key === 'ArrowDown' ? 1 : -1), 0), Math.max(0, filtered.length - 1)));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      choose(filtered[activeIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hide(true);
    }
    // Tab follows DOM order. Blur closes the popup without swallowing the user's next focus.
  };

  return (
    <div className="aps" ref={root} data-open={open ? 'true' : undefined}
      onBlur={event => {
        const next = event.relatedTarget as Node | null;
        if (!root.current?.contains(next) || next === trigger.current) hide();
      }}>
      <button type="button" className="aps-trigger" ref={trigger} disabled={disabled}
        aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-describedby={id + '-value'}
        onPointerDown={event => { if (open) event.preventDefault(); }}
        onClick={() => open ? hide(true) : show()}
        onKeyDown={event => {
          if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
            event.preventDefault(); if (open) hide(true); else show();
          } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault(); show(event.key);
          } else if (event.key === 'Escape' && open) {
            event.preventDefault(); event.stopPropagation(); hide(true);
          }
        }}>
        <span className="aps-badge" aria-hidden="true">{selected?.badge ?? selected?.label.slice(0, 2).toUpperCase() ?? 'A'}</span>
        <span className="aps-value" id={id + '-value'}>{selected?.label ?? value ?? agentT("选择 Agent", "Choose Agent")}</span>
        <Icon name="chev" size={14} className="aps-chevron" />
      </button>
      {open ? (
        <div ref={popup} className="aps-pop" style={position}>
          <div className="aps-search">
            <Icon name="search" size={16} />
            <input ref={search} type="text" value={query} role="combobox" aria-label={agentT("搜索 Agent", "Search Agents")}
              aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
              aria-activedescendant={filtered.length ? optionId(activeIndex) : undefined}
              autoComplete="off" spellCheck={false} placeholder={agentT("搜索名称或厂商", "Search name or vendor")}
              onChange={event => { setQuery(event.target.value); setActive(0); }}
              onKeyDown={onSearchKey} />
          </div>
          <ul ref={list} className="aps-list" role="listbox" id={listId} aria-label={label + agentT("列表", "List")}>
            {filtered.map((option, index) => (
              <li key={option.id} id={optionId(index)} role="option" aria-label={option.label} aria-selected={option.id === value}
                className="aps-option" data-active={index === activeIndex ? 'true' : undefined}
                onPointerMove={() => { if (index !== activeIndex) setActive(index); }}
                onPointerDown={event => event.preventDefault()} onClick={() => choose(option)}>
                <span className="aps-badge" aria-hidden="true">{option.badge ?? option.label.slice(0, 2).toUpperCase()}</span>
                <span className="aps-option-copy">
                  <span className="aps-option-name">{option.label}</span>
                  {option.vendor ? <span className="aps-option-vendor">{option.vendor}</span> : null}
                </span>
                <span className="aps-check" aria-hidden="true">{option.id === value ? <Icon name="check" size={15} /> : null}</span>
              </li>
            ))}
          </ul>
          {!filtered.length ? <p className="aps-empty" role="status">{agentT("没有匹配的 Agent", "No matching Agents")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
