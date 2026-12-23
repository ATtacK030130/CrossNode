import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react';
import { t, useLocale } from './lib-i18n.ts';
import { Mark } from './ui-icons.tsx';
import './styles-titlebar.css';
import './styles-boot-stage.css';

// index.html holds a static copy of BootShell for the time before this module runs.
// Its CSP forbids style attributes, so skeleton widths live in styles-boot-stage.css.
const RAIL_ROWS = 5;

/** Animated twin-node relay mark used exclusively on startup and route boot stages. */
function BootMark({ size = 40 }: { size?: number }) {
  return (
    <svg
      className="boot-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
    >
      <g className="boot-node-a">
        <circle cx="9" cy="20" r="6" fill="var(--persimmon)" />
        <circle cx="7.4" cy="19" r="1.1" fill="#2a211a" />
        <circle cx="10.6" cy="19" r="1.1" fill="#2a211a" />
      </g>
      <circle className="boot-node-b" cx="23" cy="12" r="6" fill="var(--plum)" />
      <rect
        className="boot-baton"
        x="11"
        y="14.2"
        width="10"
        height="3.6"
        rx="1.8"
        fill="var(--ink)"
        transform="rotate(-34 16 16)"
      />
    </svg>
  );
}

// Keep in step with native/desktop/starting.js and boot.js, which draw the same emblem first.
const RELAY_MS = 1900;
const GLIDE_MS = 1550;

// One emblem stays on screen from the desktop splash through the boot shell and
// the first route fallback. Only a stage that replaces real content fades in.
let staticShell = typeof document !== 'undefined' && !!document.querySelector('#root > .boot-shell');
let stagesShown = staticShell ? 1 : 0;
let liveStages = staticShell ? 1 : 0;
let lastStageEnd = -Infinity;
let booting = true;

/** The first React commit has replaced the static shell from index.html. */
export function staticShellReplaced() {
  if (!staticShell) return;
  staticShell = false;
  liveStages -= 1;
  lastStageEnd = performance.now();
}

function continuesStage() {
  return stagesShown === 0 || liveStages > 0 || performance.now() - lastStageEnd < 200;
}

/** True for the unbroken run of stages between launch and the first real view.
 * They read as one wait, so the words and the emblem stay the same throughout. */
function belongsToBoot() {
  if (booting && !continuesStage()) booting = false;
  return booting;
}

/** During startup a step is only named once the whole wait is getting long. */
const NAME_STEP_AFTER_MS = 4000;
function useStageLabel(boot: boolean, step: string) {
  const [slow, setSlow] = useState(() => performance.now() >= NAME_STEP_AFTER_MS);
  useEffect(() => {
    if (!boot || slow) return;
    const timer = window.setTimeout(() => setSlow(true), NAME_STEP_AFTER_MS - performance.now());
    return () => window.clearTimeout(timer);
  }, [boot, slow]);
  return boot && !slow ? t('正在启动', 'Starting') : step;
}

/** Animation offsets from the wall clock, so a stage in a new document picks up
 * the pulse where the previous one left it instead of restarting. */
function pulsePhase(): CSSProperties {
  const now = Date.now();
  return {
    '--boot-phase': `-${now % RELAY_MS}ms`,
    '--boot-glide-phase': `-${now % GLIDE_MS}ms`,
  } as CSSProperties;
}

/**
 * Calm, centered startup / route-loading stage aligned with Crossnode's Graphite workspace.
 * Fills `.main` at full height so Stage 1 (BootShell) → Stage 2 (lazy route / project open)
 * keeps the emblem at identical viewport coordinates with zero layout jump.
 */
export function StartupStage({
  label,
  compact: compactLater = false,
  partial = false,
}: {
  /** Names this step. Startup shows one shared label until the wait gets long. */
  label?: string;
  /** Smaller, for a panel that loads on its own. Startup keeps the full size. */
  compact?: boolean;
  /** One of several panes loading side by side: never stands in for the whole startup. */
  partial?: boolean;
}) {
  useLocale();
  const [boot] = useState(() => !partial && belongsToBoot());
  const compact = compactLater && !boot;
  const text = useStageLabel(boot, label ?? t('正在加载', 'Loading'));
  const [continued] = useState(() => !compact && continuesStage());
  const [phase] = useState(pulsePhase);
  useLayoutEffect(() => {
    if (compact) return;
    stagesShown += 1;
    liveStages += 1;
    return () => {
      liveStages -= 1;
      lastStageEnd = performance.now();
    };
  }, [compact]);
  return (
    <div
      className="boot-stage"
      data-compact={compact ? '1' : undefined}
      data-continued={continued ? '1' : undefined}
      data-boot={boot ? '1' : undefined}
      style={phase}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="boot-stage-inner">
        <div className="boot-emblem" aria-hidden="true">
          <span className="boot-halo" />
          <BootMark size={compact ? 32 : 40} />
        </div>
        <p className="boot-label">{text}</p>
        <div className="boot-track" aria-hidden="true">
          <span className="boot-bar" />
        </div>
      </div>
    </div>
  );
}

