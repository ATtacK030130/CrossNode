import { useMemo, useState, type CSSProperties, type ReactNode, type SVGProps } from 'react';
import { t } from './lib-i18n.ts';
import type { MemberCardSlotContext, MemberCardSlots } from './member-card-theme.ts';
import './styles-member-card-codex.css';

/*
 * Codex's "GPT celestial series": a moon-pearl face over a night sky, an orrery and a series index
 * on the back, and a tile that introduces one of the four GPT lines. The user can browse the lines
 * under the card.
 */

type LineKey = 'Sol' | 'Astra' | 'Terra' | 'Luna';
type Line = { key: LineKey; body: string; no: string; role: string; blurb: string; glow: string; accent: string };

/**
 * The four GPT model lines named in Codex's model catalogue (github.com/openai/codex,
 * codex-rs/models-manager/models.json). Version numbers, context sizes and effort levels change
 * with every release, so the card prints only the line and its role. `glow` is the light of the
 * body; `accent` is the same hue, dark enough for text on white.
 */
const SERIES: readonly Line[] = [
  { key: 'Sol', body: 'Sun', no: '01', role: 'everyday · fast', glow: '#FFB547', accent: '#A85F00',
    blurb: 'The fast, go-to line for coding and everyday work.' },
  { key: 'Astra', body: 'Stars', no: '02', role: 'most capable', glow: '#9DB2FF', accent: '#4458D6',
    blurb: 'The most capable line, for complex coding and professional work.' },
  { key: 'Terra', body: 'Earth', no: '03', role: 'vision · computer use', glow: '#46D6A6', accent: '#0A7F5C',
    blurb: 'The efficient line for visual understanding and computer use.' },
  { key: 'Luna', body: 'Moon', no: '04', role: 'light · affordable', glow: '#DCE4F5', accent: '#4F6189',
    blurb: 'The fast, affordable line for easier tasks.' },
];
const DEFAULT_LINE: LineKey = 'Astra';
const TAU = Math.PI * 2;

/* ---------- Marks ---------- */

/** OpenAI's blossom, path from OpenAI's own copy (github.com/openai/openai-agents-python, docs/assets/logo.svg). */
function Blossom(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="114.557 116.758 492.139 487.818" aria-hidden="true" {...props}>
      <path
        fill="currentColor"
        d="M304.246 295.411V249.828C304.246 245.989 305.687 243.109 309.044 241.191L400.692 188.412C413.167 181.215 428.042 177.858 443.394 177.858C500.971 177.858 537.44 222.482 537.44 269.982C537.44 273.34 537.44 277.179 536.959 281.018L441.954 225.358C436.197 222 430.437 222 424.68 225.358L304.246 295.411ZM518.245 472.945V364.024C518.245 357.304 515.364 352.507 509.608 349.149L389.174 279.096L428.519 256.543C431.877 254.626 434.757 254.626 438.115 256.543L529.762 309.323C556.154 324.679 573.905 357.304 573.905 388.971C573.905 425.436 552.315 459.024 518.245 472.941V472.945ZM275.937 376.982L236.592 353.952C233.235 352.034 231.794 349.154 231.794 345.315V239.756C231.794 188.416 271.139 149.548 324.4 149.548C344.555 149.548 363.264 156.268 379.102 168.262L284.578 222.964C278.822 226.321 275.942 231.119 275.942 237.838V376.986L275.937 376.982ZM360.626 425.922L304.246 394.255V327.083L360.626 295.416L417.002 327.083V394.255L360.626 425.922ZM396.852 571.789C376.698 571.789 357.989 565.07 342.151 553.075L436.674 498.374C442.431 495.017 445.311 490.219 445.311 483.499V344.352L485.138 367.382C488.495 369.299 489.936 372.179 489.936 376.018V481.577C489.936 532.917 450.109 571.785 396.852 571.785V571.789ZM283.134 464.79L191.486 412.01C165.094 396.654 147.343 364.029 147.343 332.362C147.343 295.416 169.415 262.309 203.48 248.393V357.791C203.48 364.51 206.361 369.308 212.117 372.665L332.074 442.237L292.729 464.79C289.372 466.707 286.491 466.707 283.134 464.79ZM277.859 543.48C223.639 543.48 183.813 502.695 183.813 452.314C183.813 448.475 184.294 444.636 184.771 440.797L279.295 495.498C285.051 498.856 290.812 498.856 296.568 495.498L417.002 425.927V471.509C417.002 475.349 415.562 478.229 412.204 480.146L320.557 532.926C308.081 540.122 293.206 543.48 277.854 543.48H277.859ZM396.852 600.576C454.911 600.576 503.37 559.313 514.41 504.612C568.149 490.696 602.696 440.315 602.696 388.976C602.696 355.387 588.303 322.762 562.392 299.25C564.791 289.173 566.231 279.096 566.231 269.024C566.231 200.411 510.571 149.067 446.274 149.067C433.322 149.067 420.846 150.984 408.37 155.305C386.775 134.192 357.026 120.758 324.4 120.758C266.342 120.758 217.883 162.02 206.843 216.721C153.104 230.637 118.557 281.018 118.557 332.357C118.557 365.946 132.95 398.571 158.861 422.083C156.462 432.16 155.022 442.237 155.022 452.309C155.022 520.922 210.682 572.266 274.978 572.266C287.931 572.266 300.407 570.349 312.883 566.028C334.473 587.141 364.222 600.576 396.852 600.576Z"
      />
    </svg>
  );
}

