import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui-icons.tsx';
import './styles-select.css';

interface ParsedOption {
  index: number;
  value: string;
  text: string;
  disabled: boolean;
  title?: string;
}

interface ParsedGroup {
  key: string;
  label?: string;
  options: ParsedOption[];
}

function flattenOptionText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flattenOptionText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return flattenOptionText(node.props.children);
  return '';
}

function parseSelectChildren(children: ReactNode): { groups: ParsedGroup[]; flat: ParsedOption[] } {
  const groups: ParsedGroup[] = [];
  const flat: ParsedOption[] = [];
  let rootGroup: ParsedGroup | null = null;

  const walk = (nodes: ReactNode, group: ParsedGroup | null, inheritedDisabled: boolean) => {
    for (const child of Children.toArray(nodes)) {
      if (!isValidElement(child)) continue;
      if (child.type === Fragment) {
        walk((child.props as { children?: ReactNode }).children, group, inheritedDisabled);
        continue;
      }
      if (child.type === 'optgroup') {
        const props = child.props as { label?: string; disabled?: boolean; children?: ReactNode };
        const nextGroup: ParsedGroup = {
          key: String(child.key ?? `group-${groups.length}`),
          label: props.label,
          options: [],
        };
        groups.push(nextGroup);
        rootGroup = null;
        walk(props.children, nextGroup, inheritedDisabled || Boolean(props.disabled));
        continue;
      }
      if (child.type === 'option') {
        const props = child.props as {
          value?: string | number | readonly string[];
          disabled?: boolean;
          title?: string;
          children?: ReactNode;
        };
        const text = flattenOptionText(props.children);
        const rawValue = Array.isArray(props.value) ? props.value[0] : props.value;
        const value = rawValue !== undefined ? String(rawValue) : text;
        const targetGroup =
          group ??
          rootGroup ??
          (() => {
            const created: ParsedGroup = { key: `root-${groups.length}`, options: [] };
            groups.push(created);
            rootGroup = created;
            return created;
          })();
        const entry: ParsedOption = {
          index: flat.length,
          value,
          text,
          disabled: inheritedDisabled || Boolean(props.disabled),
          title: props.title,
        };
        flat.push(entry);
        targetGroup.options.push(entry);
      }
    }
  };

  walk(children, null, false);
  return { groups: groups.filter((group) => group.options.length > 0), flat };
}

function renderFormattedLabel(text: string) {
  const sep = text.indexOf(' · ');
  if (sep <= 0) return <span className="cselect-label-main">{text}</span>;
  const main = text.slice(0, sep);
  const sub = text.slice(sep + 3);
  return (
    <>
      <span className="cselect-label-main">{main}</span>
      {sub ? (
        <>
          <span className="cselect-label-sep">{' · '}</span>
          <span className="cselect-label-sub">{sub}</span>
        </>
      ) : null}
    </>
  );
}

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'multiple' | 'size'> & {
  ref?: Ref<HTMLSelectElement>;
  wrapperClassName?: string;
};

const HIDDEN_POP: CSSProperties = { left: 0, top: 0, visibility: 'hidden' };

/**
 * Unified Claude Code style dropdown select.
 * Keeps a real underlying <select> for form/label/accessibility/automation semantics while
 * intercepting pointer and keyboard interaction to present a themed floating menu popover.
 */
