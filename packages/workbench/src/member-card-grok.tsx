import { useMemo, useState, type SVGProps } from 'react';
import { t } from './lib-i18n.ts';
import type { MemberCardSlotContext, MemberCardSlots } from './member-card-theme.ts';
import { GROK_MARK } from './ui-provider-mark.tsx';
import './styles-member-card-grok.css';

/*
 * Grok's "archive series": the card is a file in an
 * archive, after the poster art (ARCHIVE // 02, crop marks, a barcode, one red square). Obsidian and
 * paper, hairlines instead of gradients, a serif wordmark like the poster's, and a single signal red
 * used only as the archive's marker. The four files are what Grok does, never which version does it.
 */

type FileKey = 'think' | 'build' | 'see' | 'search';
type File = { key: FileKey; name: string; no: string; role: string; blurb: string };

const FILES: readonly File[] = [
  { key: 'think', name: 'Think', no: '01', role: 'reasoning',
    blurb: 'Works the problem through, step by step, before it answers.' },
  { key: 'build', name: 'Build', no: '02', role: 'code & agents',
    blurb: 'Reads the codebase, makes the change and runs it to check.' },
  { key: 'see', name: 'See', no: '03', role: 'images & screens',
    blurb: 'Reads screenshots, diagrams and photos alongside the code.' },
  { key: 'search', name: 'Search', no: '04', role: 'live web & X',
    blurb: 'Looks things up in real time while it works.' },
];
/** The poster is stamped ARCHIVE // 02, so the card opens on file 02. */
const DEFAULT_FILE: FileKey = 'build';

/* ---------- Marks ---------- */

function Mark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path fill="currentColor" fillRule="evenodd" d={GROK_MARK} />
    </svg>
  );
}

/** One glyph per file, all centred on 0,0 with the same stroke: a thought loop, brackets, an eye, a lens. */
function FileGlyph({ kind, ...props }: { kind: FileKey } & SVGProps<SVGSVGElement>) {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 8, strokeLinecap: 'square', strokeLinejoin: 'miter' } as const;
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

/* ---------- Seeded print (every card prints the same) ---------- */

function seeded(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

/**
 * Bar widths for the archive barcode, the same on every card. Coarse on purpose (36 units across):
 * at the card's smallest size a unit is still over a pixel, and crispEdges snaps each bar to whole
 * pixels, so it prints sharp instead of as a grey smear.
 */
const BARS = (() => {
  const rnd = seeded(2002);
  const out: { x: number; w: number }[] = [];
  let x = 0;
  while (x < 35) {
    const w = rnd() < 0.3 ? 2 : 1;
    out.push({ x, w });
    x += w + (rnd() < 0.3 ? 2 : 1);
  }
  return out;
})();

function Barcode(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 36 10" preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true" {...props}>
      {BARS.map((b) => <rect key={b.x} x={b.x} y={0} width={Math.min(b.w, 36 - b.x)} height={10} fill="currentColor" />)}
    </svg>
  );
}

/** Four print registration crosses, one per corner, like the poster's. */
function CropMarks({ className }: { className: string }) {
  return (
    <div className={className} aria-hidden="true">
      {['tl', 'tr', 'bl', 'br'].map((c) => <i key={c} className={c} />)}
    </div>
  );
}

let painted: { sparkle: string; light: string } | null = null;
function paintAll() {
  if (painted) return painted;
  painted = { sparkle: paintSparkle(), light: paintLight() };
  return painted;
}

/** Fine dust in the light: white and silver flakes, sparse, no colour. */
function paintSparkle(): string {
  const rnd = seeded(4242);
  const W = 600, H = 840;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';
  for (let i = 0; i < 700; i++) {
    const size = rnd() < 0.04 ? 2.6 : 0.7 + rnd() * 1.1;
    g.globalAlpha = 0.2 + rnd() * 0.6;
    g.fillStyle = `hsl(40,${(4 + rnd() * 10).toFixed(0)}%,${(78 + rnd() * 22).toFixed(0)}%)`;
    g.fillRect(rnd() * W, rnd() * H, size, size);
  }
  return canvas.toDataURL();
}

/** Leaf shadows through a window, like the light on the poster's wall, for the back of the card. */
function paintLight(): string {
  const rnd = seeded(1105);
  const W = 600, H = 840;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';
  // a slanted window pane of light
  g.save();
  g.translate(W * 0.55, H * 0.5);
  g.rotate(-0.42);
  g.fillStyle = '#fff';
  g.globalAlpha = 0.5;
  for (const [x, w] of [[-260, 150], [-90, 150], [80, 150]] as const) g.fillRect(x, -560, w, 1120);
  g.restore();
  // leaves cut out of the light
  g.globalCompositeOperation = 'destination-out';
  g.filter = 'blur(3px)';
  for (let i = 0; i < 320; i++) {
    const x = rnd() * W, y = rnd() * H, r = 6 + rnd() * 22;
    g.globalAlpha = 0.6 + rnd() * 0.4;
    g.beginPath();
    g.ellipse(x, y, r, r * (0.35 + rnd() * 0.4), rnd() * Math.PI, 0, Math.PI * 2);
    g.fill();
  }
  return canvas.toDataURL();
}

/* ---------- Register mark on the back: a crosshair target, four quadrants, the open file lit ---------- */

