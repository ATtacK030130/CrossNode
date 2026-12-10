import { useMemo, useState, type CSSProperties, type SVGProps } from 'react';
import { t } from './lib-i18n.ts';
import type { MemberCardSlotContext, MemberCardSlots } from './member-card-theme.ts';
import { GROK_MARK } from './ui-provider-mark.tsx';
import './styles-member-card-grok.css';

/*
 * Grok's "orbit series": an obsidian face with a space-silver bezel, a black hole whose disk is tilted like
 * the slash of the Grok mark, and an orbit tile that shows which of four capabilities is in focus. The back
 * is an orbit map: four rings round the mark, the chosen one lit. Strictly monochrome, like grok.com.
 */

type OrbitKey = 'think' | 'build' | 'see' | 'search';
type Orbit = { key: OrbitKey; name: string; no: string; role: string; blurb: string; glow: string; accent: string };

/**
 * Four capability orbits, not models: model versions change with every release, so the card prints
 * what Grok does, never which version does it. `glow` is a step along the silver scale (the card
 * stays monochrome); `accent` is the same step dark enough for text on white.
 */
const ORBITS: readonly Orbit[] = [
  { key: 'think', name: 'Think', no: '01', role: 'reasoning', glow: '#FFFFFF', accent: '#0A0A0A',
    blurb: 'Works the problem through, step by step, before it answers.' },
  { key: 'build', name: 'Build', no: '02', role: 'code & agents', glow: '#E6E8EB', accent: '#1D1F23',
    blurb: 'Reads the codebase, makes the change and runs it to check.' },
  { key: 'see', name: 'See', no: '03', role: 'images & screens', glow: '#C9CDD3', accent: '#2B2E33',
    blurb: 'Reads screenshots, diagrams and photos alongside the code.' },
  { key: 'search', name: 'Search', no: '04', role: 'live web & X', glow: '#AEB4BC', accent: '#3C4047',
    blurb: 'Looks things up in real time while it works.' },
];
const DEFAULT_ORBIT: OrbitKey = 'build';
const TAU = Math.PI * 2;

/* ---------- Marks ---------- */

function Mark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path fill="currentColor" fillRule="evenodd" d={GROK_MARK} />
    </svg>
  );
}

/** One glyph per orbit, all centred on 0,0 with the same stroke: a thought loop, a bracket pair, an eye, a lens. */
function OrbitGlyph({ kind, ...props }: { kind: OrbitKey } & SVGProps<SVGSVGElement>) {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  return (
    <svg viewBox="-50 -50 100 100" aria-hidden="true" {...props}>
      {kind === 'think' ? (
        <>
          <circle {...line} r={30} />
          <path {...line} d="M-21 21 21-21" />
        </>
      ) : kind === 'build' ? (
        <path {...line} d="M-16-30-40 0-16 30M16-30 40 0 16 30M8-38-8 38" />
      ) : kind === 'see' ? (
        <>
          <path {...line} d="M-42 0C-30-24-14-32 0-32S30-24 42 0C30 24 14 32 0 32S-30 24-42 0Z" />
          <circle cx={0} cy={0} r={11} fill="currentColor" />
        </>
      ) : (
        <>
          <circle {...line} cx={-8} cy={-8} r={24} />
          <path {...line} d="M10 10 36 36" />
        </>
      )}
    </svg>
  );
}

/* ---------- Painted layers (seeded, so every card prints the same) ---------- */