/** Astronomical symbols for the four lines, drawn on a -50..50 box: ☉ Sun, stars, ⊕ Earth, ☾ Moon. */
const GLYPHS: Record<LineKey, ReactNode> = {
  Sol: (
    <>
      <circle r={34} fill="none" stroke="currentColor" strokeWidth={9} />
      <circle r={10} fill="currentColor" />
    </>
  ),
  Astra: (
    <path
      fill="currentColor"
      d="M0-46 2.7-6.5 15.6-15.6 6.5-2.7 46 0 6.5 2.7 15.6 15.6 2.7 6.5 0 46-2.7 6.5-15.6 15.6-6.5 2.7-46 0-6.5-2.7-15.6-15.6-2.7-6.5Z"
    />
  ),
  Terra: (
    <>
      <circle r={34} fill="none" stroke="currentColor" strokeWidth={9} />
      <path d="M0-34V34M-34 0H34" stroke="currentColor" strokeWidth={9} />
    </>
  ),
  Luna: <path fill="currentColor" transform="translate(10 0)" d="M12-30A32.3 32.3 0 1 0 12 30 31.6 31.6 0 0 1 12-30Z" />,
};

function Glyph({ line, ...props }: { line: LineKey } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="-50 -50 100 100" aria-hidden="true" {...props}>
      {GLYPHS[line]}
    </svg>
  );
}

/* ---------- Orrery on the back: Sun in the middle, Earth and Moon in orbit, a slow ring of stars ---------- */

function Spin({ dur, still, children }: { dur: number; still: boolean; children: ReactNode }) {
  return (
    <g>
      {still ? null : <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur={`${dur}s`} repeatCount="indefinite" />}
      {children}
    </g>
  );
}

/** One body: its symbol, lit with the featured line's glow (and a soft halo) when it is the featured one. */
function Body({ line, x, y, size, color, lit, glow, halo = true }: {
  line: LineKey; x: number; y: number; size: number; color: string; lit: boolean; glow: string; halo?: boolean;
}) {
  return (
    <g>
      {lit && halo ? <circle cx={x} cy={y} r={size * 0.95} fill={glow} fillOpacity={0.26} /> : null}
      <svg
        x={x - size / 2}
        y={y - size / 2}
        width={size}
        height={size}
        viewBox="-50 -50 100 100"
        overflow="visible"
        style={{ color: lit ? glow : color, filter: lit ? `drop-shadow(0 0 2.5px ${glow})` : undefined }}
      >
        {GLYPHS[line]}
      </svg>
    </g>
  );
}

