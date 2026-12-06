import { useMemo, useState, type CSSProperties, type SVGProps } from 'react';
import { t } from './lib-i18n.ts';
import markSrc from './assets/antigravity/mark.svg';
import markMonoSrc from './assets/antigravity/mark-mono.svg';
import type { MemberCardSlotContext, MemberCardSlots } from './member-card-theme.ts';
import './styles-member-card-antigravity.css';

/*
 * Antigravity's "Gemini 4 element series": a cool pearl face, a periodic-table back and an
 * element tile that introduces the series. The user can browse the elements under the card.
 */

type Element = { z: number; sym: string; name: string; mass: string; config: string; shells: number[]; glow: string };

/** Periodic data is real; `glow` is the element's gas-discharge / arc colour. */
const SERIES: readonly Element[] = [
  { z: 1, sym: 'H', name: 'Hydrogen', mass: '1.008', config: '1s¹', shells: [1], glow: '#FF6FB5' },
  { z: 6, sym: 'C', name: 'Carbon', mass: '12.011', config: '[He] 2s² 2p²', shells: [2, 4], glow: '#FFB347' },
  { z: 10, sym: 'Ne', name: 'Neon', mass: '20.180', config: '[He] 2s² 2p⁶', shells: [2, 8], glow: '#FF5A36' },
  { z: 18, sym: 'Ar', name: 'Argon', mass: '39.95', config: '[Ne] 3s² 3p⁶', shells: [2, 8, 8], glow: '#B48CFF' },
];
const DEFAULT_ELEMENT = 'Ne';
const TAU = Math.PI * 2;

/* ---------- Periodic table on the back; colour = block ---------- */

/** -> [row, col, block]; rows 1-7 main, 9-10 f-block. */
function place(z: number): [number, number, string] {
  if (z === 1) return [1, 1, 's'];
  if (z === 2) return [1, 18, 's'];
  const starts: [number, number][] = [[3, 2], [11, 3], [19, 4], [37, 5], [55, 6], [87, 7]];
  let period = 2, start = 3;
  for (const [s, p] of starts) if (z >= s) { start = s; period = p; }
  const i = z - start;
  if (period <= 3) return i < 2 ? [period, i + 1, 's'] : [period, i + 11, 'p'];
  if (period <= 5) return [period, i + 1, i < 2 ? 's' : i < 12 ? 'd' : 'p'];
  if (i < 2) return [period, i + 1, 's'];
  if (i < 17) return [period + 3, i + 1, 'f']; // La-Lu / Ac-Lr rows, cols 3-17
  const c = i - 13; // Hf / Rf start at col 4
  return [period, c, c <= 12 ? 'd' : 'p'];
}
const TABLE = Array.from({ length: 118 }, (_, i) => {
  const [r, c, b] = place(i + 1);
  return { z: i + 1, r, c, b, series: SERIES.find((e) => e.z === i + 1) };
});

function PeriodicTable({ current }: { current: Element }) {
  return (
    <div className="mcard-ag-ptable">
      {TABLE.map((cell) => (
        <i
          key={cell.z}
          className={`mcard-ag-pc ${cell.b}${cell.series ? ' series' : ''}${cell.z === current.z ? ' on' : ''}`}
          style={{ gridArea: `${cell.r} / ${cell.c}` }}
        >
          {cell.series?.sym}
        </i>
      ))}
      <i className="mcard-ag-pc ref" style={{ gridArea: '6 / 3' }} />
      <i className="mcard-ag-pc ref" style={{ gridArea: '7 / 3' }} />
    </div>
  );
}

/* ---------- Gemini-style four-point sparkle, drawn in code ---------- */

let gemSeq = 0;
function Gem(props: SVGProps<SVGSVGElement>) {
  const [id] = useState(() => `mcard-ag-gem-${++gemSeq}`);
  return (
    <svg viewBox="-50 -50 100 100" aria-hidden="true" {...props}>
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="-50" y1="50" x2="50" y2="-50">
          <stop offset="0" stopColor="#4796E3" />
          <stop offset=".52" stopColor="#9177C7" />
          <stop offset="1" stopColor="#CA6673" />
        </linearGradient>
      </defs>
      <path d="M0-50C3-18 18-3 50 0 18 3 3 18 0 50-3 18-18 3-50 0-18-3-3-18 0-50Z" fill={`url(#${id})`} />
    </svg>
  );
}

/** Bohr-style atom: sparkle nucleus, one ring per electron shell. */
function Atom({ element }: { element: Element }) {
  const n = element.shells.length;
  return (
    <svg viewBox="-50 -50 100 100">
      <circle r={16} fill={element.glow} fillOpacity={0.22} />
      {element.shells.map((count, i) => {
        const r = n === 1 ? 30 : 22 + (i * 24) / (n - 1);
        return (
          <g key={i}>
            <circle r={r} fill="none" stroke="rgba(255,255,255,.36)" strokeWidth={0.45} />
            <g
              className="mcard-ag-orbit"
              style={{ '--dur': `${22 + i * 12}s`, animationDirection: i % 2 ? 'reverse' : undefined } as CSSProperties}
            >
              {Array.from({ length: count }, (_, k) => {
                const a = (k / count) * TAU + i * 0.7;
                return <circle key={k} cx={(Math.cos(a) * r).toFixed(2)} cy={(Math.sin(a) * r).toFixed(2)} r={1.6} fill="#fff" />;
              })}
            </g>
          </g>
        );
      })}
      <Gem x={-13} y={-13} width={26} height={26} style={{ filter: 'drop-shadow(0 0 3px rgba(255,255,255,.7))' }} />
    </svg>
  );
}

