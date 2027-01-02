/**
 * Epoch 34 · Per-provider visual signature layer + strict neutral / unified fallback.
 *
 * Rules:
 * - Runtime-first reuse of CrossNode 0.6.3 `cn.ProviderMark` and workbench 80px character portraits
 *   (`/assets/portrait-80-*.webp` & `/assets/daily-a-80-*.webp`), with seamless `onerror` fallback
 *   to pure DOM / React vector emblems (zero broken images, zero large asset duplication).
 * - Zero video, zero constant animation, zero executable HTML string sinks.
 * - AI is completely blind to this layer (never referenced in AI instructions/skills/templates).
 * - `styleMode === 'unified'` and unknown/hostile inputs fail-open cleanly to `neutral` with zero
 *   provider brand mark, avatar, or accent residue.
 */

import { normalizeProviderKey } from '../shared/contracts.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';

const PROVIDER_PALETTE = Object.freeze({
  antigravity: Object.freeze({
    label: 'Antigravity',
    accent: '#6254b6',
    accentSecondary: '#3186ff',
    markKey: 'antigravity',
    hostAssetUrl: '/assets/daily-a-80-LZISUPGJ.webp',
  }),
  codex: Object.freeze({
    label: 'Codex',
    accent: '#1f7a5c',
    accentSecondary: '#4f5bd5',
    markKey: 'codex',
    hostAssetUrl: '/assets/portrait-80-OMHD6OMX.webp',
  }),
  claude: Object.freeze({
    label: 'Claude',
    accent: '#c96442',
    accentSecondary: '#d9953f',
    markKey: 'claude',
    hostAssetUrl: '/assets/portrait-80-EROPM3NF.webp',
  }),
  minimax: Object.freeze({
    label: 'MiniMax',
    accent: '#d6336c',
    accentSecondary: '#f76737',
    markKey: 'minimax',
    hostAssetUrl: '/assets/portrait-80-3R2HLPYR.webp',
  }),
  dsh: Object.freeze({
    label: 'DeepSeek',
    accent: '#3b5bdb',
    accentSecondary: '#1596e6',
    markKey: 'dsh',
    hostAssetUrl: '/assets/portrait-80-GE6MZ2JN.webp',
  }),
  grok: Object.freeze({
    label: 'Grok',
    accent: '#343840',
    accentSecondary: '#e3261c',
    markKey: 'grok',
    hostAssetUrl: '/assets/portrait-80-62EHEU2P.webp',
  }),
  zcode: Object.freeze({
    label: 'ZCode',
    accent: '#2f6f7e',
    accentSecondary: '#525860',
    markKey: 'zcode',
    hostAssetUrl: null,
  }),
  pi: Object.freeze({
    label: 'Pi',
    accent: '#2f7698',
    accentSecondary: '#e06d5c',
    markKey: 'pi',
    hostAssetUrl: null,
  }),
  neutral: Object.freeze({
    label: '未认证来源',
    accent: '#7b7468',
    accentSecondary: '#7b7468',
    markKey: null,
    hostAssetUrl: null,
  }),
});

/**
 * Vector paths aligned 1:1 with CrossNode 0.6.3 `ProviderMark` (`chunk-QMAR7SPL.js`).
 * Used directly in pure DOM (`bubble-injector.js`, where React `useId` cannot run) and
 * as React fallback when `cn.ProviderMark` is unavailable.
 */
