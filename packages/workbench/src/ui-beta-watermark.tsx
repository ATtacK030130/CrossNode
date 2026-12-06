import { useEffect, useMemo, useRef } from 'react';
import { getBootstrapBeta } from './lib-bootstrap.ts';

function buildWatermarkSvgDataUrl(label: string): string {
  const escaped = label
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .slice(0, 96);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="190" viewBox="0 0 320 190">` +
    `<text x="160" y="95" text-anchor="middle" dominant-baseline="middle" ` +
    `transform="rotate(-24 160 95)" font-family="system-ui,-apple-system,sans-serif" ` +
    `font-size="13" font-weight="500" fill="currentColor" fill-opacity="0.055">${escaped}</text>` +
    `</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * Subtle non-interactive closed-beta watermark overlay.
 * Renders nothing in development or standard builds without beta watermark metadata.
 */
export function BetaWatermark() {
  const beta = getBootstrapBeta();
  const label = beta?.watermark?.trim();
  const ref = useRef<HTMLDivElement | null>(null);
  const bgImage = useMemo(() => (label ? buildWatermarkSvgDataUrl(label) : ''), [label]);

  useEffect(() => {
    if (!label) return;
    const node = ref.current;
    if (!node) return;
    const applyStyle = () => {
      node.style.position = 'fixed';
      node.style.inset = '0';
      node.style.pointerEvents = 'none';
      node.style.userSelect = 'none';
      node.style.zIndex = '2147483000';
      node.style.backgroundImage = bgImage;
      node.style.backgroundRepeat = 'repeat';
      node.style.opacity = '1';
      node.style.display = 'block';
      node.style.visibility = 'visible';
    };
    applyStyle();
    const observer = new MutationObserver(() => applyStyle());
    observer.observe(node, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
    return () => observer.disconnect();
  }, [label, bgImage]);

  if (!label) return null;
  return <div ref={ref} aria-hidden="true" data-crossnode-beta-watermark="1" />;
}