export function Select({
  ref,
  className,
  wrapperClassName,
  style,
  children,
  value,
  defaultValue,
  disabled,
  title,
  onChange,
  onMouseDown,
  onClick,
  onKeyDown,
  onBlur,
  ...rest
}: SelectProps) {
  const { groups, flat } = parseSelectChildren(children);
  const [uncontrolled, setUncontrolled] = useState<string>(() =>
    defaultValue !== undefined ? String(defaultValue) : (flat[0]?.value ?? ''),
  );
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<CSSProperties>(HIDDEN_POP);
  const [ready, setReady] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pointerHandledRef = useRef(false);
  const pointerInPopRef = useRef(false);
  const typedRef = useRef({ text: '', at: 0 });

  const baseId = useId().replace(/:/g, '');
  const listId = baseId + '-listbox';
  const optionId = (index: number) => `${baseId}-opt-${index}`;

  const controlled = value !== undefined;
  const currentValue = controlled ? String(value) : uncontrolled;
  const selectedOption =
    flat.find((item) => item.value === currentValue) ??
    (!controlled || currentValue === '' ? flat[0] : undefined);
  const selectedIndex = selectedOption ? selectedOption.index : 0;
  const activeIndex = Math.min(Math.max(active, 0), Math.max(flat.length - 1, 0));

  const assignRef = (node: HTMLSelectElement | null) => {
    selectRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };

  const firstEnabledIndex = () => flat.findIndex((item) => !item.disabled);
  const lastEnabledIndex = () => {
    for (let i = flat.length - 1; i >= 0; i -= 1) {
      if (!flat[i].disabled) return i;
    }
    return -1;
  };

  const hide = () => {
    setOpen(false);
    setReady(false);
    setPlace(HIDDEN_POP);
  };

  const show = (initialIndex?: number) => {
    const el = selectRef.current;
    if (disabled || el?.disabled || flat.length === 0) return;
    const preferred = initialIndex ?? selectedIndex;
    const valid =
      flat[preferred] && !flat[preferred].disabled ? preferred : Math.max(0, firstEnabledIndex());
    setActive(valid);
    setReady(false);
    setPlace(HIDDEN_POP);
    setOpen(true);
  };

  const commitValue = (nextValue: string) => {
    const el = selectRef.current;
    hide();
    if (!el || el.disabled) return;
    el.focus({ preventScroll: true });
    if (!controlled) setUncontrolled(nextValue);
    if (nextValue === currentValue && el.value === nextValue) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    setter?.call(el, nextValue);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  useEffect(() => {
    if (disabled) hide();
  }, [disabled]);

  useLayoutEffect(() => {
    if (!open) return;
    const positionMenu = () => {
      const root = rootRef.current;
      const pop = popRef.current;
      if (!root || !pop) return;
      if (selectRef.current?.disabled) {
        hide();
        return;
      }
      const rect = root.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        hide();
        return;
      }
      const vv = window.visualViewport;
      const vpLeft = (vv?.offsetLeft ?? 0) + 8;
      const vpTop = (vv?.offsetTop ?? 0) + 8;
      const vpRight = (vv?.offsetLeft ?? 0) + (vv?.width ?? window.innerWidth) - 8;
      const vpBottom = (vv?.offsetTop ?? 0) + (vv?.height ?? window.innerHeight) - 8;

      const availableWidth = Math.max(120, vpRight - vpLeft);
      const naturalWidth = pop.scrollWidth + 2;
      const width = Math.min(
        availableWidth,
        Math.max(rect.width, Math.min(Math.max(naturalWidth, 168), 420)),
      );

      const maxCap = 304;
      const naturalHeight = Math.min(maxCap, pop.scrollHeight + 2);
      const spaceBelow = Math.max(0, vpBottom - rect.bottom - 5);
      const spaceAbove = Math.max(0, rect.top - vpTop - 5);
      const flip = spaceBelow < Math.min(naturalHeight, 176) && spaceAbove > spaceBelow;
      const maxHeight = Math.max(88, Math.min(maxCap, flip ? spaceAbove : spaceBelow));
      const renderedHeight = Math.min(naturalHeight, maxHeight);

      const left = Math.max(vpLeft, Math.min(rect.left, vpRight - width));
      const top = flip
        ? Math.max(vpTop, rect.top - 5 - renderedHeight)
        : Math.min(rect.bottom + 5, vpBottom - renderedHeight);

      setPlace({ left, top, width, maxHeight, visibility: 'visible' });
      setReady(true);
    };

    positionMenu();
    const ro = new ResizeObserver(positionMenu);
    if (rootRef.current) ro.observe(rootRef.current);
    const ownerDialog = rootRef.current?.closest('dialog');
    if (ownerDialog) ro.observe(ownerDialog);

    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popRef.current?.contains(event.target)) return;
      positionMenu();
    };

    window.addEventListener('resize', positionMenu);
    document.addEventListener('scroll', onScroll, true);
    window.visualViewport?.addEventListener('resize', positionMenu);
    window.visualViewport?.addEventListener('scroll', positionMenu);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', positionMenu);
      document.removeEventListener('scroll', onScroll, true);
      window.visualViewport?.removeEventListener('resize', positionMenu);
      window.visualViewport?.removeEventListener('scroll', positionMenu);
    };
  }, [open, flat.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || popRef.current?.contains(target)) return;
      hide();
    };
    document.addEventListener('pointerdown', onPointerDownOutside);
    return () => document.removeEventListener('pointerdown', onPointerDownOutside);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !ready) return;
    const row = document.getElementById(`${baseId}-opt-${activeIndex}`);
    const list = listRef.current;
    if (!row || !list) return;
    const rowTop = row.offsetTop;
    const rowBottom = rowTop + row.offsetHeight;
    if (rowTop < list.scrollTop) list.scrollTop = rowTop;
    else if (rowBottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = rowBottom - list.clientHeight;
    }
  }, [open, ready, activeIndex, baseId]);

  const stepEnabled = (delta: number) => {
    if (!flat.length) return;
    let cursor = activeIndex;
    const direction = delta >= 0 ? 1 : -1;
    let remaining = Math.abs(delta);
    while (remaining > 0) {
      let next = cursor + direction;
      while (next >= 0 && next < flat.length && flat[next].disabled) next += direction;
      if (next < 0 || next >= flat.length) break;
      cursor = next;
      remaining -= 1;
    }
    setActive(cursor);
  };

  const handleTypeahead = (char: string, openIfClosed: boolean) => {
    const now = Date.now();
    const query = (now - typedRef.current.at > 700 ? '' : typedRef.current.text) + char.toLowerCase();
    typedRef.current = { text: query, at: now };
    if (!flat.length) return;
    const startFrom = open ? activeIndex : selectedIndex;
    const order = flat.map((_, idx) => (startFrom + 1 + idx) % flat.length);
    const hit =
      order.find((idx) => !flat[idx].disabled && flat[idx].text.toLowerCase().startsWith(query)) ??
      order.find((idx) => !flat[idx].disabled && flat[idx].text.toLowerCase().includes(query));
    if (hit !== undefined) {
      if (openIfClosed && !open) show(hit);
      else setActive(hit);
    } else if (openIfClosed && !open) {
      show();
    }
  };

  const handleMouseDown = (event: MouseEvent<HTMLSelectElement>) => {
    onMouseDown?.(event);
    if (event.defaultPrevented || event.button !== 0) return;
    event.preventDefault();
    pointerHandledRef.current = true;
    const el = event.currentTarget;
    if (disabled || el.disabled) return;
    el.focus({ preventScroll: true });
    if (open) hide();
    else show();
  };

  const handleClick = (event: MouseEvent<HTMLSelectElement>) => {
    onClick?.(event);
    if (pointerHandledRef.current) {
      pointerHandledRef.current = false;
      event.preventDefault();
      return;
    }
    // Activated via associated <label> click or programmatic .click().
    event.preventDefault();
    const el = event.currentTarget;
    if (disabled || el.disabled) return;
    el.focus({ preventScroll: true });
    if (open) hide();
    else show();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLSelectElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (disabled || event.currentTarget.disabled) return;

    if (!open) {
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Enter' ||
        event.key === ' ' ||
        event.key === 'F4'
      ) {
        event.preventDefault();
        show();
        return;
      }
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        handleTypeahead(event.key, true);
      }
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        stepEnabled(1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        stepEnabled(-1);
        return;
      case 'Home': {
        event.preventDefault();
        const first = firstEnabledIndex();
        if (first >= 0) setActive(first);
        return;
      }
      case 'End': {
        event.preventDefault();
        const last = lastEnabledIndex();
        if (last >= 0) setActive(last);
        return;
      }
      case 'PageDown':
        event.preventDefault();
        stepEnabled(6);
        return;
      case 'PageUp':
        event.preventDefault();
        stepEnabled(-6);
        return;
      case 'Enter':
      case ' ': {
        event.preventDefault();
        event.stopPropagation();
        const item = flat[activeIndex];
        if (item && !item.disabled) commitValue(item.value);
        return;
      }
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        hide();
        return;
      case 'Tab':
        hide();
        return;
    }

    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      handleTypeahead(event.key, false);
    }
  };

  const portalTarget =
    open && typeof document !== 'undefined'
      ? (rootRef.current?.closest('dialog') ?? document.body)
      : null;

  const displayText = selectedOption?.text ?? '';

  return (
    <div
      ref={rootRef}
      className={['cselect', className, wrapperClassName].filter(Boolean).join(' ')}
      style={style}
      title={title ?? selectedOption?.title}
      data-open={open ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
    >
      <select
        {...rest}
        ref={assignRef}
        className="cselect-native"
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && flat[activeIndex] ? optionId(activeIndex) : undefined}
        onChange={(event) => {
          if (!controlled) setUncontrolled(event.target.value);
          onChange?.(event);
        }}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onBlur={(event) => {
          onBlur?.(event);
          if (pointerInPopRef.current) {
            selectRef.current?.focus({ preventScroll: true });
            return;
          }
          const next = event.relatedTarget as Node | null;
          if (next && (rootRef.current?.contains(next) || popRef.current?.contains(next))) return;
          if (open) hide();
        }}
      >
        {children}
      </select>
      <span className="cselect-value" aria-hidden="true">
        {renderFormattedLabel(displayText)}
      </span>
      <Icon name="chev" size={13} className="cselect-chev" />
      {open && portalTarget
        ? createPortal(
            <div
              ref={popRef}
              className="cselect-pop"
              style={place}
              data-ready={ready ? 'true' : undefined}
              onPointerDown={() => {
                pointerInPopRef.current = true;
                requestAnimationFrame(() => {
                  pointerInPopRef.current = false;
                });
              }}
            >
              <ul ref={listRef} id={listId} className="cselect-list" role="listbox">
                {groups.map((group) => {
                  const renderOption = (opt: ParsedOption) => {
                    const selected = opt.value === (selectedOption?.value ?? currentValue);
                    const highlighted = opt.index === activeIndex;
                    return (
                      <li
                        key={`${opt.index}:${opt.value}`}
                        id={optionId(opt.index)}
                        role="option"
                        aria-selected={selected}
                        aria-disabled={opt.disabled || undefined}
                        data-active={highlighted ? 'true' : undefined}
                        className="cselect-option"
                        title={opt.title}
                        onPointerMove={() => {
                          if (!opt.disabled && activeIndex !== opt.index) setActive(opt.index);
                        }}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                          if (!opt.disabled) commitValue(opt.value);
                        }}
                      >
                        <span className="cselect-opt-copy">{renderFormattedLabel(opt.text)}</span>
                        <span className="cselect-check" aria-hidden="true">
                          {selected ? <Icon name="check" size={14} /> : null}
                        </span>
                      </li>
                    );
                  };
                  return group.label ? (
                    <li key={group.key} className="cselect-group" role="group" aria-label={group.label}>
                      <div className="cselect-group-label" aria-hidden="true">
                        {group.label}
                      </div>
                      <ul className="cselect-list" role="presentation">
                        {group.options.map(renderOption)}
                      </ul>
                    </li>
                  ) : (
                    <Fragment key={group.key}>{group.options.map(renderOption)}</Fragment>
                  );
                })}
              </ul>
            </div>,
            portalTarget,
          )
        : null}
    </div>
  );
}