const VECTOR_SPECS = Object.freeze({
  claude: Object.freeze({
    kind: 'path',
    d: 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z',
    fill: '#D97757',
  }),
  codex: Object.freeze({
    kind: 'path',
    d: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z',
    fill: 'currentColor',
    evenodd: true,
  }),
  dsh: Object.freeze({
    kind: 'path',
    d: 'M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z',
    fill: '#4D6BFE',
  }),
  antigravity: Object.freeze({
    kind: 'gradient',
    d: 'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z',
    evenodd: true,
    x1: '0%',
    y1: '100%',
    x2: '100%',
    y2: '0%',
    stops: Object.freeze([
      Object.freeze({ offset: '0%', color: '#3186FF' }),
      Object.freeze({ offset: '36%', color: '#00B95C' }),
      Object.freeze({ offset: '70%', color: '#FBBC04' }),
      Object.freeze({ offset: '100%', color: '#FC413D' }),
    ]),
  }),
  minimax: Object.freeze({
    kind: 'gradient',
    d: 'M11.43 3.92a.86.86 0 1 0-1.718 0v14.236a1.999 1.999 0 0 1-3.997 0V9.022a.86.86 0 1 0-1.718 0v3.87a1.999 1.999 0 0 1-3.997 0V11.49a.57.57 0 0 1 1.139 0v1.404a.86.86 0 0 0 1.719 0V9.022a1.999 1.999 0 0 1 3.997 0v9.134a.86.86 0 0 0 1.719 0V3.92a1.998 1.998 0 1 1 3.996 0v11.788a.57.57 0 1 1-1.139 0zm10.572 3.105a2 2 0 0 0-1.999 1.997v7.63a.86.86 0 0 1-1.718 0V3.923a1.999 1.999 0 0 0-3.997 0v16.16a.86.86 0 0 1-1.719 0V18.08a.57.57 0 1 0-1.138 0v2a1.998 1.998 0 0 0 3.996 0V3.92a.86.86 0 0 1 1.719 0v12.73a1.999 1.999 0 0 0 3.996 0V9.023a.86.86 0 1 1 1.72 0v6.686a.57.57 0 0 0 1.138 0V9.022a2 2 0 0 0-1.998-1.997',
    x1: '0%',
    y1: '25%',
    x2: '100%',
    y2: '75%',
    stops: Object.freeze([
      Object.freeze({ offset: '0%', color: '#EB2C6B' }),
      Object.freeze({ offset: '100%', color: '#FB5A45' }),
    ]),
  }),
  grok: Object.freeze({
    kind: 'path',
    d: 'M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815',
    fill: 'currentColor',
    evenodd: true,
  }),
  zcode: Object.freeze({
    kind: 'tile',
    d: 'M12.55 2.65L11.01 4.85C10.77 5.19 10.37 5.4 9.94 5.4H1.55V2.65ZM23 2.65L9.8 21.35H1L14.2 2.65ZM11.45 21.35L13 19.15C13.24 18.81 13.64 18.6 14.07 18.6H22.45V21.35Z',
  }),
  pi: Object.freeze({
    kind: 'parts',
    parts: Object.freeze([
      Object.freeze({ d: 'M0 0H18V12H12V6H0Z', fill: '#F09082' }),
      Object.freeze({ d: 'M0 6H6V12H12V18H6V24H0Z', fill: '#4D9ABF' }),
      Object.freeze({ d: 'M18 12H24V24H18Z', fill: '#F1BE58' }),
    ]),
  }),
});

let svgGradSeq = 0;

function hasPaletteEntry(key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(PROVIDER_PALETTE, key);
}

function buildFallbackNeutralVisual(isUnified = false) {
  const neutral = PROVIDER_PALETTE.neutral;
  return {
    providerKey: 'neutral',
    effectiveKey: 'neutral',
    isUnified: Boolean(isUnified),
    isNeutral: true,
    label: neutral.label,
    markKey: null,
    hostAssetUrl: null,
    accent: neutral.accent,
    accentSecondary: neutral.accentSecondary,
    surfaceTint: 'var(--paper-2, #f5efe4)',
    tintBg: 'var(--paper, #fbf8f2)',
    borderColor: 'var(--line, #e0d6c5)',
    motifClass: 'cn-art-theme--neutral',
    dataThemeAttr: 'neutral',
  };
}

/**
 * Resolve visual token safely (fail-open to neutral on any error, hostile input, or unified mode).
 */
export function resolveProviderVisual(rawProvider, options) {
  try {
    const opts = options && typeof options === 'object' ? options : {};
    const isUnified = opts.styleMode === 'unified';
    const normalized = normalizeProviderKey(rawProvider);
    const knownKey = hasPaletteEntry(normalized) ? normalized : 'neutral';
    const meta = PROVIDER_PALETTE[knownKey];
    const effectiveKey = isUnified ? 'neutral' : knownKey;
    const isNeutral = effectiveKey === 'neutral';
    const effectiveMeta = PROVIDER_PALETTE[effectiveKey];

    return {
      providerKey: knownKey,
      effectiveKey,
      isUnified,
      isNeutral,
      label: meta.label,
      markKey: isNeutral ? null : effectiveMeta.markKey,
      hostAssetUrl: isNeutral ? null : effectiveMeta.hostAssetUrl,
      accent: effectiveMeta.accent,
      accentSecondary: effectiveMeta.accentSecondary,
      surfaceTint: isNeutral
        ? 'var(--paper-2, #f5efe4)'
        : `color-mix(in srgb, ${effectiveMeta.accent} 6%, var(--paper, #fbf8f2))`,
      // Strict <=6% tint (5% accent mixed into CrossNode --paper)
      tintBg: isNeutral
        ? 'var(--paper, #fbf8f2)'
        : `color-mix(in srgb, ${effectiveMeta.accent} 5%, var(--paper, #fbf8f2))`,
      borderColor: isNeutral
        ? 'var(--line, #e0d6c5)'
        : `color-mix(in srgb, ${effectiveMeta.accent} 26%, var(--line, #e0d6c5))`,
      motifClass: `cn-art-theme--${effectiveKey}`,
      dataThemeAttr: effectiveKey,
    };
  } catch {
    return buildFallbackNeutralVisual(options?.styleMode === 'unified');
  }
}