export function BootRailSkeleton({ className }: { className?: string }) {
  return (
    <div className={'boot-rail-skeleton' + (className ? ' ' + className : '')} aria-hidden="true">
      <div className="boot-rail-actions">
        <div className="boot-rail-row">
          <span className="boot-skel boot-skel-dot" />
          <span className="boot-skel boot-skel-line" />
        </div>
        <div className="boot-rail-row">
          <span className="boot-skel boot-skel-dot" />
          <span className="boot-skel boot-skel-line" />
        </div>
      </div>
      <div className="boot-rail-section">
        <span className="boot-skel boot-skel-kicker" />
        <div className="boot-rail-list">
          {Array.from({ length: RAIL_ROWS }, (_, index) => (
            <div key={index} className="boot-rail-row">
              <span className="boot-skel boot-skel-dot" />
              <span className="boot-skel boot-skel-line" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Window buttons for the frameless desktop window until AppTitlebar mounts. boot.js shows
 * and handles them, so the window can still be moved or closed if this module never runs.
 * Same glyphs as WindowControls in ui-titlebar.tsx. */
function BootWindowControls() {
  const glyph = {
    width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    strokeLinecap: 'round', strokeLinejoin: 'round',
  } as const;
  return (
    <div className="win-controls boot-controls">
      <span className="win-ctrl" data-action="minimize">
        <svg {...glyph}>
          <path className="win-glyph-min-tick" d="M6.25 7.5h3.5" strokeWidth="1.35" />
          <path d="M3.75 11.5h8.5" strokeWidth="1.5" />
        </svg>
      </span>
      <span className="win-ctrl" data-action="maximize">
        <svg className="boot-glyph-max" {...glyph}>
          <rect x="3.75" y="3.75" width="8.5" height="8.5" rx="1.5" strokeWidth="1.4" />
        </svg>
        <svg className="boot-glyph-restore" {...glyph}>
          <path d="M5.75 4.75V4.5A1.25 1.25 0 0 1 7 3.25h4.5A1.25 1.25 0 0 1 12.75 4.5V9a1.25 1.25 0 0 1-1.25 1.25h-.25" strokeWidth="1.4" />
          <rect x="3.25" y="5.75" width="7" height="7" rx="1.4" strokeWidth="1.45" />
        </svg>
      </span>
      <span className="win-ctrl" data-action="close">
        <svg {...glyph}>
          <path d="M4.25 4.25 11.75 11.75" strokeWidth="1.55" />
          <path d="M11.75 4.25 4.25 11.75" strokeWidth="1.55" />
        </svg>
      </span>
    </div>
  );
}

/**
 * Full 2-column desktop boot shell shown before navigation memory resolves.
 * Mirrors `.app` (248px `.rail` + `.main`) pixel-for-pixel so mounting the live rail
 * causes no horizontal shift. A collapsed sidebar is applied by CSS from the
 * <html data-boot-rail> attribute that boot.js sets.
 */
export function BootShell({ label }: { label?: string }) {
  useLocale();
  const text = label ?? t('正在恢复上次位置', 'Restoring last position');
  return (
    <div className="app boot-shell">
      <header className="app-titlebar boot-titlebar" aria-hidden="true">
        <div className="app-titlebar-left" data-rail-open="true">
          <span className="app-titlebar-brand">
            <Mark size={19} />
            <span>Crossnode</span>
          </span>
        </div>
        <div className="app-titlebar-center" />
        <div className="app-titlebar-right">
          <BootWindowControls />
        </div>
      </header>
      <aside className="rail boot-rail" aria-hidden="true">
        <BootRailSkeleton />
        <div className="rail-workspace-foot boot-rail-foot">
          <div className="boot-rail-foot-row">
            <span className="boot-skel boot-skel-dot" />
            <span className="boot-skel boot-skel-line" />
          </div>
        </div>
      </aside>
      <main className="main boot-main">
        <StartupStage label={text} />
      </main>
    </div>
  );
}
