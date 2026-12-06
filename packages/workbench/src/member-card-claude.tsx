import { useMemo } from 'react';
import type { MemberCardSlotContext, MemberCardSlots } from './member-card-theme.ts';

/* Claude's "Ginkgo edition": warm ivory face, clay back, a hand-drawn spark. */

const TAGLINE = 'Helpful, honest, and harmless.';
const EDITION = 'Ginkgo edition';
const LINE = 'made with care, in autumn light';

/* ---------- Generated artwork (seeded, so every reveal looks identical) ---------- */

type Artwork = { spark: string; sparkle: string };
let artwork: Artwork | null = null;

function cardArtwork(): Artwork {
  if (artwork) return artwork;
  let seed = 2026;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const TAU = Math.PI * 2;
  // The spark: tapered, slightly irregular rays with rounded tips.
  let spark = '';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + (rnd() - 0.5) * 0.16;
    const len = 36 + rnd() * 10, w0 = 7, w1 = 3, r0 = 4;
    const c = Math.cos(a), s = Math.sin(a), nx = -s, ny = c;
    const p = (r: number, w: number) => `${(c * r + nx * w).toFixed(2)} ${(s * r + ny * w).toFixed(2)}`;
    spark += `M${p(r0, w0)}L${p(len, w1)}A${w1} ${w1} 0 0 0 ${p(len, -w1)}L${p(r0, -w0)}Z`;
  }
  spark += 'M-11 0a11 11 0 1 0 22 0a11 11 0 1 0-22 0Z';
  // Warm foil flakes, tiny ginkgo fans and four-point glints, painted once.
  let sparkle = '';
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 840;
  const g = canvas.getContext('2d');
  if (g) {
    for (let i = 0; i < 1300; i++) {
      const size = rnd() < 0.05 ? 3.4 : 0.8 + rnd() * 1.4;
      const hue = rnd() < 0.82 ? 18 + rnd() * 38 : 170 + rnd() * 140;
      g.save();
      g.translate(rnd() * 600, rnd() * 840);
      g.rotate(rnd() * Math.PI);
      g.globalAlpha = 0.3 + rnd() * 0.7;
      g.fillStyle = `hsl(${hue.toFixed(0)},95%,${(64 + rnd() * 26).toFixed(0)}%)`;
      g.fillRect(-size / 2, -size / 2, size, size);
      g.restore();
    }
    for (let i = 0; i < 34; i++) {
      const r = 5 + rnd() * 7;
      g.save();
      g.translate(rnd() * 600, rnd() * 840);
      g.rotate(rnd() * TAU);
      g.globalAlpha = 0.5 + rnd() * 0.45;
      g.fillStyle = '#FFD27A';
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, r, -Math.PI * 0.86, -Math.PI * 0.55);
      g.lineTo(0, -r * 0.62);
      g.arc(0, 0, r, -Math.PI * 0.45, -Math.PI * 0.14);
      g.closePath();
      g.fill();
      g.fillRect(-0.4, 0, 0.8, r * 0.55);
      g.restore();
    }
    g.fillStyle = '#fff';
    for (let i = 0; i < 26; i++) {
      const x = rnd() * 600, y = rnd() * 840, r = 4 + rnd() * 6;
      g.globalAlpha = 0.45 + rnd() * 0.5;
      g.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4, l = k % 2 ? r * 0.16 : r;
        g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      }
      g.fill();
    }
    sparkle = canvas.toDataURL();
  }
  artwork = { spark, sparkle };
  return artwork;
}

function Spark({ path }: { path: string }) {
  return (
    <svg viewBox="-50 -50 100 100" aria-hidden="true">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export function useClaudeCard({ art, number3 }: MemberCardSlotContext): MemberCardSlots {
  const generated = useMemo(cardArtwork, []);
  return {
    sparkle: generated.sparkle,
    mark: <Spark path={generated.spark} />,
    corner: `No. ${number3}`,
    tagline: TAGLINE,
    sendIcon: <svg viewBox="0 0 24 24"><path d="M5 12h14M13 5.5 19.5 12 13 18.5" /></svg>,
    emblem: <div className="mcard-float mcard-seal" aria-hidden="true"><Spark path={generated.spark} /></div>,
    back: (
      <>
        <div className="mcard-layer mcard-back-grain" />
        <div className="mcard-layer mcard-back-rings" />
        <div className="mcard-layer mcard-back-rule" />
        <div className="mcard-back-top">Crossnode member &middot; {EDITION}</div>
        <div className="mcard-back-name">{art.title}</div>
        <div className="mcard-back-line">{LINE}</div>
        <div className="mcard-back-bottom">Crossnode</div>
      </>
    ),
    backEmblem: <div className="mcard-float mcard-back-spark" aria-hidden="true"><Spark path={generated.spark} /></div>,
  };
}
