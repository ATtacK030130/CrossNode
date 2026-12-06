import { useMemo, useState, type CSSProperties, type SVGProps } from 'react';
import { t } from './lib-i18n.ts';
import type { MemberCardSlotContext, MemberCardSlots } from './member-card-theme.ts';
import { DS_FISH, DS_HARNESS, DS_WORD } from './member-card-deepseek-marks.ts';
import './styles-member-card-deepseek.css';

/*
 * DeepSeek Harness's "thinking depth series": a white face ringed in the deepseek.com blue gradient,
 * a depth sounder that shows how deep the whale dives, and a sonar with the dotted whale of the
 * Harness home page on the back. The user can browse the four depths under the card.
 */

type DepthKey = 'off' | 'low' | 'high' | 'max';
type Depth = {
  key: DepthKey; name: string; level: number; no: string; zone: string; role: string; blurb: string; glow: string; accent: string;
};

/**
 * The four reasoning-effort levels every DeepSeek Harness model offers (`off`, `low`, `high`, `max`;
 * github.com/deepseek-ai/deepseek-harness, packages/llm/llm-deepseek-account/README.md). Model
 * versions change with every release, so the card prints only the depth. The zones are the card's
 * own ocean metaphor, not DeepSeek terms. `glow` lights the sea; `accent` is the same hue, dark
 * enough for text on white.
 */
const SERIES: readonly Depth[] = [
  { key: 'off', name: 'Off', level: 0, no: '01', zone: 'Surface', role: 'answers directly', glow: '#7FD8FF', accent: '#0A72AE',
    blurb: 'No thinking pass: the answer comes straight back.' },
  { key: 'low', name: 'Low', level: 1, no: '02', zone: 'Shallows', role: 'a quick think', glow: '#3FAEFF', accent: '#0B63C4',
    blurb: 'A short think before it answers, for everyday work.' },
  { key: 'high', name: 'High', level: 2, no: '03', zone: 'Twilight', role: 'thinks it through', glow: '#8197FF', accent: '#3A55E8',
    blurb: 'Thinks the problem through before it acts.' },
  { key: 'max', name: 'Max', level: 3, no: '04', zone: 'Abyss', role: 'deepest thinking', glow: '#A592FF', accent: '#5A3FD8',
    blurb: 'The longest thinking pass, for the hardest problems.' },
];
const DEFAULT_DEPTH: DepthKey = 'high';
/** Code lettering of the Harness home whale (ui-brand-official, home-whale/artwork.ts). */
const PHRASES = [
  '// Everything is a plugin', 'ctx.plugin(Agent)', 'await agent.run()',
  'ctx.on("turn/end", next)', 'const tools = ctx.tools', 'await session.append(event)',
  'return next()', 'ctx.effect(() => dispose)', 'const { skills } = ctx',
  'yield tool.result', 'type Context = Harness', 'MCP.connect()',
  'useSession()', 'const workspace = cwd', 'await runtime.start()', '// Creator Mode',
];
const TAU = Math.PI * 2;

/* ---------- Marks ---------- */

function Fish(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 23.16 17.04" aria-hidden="true" {...props}>
      <path fill="currentColor" d={DS_FISH} />
    </svg>
  );
}

/** The official wordmark lettering: "deepseek", optionally followed by the monospaced "HARNESS". */
function Wordmark({ harness = false, ...props }: { harness?: boolean } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox={harness ? '26.6 4.3 152.2 17.6' : '26.6 4.3 95.2 17.6'} aria-hidden="true" {...props}>
      <path fill="currentColor" d={DS_WORD} />
      {harness ? <path className="h" fill="currentColor" d={DS_HARNESS} /> : null}
    </svg>
  );
}

/** Depth glyph: one wave per level, the levels below the chosen depth left faint. */
function DepthGlyph({ level, ...props }: { level: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="-50 -50 100 100" aria-hidden="true" {...props}>
      {[0, 1, 2, 3].map((i) => (
        <path
          key={i}
          d={`M-42 ${-33 + i * 22}q10.5-9 21 0t21 0 21 0 21 0`}
          fill="none"
          stroke="currentColor"
          strokeWidth={9}
          strokeLinecap="round"
          opacity={i <= level ? 1 : 0.22}
        />
      ))}
    </svg>
  );
}

/* ---------- Painted layers (seeded, so every card prints the same) ---------- */

