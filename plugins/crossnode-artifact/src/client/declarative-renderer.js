/**
 * CrossNode Artifact Plugin (M3a / L1) — Host-Realm Pure DOM + SVG Declarative Renderer.
 *
 * Security invariants:
 * - ZERO innerHTML, outerHTML, insertAdjacentHTML, eval, or Function.
 * - All user/artifact strings rendered exclusively via `.textContent`.
 * - Whitelist SVG chart renderer (`line` / `bar` / `area` / `scatter`) using createElementNS
 *   and strictly numeric geometry attributes; ZERO Chart.js / ECharts arbitrary config pass-through.
 * - Event-storm throttling coalesces high-frequency slider input bursts (>= 16ms window).
 * - Visible error/degradation box whenever schema validation fails (never swallows artifact).
 */

import { LIMITS } from '../shared/contracts.mjs';
import {
  clampControlValue,
  evaluateDeclarativeState,
  formatDeclarativeValue,
  getInitialControlValues,
} from '../shared/declarative.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const TONE_STROKES = Object.freeze({
  a: '#2f7a62',
  b: '#c96a43',
  c: '#3d63b8',
  d: '#6254b6',
});

function createEl(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function createSvgEl(doc, tag, attrs = {}) {
  const el = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

function clearNode(node) {
  if (!node) return;
  if (Array.isArray(node.children)) {
    while (node.children.length > 0) {
      const last = node.children[node.children.length - 1];
      if (typeof last?.remove === 'function') last.remove();
      else node.children.pop();
    }
    return;
  }
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function formatAxisTick(val, format, unit) {
  if (!Number.isFinite(val)) return '—';
  if (format === 'percent') return `${Math.round(val)}%`;
  if (format === 'duration_ms') return formatDeclarativeValue(val, { format: 'duration_ms' });
  const abs = Math.abs(val);
  const s = abs >= 1000 ? `${(val / 1000).toFixed(1)}k` : (abs >= 100 ? String(Math.round(val)) : val.toFixed(1));
  return unit ? `${s}${unit}` : s;
}

function renderChartSvg(doc, chart) {
  const width = 560;
  const height = 228;
  const padL = 56;
  const padR = 18;
  const padT = 16;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const svg = createSvgEl(doc, 'svg', {
    class: 'cn-art-decl-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': chart.title || '参数联动图表',
  });

  const xMin = chart.x.min;
  const xMax = chart.x.max;
  const rawXSpan = xMax - xMin;
  const xSpan = Number.isFinite(rawXSpan) && rawXSpan > 0 ? rawXSpan : 1;
  const yMin = Number.isFinite(chart.minY) ? chart.minY : 0;
  const yMax = Number.isFinite(chart.maxY) ? chart.maxY : 1;
  const rawYSpan = yMax - yMin;
  const ySpan = Number.isFinite(rawYSpan) && rawYSpan > 0 ? rawYSpan : 1;
  const canPlotGeometry = Number.isFinite(rawXSpan) && rawXSpan > 0 && Number.isFinite(rawYSpan) && rawYSpan > 0;

  const mapX = (xv) => padL + ((xv - xMin) / xSpan) * plotW;
  const mapY = (yv) => padT + plotH - ((yv - yMin) / ySpan) * plotH;

  // Gridlines & Y ticks (4 horizontal steps)
  const ySteps = 4;
  for (let i = 0; i <= ySteps; i++) {
    const ratio = i / ySteps;
    const yVal = yMin + ySpan * (1 - ratio);
    const py = padT + plotH * ratio;
    svg.appendChild(createSvgEl(doc, 'line', {
      x1: padL,
      y1: py.toFixed(1),
      x2: width - padR,
      y2: py.toFixed(1),
      stroke: 'currentColor',
      'stroke-opacity': i === ySteps ? '0.28' : '0.12',
      'stroke-width': '1',
    }));
    const tickText = createSvgEl(doc, 'text', {
      x: (padL - 8).toFixed(1),
      y: (py + 4).toFixed(1),
      'text-anchor': 'end',
      'font-size': '10.5',
      fill: 'currentColor',
      opacity: '0.72',
    });
    tickText.textContent = formatAxisTick(yVal, chart.yFormat, chart.yUnit);
    svg.appendChild(tickText);
  }

  // X axis ticks (5 marks)
  const xTicks = 4;
  for (let i = 0; i <= xTicks; i++) {
    const ratio = i / xTicks;
    const xVal = xMin + xSpan * ratio;
    const px = padL + plotW * ratio;
    const t = createSvgEl(doc, 'text', {
      x: px.toFixed(1),
      y: (height - 10).toFixed(1),
      'text-anchor': 'middle',
      'font-size': '10.5',
      fill: 'currentColor',
      opacity: '0.72',
    });
    t.textContent = `${Number(xVal.toFixed(1))}${chart.x.unit || ''}`;
    svg.appendChild(t);
  }

  // Render series according to strict whitelist type
  const seriesCount = chart.series.length;
  for (let si = 0; si < seriesCount; si++) {
    const s = chart.series[si];
    const stroke = TONE_STROKES[s.tone] || TONE_STROKES.a;
    const validPts = canPlotGeometry
      ? s.points.filter((pt) => (
        Number.isFinite(pt.x) &&
        Number.isFinite(pt.y) &&
        Number.isFinite(mapX(pt.x)) &&
        Number.isFinite(mapY(pt.y))
      ))
      : [];
    if (validPts.length === 0) continue;

    if (chart.type === 'bar') {
      const slotW = plotW / Math.max(1, s.points.length);
      const barW = Math.max(2, (slotW * 0.78) / seriesCount);
      const basePy = mapY(Math.min(yMax, Math.max(yMin, 0)));
      for (const pt of validPts) {
        const cx = mapX(pt.x);
        const py = mapY(pt.y);
        const top = Math.min(py, basePy);
        const bh = Math.max(1, Math.abs(basePy - py));
        const bx = cx - (barW * seriesCount) / 2 + si * barW;
        svg.appendChild(createSvgEl(doc, 'rect', {
          x: bx.toFixed(1),
          y: top.toFixed(1),
          width: barW.toFixed(1),
          height: bh.toFixed(1),
          fill: stroke,
          opacity: '0.84',
          rx: '2',
        }));
      }
    } else if (chart.type === 'scatter') {
      for (const pt of validPts) {
        svg.appendChild(createSvgEl(doc, 'circle', {
          cx: mapX(pt.x).toFixed(1),
          cy: mapY(pt.y).toFixed(1),
          r: '3.2',
          fill: stroke,
          opacity: '0.88',
        }));
      }
    } else {
      // 'line' or 'area'
      const dParts = validPts.map((pt, idx) =>
        `${idx === 0 ? 'M' : 'L'}${mapX(pt.x).toFixed(1)},${mapY(pt.y).toFixed(1)}`,
      );
      if (chart.type === 'area' && validPts.length >= 2) {
        const baseY = mapY(Math.min(yMax, Math.max(yMin, 0))).toFixed(1);
        const firstX = mapX(validPts[0].x).toFixed(1);
        const lastX = mapX(validPts[validPts.length - 1].x).toFixed(1);
        svg.appendChild(createSvgEl(doc, 'path', {
          d: `${dParts.join(' ')} L${lastX},${baseY} L${firstX},${baseY} Z`,
          fill: stroke,
          opacity: '0.16',
        }));
      }
      svg.appendChild(createSvgEl(doc, 'path', {
        d: dParts.join(' '),
        fill: 'none',
        stroke,
        'stroke-width': '2.2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }));
    }
  }

  // Optional current-parameter vertical marker line
  if (Number.isFinite(chart.markerX) && chart.markerX >= xMin && chart.markerX <= xMax) {
    const mx = mapX(chart.markerX);
    svg.appendChild(createSvgEl(doc, 'line', {
      x1: mx.toFixed(1),
      y1: padT,
      x2: mx.toFixed(1),
      y2: (padT + plotH).toFixed(1),
      stroke: '#b0382a',
      'stroke-width': '1.5',
      'stroke-dasharray': '4 3',
    }));
  }

  return svg;
}

/**
 * Mount a host-native declarative interactive artifact (`calculator` or `param-chart`)
 * or its visible schema-invalid degradation card directly into `container`.
 */
export function mountDeclarativeArtifact(container, initialPayload, options = {}) {
  const doc = options.doc || container?.ownerDocument || globalThis.document;
  const throttleMs = Number.isFinite(options.throttleMs)
    ? Math.max(0, options.throttleMs)
    : LIMITS.DECLARATIVE_EVENT_THROTTLE_MS;

  let payload = initialPayload || null;
  let currentTheme = options.theme || '';
  // Only the views of one verified fence share values. Each view retains
  // its own input draft, listeners and render throttle.
  const shared = options.parameterState;
  let values = shared?.values || {};
  let rootEl = null;
  let destroyed = false;
  let throttleTimer = null;
  let lastRenderAt = 0;
  let pendingRender = false;
  let recomputeCount = 0;
  const listeners = [];

  // Dynamic output containers
  let noticeEl = null;
  let metricsWrapEl = null;
  let breakdownWrapEl = null;
  let chartWrapEl = null;
  let tableWrapEl = null;
  const controlBindings = new Map();
  const presetButtons = [];

  function addTrackedListener(el, ev, fn) {
    el.addEventListener(ev, fn);
    listeners.push({ el, ev, fn });
  }

  function clearListeners() {
    while (listeners.length > 0) {
      const { el, ev, fn } = listeners.pop();
      try { el.removeEventListener?.(ev, fn); } catch { /* ignore */ }
    }
  }

  function cancelThrottle() {
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer);
      throttleTimer = null;
    }
    pendingRender = false;
  }

  function syncControlDomFromValues(skipNumId = null) {
    for (const [id, binding] of controlBindings.entries()) {
      const val = values[id];
      if (binding.valLabelEl) {
        binding.valLabelEl.textContent = binding.ctrl.unit
          ? `${val} ${binding.ctrl.unit}`
          : String(val);
      }
      if (binding.rangeEl) binding.rangeEl.value = String(val);
      if (binding.numEl && id !== skipNumId) binding.numEl.value = String(val);
      if (binding.selectEl) binding.selectEl.value = String(val);
    }
    for (const pb of presetButtons) {
      const matched = Object.entries(pb.preset.values).every(
        ([k, v]) => Number(values[k]) === Number(v),
      );
      if (pb.btn.classList?.toggle) pb.btn.classList.toggle('is-active', matched);
      else pb.btn.className = matched ? 'cn-art-decl-preset-btn is-active' : 'cn-art-decl-preset-btn';
    }
  }

  function renderOutputsNow() {
    if (destroyed || !payload || payload.renderMode !== 'declarative' || !payload.spec) return;
    lastRenderAt = Date.now();
    pendingRender = false;
    recomputeCount += 1;

    const state = evaluateDeclarativeState(payload.spec, values);
    if (!state.ok) {
      if (noticeEl) {
        noticeEl.textContent = `计算受限或出错：${state.error}`;
        noticeEl.className = 'cn-art-decl-notice cn-art-decl-notice--warn';
        noticeEl.style?.setProperty?.('display', '');
      }
      return;
    }

    // Notice banner
    if (noticeEl) {
      if (state.notice?.active) {
        noticeEl.textContent = state.notice.text;
        noticeEl.className = state.notice.tone === 'warn'
          ? 'cn-art-decl-notice cn-art-decl-notice--warn'
          : 'cn-art-decl-notice';
        noticeEl.style?.setProperty?.('display', '');
      } else {
        noticeEl.textContent = '';
        noticeEl.style?.setProperty?.('display', 'none');
      }
    }

    // KPI metrics
    if (metricsWrapEl) {
      clearNode(metricsWrapEl);
      for (const m of state.metrics) {
        const card = createEl(doc, 'div', `cn-art-decl-metric cn-art-decl-metric--${m.emphasis || 'neutral'}`);
        card.appendChild(createEl(doc, 'div', 'cn-art-decl-metric-label', m.label));
        card.appendChild(createEl(doc, 'div', 'cn-art-decl-metric-val', m.formatted));
        metricsWrapEl.appendChild(card);
      }
    }

    // Breakdown proportion bar
    if (breakdownWrapEl) {
      clearNode(breakdownWrapEl);
      if (state.breakdown) {
        if (state.breakdown.title) {
          breakdownWrapEl.appendChild(createEl(doc, 'div', 'cn-art-decl-section-title', state.breakdown.title));
        }
        const bar = createEl(doc, 'div', 'cn-art-decl-bar');
        const legend = createEl(doc, 'div', 'cn-art-decl-legend');
        for (const it of state.breakdown.items) {
          const seg = createEl(doc, 'div', `cn-art-decl-bar-seg cn-art-decl-bar-seg--${it.tone}`);
          seg.style?.setProperty?.('width', `${Math.max(0, Math.min(100, it.pct)).toFixed(2)}%`);
          bar.appendChild(seg);

          const legItem = createEl(doc, 'span', 'cn-art-decl-legend-item');
          legItem.appendChild(createEl(doc, 'span', `cn-art-decl-swatch cn-art-decl-swatch--${it.tone}`));
          legItem.appendChild(createEl(doc, 'span', '', `${it.label} ${it.pct.toFixed(1)}%`));
          legend.appendChild(legItem);
        }
        breakdownWrapEl.appendChild(bar);
        breakdownWrapEl.appendChild(legend);
      }
    }

    // Whitelist SVG Chart
    if (chartWrapEl) {
      clearNode(chartWrapEl);
      if (state.chart) {
        if (state.chart.title) {
          chartWrapEl.appendChild(createEl(doc, 'div', 'cn-art-decl-section-title', state.chart.title));
        }
        chartWrapEl.appendChild(renderChartSvg(doc, state.chart));
        const legend = createEl(doc, 'div', 'cn-art-decl-legend');
        for (const s of state.chart.series) {
          const legItem = createEl(doc, 'span', 'cn-art-decl-legend-item');
          legItem.appendChild(createEl(doc, 'span', `cn-art-decl-swatch cn-art-decl-swatch--${s.tone}`));
          legItem.appendChild(createEl(doc, 'span', '', s.name));
          legend.appendChild(legItem);
        }
        chartWrapEl.appendChild(legend);
      }
    }

    // Sensitivity sweep table
    if (tableWrapEl) {
      clearNode(tableWrapEl);
      if (state.table) {
        if (state.table.title) {
          tableWrapEl.appendChild(createEl(doc, 'div', 'cn-art-decl-section-title', state.table.title));
        }
        const tbl = createEl(doc, 'table', 'cn-art-decl-table');
        const thead = createEl(doc, 'thead');
        const htr = createEl(doc, 'tr');
        for (const h of state.table.headers) {
          htr.appendChild(createEl(doc, 'th', '', h));
        }
        thead.appendChild(htr);
        tbl.appendChild(thead);

        const tbody = createEl(doc, 'tbody');
        for (const r of state.table.rows) {
          const tr = createEl(doc, 'tr', r.isCurrent ? 'is-current' : '');
          for (const c of r.cells) {
            tr.appendChild(createEl(doc, 'td', '', c.formatted));
          }
          tbody.appendChild(tr);
        }
        tbl.appendChild(tbody);
        tableWrapEl.appendChild(tbl);
      }
    }

    if (typeof options.onValuesChange === 'function') {
      try { options.onValuesChange({ ...values }); } catch { /* ignore */ }
    }
  }

  function refreshPeer(immediate) {
    if (destroyed || !shared?.values) return;
    values = shared.values;
    syncControlDomFromValues();
    scheduleOutputs(immediate, false);
  }

  function scheduleOutputs(immediate = false, publish = true) {
    if (destroyed) return;
    if (publish && shared) {
      shared.values = values;
      for (const listener of shared.listeners) {
        if (listener !== refreshPeer) listener(immediate);
      }
    }
    if (immediate || throttleMs <= 0) {
      cancelThrottle();
      renderOutputsNow();
      return;
    }
    const elapsed = Date.now() - lastRenderAt;
    if (elapsed >= throttleMs && throttleTimer === null) {
      renderOutputsNow();
      return;
    }
    pendingRender = true;
    if (throttleTimer === null) {
      const wait = Math.max(1, throttleMs - elapsed);
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        if (pendingRender && !destroyed) renderOutputsNow();
      }, wait);
    }
  }

  function renderFull() {
    clearListeners();
    cancelThrottle();
    controlBindings.clear();
    presetButtons.length = 0;
    if (rootEl && rootEl.parentNode) {
      try { rootEl.remove(); } catch { /* ignore */ }
    }
    rootEl = null;
    if (destroyed || !container || !doc) return;

    rootEl = createEl(doc, 'div', 'cn-art-decl-root');
    rootEl.setAttribute('data-cn-art-decl', '1');
    if (currentTheme) rootEl.setAttribute('data-theme', currentTheme);

    if (!payload || payload.renderMode !== 'declarative' || !payload.spec) {
      const invalidBox = createEl(doc, 'div', 'cn-art-decl-invalid');
      invalidBox.setAttribute('role', 'alert');
      invalidBox.appendChild(
        createEl(doc, 'div', 'cn-art-decl-invalid-title', payload?.reason || '声明式产物未通过 Schema 校验，已降级显示源码'),
      );
      const errs = Array.isArray(payload?.errors) ? payload.errors : [];
      if (errs.length > 0) {
        const ul = createEl(doc, 'ul', 'cn-art-decl-invalid-list');
        for (const e of errs.slice(0, 8)) {
          ul.appendChild(createEl(doc, 'li', '', String(e)));
        }
        invalidBox.appendChild(ul);
      }
      rootEl.appendChild(invalidBox);
      container.appendChild(rootEl);
      return;
    }

    const spec = payload.spec;
    rootEl.setAttribute('data-cn-art-decl-kind', spec.kind);

    // Preserve initialValues when compatible
    const defaults = getInitialControlValues(spec);
    const nextVals = {};
    for (const ctrl of spec.controls) {
      const candidate = Object.hasOwn(values, ctrl.id)
        ? values[ctrl.id]
        : (Object.hasOwn(options.initialValues || {}, ctrl.id) ? options.initialValues[ctrl.id] : defaults[ctrl.id]);
      nextVals[ctrl.id] = clampControlValue(ctrl, candidate);
    }
    if (shared) {
      shared.values ??= nextVals;
      values = shared.values;
    } else values = nextVals;

    // Presets
    if (Array.isArray(spec.presets) && spec.presets.length > 0) {
      const presetsRow = createEl(doc, 'div', 'cn-art-decl-presets');
      for (const preset of spec.presets) {
        const btn = createEl(doc, 'button', 'cn-art-decl-preset-btn', preset.label);
        btn.type = 'button';
        addTrackedListener(btn, 'click', () => {
          for (const ctrl of spec.controls) {
            if (Object.hasOwn(preset.values, ctrl.id)) {
              values[ctrl.id] = clampControlValue(ctrl, preset.values[ctrl.id]);
            }
          }
          syncControlDomFromValues();
          scheduleOutputs(true);
        });
        presetButtons.push({ preset, btn });
        presetsRow.appendChild(btn);
      }
      rootEl.appendChild(presetsRow);
    }

    // Controls grid
    const controlsGrid = createEl(doc, 'div', 'cn-art-decl-controls');
    for (const ctrl of spec.controls) {
      const item = createEl(doc, 'div', 'cn-art-decl-control');
      item.setAttribute('data-cn-art-control-id', ctrl.id);

      const head = createEl(doc, 'div', 'cn-art-decl-control-head');
      head.appendChild(createEl(doc, 'span', '', ctrl.label));
      const valLabelEl = createEl(doc, 'span', '', '');
      head.appendChild(valLabelEl);
      item.appendChild(head);

      const binding = { ctrl, valLabelEl, rangeEl: null, numEl: null, selectEl: null };

      if (ctrl.type === 'select') {
        const selectEl = createEl(doc, 'select', 'cn-art-decl-select');
        selectEl.setAttribute('aria-label', ctrl.label);
        for (const opt of ctrl.options) {
          const oEl = createEl(doc, 'option', '', opt.label);
          oEl.value = String(opt.value);
          selectEl.appendChild(oEl);
        }
        addTrackedListener(selectEl, 'change', (e) => {
          values[ctrl.id] = clampControlValue(ctrl, e?.target?.value ?? selectEl.value);
          syncControlDomFromValues();
          scheduleOutputs(true);
        });
        binding.selectEl = selectEl;
        item.appendChild(selectEl);
      } else {
        const inputsRow = createEl(doc, 'div', 'cn-art-decl-control-inputs');
        if (ctrl.type === 'slider') {
          const rangeEl = createEl(doc, 'input', 'cn-art-decl-range');
          rangeEl.type = 'range';
          rangeEl.setAttribute('min', String(ctrl.min));
          rangeEl.setAttribute('max', String(ctrl.max));
          rangeEl.setAttribute('step', String(ctrl.step));
          rangeEl.setAttribute('aria-label', ctrl.label);
          addTrackedListener(rangeEl, 'input', (e) => {
            values[ctrl.id] = clampControlValue(ctrl, e?.target?.value ?? rangeEl.value);
            syncControlDomFromValues();
            scheduleOutputs(false);
          });
          addTrackedListener(rangeEl, 'change', (e) => {
            values[ctrl.id] = clampControlValue(ctrl, e?.target?.value ?? rangeEl.value);
            syncControlDomFromValues();
            scheduleOutputs(true);
          });
          binding.rangeEl = rangeEl;
          inputsRow.appendChild(rangeEl);
        }

        const numEl = createEl(doc, 'input', 'cn-art-decl-num');
        numEl.type = 'number';
        numEl.setAttribute('min', String(ctrl.min));
        numEl.setAttribute('max', String(ctrl.max));
        numEl.setAttribute('step', String(ctrl.step));
        numEl.setAttribute('aria-label', `${ctrl.label}数值`);
        addTrackedListener(numEl, 'input', (e) => {
          const raw = e?.target?.value ?? numEl.value;
          if (raw === '' || raw === '-' || raw === '.' || raw === '-.') return;
          const parsed = Number(raw);
          if (!Number.isFinite(parsed)) return;
          values[ctrl.id] = clampControlValue(ctrl, parsed);
          syncControlDomFromValues(ctrl.id);
          scheduleOutputs(false);
        });
        addTrackedListener(numEl, 'change', (e) => {
          values[ctrl.id] = clampControlValue(ctrl, e?.target?.value ?? numEl.value);
          syncControlDomFromValues();
          scheduleOutputs(true);
        });
        binding.numEl = numEl;
        inputsRow.appendChild(numEl);
        item.appendChild(inputsRow);
      }

      controlBindings.set(ctrl.id, binding);
      controlsGrid.appendChild(item);
    }
    rootEl.appendChild(controlsGrid);

    // Conditional notice slot
    noticeEl = createEl(doc, 'div', 'cn-art-decl-notice');
    noticeEl.style?.setProperty?.('display', 'none');
    rootEl.appendChild(noticeEl);

    // Metrics slot
    if (Array.isArray(spec.metrics) && spec.metrics.length > 0) {
      metricsWrapEl = createEl(doc, 'div', 'cn-art-decl-metrics');
      rootEl.appendChild(metricsWrapEl);
    } else {
      metricsWrapEl = null;
    }

    // Breakdown slot
    if (spec.breakdown) {
      breakdownWrapEl = createEl(doc, 'div', 'cn-art-decl-breakdown');
      rootEl.appendChild(breakdownWrapEl);
    } else {
      breakdownWrapEl = null;
    }

    // Whitelist SVG Chart slot
    if (spec.chart) {
      chartWrapEl = createEl(doc, 'div', 'cn-art-decl-chart');
      rootEl.appendChild(chartWrapEl);
    } else {
      chartWrapEl = null;
    }

    // Sensitivity table slot
    if (spec.table) {
      tableWrapEl = createEl(doc, 'div', 'cn-art-decl-table-wrap');
      rootEl.appendChild(tableWrapEl);
    } else {
      tableWrapEl = null;
    }

    container.appendChild(rootEl);
    syncControlDomFromValues();
    renderOutputsNow();
  }

  renderFull();
  shared?.listeners.add(refreshPeer);

  return {
    getValues: () => ({ ...values }),
    getRecomputeCount: () => recomputeCount,
    setValues(patch = {}, { immediate = true } = {}) {
      if (destroyed || !payload?.spec) return;
      for (const ctrl of payload.spec.controls || []) {
        if (Object.hasOwn(patch, ctrl.id)) {
          values[ctrl.id] = clampControlValue(ctrl, patch[ctrl.id]);
        }
      }
      syncControlDomFromValues();
      scheduleOutputs(immediate);
    },
    flush() {
      if (!destroyed) scheduleOutputs(true, false);
    },
    update(nextPayload, nextOptions = {}) {
      if (destroyed) return;
      const nextTheme = nextOptions.theme !== undefined ? (nextOptions.theme || '') : currentTheme;
      const payloadUnchanged =
        nextPayload === payload ||
        (nextPayload &&
          payload &&
          nextPayload.renderMode === payload.renderMode &&
          nextPayload.spec === payload.spec &&
          nextPayload.reason === payload.reason &&
          nextPayload.errors === payload.errors);
      currentTheme = nextTheme;
      if (payloadUnchanged && rootEl) {
        if (currentTheme) rootEl.setAttribute('data-theme', currentTheme);
        else rootEl.removeAttribute?.('data-theme');
        return;
      }
      payload = nextPayload;
      renderFull();
    },
    destroy() {
      destroyed = true;
      shared?.listeners.delete(refreshPeer);
      cancelThrottle();
      clearListeners();
      controlBindings.clear();
      presetButtons.length = 0;
      if (rootEl && rootEl.parentNode) {
        try { rootEl.remove(); } catch { /* ignore */ }
      }
      rootEl = null;
    },
  };
}