/**
 * Detect whether the active document is mounted inside CrossNode workbench (or a workbench-backed probe)
 * where `/assets/*.webp` portraits are served on the same origin.
 */
function canUseHostPortraitAssets(doc = globalThis.document) {
  try {
    if (!doc) return false;
    const root = doc.documentElement || doc;
    if (typeof root.querySelector !== 'function') return false;
    return Boolean(
      root.querySelector('meta[name="crossnode-build"]') ||
      root.querySelector('link[href*="app.css"]') ||
      root.querySelector('script[src*="boot.js"]'),
    );
  } catch {
    return false;
  }
}

function createSvgNode(doc, tag, attrs = {}) {
  const node = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  return node;
}

function buildProviderSvgDom(doc, markKey, size) {
  const spec = Object.prototype.hasOwnProperty.call(VECTOR_SPECS, markKey)
    ? VECTOR_SPECS[markKey]
    : null;
  if (!spec) return null;

  const svg = createSvgNode(doc, 'svg', {
    class: 'provider-mark cn-art-provider-mark-svg',
    'data-provider': markKey,
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    'aria-hidden': 'true',
    focusable: 'false',
  });

  if (spec.kind === 'gradient') {
    const gradId = `cn-art-pv-grad-${++svgGradSeq}`;
    const defs = createSvgNode(doc, 'defs');
    const grad = createSvgNode(doc, 'linearGradient', {
      id: gradId,
      x1: spec.x1,
      y1: spec.y1,
      x2: spec.x2,
      y2: spec.y2,
    });
    for (const stop of spec.stops) {
      grad.appendChild(createSvgNode(doc, 'stop', {
        offset: stop.offset,
        'stop-color': stop.color,
      }));
    }
    defs.appendChild(grad);
    svg.appendChild(defs);
    svg.appendChild(createSvgNode(doc, 'path', {
      d: spec.d,
      'fill-rule': spec.evenodd ? 'evenodd' : null,
      fill: `url(#${gradId})`,
    }));
    return svg;
  }

  if (spec.kind === 'tile') {
    svg.appendChild(createSvgNode(doc, 'rect', {
      class: 'provider-mark-tile',
      x: '0.5',
      y: '0.5',
      width: '23',
      height: '23',
      rx: '5.5',
      fill: '#14171a',
    }));
    svg.appendChild(createSvgNode(doc, 'path', {
      d: spec.d,
      fill: '#ffffff',
      transform: 'translate(3.6 3.6) scale(0.7)',
    }));
    return svg;
  }

  if (spec.kind === 'parts') {
    for (const part of spec.parts) {
      svg.appendChild(createSvgNode(doc, 'path', {
        d: part.d,
        fill: part.fill,
      }));
    }
    return svg;
  }

  svg.appendChild(createSvgNode(doc, 'path', {
    d: spec.d,
    'fill-rule': spec.evenodd ? 'evenodd' : null,
    fill: spec.fill,
  }));
  return svg;
}

