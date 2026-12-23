import { useLocale, t } from './lib-i18n.ts';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./ui-icons.tsx";
import { useEventCallback } from "./lib-store.ts";

export type MenuSubmenu = {
  caption?: ReactNode;
  items: MenuItem[];
  footer?: MenuItem[];
};

export type MenuItem = {
  id: string;
  label: ReactNode;
  description?: ReactNode;
  /** Short secondary text on the label line, such as a model ID. */
  meta?: ReactNode;
  /** Right-aligned summary for submenu triggers (e.g. "High · Fast"). */
  value?: ReactNode;
  title?: string;
  /** Radio items show a check when selected; plain actions leave this undefined. */
  checked?: boolean;
  /** Render a pill toggle switch on the right instead of a checkmark. */
  toggle?: boolean;
  /** CCD-style side flyout submenu opened on hover or click. */
  submenu?: MenuSubmenu;
  disabled?: boolean;
  /** Refresh and similar in-menu actions keep their progress visible. */
  closeOnSelect?: boolean;
  onSelect: () => void;
};
export type MenuSection = {
  id?: string;
  label?: string;
  items: MenuItem[];
  collapsible?: boolean;
  defaultExpanded?: boolean;
  current?: boolean;
  /** Muted text at the end of the heading row. */
  hint?: ReactNode;
  /** `segmented` lays radio items out as one compact row; `actions` as small text buttons. */
  layout?: "list" | "segmented" | "actions";
  /** Long lists scroll inside their own pane so later sections stay visible. */
  scroll?: boolean;
  /** Continues the previous section without a divider. */
  flush?: boolean;
};

const OFFSCREEN: CSSProperties = { left: -10000, top: 0 };

function viewportTopInset(): number {
  const bar = document.querySelector<HTMLElement>(".app-titlebar");
  if (!bar) return 8;
  const rect = bar.getBoundingClientRect();
  return rect.height > 0 && rect.bottom > 0 ? Math.ceil(rect.bottom) + 8 : 8;
}

/**
 * A compact button that opens a menu above it (the composer sits at the bottom of the
 * page). Follows the WAI-ARIA menu button pattern: focus moves into the menu, arrows /
 * Home / End move, digits 1–9 pick the n-th enabled item, Enter / Space select, Esc closes
 * and returns focus, Tab and outside clicks close. Fixed positioning keeps it clear of the
 * scrolling log; it flips below the trigger when there is no room above.
 */