function Register({ file }: { file: File }) {
  const index = FILES.findIndex((f) => f.key === file.key);
  const R = 36;
  // quadrants run clockwise from the top-right, like reading the four corners of a page
  const arc = (q: number, r: number) => {
    const a0 = (q * 90 - 90 + 6) * (Math.PI / 180), a1 = (q * 90 - 6) * (Math.PI / 180);
    return `M${Math.cos(a0) * r} ${Math.sin(a0) * r}A${r} ${r} 0 0 1 ${Math.cos(a1) * r} ${Math.sin(a1) * r}`;
  };
  return (
    <svg viewBox="-50 -50 100 100">
      <path d="M-48 0H-14M14 0H48M0-48V-14M0 14V48" stroke="rgba(255,255,255,.5)" strokeWidth={0.3} />
      <circle r={44} fill="none" stroke="rgba(255,255,255,.18)" strokeWidth={0.3} strokeDasharray="0.5 1.5" />
      {FILES.map((f, q) => {
        const on = q === index;
        const mid = (q * 90 - 45) * (Math.PI / 180);
        return (
          <g key={f.key}>
            <path d={arc(q, R)} fill="none" stroke={on ? '#fff' : 'rgba(255,255,255,.3)'} strokeWidth={on ? 2.2 : 0.6} />
            {on ? <rect x={Math.cos(mid) * 44 - 1.6} y={Math.sin(mid) * 44 - 1.6} width={3.2} height={3.2} className="mcard-gk-reg-dot" /> : null}
            <text
              x={Math.cos(mid) * 27} y={Math.sin(mid) * 27}
              textAnchor="middle" dominantBaseline="central"
              className={`mcard-gk-reg-no${on ? ' on' : ''}`}
            >
              {f.no}
            </text>
          </g>
        );
      })}
      <circle r={12} fill="#0a0a0a" stroke="rgba(255,255,255,.85)" strokeWidth={0.5} />
      <Mark x={-7.5} y={-7.5} width={15} height={15} color="#fff" />
    </svg>
  );
}

export function useGrokCard({ art, number3 }: MemberCardSlotContext): MemberCardSlots {
  const layers = useMemo(paintAll, []);
  const [key, setKey] = useState<FileKey>(DEFAULT_FILE);
  const [pops, setPops] = useState(0);
  const file = FILES.find((f) => f.key === key) ?? FILES[0]!;
  const choose = (next: FileKey) => {
    if (next === key) return;
    setKey(next);
    setPops((n) => n + 1);
  };
  return {
    sparkle: layers.sparkle,
    mark: <Mark className="mcard-gk-mark" />,
    corner: `FILE ${file.no} · ${file.name}`,
    tagline: <>Understand the universe. On file: <b>{file.name}</b>, {file.role}.</>,
    details: (
      <div className="mcard-gk-meta">
        <i className="mcard-gk-red" aria-hidden="true" />
        <span className="mcard-gk-role">Archive // {file.no} · terminal agent</span>
        <span className="mcard-gk-no">No. {number3}</span>
      </div>
    ),
    startLead: (
      <span className="mcard-gk-chip" aria-hidden="true">
        <FileGlyph kind={file.key} />{file.name}
      </span>
    ),
    sendIcon: <svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>,
    emblem: (
      <>
        <CropMarks className="mcard-float mcard-gk-crops" />
        <div key={pops} className={`mcard-float mcard-gk-tag${pops ? ' pop' : ''}`} aria-hidden="true">
          <span className="mcard-gk-tag-hd"><span>FILE</span><i className="mcard-gk-red" /></span>
          <span className="mcard-gk-tag-no">{file.no}</span>
          <span className="mcard-gk-tag-glyph"><FileGlyph kind={file.key} /></span>
          <span className="mcard-gk-tag-name">{file.name}</span>
          <Barcode className="mcard-gk-tag-code" />
        </div>
      </>
    ),
    back: (
      <>
        <div className="mcard-layer mcard-gk-light" style={layers.light ? { backgroundImage: `url(${layers.light})` } : undefined} />
        <div className="mcard-layer mcard-back-rule" />
        <div className="mcard-back-top">Archive // {file.no} · {file.name}</div>
        <div className="mcard-back-name">{art.title}</div>
        <div className="mcard-back-line">{file.blurb}</div>
        <div className="mcard-gk-index">
          {FILES.map((f) => (
            <div key={f.key} className={`mcard-gk-ix${f.key === file.key ? ' on' : ''}`}>
              <em>{f.no}</em>
              <FileGlyph kind={f.key} />
              <b>{f.name}</b>
              <span>{f.role}</span>
            </div>
          ))}
        </div>
        <div className="mcard-back-bottom"><Mark />Understand the universe</div>
      </>
    ),
    backEmblem: <div className="mcard-float mcard-gk-reg" aria-hidden="true"><Register file={file} /></div>,
    caption: (
      <div className="mcard-gk-picker" role="group" aria-label={t('Grok 档案', 'Grok files')}>
        {FILES.map((f) => (
          <button key={f.key} type="button" aria-pressed={f.key === file.key} aria-label={`${f.name} · ${f.role}`} onClick={() => choose(f.key)}>
            <span className="n">{f.no}</span>
            <span className="s"><FileGlyph kind={f.key} /></span>
            <span className="nm">{f.name}</span>
          </button>
        ))}
      </div>
    ),
  };
}