function Orrery({ line, still }: { line: Line; still: boolean }) {
  const f = line.key;
  return (
    <svg viewBox="-50 -50 100 100">
      <circle
        r={42}
        fill="none"
        stroke={f === 'Astra' ? line.glow : 'rgba(255,255,255,.22)'}
        strokeOpacity={f === 'Astra' ? 0.55 : 1}
        strokeWidth={0.4}
        strokeDasharray="0.8 2.2"
      />
      <Spin dur={160} still={still}>
        {Array.from({ length: 12 }, (_, k) => {
          const a = (k / 12) * TAU + 0.2, r = k % 2 ? 39 : 42, bright = k % 2 === 0;
          const size = f === 'Astra' ? (bright ? 9 : 4.6) : bright ? 5 : 3;
          return <Body key={k} line="Astra" x={Math.cos(a) * r} y={Math.sin(a) * r} size={size} color="#fff" lit={f === 'Astra' && bright} glow="#fff" halo={false} />;
        })}
      </Spin>
      <circle r={29} fill="none" stroke="rgba(255,255,255,.34)" strokeWidth={0.45} />
      <Body line="Sol" x={0} y={0} size={f === 'Sol' ? 22 : 17} color="#FFC861" lit={f === 'Sol'} glow={line.glow} />
      <Spin dur={48} still={still}>
        <g transform="translate(29 0)">
          <circle r={8} fill="none" stroke="rgba(255,255,255,.3)" strokeWidth={0.4} strokeDasharray="1 1.4" />
          <Body line="Terra" x={0} y={0} size={f === 'Terra' ? 10 : 7.5} color="#7FE3C2" lit={f === 'Terra'} glow={line.glow} />
          <Spin dur={9} still={still}>
            <Body line="Luna" x={8} y={0} size={f === 'Luna' ? 6.5 : 4.4} color="#E4EAF7" lit={f === 'Luna'} glow={line.glow} />
          </Spin>
        </g>
      </Spin>
    </svg>
  );
}

/* ---------- Starlight flakes, four-point twinkles and the meadow's small white flowers (seeded) ---------- */

let painted: string | null = null;
function paintSparkle(): string {
  if (painted !== null) return painted;
  let seed = 6202;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const W = 600, H = 840;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return (painted = '');
  for (let i = 0; i < 1300; i++) {
    const size = rnd() < 0.05 ? 3.2 : 0.8 + rnd() * 1.4;
    const hue = rnd() < 0.85 ? 205 + rnd() * 70 : 30 + rnd() * 30;
    g.save();
    g.translate(rnd() * W, rnd() * H);
    g.rotate(rnd() * Math.PI);
    g.globalAlpha = 0.3 + rnd() * 0.7;
    g.fillStyle = `hsl(${hue.toFixed(0)},90%,${(72 + rnd() * 22).toFixed(0)}%)`;
    g.fillRect(-size / 2, -size / 2, size, size);
    g.restore();
  }
  for (let i = 0; i < 26; i++) {
    const x = rnd() * W, y = rnd() * H, r = 2.2 + rnd() * 2.6, rot = rnd() * TAU;
    g.globalAlpha = 0.5 + rnd() * 0.45;
    g.fillStyle = rnd() < 0.6 ? '#FFFFFF' : '#CFDBFF';
    for (let k = 0; k < 5; k++) {
      const a = rot + (k * TAU) / 5;
      g.beginPath();
      g.ellipse(x + Math.cos(a) * r, y + Math.sin(a) * r, r * 0.85, r * 0.5, a, 0, TAU);
      g.fill();
    }
  }
  const colors = ['#B9C8FF', '#D9CCFF', '#FFFFFF', '#FFE6B0'];
  for (let i = 0; i < 44; i++) {
    const x = rnd() * W, y = rnd() * H, r = 3.5 + rnd() * 7, s = r * 0.16;
    g.globalAlpha = 0.45 + rnd() * 0.5;
    g.fillStyle = colors[Math.floor(rnd() * colors.length)];
    g.beginPath();
    g.moveTo(x, y - r); g.lineTo(x + s, y - s); g.lineTo(x + r, y); g.lineTo(x + s, y + s);
    g.lineTo(x, y + r); g.lineTo(x - s, y + s); g.lineTo(x - r, y); g.lineTo(x - s, y - s);
    g.closePath();
    g.fill();
  }
  return (painted = canvas.toDataURL());
}

