import { useMemo, type CSSProperties } from 'react';
import { t as tr } from './lib-i18n.ts';

const BARS = 15;
const TALLEST = 18;
const SHORTEST = 4;
const ROSE = [245, 44, 107];
const ORANGE = [255, 112, 69];

function fnv1a(text: string) {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bar heights for a seed: the same seed always gives the same wave. A sine envelope keeps the ends low so it
 * reads as one clip; heights are even so the centred bars sit on whole pixels and stay sharp at 100%.
 */
export function minimaxVoiceprint(seed: string): number[] {
  const random = mulberry32(fnv1a(seed));
  return Array.from({ length: BARS }, (_, index) => {
    const envelope = 0.3 + 0.7 * Math.sin((Math.PI * (index + 0.5)) / BARS);
    const level = envelope * (0.3 + 0.7 * random());
    return 2 * Math.round((SHORTEST + (TALLEST - SHORTEST) * level) / 2);
  });
}

/** The brand gradient, rose on the left to orange on the right. */
const shade = (t: number) => `rgb(${ROSE.map((from, k) => Math.round(from + (ORANGE[k] - from) * t)).join(',')})`;

/**
 * A fixed "voiceprint" for one MiniMax login on one node, made from the node, profile, site and email. It is
 * a signature, not a measurement: MiniMax Code reports neither plan nor quota, so the card ends in this
 * instead. Static at rest; hovering plays it back once.
 */
export function MinimaxVoiceprint({ seed, isLocal }: { seed: string; isLocal: boolean }) {
  const bars = useMemo(() => minimaxVoiceprint(seed), [seed]);
  const title = isLocal
    ? tr(
        '本机这个 MiniMax 账号的声纹：按节点、profile 和站点生成，只用来区分账号，不代表用量',
        'Voiceprint of this MiniMax login on this computer: made from the node, profile and site to tell logins apart, not a usage chart',
      )
    : tr(
        '该远端节点这个 MiniMax 账号的声纹：按节点、profile 和站点生成，只用来区分账号，不代表用量',
        'Voiceprint of this MiniMax login on this node: made from the node, profile and site to tell logins apart, not a usage chart',
      );

  return (
    <span className="mmx-voiceprint" role="img" aria-label={title} title={title}>
      {bars.map((height, index) => (
        <i
          key={index}
          style={
            {
              height,
              background: shade(index / (BARS - 1)),
              '--mmx-vp-h': `${height}px`,
              '--mmx-vp-i': index,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}