function seeded(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

let painted: { sparkle: string; field: string } | null = null;
function paintAll() {
  if (painted) return painted;
  painted = { sparkle: paintSparkle(), field: paintField() };
  return painted;
}

/** Silver dust for the illustration: cool flakes from white to steel, and a few four-point stars. */
function paintSparkle(): string {
  const rnd = seeded(4242);
  const W = 600, H = 840;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';
  for (let i = 0; i < 1100; i++) {
    const size = rnd() < 0.05 ? 3 : 0.8 + rnd() * 1.3;
    g.save();
    g.translate(rnd() * W, rnd() * H);
    g.rotate(rnd() * Math.PI);
    g.globalAlpha = 0.25 + rnd() * 0.7;
    g.fillStyle = `hsl(215,${(6 + rnd() * 10).toFixed(0)}%,${(72 + rnd() * 26).toFixed(0)}%)`;
    g.fillRect(-size / 2, -size / 2, size, size);
    g.restore();
  }
  for (let i = 0; i < 30; i++) {
    const x = rnd() * W, y = rnd() * H, r = 3.5 + rnd() * 6.5, s = r * 0.16;
    g.globalAlpha = 0.45 + rnd() * 0.5;
    g.fillStyle = rnd() < 0.6 ? '#FFFFFF' : '#C9CDD3';
    g.beginPath();
    g.moveTo(x, y - r); g.lineTo(x + s, y - s); g.lineTo(x + r, y); g.lineTo(x + s, y + s);
    g.lineTo(x, y + r); g.lineTo(x - s, y + s); g.lineTo(x - r, y); g.lineTo(x - s, y - s);
    g.closePath();
    g.fill();
  }
  return canvas.toDataURL();
}

/** A faint star field with long-exposure trails, for the back of the card. */
function paintField(): string {
  const rnd = seeded(1977);
  const W = 600, H = 840;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';
  g.strokeStyle = '#fff';
  g.lineCap = 'round';
  const cx = W / 2, cy = H * 0.3;
  for (let i = 0; i < 260; i++) {
    const radius = 40 + rnd() * 620, start = rnd() * TAU, sweep = 0.04 + rnd() * 0.22;
    g.globalAlpha = 0.15 + rnd() * 0.6;
    g.lineWidth = 0.8 + rnd() * 1.4;
    g.beginPath();
    g.arc(cx, cy, radius, start, start + sweep);
    g.stroke();
  }
  return canvas.toDataURL();
}

/* ---------- Orbit map on the back: four rings round the mark, the chosen one lit ---------- */

function OrbitMap({ orbit }: { orbit: Orbit }) {
  const index = ORBITS.findIndex((o) => o.key === orbit.key);
  return (
    <svg viewBox="-50 -50 100 100">
      <circle r={46} fill="none" stroke="rgba(255,255,255,.14)" strokeWidth={0.3} strokeDasharray="0.6 1.6" />
      <g transform="rotate(-24)">
        {ORBITS.map((o, i) => {
          const rx = 18 + i * 7.5, ry = rx * 0.42, on = i === index;
          const a = ((i * 0.27 + 0.12) % 1) * TAU;
          return (
            <g key={o.key}>
              <ellipse rx={rx} ry={ry} fill="none" stroke={on ? '#fff' : 'rgba(255,255,255,.3)'} strokeWidth={on ? 1.2 : 0.6} />
              <circle cx={Math.cos(a) * rx} cy={Math.sin(a) * ry} r={on ? 2 : 1.2} fill={on ? '#fff' : 'rgba(255,255,255,.55)'} />
              <text
                x={Math.cos(a) * rx + (on ? 3.6 : 3)} y={Math.sin(a) * ry - 2.6}
                className={`mcard-gk-map-no${on ? ' on' : ''}`}
                transform={`rotate(24 ${Math.cos(a) * rx + 3} ${Math.sin(a) * ry - 2.6})`}
              >
                {o.no}
              </text>
            </g>
          );
        })}
      </g>
      <circle r={11.5} fill="#000" stroke="rgba(255,255,255,.85)" strokeWidth={0.6} />
      <Mark x={-8} y={-8} width={16} height={16} color="#fff" />
    </svg>
  );
}

export function useGrokCard({ art }: MemberCardSlotContext): MemberCardSlots {
  const layers = useMemo(paintAll, []);
  const [key, setKey] = useState<OrbitKey>(DEFAULT_ORBIT);
  const [pops, setPops] = useState(0);
  const orbit = ORBITS.find((o) => o.key === key) ?? ORBITS[0]!;
  const index = ORBITS.indexOf(orbit);
  const choose = (next: OrbitKey) => {
    if (next === key) return;
    setKey(next);
    setPops((n) => n + 1);
  };
  return {
    sparkle: layers.sparkle,
    mark: <Mark className="mcard-gk-mark" />,
    corner: `ORBIT ${orbit.no} · ${orbit.name}`,
    tagline: <>Understand the universe. In focus: <b>{orbit.name}</b>, {orbit.role}.</>,
    details: (
      <div className="mcard-gk-meta">
        <span className="mcard-gk-dial" aria-hidden="true">
          {ORBITS.map((o, i) => <i key={o.key} className={i <= index ? 'on' : undefined} />)}
        </span>
        <span className="mcard-gk-role">Grok Build · terminal agent</span>
      </div>
    ),
    startLead: (
      <span className="mcard-gk-chip" aria-hidden="true">
        <OrbitGlyph kind={orbit.key} />{orbit.name}
      </span>
    ),
    sendIcon: <svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>,
    emblem: (
      <div key={pops} className={`mcard-float mcard-gk-tile${pops ? ' pop' : ''}`} aria-hidden="true">
        <div className="mcard-gk-tile-in">
          <span className="mcard-gk-t-no">ORBIT {orbit.no}</span>
          <span className="mcard-gk-t-glyph"><OrbitGlyph kind={orbit.key} /></span>
          <span className="mcard-gk-t-ring">
            {ORBITS.map((o) => <i key={o.key} className={o.key === orbit.key ? 'on' : undefined} />)}
          </span>
          <span className="mcard-gk-t-name">{orbit.name}</span>
          <span className="mcard-gk-t-role">{orbit.role}</span>
        </div>
      </div>
    ),
    back: (
      <>
        <div className="mcard-layer mcard-gk-field" style={layers.field ? { backgroundImage: `url(${layers.field})` } : undefined} />
        <div className="mcard-layer mcard-back-rule" />
        <div className="mcard-back-top">Orbit {orbit.no} · {orbit.name}</div>
        <div className="mcard-back-name">{art.title}</div>
        <div className="mcard-back-line">{orbit.blurb}</div>
        <div className="mcard-gk-index">
          {ORBITS.map((o) => (
            <div key={o.key} className={`mcard-gk-ix${o.key === orbit.key ? ' on' : ''}`}>
              <OrbitGlyph kind={o.key} />
              <b>{o.name}</b>
              <em>{o.no}</em>
              <span>{o.role}</span>
            </div>
          ))}
        </div>
        <div className="mcard-back-bottom"><Mark />Understand the universe</div>
      </>
    ),
    backEmblem: <div className="mcard-float mcard-gk-map" aria-hidden="true"><OrbitMap orbit={orbit} /></div>,
    caption: (
      <div className="mcard-gk-picker" role="group" aria-label={t('Grok 能力轨道', 'Grok capability orbit')}>
        {ORBITS.map((o) => (
          <button key={o.key} type="button" aria-pressed={o.key === orbit.key} aria-label={`${o.name} · ${o.role}`} onClick={() => choose(o.key)}>
            <span className="n">{o.no}</span>
            <span className="s"><OrbitGlyph kind={o.key} /></span>
            <span className="nm">{o.name}</span>
          </button>
        ))}
      </div>
    ),
    style: { '--glow': orbit.glow, '--accent': orbit.accent } as CSSProperties,
  };
}
