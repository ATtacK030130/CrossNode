import { useLayoutEffect, useState, type CSSProperties } from 'react';
import { t, useLocale } from './lib-i18n.ts';
import { Mark } from './ui-icons.tsx';
import './styles-titlebar.css';
import './styles-boot-stage.css';

const RAIL_ROWS = [
  { width: '78%', opacity: 0.95 },
  { width: '60%', opacity: 0.82 },
  { width: '84%', opacity: 0.68 },
  { width: '54%', opacity: 0.52 },
  { width: '70%', opacity: 0.36 },
];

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

// Keep in step with native/desktop/starting.js, which draws the same emblem first.
const RELAY_MS = 1900;
const GLIDE_MS = 1550;

// One emblem stays on screen from the desktop splash through the boot shell and
// the first route fallback. Only a stage that replaces real content fades in.
let stagesShown = 0;
let liveStages = 0;
let lastStageEnd = -Infinity;

function continuesStage() {
  return stagesShown === 0 || liveStages > 0 || performance.now() - lastStageEnd < 200;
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
  compact = false,
}: {
  label?: string;
  compact?: boolean;
}) {
  useLocale();
  const text = label ?? t('正在加载', 'Loading');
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
          <span className="boot-skel boot-skel-line" style={{ width: '42%' }} />
        </div>
        <div className="boot-rail-row">
          <span className="boot-skel boot-skel-dot" />
          <span className="boot-skel boot-skel-line" style={{ width: '54%' }} />
        </div>
      </div>
      <div className="boot-rail-section">
        <span className="boot-skel boot-skel-kicker" />
        <div className="boot-rail-list">
          {RAIL_ROWS.map((row, index) => (
            <div
              key={index}
              className="boot-rail-row"
              style={{ opacity: row.opacity }}
            >
              <span className="boot-skel boot-skel-dot" />
              <span className="boot-skel boot-skel-line" style={{ width: row.width }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Full 2-column desktop boot shell shown before navigation memory resolves.
 * Mirrors `.app` (248px `.rail` + `.main`) pixel-for-pixel so mounting the live rail
 * causes no horizontal shift.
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
        <div className="app-titlebar-right" />
      </header>
      <aside className="rail boot-rail" aria-hidden="true">
        <BootRailSkeleton />
        <div className="rail-workspace-foot boot-rail-foot">
          <div className="boot-rail-foot-row">
            <span className="boot-skel boot-skel-dot" />
            <span className="boot-skel boot-skel-line" style={{ width: '44px' }} />
          </div>
        </div>
      </aside>
      <main className="main boot-main">
        <StartupStage label={text} />
      </main>
    </div>
  );
}
