import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { t as tr, useLocale } from './lib-i18n.ts';
import { Icon, Mark } from './ui-icons.tsx';
import { Tip } from './ui-tip.tsx';
import './styles-titlebar.css';

export type WindowResizeDirection =
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'East'
  | 'West';

export type WindowControlsBridge = {
  platform: 'win32' | string;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  startDragging: () => Promise<void>;
  startResizeDragging?: (direction: WindowResizeDirection) => Promise<void>;
  getState: () => Promise<{ maximized: boolean; fullscreen: boolean }>;
};

type WindowStateEventDetail = {
  maximized?: boolean;
  fullscreen?: boolean;
  focused?: boolean;
};

export type TitlebarSlots = {
  centerEl: HTMLDivElement | null;
  toolsEl: HTMLDivElement | null;
  setCenterEl: (node: HTMLDivElement | null) => void;
  setToolsEl: (node: HTMLDivElement | null) => void;
};

export const TitlebarSlotsContext = createContext<TitlebarSlots | null>(null);

export function TitlebarProvider({ children }: { children: ReactNode }) {
  const [centerEl, setCenterEl] = useState<HTMLDivElement | null>(null);
  const [toolsEl, setToolsEl] = useState<HTMLDivElement | null>(null);
  const value = useMemo<TitlebarSlots>(
    () => ({ centerEl, toolsEl, setCenterEl, setToolsEl }),
    [centerEl, toolsEl],
  );
  return <TitlebarSlotsContext.Provider value={value}>{children}</TitlebarSlotsContext.Provider>;
}

export function useTitlebarSlots(): TitlebarSlots | null {
  return useContext(TitlebarSlotsContext);
}