export function MenuButton({
  label,
  title,
  icon,
  sections,
  disabled,
  busy,
  align = "start",
  className,
  menuClassName,
  onOpen,
  quiet,
  chevron = true,
}: {
  label: ReactNode;
  title: string;
  icon?: IconName;
  sections: MenuSection[];
  disabled?: boolean;
  busy?: boolean;
  /** Says it is busy without the dots, which would widen the trigger and move its neighbours. */
  quiet?: boolean;
  /** Off where the trigger sits among other plain controls, as in the composer toolbar. */
  chevron?: boolean;
  align?: "start" | "end";
  className?: string;
  menuClassName?: string;
  onOpen?: () => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [activeSubmenuId, setActiveSubmenuId] = useState<string | null>(null);
  // Measured off-screen first, not hidden: a hidden menu could not take focus.
  const [place, setPlace] = useState<CSSProperties>(OFFSCREEN);
  const [submenuPlace, setSubmenuPlace] = useState<CSSProperties>(OFFSCREEN);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const submenuPanel = useRef<HTMLDivElement>(null);
  const submenuRows = useRef(new Map<string, HTMLDivElement>());
  const submenuTimer = useRef<number | null>(null);
  const menuId = useId();
  const sectionKey = (section: MenuSection, index: number) => section.id ?? String(index);
  const isExpanded = (section: MenuSection, index: number) =>
    !section.collapsible || (expanded[sectionKey(section, index)] ?? section.defaultExpanded ?? false);
  const enabled = sections
    .flatMap((section, index) => isExpanded(section, index) ? section.items : [])
    .filter((item) => !item.disabled && !item.submenu && !item.toggle);
  const activeSubmenuItem = activeSubmenuId
    ? sections.flatMap((section) => section.items).find((item) => item.id === activeSubmenuId && !!item.submenu)
    : undefined;

  const clearSubmenuTimer = () => {
    if (submenuTimer.current !== null) {
      window.clearTimeout(submenuTimer.current);
      submenuTimer.current = null;
    }
  };
  const openSubmenu = (id: string) => {
    clearSubmenuTimer();
    setActiveSubmenuId(id);
  };
  const scheduleCloseSubmenu = () => {
    clearSubmenuTimer();
    submenuTimer.current = window.setTimeout(() => {
      submenuTimer.current = null;
      setActiveSubmenuId(null);
    }, 150);
  };

  const hide = (restore = true) => {
    clearSubmenuTimer();
    setActiveSubmenuId(null);
    setOpen(false);
    if (restore) trigger.current?.focus();
  };
  useEffect(() => {
    if (disabled && open) hide(false);
  }, [disabled, open]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (item: MenuItem) => {
    if (item.disabled) return;
    if (item.submenu) {
      openSubmenu(item.id);
      return;
    }
    const shouldClose = item.toggle ? item.closeOnSelect === true : item.closeOnSelect !== false;
    if (shouldClose) hide();
    item.onSelect();
  };
  const toggleSection = (section: MenuSection, index: number, next?: boolean) => {
    const key = sectionKey(section, index);
    setExpanded(previous => ({ ...previous, [key]: next ?? !isExpanded(section, index) }));
  };
  const items = () => [
    ...(menu.current?.querySelectorAll<HTMLElement>(
      '[role^="menuitem"]:not([aria-disabled="true"])',
    ) ?? []),
  ];
  const focusSelection = useEventCallback(() => {
    const list = items();
    const selected = list.find((el) => el.getAttribute("aria-checked") === "true") ?? list[0];
    selected?.focus({ preventScroll: true });
    const pane = selected?.closest<HTMLElement>(".menu-group-items");
    if (pane && selected)
      pane.scrollTop = Math.max(0, selected.offsetTop - (pane.clientHeight - selected.offsetHeight) / 2);
  });

  useLayoutEffect(() => {
    if (!open) return;
    const placeMenu = () => {
      const rect = trigger.current?.getBoundingClientRect();
      const boxEl = menu.current;
      if (!rect || !boxEl) return;
      if (rect.width === 0 && rect.height === 0) {
        hide(false);
        return;
      }
      const boxRect = boxEl.getBoundingClientRect();
      const boxWidth = boxEl.offsetWidth || boxRect.width;
      const boxHeight = boxEl.offsetHeight || boxRect.height;
      const topInset = viewportTopInset();
      const roomAbove = Math.max(0, rect.top - topInset - 6);
      const roomBelow = Math.max(0, window.innerHeight - rect.bottom - 8 - 6);
      const above = roomAbove >= boxHeight || roomAbove >= roomBelow;
      const left =
        align === "end"
          ? Math.max(
              8,
              Math.min(
                rect.right - boxWidth,
                window.innerWidth - boxWidth - 8,
              ),
            )
          : Math.max(8, Math.min(rect.left, window.innerWidth - boxWidth - 8));
      setPlace({
        left,
        maxHeight: Math.max(120, above ? roomAbove : roomBelow),
        ...(above
          ? { bottom: window.innerHeight - rect.top + 6 }
          : { top: rect.bottom + 6 }),
      });
    };
    placeMenu();
    const observer = new ResizeObserver(placeMenu);
    if (menu.current) observer.observe(menu.current);
    if (trigger.current) observer.observe(trigger.current);
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    };
  }, [open, align]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    if (!open || !activeSubmenuId) {
      setSubmenuPlace(OFFSCREEN);
      return;
    }
    const placeSubmenu = () => {
      const mainBox = menu.current?.getBoundingClientRect();
      const rowBox = submenuRows.current.get(activeSubmenuId)?.getBoundingClientRect();
      const flyBox = submenuPanel.current?.getBoundingClientRect();
      if (!mainBox || !rowBox || !flyBox) return;
      const gap = 6;
      const topInset = viewportTopInset();
      const preferLeft = align === "end";
      const leftOption = mainBox.left - flyBox.width - gap;
      const rightOption = mainBox.right + gap;
      const fitsLeft = leftOption >= 8;
      const fitsRight = rightOption + flyBox.width <= window.innerWidth - 8;
      const left = preferLeft
        ? fitsLeft
          ? leftOption
          : fitsRight
            ? rightOption
            : Math.max(8, leftOption)
        : fitsRight
          ? rightOption
          : fitsLeft
            ? leftOption
            : Math.max(8, window.innerWidth - flyBox.width - 8);
      const preferredTop = Math.min(rowBox.top - 6, mainBox.bottom - flyBox.height);
      const top = Math.max(topInset, Math.min(preferredTop, window.innerHeight - flyBox.height - 8));
      setSubmenuPlace({
        left,
        top,
        maxHeight: Math.max(160, window.innerHeight - topInset - 8),
      });
    };
    placeSubmenu();
    const observer = new ResizeObserver(placeSubmenu);
    if (submenuPanel.current) observer.observe(submenuPanel.current);
    window.addEventListener("resize", placeSubmenu);
    window.addEventListener("scroll", placeSubmenu, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", placeSubmenu);
      window.removeEventListener("scroll", placeSubmenu, true);
    };
  }, [open, activeSubmenuId, place, align]);

  useEffect(() => {
    if (!open) {
      clearSubmenuTimer();
      setActiveSubmenuId(null);
      setPlace(OFFSCREEN);
      setSubmenuPlace(OFFSCREEN);
      return;
    }
    focusSelection();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !trigger.current?.contains(target) &&
        !menu.current?.contains(target) &&
        !submenuPanel.current?.contains(target)
      ) {
        clearSubmenuTimer();
        setActiveSubmenuId(null);
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      clearSubmenuTimer();
      document.removeEventListener("pointerdown", outside);
    };
  }, [open, focusSelection]);

  // Items can change while open (a catalog arrives and replaces a placeholder). If the
  // focused item went away, focus fell to <body>; put it back on the selection.
  useEffect(() => {
    if (!open || document.activeElement !== document.body) return;
    focusSelection();
  });

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const move = (index: number) => {
      event.preventDefault();
      list[(index + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") return move(at + 1);
    if (event.key === "ArrowUp") return move(at - 1);
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const focused = document.activeElement as HTMLElement;
      if (focused.closest(".menu-row"))
        return move(at + (event.key === "ArrowLeft" ? -1 : 1));
      const group = focused.closest<HTMLElement>("[data-fold-section]");
      if (group) {
        const index = Number(group.dataset.foldSection);
        const section = sections[index];
        const header = group.querySelector<HTMLElement>(".menu-group-toggle");
        if (section?.collapsible && header) {
          event.preventDefault();
          if (event.key === "ArrowLeft") {
            header.focus();
            toggleSection(section, index, false);
          } else if (!isExpanded(section, index)) {
            toggleSection(section, index, true);
          } else if (focused === header) {
            group.querySelector<HTMLElement>(".menu-group-items [role^='menuitem']:not([aria-disabled='true'])")?.focus();
          }
          return;
        }
      }
    }
    if (event.key === "Home") return move(0);
    if (event.key === "End") return move(list.length - 1);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return hide();
    }
    if (event.key === "Tab") return hide(false);
    if (
      /^[1-9]$/.test(event.key) &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const item = enabled[Number(event.key) - 1];
      if (item) {
        event.preventDefault();
        choose(item);
      }
    }
  };

  let index = 0;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={"menu-trigger" + (className ? " " + className : "")}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        aria-busy={busy || undefined}
        onClick={() => {
          if (open) return hide();
          setExpanded({});
          setPlace(OFFSCREEN);
          onOpen?.();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            hide();
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            if (!open) {
              setExpanded({});
              setPlace(OFFSCREEN);
            }
            onOpen?.();
            setOpen(true);
          }
        }}
      >
        {busy && !quiet ? (
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        ) : icon ? (
          <Icon name={icon} size={14} />
        ) : null}
        <span className="menu-trigger-label">{label}</span>
        {chevron ? <Icon name="chev" size={12} className="menu-trigger-chev" /> : null}
      </button>
      {open
        ? createPortal(
            <div
              ref={menu}
              id={menuId}
              className={"menu-pop" + (menuClassName ? " " + menuClassName : "")}
              role="menu"
              aria-label={title}
              style={place}
              onKeyDown={onMenuKey}
            >
          {sections.map((section, sectionIndex) => {
            const row = section.layout === "segmented" || section.layout === "actions";
            const open = isExpanded(section, sectionIndex);
            return (
            <div
              key={sectionKey(section, sectionIndex)}
              className={
                "menu-section" +
                (section.collapsible ? " menu-section-foldable" : "") +
                (section.flush ? " menu-section-flush" : "") +
                (section.layout === "actions" ? " menu-section-actions" : "")
              }
              role="group"
              aria-label={section.label}
              data-fold-section={section.collapsible ? sectionIndex : undefined}
            >
              {section.collapsible ? (
                <div
                  className="menu-item menu-group-toggle"
                  role="menuitem"
                  tabIndex={-1}
                  aria-expanded={isExpanded(section, sectionIndex)}
                  aria-controls={menuId + "-section-" + sectionIndex}
                  onClick={() => toggleSection(section, sectionIndex)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      toggleSection(section, sectionIndex);
                    }
                  }}
                >
                  <Icon name="chev" size={12} className="menu-group-chevron" />
                  <span className="menu-item-label">{section.label}</span>
                  <span className="menu-group-count">{section.items.length}</span>
                  {section.hint ? <span className="menu-heading-hint">{section.hint}</span> : null}
                  {section.current ? <span className="menu-group-current">{t("当前", "Current")}</span> : null}
                </div>
              ) : section.label ? (
                <div className="menu-heading">
                  <span>{section.label}</span>
                  {section.hint ? <span className="menu-heading-hint">{section.hint}</span> : null}
                </div>
              ) : null}
              <div
                id={menuId + "-section-" + sectionIndex}
                className={
                  section.collapsible || section.scroll
                    ? "menu-group-items" + (section.collapsible ? "" : " menu-group-items-flat")
                    : row
                      ? "menu-row menu-row-" + section.layout
                      : undefined
                }
                hidden={!open}
              >
              {open && section.items.map((item) => {
                const isSubmenu = !!item.submenu;
                const isToggle = !!item.toggle;
                const number = item.disabled || isSubmenu || isToggle ? null : ++index;
                if (row)
                  return (
                    <div
                      key={item.id}
                      role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                      aria-checked={item.checked === undefined ? undefined : item.checked}
                      aria-disabled={item.disabled || undefined}
                      tabIndex={-1}
                      title={item.title}
                      className="menu-item menu-chip"
                      onMouseEnter={() => { if (activeSubmenuId) scheduleCloseSubmenu(); }}
                      onClick={() => choose(item)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          choose(item);
                        }
                      }}
                    >
                      <span className="menu-item-label">{item.label}</span>
                    </div>
                  );
                return (
                  <div
                    key={item.id}
                    ref={
                      isSubmenu
                        ? (node) => {
                            if (node) submenuRows.current.set(item.id, node);
                            else submenuRows.current.delete(item.id);
                          }
                        : undefined
                    }
                    role={
                      isToggle
                        ? "menuitemcheckbox"
                        : item.checked === undefined
                          ? "menuitem"
                          : "menuitemradio"
                    }
                    aria-checked={
                      isToggle
                        ? !!item.checked
                        : item.checked === undefined
                          ? undefined
                          : item.checked
                    }
                    aria-haspopup={isSubmenu ? "menu" : undefined}
                    aria-expanded={isSubmenu ? activeSubmenuId === item.id : undefined}
                    aria-disabled={item.disabled || undefined}
                    data-submenu-open={isSubmenu && activeSubmenuId === item.id ? "1" : undefined}
                    tabIndex={-1}
                    title={item.title}
                    className={"menu-item" + (isSubmenu ? " menu-item-submenu" : "")}
                    onMouseEnter={() => {
                      if (isSubmenu && !item.disabled) openSubmenu(item.id);
                      else if (activeSubmenuId) scheduleCloseSubmenu();
                    }}
                    onMouseLeave={() => {
                      if (isSubmenu) scheduleCloseSubmenu();
                    }}
                    onClick={() => choose(item)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        choose(item);
                      } else if (isSubmenu && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
                        event.preventDefault();
                        openSubmenu(item.id);
                      }
                    }}
                  >
                    <span className="menu-item-text">
                      {item.meta ? (
                        <span className="menu-item-head">
                          <span className="menu-item-label">{item.label}</span>
                          <span className="menu-item-meta">{item.meta}</span>
                        </span>
                      ) : (
                        <span className="menu-item-label">{item.label}</span>
                      )}
                      {item.description ? (
                        <span className="menu-item-desc">
                          {item.description}
                        </span>
                      ) : null}
                    </span>
                    {isSubmenu ? (
                      <>
                        {item.value ? <span className="menu-item-value">{item.value}</span> : null}
                        <Icon name="chev" size={12} className="menu-submenu-chev" />
                      </>
                    ) : isToggle ? (
                      <span
                        className={"menu-switch" + (item.checked ? " is-on" : "")}
                        aria-hidden="true"
                      >
                        <span className="menu-switch-thumb" />
                      </span>
                    ) : (
                      <>
                        {item.checked ? (
                          <Icon
                            name="check"
                            size={14}
                            className="menu-item-check"
                          />
                        ) : null}
                        {number !== null && number <= 9 ? (
                          <kbd className="menu-item-key" aria-hidden="true">
                            {number}
                          </kbd>
                        ) : null}
                      </>
                    )}
                  </div>
                );
              })}
              </div>
              {open && row
                ? section.items
                    .filter((item) => item.description)
                    .map((item) => (
                      <div key={item.id + ":note"} className="menu-row-note">
                        {item.description}
                      </div>
                    ))
                : null}
            </div>
            );
          })}
            </div>,
            document.body,
          )
        : null}
      {open && activeSubmenuItem?.submenu
        ? createPortal(
            <div
              ref={submenuPanel}
              className="menu-pop menu-flyout"
              role="menu"
              style={submenuPlace}
              onMouseEnter={clearSubmenuTimer}
              onMouseLeave={scheduleCloseSubmenu}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setActiveSubmenuId(null);
                  submenuRows.current.get(activeSubmenuItem.id)?.focus();
                }
              }}
            >
              {activeSubmenuItem.submenu.caption ? (
                <div className="menu-flyout-caption">{activeSubmenuItem.submenu.caption}</div>
              ) : null}
              <div className="menu-section">
                {activeSubmenuItem.submenu.items.map((sub) => (
                  <div
                    key={sub.id}
                    role={
                      sub.toggle
                        ? "menuitemcheckbox"
                        : sub.checked === undefined
                          ? "menuitem"
                          : "menuitemradio"
                    }
                    aria-checked={
                      sub.toggle ? !!sub.checked : sub.checked === undefined ? undefined : sub.checked
                    }
                    aria-disabled={sub.disabled || undefined}
                    tabIndex={-1}
                    title={sub.title}
                    className="menu-item"
                    onClick={() => choose(sub)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        choose(sub);
                      }
                    }}
                  >
                    <span className="menu-item-text">
                      {sub.meta ? (
                        <span className="menu-item-head">
                          <span className="menu-item-label">{sub.label}</span>
                          <span className="menu-item-meta">{sub.meta}</span>
                        </span>
                      ) : (
                        <span className="menu-item-label">{sub.label}</span>
                      )}
                      {sub.description ? (
                        <span className="menu-item-desc">{sub.description}</span>
                      ) : null}
                    </span>
                    {sub.toggle ? (
                      <span
                        className={"menu-switch" + (sub.checked ? " is-on" : "")}
                        aria-hidden="true"
                      >
                        <span className="menu-switch-thumb" />
                      </span>
                    ) : sub.checked ? (
                      <Icon name="check" size={14} className="menu-item-check" />
                    ) : null}
                  </div>
                ))}
              </div>
              {activeSubmenuItem.submenu.footer?.length ? (
                <div className="menu-section">
                  {activeSubmenuItem.submenu.footer.map((sub) => (
                    <div
                      key={sub.id}
                      role={sub.toggle ? "menuitemcheckbox" : "menuitem"}
                      aria-checked={sub.toggle ? !!sub.checked : undefined}
                      aria-disabled={sub.disabled || undefined}
                      tabIndex={-1}
                      title={sub.title}
                      className="menu-item menu-item-toggle"
                      onClick={() => choose(sub)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          choose(sub);
                        }
                      }}
                    >
                      <span className="menu-item-text">
                        <span className="menu-item-label">{sub.label}</span>
                        {sub.description ? (
                          <span className="menu-item-desc">{sub.description}</span>
                        ) : null}
                      </span>
                      {sub.toggle ? (
                        <span
                          className={"menu-switch" + (sub.checked ? " is-on" : "")}
                          aria-hidden="true"
                        >
                          <span className="menu-switch-thumb" />
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
