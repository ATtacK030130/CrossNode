import { useId, useMemo, useState, type CSSProperties, type SVGProps } from 'react';
import { t } from './lib-i18n.ts';
import type { MemberCardSlotContext, MemberCardSlots } from './member-card-theme.ts';
import { MINIMAX_MARK } from './ui-provider-mark.tsx';
import './styles-member-card-minimax.css';

/*
 * MiniMax's "channel series": a warm white face ringed in the minimax.io gradient, a tuning tile
 * that shows which of MiniMax's four model lines is on air, and a round spectrum around the
 * waveform mark on the back. The user can tune through the four channels under the card.
 */

type ChannelKey = 'm' | 'speech' | 'hailuo' | 'music';
type Channel = {
  key: ChannelKey; name: string; full: string; no: string; medium: string; role: string; blurb: string; glow: string; accent: string;
};

/**
 * MiniMax's four model lines as minimax.io lists them (MiniMax M, MiniMax Speech, Hailuo,
 * MiniMax Music). Versions change with every release, so the card prints only the line.
 * "Channel" is the card's own radio metaphor, not a MiniMax term. `glow` lights the card;
 * `accent` is the same hue, dark enough for text on white.
 */
const SERIES: readonly Channel[] = [
  { key: 'm', name: 'M', full: 'MiniMax M', no: '01', medium: 'Text', role: 'code & agents', glow: '#FF4D8D', accent: '#D61F5C',
    blurb: 'The text line: it reads, reasons and writes the code behind MiniMax Code.' },
  { key: 'speech', name: 'Speech', full: 'MiniMax Speech', no: '02', medium: 'Voice', role: 'lifelike voices', glow: '#FF7A45', accent: '#C9461A',
    blurb: 'Text turned into natural voices, in many languages and styles.' },
  { key: 'hailuo', name: 'Hailuo', full: 'Hailuo Video', no: '03', medium: 'Video', role: 'text & image to video', glow: '#A98BFF', accent: '#6447DA',
    blurb: 'Scenes in motion, from a line of text or a single image.' },
  { key: 'music', name: 'Music', full: 'MiniMax Music', no: '04', medium: 'Music', role: 'songs & vocals', glow: '#FFB23F', accent: '#A86300',
    blurb: 'Whole songs, vocals and accompaniment, from one prompt.' },
];
const DEFAULT_CHANNEL: ChannelKey = 'm';
const TAU = Math.PI * 2;

/* ---------- Marks ---------- */

function Mark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path fill="currentColor" d={MINIMAX_MARK} />
    </svg>
  );
}