export function TitlebarCenterPortal({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const slots = useTitlebarSlots();
  if (slots?.centerEl) return createPortal(children, slots.centerEl);
  if (slots) return null;
  return <>{fallback !== undefined ? fallback : children}</>;
}

export function TitlebarToolsPortal({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const slots = useTitlebarSlots();
  if (slots?.toolsEl) return createPortal(children, slots.toolsEl);
  if (slots) return null;
  return <>{fallback !== undefined ? fallback : children}</>;
}

function readWindowControls(): WindowControlsBridge | null {
  if (typeof window === 'undefined') return null;
  const desktop = (
    window as Window & { crossnodeDesktop?: { windowControls?: WindowControlsBridge } }
  ).crossnodeDesktop;
  return desktop?.windowControls ?? null;
}

const NO_DRAG_SELECTOR =
  'button, a, input, textarea, select, summary, [role="button"], [role="menu"], [role="menuitem"], [data-no-drag="true"]';

function WindowControls({
  controls,
  maximized,
  focused,
}: {
  controls: WindowControlsBridge;
  maximized: boolean;
  focused: boolean;
}) {
  useLocale();
  const minLabel = tr('最小化', 'Minimize');
  const maxLabel = maximized ? tr('还原窗口', 'Restore window') : tr('最大化', 'Maximize');
  const closeLabel = tr('关闭窗口', 'Close window');

  return (
    <div
      className="win-controls"
      data-focused={focused ? 'true' : 'false'}
      data-no-drag="true"
      role="group"
      aria-label={tr('窗口控制', 'Window controls')}
    >
      <Tip label={minLabel} side="bottom">
        <button
          type="button"
          className="win-ctrl"
          data-action="minimize"
          aria-label={minLabel}
          onClick={() => {
            void Promise.resolve(controls.minimize()).catch(() => {});
          }}
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path className="win-glyph-min-tick" d="M6.25 7.5h3.5" strokeWidth="1.35" />
            <path className="win-glyph-min-base" d="M3.75 11.5h8.5" strokeWidth="1.5" />
          </svg>
        </button>
      </Tip>

      <Tip label={maxLabel} side="bottom">
        <button
          type="button"
          className="win-ctrl"
          data-action="maximize"
          data-maximized={maximized ? 'true' : 'false'}
          aria-label={maxLabel}
          onClick={() => {
            void Promise.resolve(controls.toggleMaximize()).catch(() => {});
          }}
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            {maximized ? (
              <>
                <path
                  className="win-glyph-restore-back"
                  d="M5.75 4.75V4.5A1.25 1.25 0 0 1 7 3.25h4.5A1.25 1.25 0 0 1 12.75 4.5V9a1.25 1.25 0 0 1-1.25 1.25h-.25"
                  strokeWidth="1.4"
                />
                <rect
                  className="win-glyph-restore-front"
                  x="3.25"
                  y="5.75"
                  width="7"
                  height="7"
                  rx="1.4"
                  strokeWidth="1.45"
                />
              </>
            ) : (
              <>
                <rect
                  className="win-glyph-frame-inner"
                  x="4.5"
                  y="4.5"
                  width="7"
                  height="7"
                  rx="1.25"
                  strokeWidth="1"
                />
                <path
                  className="win-glyph-corner-tl"
                  d="M3.5 6.25V4.75a1.25 1.25 0 0 1 1.25-1.25h1.5"
                  strokeWidth="1.45"
                />
                <path
                  className="win-glyph-corner-tr"
                  d="M9.75 3.5h1.5a1.25 1.25 0 0 1 1.25 1.25v1.5"
                  strokeWidth="1.45"
                />
                <path
                  className="win-glyph-corner-bl"
                  d="M3.5 9.75v1.5a1.25 1.25 0 0 0 1.25 1.25h1.5"
                  strokeWidth="1.45"
                />
                <path
                  className="win-glyph-corner-br"
                  d="M12.5 9.75v1.5a1.25 1.25 0 0 1-1.25 1.25h-1.5"
                  strokeWidth="1.45"
                />
              </>
            )}
          </svg>
        </button>
      </Tip>

      <Tip label={closeLabel} side="bottom">
        <button
          type="button"
          className="win-ctrl"
          data-action="close"
          aria-label={closeLabel}
          onClick={() => {
            void Promise.resolve(controls.close()).catch(() => {});
          }}
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <g className="win-glyph-close">
              <path d="M4.25 4.25 11.75 11.75" strokeWidth="1.55" />
              <path d="M11.75 4.25 4.25 11.75" strokeWidth="1.55" />
            </g>
          </svg>
        </button>
      </Tip>
    </div>
  );
}

export interface AppTitlebarProps {
  railOpen: boolean;
  onToggleRail: () => void;
  onBrandClick?: () => void;
}

export function AppTitlebar({ railOpen, onToggleRail, onBrandClick }: AppTitlebarProps) {
  useLocale();
  const slots = useTitlebarSlots();
  const windowControls = readWindowControls();
  const [winState, setWinState] = useState<{ maximized: boolean; fullscreen: boolean }>({
    maximized: false,
    fullscreen: false,
  });
  const [focused, setFocused] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.hasFocus(),
  );

  useEffect(() => {
    if (!windowControls) return;
    let alive = true;
    void Promise.resolve(windowControls.getState())
      .then((state) => {
        if (!alive || !state) return;
        setWinState({ maximized: Boolean(state.maximized), fullscreen: Boolean(state.fullscreen) });
      })
      .catch(() => {});

    const onWindowState = (event: Event) => {
      const detail = (event as CustomEvent<WindowStateEventDetail>).detail;
      if (!detail || typeof detail !== 'object') return;
      setWinState((prev) => ({
        maximized: typeof detail.maximized === 'boolean' ? detail.maximized : prev.maximized,
        fullscreen: typeof detail.fullscreen === 'boolean' ? detail.fullscreen : prev.fullscreen,
      }));
      if (typeof detail.focused === 'boolean') setFocused(detail.focused);
    };
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);

    window.addEventListener('crossnode:window-state', onWindowState);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      alive = false;
      window.removeEventListener('crossnode:window-state', onWindowState);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [windowControls]);

  const headerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const header = headerRef.current;
    if (!header || !windowControls) return;
    // Use a native DOM listener so events inside React portals (#app-titlebar-center / #app-titlebar-tools)
    // bubble reliably to the titlebar regardless of React's virtual fiber tree.
    const onNativeMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(NO_DRAG_SELECTOR)) return;
      if (event.detail === 2) {
        event.preventDefault();
        void Promise.resolve(windowControls.toggleMaximize()).catch(() => {});
      } else if (event.detail === 1) {
        void Promise.resolve(windowControls.startDragging()).catch(() => {});
      }
    };
    header.addEventListener('mousedown', onNativeMouseDown);
    return () => header.removeEventListener('mousedown', onNativeMouseDown);
  }, [windowControls]);

  const onResizePointerDown = useCallback(
    (direction: WindowResizeDirection) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!windowControls?.startResizeDragging || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      void Promise.resolve(windowControls.startResizeDragging(direction)).catch(() => {});
    },
    [windowControls],
  );

  const canTopResize =
    Boolean(windowControls?.startResizeDragging) && !winState.maximized && !winState.fullscreen;
  const railLabel = railOpen ? tr('收起侧栏', 'Collapse sidebar') : tr('展开侧栏', 'Expand sidebar');

  return (
    <header
      ref={headerRef}
      className="app-titlebar"
      data-desktop-controls={windowControls ? 'true' : undefined}
    >
      {canTopResize ? (
        <>
          <div
            className="app-titlebar-resize-nw"
            data-no-drag="true"
            aria-hidden="true"
            onPointerDown={onResizePointerDown('NorthWest')}
          />
          <div
            className="app-titlebar-resize-n"
            data-no-drag="true"
            aria-hidden="true"
            onPointerDown={onResizePointerDown('North')}
          />
          <div
            className="app-titlebar-resize-ne"
            data-no-drag="true"
            aria-hidden="true"
            onPointerDown={onResizePointerDown('NorthEast')}
          />
        </>
      ) : null}

      <div className="app-titlebar-left" data-rail-open={railOpen ? 'true' : 'false'}>
        {onBrandClick ? (
          <button
            type="button"
            className="app-titlebar-brand"
            aria-label="Crossnode"
            onClick={onBrandClick}
          >
            <Mark size={19} />
            <span>Crossnode</span>
          </button>
        ) : (
          <span className="app-titlebar-brand">
            <Mark size={19} />
            <span>Crossnode</span>
          </span>
        )}
        <Tip label={railLabel} side="bottom">
          <button
            type="button"
            className="app-titlebar-rail-toggle"
            aria-expanded={railOpen}
            aria-label={railLabel}
            onClick={onToggleRail}
          >
            <Icon name="panelLeft" size={16} />
          </button>
        </Tip>
      </div>

      <div
        id="app-titlebar-center"
        className="app-titlebar-center"
        ref={slots?.setCenterEl}
      />

      <div className="app-titlebar-right">
        <div
          id="app-titlebar-tools"
          className="app-titlebar-tools"
          ref={slots?.setToolsEl}
        />
        {windowControls ? (
          <>
            <span className="app-titlebar-sep" aria-hidden="true" />
            <WindowControls
              controls={windowControls}
              maximized={winState.maximized}
              focused={focused}
            />
          </>
        ) : null}
      </div>
    </header>
  );
}