export function useCodexCard({ art }: MemberCardSlotContext): MemberCardSlots {
  const sparkle = useMemo(paintSparkle, []);
  const still = useMemo(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  const [key, setKey] = useState<LineKey>(DEFAULT_LINE);
  const [pops, setPops] = useState(0);
  const line = SERIES.find((e) => e.key === key) ?? SERIES[0];
  const choose = (next: LineKey) => {
    if (next === key) return;
    setKey(next);
    setPops((n) => n + 1);
  };
  return {
    sparkle,
    mark: <Blossom />,
    corner: `GPT · ${line.body}`,
    tagline: <>Ship by starlight. Now with <b>GPT {line.key}</b>.</>,
    details: (
      <div className="mcard-cx-meta">
        <span className="mcard-cx-chips">
          {SERIES.map((e) => (
            <i key={e.key} className={e.key === line.key ? 'on' : undefined} title={e.key}><Glyph line={e.key} /></i>
          ))}
        </span>
        <span className="mcard-cx-role">{line.role}</span>
      </div>
    ),
    startLead: <span className="mcard-cx-prompt" aria-hidden="true">&gt;_</span>,
    sendIcon: <svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>,
    emblem: (
      <div key={pops} className={`mcard-float mcard-cx-tile${pops ? ' pop' : ''}`} aria-hidden="true">
        <div className="mcard-cx-tile-in">
          <span className="mcard-cx-t-no">{line.no}</span>
          <span className="mcard-cx-t-body">{line.body}</span>
          <Glyph line={line.key} className="mcard-cx-t-sym" />
          <span className="mcard-cx-t-name">{line.key}</span>
          <span className="mcard-cx-t-line" />
        </div>
      </div>
    ),
    back: (
      <>
        <div className="mcard-layer mcard-cx-stars" style={sparkle ? { backgroundImage: `url(${sparkle})` } : undefined} />
        <div className="mcard-layer mcard-back-rule" />
        <div className="mcard-back-top">GPT celestial series · {line.key}</div>
        <div className="mcard-back-name"><span>&gt;_</span>{art.title}</div>
        <div className="mcard-back-line">{line.blurb}</div>
        <div className="mcard-cx-index">
          {SERIES.map((e) => (
            <div key={e.key} className={`mcard-cx-ix${e.key === line.key ? ' on' : ''}`}>
              <Glyph line={e.key} />
              <b>{e.key}</b>
              <em>{e.body}</em>
              <span>{e.role}</span>
            </div>
          ))}
        </div>
        <div className="mcard-back-bottom"><Blossom />OpenAI Codex</div>
      </>
    ),
    backEmblem: <div className="mcard-float mcard-cx-orrery" aria-hidden="true"><Orrery line={line} still={still} /></div>,
    caption: (
      <div className="mcard-cx-picker" role="group" aria-label={t('GPT 天体系列', 'GPT celestial series')}>
        {SERIES.map((e) => (
          <button
            key={e.key}
            type="button"
            aria-pressed={e.key === line.key}
            aria-label={`GPT ${e.key}`}
            style={{ '--glow': e.glow, '--accent': e.accent } as CSSProperties}
            onClick={() => choose(e.key)}
          >
            <span className="n">{e.no}</span>
            <span className="s"><Glyph line={e.key} /></span>
            <span className="nm">{e.key}</span>
          </button>
        ))}
      </div>
    ),
    style: { '--glow': line.glow, '--accent': line.accent } as CSSProperties,
  };
}