function buildProviderSvgReact(h, markKey, size) {
  const spec = Object.prototype.hasOwnProperty.call(VECTOR_SPECS, markKey)
    ? VECTOR_SPECS[markKey]
    : null;
  if (!spec) return null;

  const baseProps = {
    className: 'provider-mark cn-art-provider-mark-svg',
    'data-provider': markKey,
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    'aria-hidden': 'true',
    focusable: 'false',
  };

  if (spec.kind === 'gradient') {
    const gradId = `cn-art-pv-rgrad-${++svgGradSeq}`;
    return h(
      'svg',
      baseProps,
      h(
        'defs',
        null,
        h(
          'linearGradient',
          { id: gradId, x1: spec.x1, y1: spec.y1, x2: spec.x2, y2: spec.y2 },
          ...spec.stops.map((s) => h('stop', { key: s.offset, offset: s.offset, stopColor: s.color })),
        ),
      ),
      h('path', {
        d: spec.d,
        fillRule: spec.evenodd ? 'evenodd' : undefined,
        fill: `url(#${gradId})`,
      }),
    );
  }

  if (spec.kind === 'tile') {
    return h(
      'svg',
      baseProps,
      h('rect', {
        className: 'provider-mark-tile',
        x: '0.5',
        y: '0.5',
        width: '23',
        height: '23',
        rx: '5.5',
        fill: '#14171a',
      }),
      h('path', {
        d: spec.d,
        fill: '#ffffff',
        transform: 'translate(3.6 3.6) scale(0.7)',
      }),
    );
  }

  if (spec.kind === 'parts') {
    return h(
      'svg',
      baseProps,
      ...spec.parts.map((part) => h('path', { key: part.fill, d: part.d, fill: part.fill })),
    );
  }

  return h(
    'svg',
    baseProps,
    h('path', {
      d: spec.d,
      fillRule: spec.evenodd ? 'evenodd' : undefined,
      fill: spec.fill,
    }),
  );
}

/**
 * Pure DOM provider signature badge for `bubble-injector.js` (never invokes React hooks or HTML strings).
 * Retains `.cn-art-bubble-dot` + `aria-hidden="true"` for E31 selector compatibility.
 */
export function createProviderBadgeDom(doc, visual, { size = 18, compact = false } = {}) {
  const targetDoc = doc || globalThis.document;
  const resolved = visual && typeof visual === 'object' ? visual : buildFallbackNeutralVisual(false);
  const isNeutral = Boolean(resolved.isUnified || resolved.isNeutral || !resolved.markKey);
  const effectiveKey = isNeutral ? 'neutral' : resolved.effectiveKey;

  const root = targetDoc.createElement('span');
  const classes = [
    'cn-art-bubble-dot',
    'cn-art-provider-badge',
    `cn-art-provider-badge--${effectiveKey}`,
  ];
  if (compact) classes.push('cn-art-provider-badge--compact');

  if (isNeutral) {
    root.className = classes.join(' ');
    root.setAttribute('data-badge-provider', 'neutral');
    root.setAttribute('aria-hidden', 'true');
    return root;
  }

  const useAvatar = Boolean(resolved.hostAssetUrl && canUseHostPortraitAssets(targetDoc));
  if (useAvatar) classes.push('cn-art-provider-badge--with-avatar');
  root.className = classes.join(' ');
  root.setAttribute('data-badge-provider', effectiveKey);
  root.setAttribute('aria-hidden', 'true');

  if (useAvatar) {
    const avatarWrap = targetDoc.createElement('span');
    avatarWrap.className = 'cn-art-provider-avatar-wrap';
    const img = targetDoc.createElement('img');
    img.className = 'cn-art-provider-avatar';
    img.setAttribute('src', resolved.hostAssetUrl);
    img.setAttribute('alt', '');
    img.setAttribute('decoding', 'async');
    img.addEventListener?.('error', () => {
      avatarWrap.remove?.();
      root.classList?.remove?.('cn-art-provider-badge--with-avatar');
      root.setAttribute('data-avatar-fallback', '1');
    });
    avatarWrap.appendChild(img);
    root.appendChild(avatarWrap);
  }

  const markSize = useAvatar ? Math.max(12, Math.round(size - 3)) : Math.max(13, Math.round(size));
  const markSvg = buildProviderSvgDom(targetDoc, resolved.markKey, markSize);
  if (markSvg) {
    const markWrap = targetDoc.createElement('span');
    markWrap.className = 'cn-art-provider-mark-wrap';
    markWrap.appendChild(markSvg);
    root.appendChild(markWrap);
  }

  return root;
}

const TRANSPARENT_1PX_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * React provider signature badge for `panel.js` single-topbar switcher & list items.
 * Prioritizes runtime `cn.ProviderMark` + workbench 80px static portrait; `onError` hides the
 * avatar wrapper without detaching React-owned child nodes (avoiding `removeChild` NotFoundError).
 */