/* ---------- Cool foil flakes, sparkles and hydrangea florets (seeded) ---------- */

let painted: string | null = null;
function paintSparkle(): string {
  if (painted !== null) return painted;
  let seed = 4747;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const W = 600, H = 840;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return (painted = '');
  for (let i = 0; i < 1300; i++) {
    const size = rnd() < 0.05 ? 3.4 : 0.8 + rnd() * 1.4;
    const hue = rnd() < 0.8 ? 200 + rnd() * 90 : 20 + rnd() * 140;
    g.save();
    g.translate(rnd() * W, rnd() * H);
    g.rotate(rnd() * Math.PI);
    g.globalAlpha = 0.3 + rnd() * 0.7;
    g.fillStyle = `hsl(${hue.toFixed(0)},95%,${(66 + rnd() * 24).toFixed(0)}%)`;
    g.fillRect(-size / 2, -size / 2, size, size);
    g.restore();
  }
  for (let i = 0; i < 30; i++) {
    const x = rnd() * W, y = rnd() * H, r = 2.4 + rnd() * 3, rot = rnd() * TAU;
    g.globalAlpha = 0.5 + rnd() * 0.45;
    g.fillStyle = rnd() < 0.5 ? '#B9C8FF' : '#D9C2FF';
    for (let k = 0; k < 4; k++) {
      const a = rot + (k * Math.PI) / 2;
      g.beginPath();
      g.arc(x + Math.cos(a) * r, y + Math.sin(a) * r, r * 0.8, 0, TAU);
      g.fill();
    }
  }
  const colors = ['#8AB4F8', '#C5A8FF', '#F2B8C6', '#FFFFFF'];
  for (let i = 0; i < 40; i++) {
    const x = rnd() * W, y = rnd() * H, r = 3.5 + rnd() * 7;
    g.globalAlpha = 0.45 + rnd() * 0.5;
    g.fillStyle = colors[Math.floor(rnd() * colors.length)];
    g.beginPath();
    g.moveTo(x, y - r);
    g.quadraticCurveTo(x + r * 0.12, y - r * 0.12, x + r, y);
    g.quadraticCurveTo(x + r * 0.12, y + r * 0.12, x, y + r);
    g.quadraticCurveTo(x - r * 0.12, y + r * 0.12, x - r, y);
    g.quadraticCurveTo(x - r * 0.12, y - r * 0.12, x, y - r);
    g.fill();
  }
  return (painted = canvas.toDataURL());
}

export function useAntigravityCard({ art }: MemberCardSlotContext): MemberCardSlots {
  const sparkle = useMemo(paintSparkle, []);
  const [symbol, setSymbol] = useState(DEFAULT_ELEMENT);
  const [pops, setPops] = useState(0);
  const element = SERIES.find((e) => e.sym === symbol) ?? SERIES[0];
  const no = String(element.z).padStart(3, '0');
  const choose = (next: string) => {
    if (next === symbol) return;
    setSymbol(next);
    setPops((n) => n + 1);
  };
  return {
    sparkle,
    mark: <img className="mcard-ag-mark" src={markSrc} alt="" draggable={false} />,
    corner: `Gemini 4 · No. ${no}`,
    tagline: <>Lighter than air. Now with <b>Gemini 4 {element.name}</b>.</>,
    details: (
      <div className="mcard-ag-meta">
        <span className="mcard-ag-chips">
          {SERIES.map((e) => <i key={e.sym} className={e.sym === element.sym ? 'on' : undefined}>{e.sym}</i>)}
        </span>
        <span className="mcard-ag-meta-text">{element.mass} · {element.config}</span>
      </div>
    ),
    startLead: <Gem className="mcard-ag-start-gem" />,
    sendIcon: <svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>,
    emblem: (
      <div key={pops} className={`mcard-float mcard-ag-tile${pops ? ' pop' : ''}`} aria-hidden="true">
        <div className="mcard-ag-tile-in">
          <span className="mcard-ag-t-num">{element.z}</span>
          <span className="mcard-ag-t-mass">{element.mass}</span>
          <span className="mcard-ag-t-sym">{element.sym}</span>
          <span className="mcard-ag-t-name">{element.name}</span>
          <span className="mcard-ag-t-line" />
        </div>
      </div>
    ),
    back: (
      <>
        <div className="mcard-layer mcard-ag-stars" style={sparkle ? { backgroundImage: `url(${sparkle})` } : undefined} />
        <div className="mcard-layer mcard-back-rule" />
        <div className="mcard-back-top">Gemini 4 element series · {element.name}</div>
        <div className="mcard-back-name">{art.title}</div>
        <div className="mcard-back-line">lighter than air · now with Gemini 4 {element.name}</div>
        <PeriodicTable current={element} />
        <div className="mcard-back-bottom"><img src={markMonoSrc} alt="" draggable={false} />Google Antigravity</div>
      </>
    ),
    backEmblem: <div className="mcard-float mcard-ag-atom" aria-hidden="true"><Atom element={element} /></div>,
    caption: (
      <div className="mcard-ag-picker" role="group" aria-label={t('Gemini 4 元素系列', 'Gemini 4 element series')}>
        {SERIES.map((e) => (
          <button
            key={e.sym}
            type="button"
            aria-pressed={e.sym === element.sym}
            aria-label={`Gemini 4 ${e.name}`}
            onClick={() => choose(e.sym)}
          >
            <span className="n">{e.z}</span>
            <span className="s">{e.sym}</span>
            <span className="nm">{e.name}</span>
          </button>
        ))}
      </div>
    ),
    style: { '--glow': element.glow } as CSSProperties,
  };
}