function seeded(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

let painted: { sparkle: string; code: string; whale: string } | null = null;
function paintAll() {
  if (painted) return painted;
  painted = { sparkle: paintSparkle(), code: paintCode(), whale: paintWhale() };
  return painted;
}

/** Sea glints for the illustration: fine flakes, a few bubbles and four-point glints. */
function paintSparkle(): string {
  const rnd = seeded(4096);
  const W = 600, H = 840;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';
  for (let i = 0; i < 1200; i++) {
    const size = rnd() < 0.05 ? 3 : 0.8 + rnd() * 1.3;
    g.save();
    g.translate(rnd() * W, rnd() * H);
    g.rotate(rnd() * Math.PI);
    g.globalAlpha = 0.3 + rnd() * 0.7;
    g.fillStyle = `hsl(${(188 + rnd() * 44).toFixed(0)},95%,${(70 + rnd() * 24).toFixed(0)}%)`;
    g.fillRect(-size / 2, -size / 2, size, size);
    g.restore();
  }
  g.lineWidth = 1.1;
  for (let i = 0; i < 34; i++) {
    const r = 2 + rnd() * 5;
    g.globalAlpha = 0.45 + rnd() * 0.45;
    g.strokeStyle = rnd() < 0.5 ? '#FFFFFF' : '#BFE6FF';
    g.beginPath();
    g.arc(rnd() * W, rnd() * H, r, 0, TAU);
    g.stroke();
  }
  for (let i = 0; i < 30; i++) {
    const x = rnd() * W, y = rnd() * H, r = 3.5 + rnd() * 6.5, s = r * 0.16;
    g.globalAlpha = 0.45 + rnd() * 0.5;
    g.fillStyle = rnd() < 0.6 ? '#FFFFFF' : '#A9C8FF';
    g.beginPath();
    g.moveTo(x, y - r); g.lineTo(x + s, y - s); g.lineTo(x + r, y); g.lineTo(x + s, y + s);
    g.lineTo(x, y + r); g.lineTo(x - s, y + s); g.lineTo(x - r, y); g.lineTo(x - s, y - s);
    g.closePath();
    g.fill();
  }
  return canvas.toDataURL();
}

/** Rows of the home whale's code lettering, for the back of the card. */
function paintCode(): string {
  const rnd = seeded(2026);
  const W = 600, H = 840, size = 10;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';
  g.font = `500 ${size}px ui-monospace, "Geist Mono Variable", Consolas, monospace`;
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  for (let y = size; y < H; y += size * 1.35) {
    for (let x = -rnd() * size * 10; x < W;) {
      const text = PHRASES[Math.floor(rnd() * PHRASES.length)];
      g.globalAlpha = 0.45 + rnd() * 0.55;
      g.fillText(text, x, y);
      x += g.measureText(text).width + size * (0.6 + rnd() * 0.9);
    }
  }
  return canvas.toDataURL();
}

/** The whale as a halftone of dots, like the Harness home page's breach. */
function paintWhale(): string {
  const rnd = seeded(77);
  const W = 460, H = 340, step = 9;
  const mask = document.createElement('canvas');
  mask.width = W;
  mask.height = H;
  const m = mask.getContext('2d', { willReadFrequently: true });
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!m || !g) return '';
  const s = Math.min(W / 23.16, H / 17.04) * 0.94;
  m.translate((W - 23.16 * s) / 2, (H - 17.04 * s) / 2);
  m.scale(s, s);
  m.fill(new Path2D(DS_FISH));
  const alpha = m.getImageData(0, 0, W, H).data;
  g.fillStyle = '#fff';
  for (let y = step / 2; y < H; y += step) {
    for (let x = step / 2; x < W; x += step) {
      const a = alpha[(Math.floor(y) * W + Math.floor(x)) * 4 + 3];
      if (a < 110) continue;
      // bigger dots toward the back, lighter toward the belly: the official breach's soft shading
      const r = step * (0.2 + 0.24 * (1 - y / H) + 0.08 * rnd());
      g.globalAlpha = 0.55 + 0.45 * (1 - y / H);
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fill();
    }
  }
  return canvas.toDataURL();
}

/* ---------- Sonar on the back: four depth rings around the dotted whale, one sweep ---------- */

function Sonar({ depth, whale, still }: { depth: Depth; whale: string; still: boolean }) {
  const rings = [20, 28, 36, 44];
  return (
    <svg viewBox="-50 -50 100 100">
      <defs>
        <linearGradient id="mcard-ds-sweep" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={depth.glow} stopOpacity={0} />
          <stop offset="1" stopColor={depth.glow} stopOpacity={0.55} />
        </linearGradient>
      </defs>
      {rings.map((r, i) => (
        <circle
          key={r}
          r={r}
          fill="none"
          stroke={i === depth.level ? depth.glow : 'rgba(255,255,255,.3)'}
          strokeWidth={i === depth.level ? 0.8 : 0.4}
          strokeDasharray={i === depth.level ? undefined : '0.8 1.8'}
          style={i === depth.level ? { filter: `drop-shadow(0 0 1.6px ${depth.glow})` } : undefined}
        />
      ))}
      <path d="M-46 0H46M0-46V46" stroke="rgba(255,255,255,.14)" strokeWidth={0.3} />
      <g>
        {still ? null : <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="7s" repeatCount="indefinite" />}
        <path d="M0 0L44 0A44 44 0 0 0 33.7-28.3Z" fill="url(#mcard-ds-sweep)" transform="rotate(40)" />
      </g>
      {[0.6, 2.3, 4.1].map((a, k) => {
        const r = rings[depth.level];
        return <circle key={k} cx={Math.cos(a) * r} cy={Math.sin(a) * r} r={k ? 0.9 : 1.3} fill={depth.glow} />;
      })}
      {whale ? <image href={whale} x={-17} y={-12.5} width={34} height={25} /> : null}
    </svg>
  );
}