export function renderProviderBadgeReact(cn, visual, { size = 16, compact = false } = {}) {
  const h = cn?.h;
  if (typeof h !== 'function') return null;

  const resolved = visual && typeof visual === 'object' ? visual : buildFallbackNeutralVisual(false);
  const isNeutral = Boolean(resolved.isUnified || resolved.isNeutral || !resolved.markKey);
  const effectiveKey = isNeutral ? 'neutral' : resolved.effectiveKey;

  const classes = [
    'cn-art-bubble-dot',
    'cn-art-provider-badge',
    `cn-art-provider-badge--${effectiveKey}`,
  ];
  if (compact) classes.push('cn-art-provider-badge--compact');

  if (isNeutral) {
    return h('span', {
      key: effectiveKey,
      className: classes.join(' '),
      'data-badge-provider': 'neutral',
      'aria-hidden': 'true',
    });
  }

  const useAvatar = Boolean(resolved.hostAssetUrl && canUseHostPortraitAssets(globalThis.document));
  if (useAvatar) classes.push('cn-art-provider-badge--with-avatar');

  const markSize = useAvatar ? Math.max(12, Math.round(size - 3)) : Math.max(13, Math.round(size));
  const markNode = typeof cn.ProviderMark === 'function'
    ? h(cn.ProviderMark, { provider: resolved.markKey, size: markSize })
    : buildProviderSvgReact(h, resolved.markKey, markSize);

  const avatarNode = useAvatar
    ? h(
        'span',
        { className: 'cn-art-provider-avatar-wrap' },
        h('img', {
          className: 'cn-art-provider-avatar',
          src: resolved.hostAssetUrl,
          alt: '',
          decoding: 'async',
          onError: (evt) => {
            const imgEl = evt?.currentTarget;
            const wrapEl = imgEl?.parentNode;
            const badgeEl = wrapEl?.parentNode;
            if (wrapEl?.style) wrapEl.style.display = 'none';
            if (imgEl && imgEl.getAttribute?.('data-avatar-fallback') !== '1') {
              imgEl.setAttribute?.('data-avatar-fallback', '1');
              imgEl.src = TRANSPARENT_1PX_GIF;
            }
            badgeEl?.classList?.remove?.('cn-art-provider-badge--with-avatar');
            badgeEl?.setAttribute?.('data-avatar-fallback', '1');
          },
        }),
      )
    : null;

  return h(
    'span',
    {
      key: effectiveKey,
      className: classes.join(' '),
      'data-badge-provider': effectiveKey,
      'aria-hidden': 'true',
    },
    avatarNode,
    markNode ? h('span', { className: 'cn-art-provider-mark-wrap' }, markNode) : null,
  );
}

/**
 * Legacy helper retained for backward compatibility.
 * Renders runtime `cn.ProviderMark` safely, falling back to inline SVG, `cn.Icon`, or neutral glyph.
 */
export function renderProviderMark(cn, rawProvider, size = 15) {
  const { h } = cn;
  try {
    const normalized = normalizeProviderKey(rawProvider);
    const meta = hasPaletteEntry(normalized) ? PROVIDER_PALETTE[normalized] : null;
    if (meta?.markKey) {
      if (typeof cn.ProviderMark === 'function') {
        return h(cn.ProviderMark, { provider: meta.markKey, size });
      }
      const fallbackSvg = buildProviderSvgReact(h, meta.markKey, size);
      if (fallbackSvg) return fallbackSvg;
    }
    if (typeof cn.Icon === 'function') {
      return h(cn.Icon, { name: 'file', size });
    }
  } catch {
    // Fail-open to neutral glyph
  }
  return h('span', { className: 'cn-art-neutral-dot', 'aria-hidden': 'true' }, '◇');
}

/**
 * Resolve effective CrossNode host theme ('light' | 'dark').
 * Mirrors CrossNode 0.6.3 `:root[data-theme=dark|light|auto]` tokens.
 */
export function resolveHostTheme(doc = globalThis.document, win = globalThis.window) {
  try {
    const attr = doc?.documentElement?.getAttribute?.('data-theme');
    const normalized = typeof attr === 'string' ? attr.trim().toLowerCase() : '';
    if (normalized === 'dark') return 'dark';
    if (normalized === 'light') return 'light';
    if (typeof win?.matchMedia === 'function') {
      return win.matchMedia('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light';
    }
  } catch {
    // Fail-open to light
  }
  return 'light';
}