/** The official waveform mark filled with the minimax.io gradient. */
function GradientMark(props: SVGProps<SVGSVGElement>) {
  const id = `mcard-mm-g${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F52C6B" />
          <stop offset="1" stopColor="#FF7045" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d={MINIMAX_MARK} />
    </svg>
  );
}

/** One glyph per channel: token pulses, a voice wave, a film frame, a pair of notes. */
function ChannelGlyph({ kind, ...props }: { kind: ChannelKey } & SVGProps<SVGSVGElement>) {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  return (
    <svg viewBox="-50 -50 100 100" aria-hidden="true" {...props}>
      {kind === 'm' ? (
        <path {...line} d={[[-36, 12], [-18, 30], [0, 40], [18, 22], [36, 32]].map(([x, h]) => `M${x} ${-h}V${h}`).join('')} />
      ) : kind === 'speech' ? (
        <path {...line} d="M-44 0C-39-34-31-34-26 0S-14 28-9 0 2-22 7 0 17 15 22 0 32-8 36 0 42 3 44 0" />
      ) : kind === 'hailuo' ? (
        <>
          <rect {...line} x={-40} y={-31} width={80} height={62} rx={13} />
          <path d="M-9-15 15 0-9 15Z" fill="currentColor" stroke="currentColor" strokeWidth={6} strokeLinejoin="round" />
        </>
      ) : (
        // the notes lean left (heads hang off the stems), so shift them back to the middle,
        // like the other three glyphs, which are all centred on 0,0 (stroke included)
        <g transform="translate(4 6)">
          <path {...line} d="M-17 20V-30L27-38V12" />
          <ellipse cx={-27} cy={21} rx={12} ry={9} transform="rotate(-18 -27 21)" fill="currentColor" />
          <ellipse cx={17} cy={13} rx={12} ry={9} transform="rotate(-18 17 13)" fill="currentColor" />
        </g>
      )}
    </svg>
  );
}

/* ---------- Painted layers (seeded, so every card prints the same) ---------- */

function seeded(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

let painted: { sparkle: string; waves: string } | null = null;
function paintAll() {
  if (painted) return painted;
  painted = { sparkle: paintSparkle(), waves: paintWaves() };
  return painted;
}

/** Sunset dust for the illustration: warm flakes from rose to gold, and four-point glints. */
function paintSparkle(): string {
  const rnd = seeded(1314);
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
    g.fillStyle = `hsl(${((330 + rnd() * 75) % 360).toFixed(0)},95%,${(70 + rnd() * 22).toFixed(0)}%)`;
    g.fillRect(-size / 2, -size / 2, size, size);
    g.restore();
  }
  for (let i = 0; i < 34; i++) {
    const x = rnd() * W, y = rnd() * H, r = 3.5 + rnd() * 6.5, s = r * 0.16;
    g.globalAlpha = 0.45 + rnd() * 0.5;
    g.fillStyle = rnd() < 0.55 ? '#FFFFFF' : '#FFD2B8';
    g.beginPath();
    g.moveTo(x, y - r); g.lineTo(x + s, y - s); g.lineTo(x + r, y); g.lineTo(x + s, y + s);
    g.lineTo(x, y + r); g.lineTo(x - s, y + s); g.lineTo(x - r, y); g.lineTo(x - s, y - s);
    g.closePath();
    g.fill();
  }
  return canvas.toDataURL();
}

/** Rows of faint waveform bars, like a stack of audio tracks, for the back of the card. */
function paintWaves(): string {
  const rnd = seeded(2049);
  const W = 600, H = 840, row = 26, bar = 3, gap = 3;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';
  g.fillStyle = '#fff';
  for (let y = row / 2; y < H; y += row) {
    const f1 = 0.02 + rnd() * 0.05, f2 = 0.09 + rnd() * 0.12, p = rnd() * TAU;
    for (let x = 4; x < W; x += bar + gap) {
      const env = 0.35 + 0.65 * Math.abs(Math.sin(x * f1 + p));
      const h = Math.max(1.5, (row * 0.42) * env * (0.55 + 0.45 * Math.abs(Math.sin(x * f2 + p * 2))) * (0.7 + rnd() * 0.3));
      g.globalAlpha = 0.35 + 0.65 * env;
      g.fillRect(x, y - h, bar, h * 2);
    }
  }
  return canvas.toDataURL();
}

/** Bar lengths for the round spectrum: seeded, gently rolling, the same on every card. */
const SPECTRUM = (() => {
  const rnd = seeded(808);
  return Array.from({ length: 72 }, (_, i) => 0.35 + 0.4 * Math.abs(Math.sin(i * 0.41)) + 0.25 * rnd());
})();

/* ---------- Round spectrum on the back: four arcs, one per channel, the tuned one lit ---------- */

function Spectrum({ channel }: { channel: Channel }) {
  const index = SERIES.findIndex((e) => e.key === channel.key);
  const n = SPECTRUM.length, per = n / SERIES.length;
  return (
    <svg viewBox="-50 -50 100 100">
      <circle r={44.5} fill="none" stroke="rgba(255,255,255,.16)" strokeWidth={0.3} strokeDasharray="0.6 1.6" />
      <circle r={19} fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.22)" strokeWidth={0.3} />
      {SPECTRUM.map((v, i) => {
        // quarter i/per starts at the top and runs clockwise; a small gap between quarters
        const q = Math.floor(i / per), k = i % per;
        if (k === per - 1) return null;
        const on = q === index;
        const a = (i / n) * TAU - Math.PI / 2;
        const r0 = 22, r1 = r0 + v * (on ? 20 : 13);
        return (
          <line
            key={i}
            x1={Math.cos(a) * r0} y1={Math.sin(a) * r0} x2={Math.cos(a) * r1} y2={Math.sin(a) * r1}
            stroke={on ? channel.glow : 'rgba(255,255,255,.34)'}
            strokeWidth={on ? 1.5 : 1.1}
            strokeLinecap="round"
          />
        );
      })}
      {SERIES.map((e, q) => {
        const a = ((q + 0.45) / SERIES.length) * TAU - Math.PI / 2;
        return (
          <text
            key={e.key}
            x={Math.cos(a) * 47.5} y={Math.sin(a) * 47.5}
            textAnchor="middle" dominantBaseline="central"
            className={`mcard-mm-sp-no${q === index ? ' on' : ''}`}
          >
            {e.no}
          </text>
        );
      })}
      <GradientMark x={-10.5} y={-10.5} width={21} height={21} />
    </svg>
  );
}

export function useMinimaxCard({ art }: MemberCardSlotContext): MemberCardSlots {
  const layers = useMemo(paintAll, []);
  const [key, setKey] = useState<ChannelKey>(DEFAULT_CHANNEL);
  const [pops, setPops] = useState(0);
  const channel = SERIES.find((e) => e.key === key) ?? SERIES[0];
  const choose = (next: ChannelKey) => {
    if (next === key) return;
    setKey(next);
    setPops((n) => n + 1);
  };
  return {
    sparkle: layers.sparkle,
    mark: <Mark className="mcard-mm-mark" />,
    corner: `CH ${channel.no} · ${channel.medium}`,
    tagline: <>Intelligence with Everyone. On air: <b>{channel.full}</b>.</>,
    details: (
      <div className="mcard-mm-meta">
        <span className="mcard-mm-eq" aria-hidden="true">
          {SERIES.map((e) => <i key={e.key} className={e.key === channel.key ? 'on' : undefined} style={{ '--c': e.glow } as CSSProperties} />)}
        </span>
        <span className="mcard-mm-role">{channel.medium} · {channel.role}</span>
      </div>
    ),
    startLead: (
      <span className="mcard-mm-chip" aria-hidden="true">
        <ChannelGlyph kind={channel.key} />{channel.name}
      </span>
    ),
    sendIcon: <svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>,
    emblem: (
      <div key={pops} className={`mcard-float mcard-mm-tile${pops ? ' pop' : ''}`} aria-hidden="true">
        <div className="mcard-mm-tile-in">
          <span className="mcard-mm-t-no">CH {channel.no}</span>
          <span className="mcard-mm-t-medium">{channel.medium}</span>
          <span className="mcard-mm-t-glyph"><ChannelGlyph kind={channel.key} /></span>
          <span className="mcard-mm-t-dial">
            {SERIES.map((e) => <i key={e.key} className={e.key === channel.key ? 'on' : undefined} />)}
          </span>
          <span className="mcard-mm-t-name">{channel.full}</span>
          <span className="mcard-mm-t-line" />
        </div>
      </div>
    ),
    back: (
      <>
        <div className="mcard-layer mcard-mm-waves" style={layers.waves ? { backgroundImage: `url(${layers.waves})` } : undefined} />
        <div className="mcard-layer mcard-back-rule" />
        <div className="mcard-back-top">Channel {channel.no} · {channel.medium}</div>
        <div className="mcard-back-name">{art.title}</div>
        <div className="mcard-back-line">{channel.blurb}</div>
        <div className="mcard-mm-index">
          {SERIES.map((e) => (
            <div key={e.key} className={`mcard-mm-ix${e.key === channel.key ? ' on' : ''}`} style={{ '--c': e.glow, '--a': e.accent } as CSSProperties}>
              <ChannelGlyph kind={e.key} />
              <b>{e.full}</b>
              <em>{e.no}</em>
              <span>{e.role}</span>
            </div>
          ))}
        </div>
        <div className="mcard-back-bottom"><Mark />Intelligence with Everyone</div>
      </>
    ),
    backEmblem: <div className="mcard-float mcard-mm-spectrum" aria-hidden="true"><Spectrum channel={channel} /></div>,
    caption: (
      <div className="mcard-mm-picker" role="group" aria-label={t('MiniMax 频道', 'MiniMax channel')}>
        {SERIES.map((e) => (
          <button
            key={e.key}
            type="button"
            aria-pressed={e.key === channel.key}
            aria-label={e.full}
            style={{ '--glow': e.glow, '--accent': e.accent } as CSSProperties}
            onClick={() => choose(e.key)}
          >
            <span className="n">{e.no}</span>
            <span className="s"><ChannelGlyph kind={e.key} /></span>
            <span className="nm">{e.name}</span>
          </button>
        ))}
      </div>
    ),
    style: { '--glow': channel.glow, '--accent': channel.accent } as CSSProperties,
  };
}