export function useDeepSeekCard({ art }: MemberCardSlotContext): MemberCardSlots {
  const layers = useMemo(paintAll, []);
  const still = useMemo(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  const [key, setKey] = useState<DepthKey>(DEFAULT_DEPTH);
  const [pops, setPops] = useState(0);
  const depth = SERIES.find((e) => e.key === key) ?? SERIES[0];
  const choose = (next: DepthKey) => {
    if (next === key) return;
    setKey(next);
    setPops((n) => n + 1);
  };
  return {
    sparkle: layers.sparkle,
    mark: <><Fish className="mcard-ds-fish" /><Wordmark className="mcard-ds-word" /></>,
    corner: `Think · ${depth.name}`,
    tagline: <>Everything is a plugin. Thinking: <b>{depth.name}</b>.</>,
    details: (
      <div className="mcard-ds-meta">
        <span className="mcard-ds-gauge" aria-hidden="true">
          {SERIES.map((e) => <i key={e.key} className={e.level <= depth.level ? 'on' : undefined} />)}
        </span>
        <span className="mcard-ds-role">{depth.zone} · {depth.role}</span>
      </div>
    ),
    startLead: (
      <span className={`mcard-ds-think${depth.level ? ' on' : ''}`} aria-hidden="true">
        <DepthGlyph level={depth.level} />DeepThink
      </span>
    ),
    sendIcon: <svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>,
    emblem: (
      <div key={pops} className={`mcard-float mcard-ds-tile${pops ? ' pop' : ''}`} aria-hidden="true">
        <div className="mcard-ds-tile-in" style={{ '--d': depth.level } as CSSProperties}>
          <span className="mcard-ds-t-no">{depth.no}</span>
          <span className="mcard-ds-t-zone">{depth.zone}</span>
          <span className="mcard-ds-t-scale">
            {SERIES.map((e) => <i key={e.key} className={e.level === depth.level ? 'on' : undefined} style={{ '--i': e.level } as CSSProperties} />)}
          </span>
          <span className="mcard-ds-t-whale"><Fish /></span>
          <span className="mcard-ds-t-name">Think {depth.name}</span>
          <span className="mcard-ds-t-line" />
        </div>
      </div>
    ),
    back: (
      <>
        <div className="mcard-layer mcard-ds-code" style={layers.code ? { backgroundImage: `url(${layers.code})` } : undefined} />
        <div className="mcard-layer mcard-back-rule" />
        <div className="mcard-back-top">Thinking depth · {depth.name}</div>
        <div className="mcard-back-name" aria-label={art.title}><Wordmark harness /></div>
        <div className="mcard-back-line">{depth.blurb}</div>
        <div className="mcard-ds-index">
          {SERIES.map((e) => (
            <div key={e.key} className={`mcard-ds-ix${e.key === depth.key ? ' on' : ''}`}>
              <DepthGlyph level={e.level} />
              <b>{e.name}</b>
              <em>{e.zone}</em>
              <span>{e.role}</span>
            </div>
          ))}
        </div>
        <div className="mcard-back-bottom"><Fish />{'// Everything is a plugin'}</div>
      </>
    ),
    backEmblem: <div className="mcard-float mcard-ds-sonar" aria-hidden="true"><Sonar depth={depth} whale={layers.whale} still={still} /></div>,
    caption: (
      <div className="mcard-ds-picker" role="group" aria-label={t('DeepSeek 思考深度', 'DeepSeek thinking depth')}>
        {SERIES.map((e) => (
          <button
            key={e.key}
            type="button"
            aria-pressed={e.key === depth.key}
            aria-label={`Think ${e.name}`}
            style={{ '--glow': e.glow, '--accent': e.accent } as CSSProperties}
            onClick={() => choose(e.key)}
          >
            <span className="n">{e.no}</span>
            <span className="s"><DepthGlyph level={e.level} /></span>
            <span className="nm">{e.name}</span>
          </button>
        ))}
      </div>
    ),
    style: { '--glow': depth.glow, '--accent': depth.accent } as CSSProperties,
  };
}
