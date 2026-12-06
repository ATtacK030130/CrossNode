/**
 * Token usage · mono instrument view (iceberg + punch card).
 *
 * One ink colour for every data mark; models are told apart by row, not by hue. The accent
 * colour only ever marks the bucket / cell / model under the pointer or focus. Above the
 * waterline is fresh spend (total - cache read), below it is cache read, on one shared scale.
 * Spec: usage-chart-mono-design.md (Antigrative Dashboard → Crossnode port).
 */
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { UsageSummary } from '../../coordinator/src/usage.ts';
import { getLocale, t, useLocale } from './lib-i18n.ts';
import { providerLabel } from './lib-labels.ts';
import {
  formatAxis,
  formatCompact,
  formatExact,
  formatShare,
  niceScale,
} from './lib-usage-format.ts';
import './styles-usage-mono.css';

interface Parts {
  total: number;
  cacheRead: number;
  uncached: number;
  cacheWrite: number;
  output: number;
  calls: number;
}

interface RawTokens {
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  total_tokens: number;
  calls: number;
}

type Unit = 'hour' | 'day' | 'week';

interface Bucket {
  key: string;
  label: string;
  title: string;
  parts: Parts;
  /** Row keys with usage in this bucket, largest first. */
  models: Array<{ row: string; total: number }>;
}

interface ModelRow {
  key: string;
  provider: string;
  model: string;
  label: string;
  parts: Parts;
  cells: Parts[];
}

type HitKind = 'day' | 'cell' | 'row';
interface Hot {
  kind: HitKind;
  b: number | null;
  m: string | null;
}

const OTHER = '__other__';
const ROW_LIMIT = 10;
const WEEKLY_AFTER_DAYS = 120;

// Geometry shared by the iceberg and the punch card (same left edge, same column width).
const MIN_W = 600;
const L = 150;
const R = 78;
const ICE_H = 290;
const GAP = 1.5;
const ICE_TOP = 26;
const ROW_H = 26;
const ROWS_TOP = 22;

const emptyParts = (): Parts => ({
  total: 0,
  cacheRead: 0,
  uncached: 0,
  cacheWrite: 0,
  output: 0,
  calls: 0,
});

function addRaw(p: Parts, r: RawTokens): Parts {
  p.total += r.total_tokens;
  p.cacheRead += r.cache_read_tokens;
  p.uncached += r.input_tokens;
  p.cacheWrite += r.cache_write_tokens;
  p.output += r.output_tokens;
  p.calls += r.calls;
  return p;
}

/** Fresh = total - cache read, so the two halves always add up to the total exactly. */
const freshOf = (p: Parts) => Math.max(0, p.total - p.cacheRead);

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hourKey = (d: Date) => `${dayKey(d)} ${pad(d.getHours())}:00`;
const modelKey = (provider: string, model: string) => `${provider}|${model}`;

function parseKey(key: string): Date {
  const [y, m, d] = key.slice(0, 10).split('-').map(Number);
  const h = key.length >= 13 ? Number(key.slice(11, 13)) : 0;
  return new Date(y, (m || 1) - 1, d || 1, h || 0);
}

function mondayOf(d: Date): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

function bucketKeyFor(serverKey: string, unit: Unit): string {
  return unit === 'week' ? dayKey(mondayOf(parseKey(serverKey))) : serverKey;
}

function rangeOf(data: UsageSummary): { start: Date; end: Date } {
  const end = new Date(Date.parse(data.to));
  const first = data.timeseries[0]?.bucket;
  const start = data.from ? new Date(Date.parse(data.from)) : first ? parseKey(first) : end;
  return { start, end };
}

function unitOf(data: UsageSummary): Unit {
  if (data.granularity === 'hour') return 'hour';
  const { start, end } = rangeOf(data);
  return (end.getTime() - start.getTime()) / 86_400_000 > WEEKLY_AFTER_DAYS ? 'week' : 'day';
}

/** Every bucket of the window, including empty ones (they become "rest" dots). */
function bucketKeys(data: UsageSummary, unit: Unit): string[] {
  const keys = new Set<string>();
  const { start, end } = rangeOf(data);
  if (unit === 'hour') {
    const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate(), start.getHours());
    for (let guard = 0; cur <= end && guard < 24 * 14; guard++) {
      keys.add(hourKey(cur));
      cur.setHours(cur.getHours() + 1);
    }
  } else {
    const step = unit === 'week' ? 7 : 1;
    const cur =
      unit === 'week'
        ? mondayOf(start)
        : new Date(start.getFullYear(), start.getMonth(), start.getDate());
    for (let guard = 0; cur <= end && guard < 5000; guard++) {
      keys.add(dayKey(cur));
      cur.setDate(cur.getDate() + step);
    }
  }
  // Never drop a server bucket, even if local-time stepping disagrees (DST edges).
  for (const p of data.timeseries) keys.add(bucketKeyFor(p.bucket, unit));
  return [...keys].sort();
}

function labelsFor(key: string, unit: Unit): { label: string; title: string } {
  const d = parseKey(key);
  const locale = getLocale();
  if (unit === 'hour') {
    return {
      label: `${pad(d.getHours())}:00`,
      title: d.toLocaleString(locale, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    };
  }
  const label = `${d.getMonth() + 1}/${d.getDate()}`;
  if (unit === 'week') {
    const day = d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
    return { label, title: t(`${day} 起一周`, `Week of ${day}`) };
  }
  return {
    label,
    title: d.toLocaleDateString(locale, { month: 'short', day: 'numeric', weekday: 'short' }),
  };
}

function derive(data: UsageSummary) {
  const unit = unitOf(data);
  const keys = bucketKeys(data, unit);
  const index = new Map(keys.map((k, i) => [k, i]));
  const buckets: Bucket[] = keys.map((key) => ({
    key,
    ...labelsFor(key, unit),
    parts: emptyParts(),
    models: [],
  }));
  for (const p of data.timeseries) {
    const i = index.get(bucketKeyFor(p.bucket, unit));
    if (i !== undefined) addRaw(buckets[i].parts, p);
  }

  const ranked = data.by_model;
  const top = ranked.length > ROW_LIMIT + 1 ? ranked.slice(0, ROW_LIMIT) : ranked;
  const rest = ranked.slice(top.length);
  const rowOf = new Map<string, string>();
  const rows: ModelRow[] = top.map((m) => {
    const key = modelKey(m.provider, m.model);
    rowOf.set(key, key);
    return {
      key,
      provider: m.provider,
      model: m.model,
      label: m.model,
      parts: addRaw(emptyParts(), m),
      cells: keys.map(emptyParts),
    };
  });
  if (rest.length) {
    const parts = emptyParts();
    for (const m of rest) {
      addRaw(parts, m);
      rowOf.set(modelKey(m.provider, m.model), OTHER);
    }
    rows.push({
      key: OTHER,
      provider: '',
      model: '',
      label: t(`其余 ${rest.length} 个模型`, `${rest.length} more models`),
      parts,
      cells: keys.map(emptyParts),
    });
  }
  const rowByKey = new Map(rows.map((r) => [r.key, r]));
  const perModel = data.timeseries_by_model;
  if (perModel) {
    for (const p of perModel) {
      const i = index.get(bucketKeyFor(p.bucket, unit));
      const row = rowByKey.get(rowOf.get(modelKey(p.provider, p.model)) ?? OTHER);
      if (i !== undefined && row) addRaw(row.cells[i], p);
    }
  }
  buckets.forEach((b, i) => {
    b.models = rows
      .map((r) => ({ row: r.key, total: r.cells[i].total }))
      .filter((x) => x.total > 0)
      .sort((a, z) => z.total - a.total);
  });

  return {
    unit,
    buckets,
    rows,
    rowByKey,
    rowOf,
    sum: addRaw(emptyParts(), data.totals),
    hasPerModel: Boolean(perModel),
  };
}

function unitWord(unit: Unit): string {
  return unit === 'hour'
    ? t('小时', 'hours')
    : unit === 'week'
      ? t('周', 'weeks')
      : t('天', 'days');
}

function niceFloor(v: number): number {
  if (v <= 0) return 0;
  const mag = 10 ** Math.floor(Math.log10(v));
  const n = v / mag;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * mag;
}

function stepTicks(max: number): number[] {
  if (max <= 0) return [];
  const { step } = niceScale(max, 3);
  const count = Math.floor(max / step + 1e-9);
  return Array.from({ length: count }, (_, i) => (i + 1) * step);
}

function roundTop(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, h, w / 2));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function roundBottom(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, h, w / 2));
  return `M${x},${y}V${y + h - rr}Q${x},${y + h} ${x + rr},${y + h}H${x + w - rr}Q${x + w},${y + h} ${x + w},${y + h - rr}V${y}Z`;
}

function truncate(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

function placeTip(tip: HTMLDivElement | null, at: { x: number; y: number } | null) {
  if (!tip || !at) return;
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  let left = at.x + 16;
  let top = at.y + 16;
  if (left + w > window.innerWidth - 8) left = at.x - 16 - w;
  if (top + h > window.innerHeight - 8) top = Math.max(8, at.y - 16 - h);
  tip.style.transform = `translate(${Math.round(Math.max(8, left))}px, ${Math.round(top)}px)`;
}

function TipRow({ label, value, title }: { label: ReactNode; value: ReactNode; title?: string }) {
  return (
    <div className="um-tt-r" title={title}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

export function MonoUsage({
  data,
  activeModel,
  onSelectModel,
}: {
  data: UsageSummary;
  activeModel: string;
  onSelectModel: (model: string) => void;
}) {
  useLocale();
  const locale = getLocale();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- labels follow the locale too
  const d = useMemo(() => derive(data), [data, locale]);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const hatchId = `um-hatch-${uid}`;
  const hatchHotId = `um-hatch-hot-${uid}`;

  const measureRef = useRef<HTMLDivElement | null>(null);
  const iceRef = useRef<SVGSVGElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const hotKey = useRef('');
  const [hot, setHot] = useState<Hot | null>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const node = measureRef.current;
    if (!node) return;
    const measure = () => setWidth(Math.round(node.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => placeTip(tipRef.current, pointer.current), [hot]);

  const { unit, buckets, rows, rowByKey, rowOf, sum } = d;
  const N = buckets.length;
  const VB_W = Math.max(MIN_W, width || 960);
  const PLOT_W = VB_W - L - R;
  const CELL = PLOT_W / Math.max(1, N);
  const cx = (i: number) => L + (i + 0.5) * CELL;
  const BAR_W = Math.max(2, Math.round(CELL * 0.58));
  const labelW = Math.max(...buckets.map((b) => b.label.length)) * 6.4 + 10;
  const labelEvery = Math.max(1, Math.ceil(labelW / CELL));
  const isTick = (i: number) => (N - 1 - i) % labelEvery === 0;

  // ---- iceberg scale: one k for both halves ----
  const fresh = buckets.map((b) => freshOf(b.parts));
  const cache = buckets.map((b) => b.parts.cacheRead);
  const maxFresh = Math.max(0, ...fresh);
  const maxCache = Math.max(0, ...cache);
  const k = ICE_H / (maxFresh + maxCache || 1);
  const wl = ICE_TOP + maxFresh * k + GAP;
  const bottom = wl + GAP + maxCache * k;
  const iceH = bottom + 30;
  const tH = wl - ICE_TOP;
  const bH = bottom - wl;
  const upperY = Math.min(wl - tH / 2, wl - 18);
  const lowerY = Math.max(wl + bH / 2, wl + 26);
  const peak = buckets.reduce(
    (best, b, i) => (b.parts.total > buckets[best].parts.total ? i : best),
    0,
  );
  const activeCount = buckets.filter((b) => b.parts.total > 0).length;
  const sumFresh = freshOf(sum);

  // ---- punch card scale: circle AREA is proportional to tokens ----
  const maxCell = Math.max(0, ...rows.flatMap((r) => r.cells.map((c) => c.total)));
  const R_MAX = Math.max(2, Math.min(CELL / 2 - 1.5, ROW_H / 2 - 1.5));
  const rOf = (v: number) =>
    v <= 0 || maxCell <= 0 ? 0 : Math.max(2, R_MAX * Math.sqrt(v / maxCell));
  const punchH = ROWS_TOP + rows.length * ROW_H + 4;
  const sizeRefs = [...new Set([maxCell * 0.02, maxCell * 0.2, maxCell].map(niceFloor))].filter(
    (v) => v > 0,
  );
  const rowChars = Math.floor((L - 16) / 6.8);

  // ---- hot state ----
  const colOn = (i: number) => hot !== null && hot.kind !== 'row' && hot.b === i;
  // Accent only for the hovered bucket / cell. A hovered row keeps its dots ink and fades the rest.
  const dotOn = (i: number, m: string) =>
    hot !== null &&
    (hot.kind === 'day' ? hot.b === i : hot.kind === 'cell' && hot.b === i && hot.m === m);
  const rowFocus = hot?.kind === 'row';
  const hotCol = hot !== null && hot.kind !== 'row' ? hot.b : null;
  // While a column is hot its label is shown, so hide neighbouring tick labels it would collide with.
  const showTick = (i: number) =>
    isTick(i) && (hotCol === null || i === hotCol || Math.abs(i - hotCol) >= labelEvery);

  const activate = (el: Element) => {
    const kind = el.getAttribute('data-hit') as HitKind;
    const b = el.getAttribute('data-b');
    const m = el.getAttribute('data-m');
    const key = `${kind}:${b ?? ''}:${m ?? ''}`;
    if (key === hotKey.current) return;
    hotKey.current = key;
    setHot({ kind, b: b === null ? null : Number(b), m });
  };
  const clear = () => {
    if (!hotKey.current) return;
    hotKey.current = '';
    setHot(null);
  };
  const hitOf = (target: EventTarget | null, root: HTMLElement): Element | null => {
    const el = target instanceof Element ? target.closest('[data-hit]') : null;
    return el && root.contains(el) ? el : null;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    pointer.current = { x: event.clientX, y: event.clientY };
    const el = hitOf(event.target, event.currentTarget);
    if (!el) return clear();
    activate(el);
    placeTip(tipRef.current, pointer.current);
  };
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const el = hitOf(event.target, event.currentTarget);
    if (!el) return;
    const r = el.getBoundingClientRect();
    pointer.current = { x: Math.min(r.right, window.innerWidth - 8), y: r.top + 60 };
    activate(el);
  };
  const selectRow = (rowKey: string | null) => {
    const row = rowKey ? rowByKey.get(rowKey) : undefined;
    if (row && row.key !== OTHER) onSelectModel(row.model);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const el = event.target instanceof Element ? event.target : null;
    const kind = el?.getAttribute('data-hit');
    if (!el || !kind) return;
    if (kind === 'day' && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      const next = Number(el.getAttribute('data-b')) + (event.key === 'ArrowRight' ? 1 : -1);
      iceRef.current?.querySelector<SVGRectElement>(`[data-hit="day"][data-b="${next}"]`)?.focus();
    } else if (event.key === 'Escape') {
      (el as HTMLElement | SVGElement).blur();
      clear();
    } else if (kind === 'row' && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      const m = el.getAttribute('data-model');
      if (m) onSelectModel(m);
    }
  };

  // ---- tooltip content ----
  const rowLabel = (key: string) => rowByKey.get(key)?.label ?? key;
  let tipBody: ReactNode = null;
  if (hot && hot.b !== null && hot.kind !== 'row') {
    const b = buckets[hot.b];
    const p = b?.parts;
    if (b && p && hot.kind === 'day') {
      tipBody =
        p.total <= 0 ? (
          <div className="um-tt-h um-tt-only">
            <b>{b.title}</b>
            <span>{t('无用量', 'No usage')}</span>
          </div>
        ) : (
          <>
            <div className="um-tt-h">
              <b>{b.title}</b>
              <span title={formatExact(p.total)}>{formatCompact(p.total)}</span>
            </div>
            <TipRow
              label={t('新增', 'Fresh')}
              value={formatCompact(freshOf(p))}
              title={formatExact(freshOf(p))}
            />
            <div className="um-tt-sub">
              {t('输入 ', 'In ')}
              {formatCompact(p.uncached)}
              {p.cacheWrite > 0
                ? ` · ${t('缓存写入 ', 'Cache write ')}${formatCompact(p.cacheWrite)}`
                : ''}
              {` · ${t('输出 ', 'Out ')}${formatCompact(p.output)}`}
            </div>
            <TipRow
              label={t('缓存读取', 'Cache read')}
              value={formatCompact(p.cacheRead)}
              title={formatExact(p.cacheRead)}
            />
            <TipRow label={t('缓存率', 'Cache share')} value={formatShare(p.cacheRead, p.total)} />
            <TipRow label={t('调用', 'Calls')} value={formatExact(p.calls)} />
            {b.models.length ? <div className="um-tt-rule" /> : null}
            {b.models.slice(0, 6).map((m) => (
              <TipRow
                key={m.row}
                label={<span className="um-tt-name">{rowLabel(m.row)}</span>}
                value={formatCompact(m.total)}
              />
            ))}
            {b.models.length > 6 ? (
              <div className="um-tt-sub">
                {t(`另有 ${b.models.length - 6} 行`, `${b.models.length - 6} more rows`)}
              </div>
            ) : null}
          </>
        );
    } else if (b && hot.kind === 'cell' && hot.m) {
      const row = rowByKey.get(hot.m);
      const c = row?.cells[hot.b];
      if (row && c) {
        tipBody = (
          <>
            <div className="um-tt-h">
              <b className="um-tt-name">{row.label}</b>
              <span>{b.title}</span>
            </div>
            {row.provider ? (
              <div className="um-tt-sub um-tt-sub-flat">
                {providerLabel[row.provider] ?? row.provider}
              </div>
            ) : null}
            <TipRow
              label={t('Token', 'Tokens')}
              value={formatCompact(c.total)}
              title={formatExact(c.total)}
            />
            <TipRow
              label={t('新增', 'Fresh')}
              value={formatCompact(freshOf(c))}
              title={formatExact(freshOf(c))}
            />
            <TipRow
              label={t('缓存读取', 'Cache read')}
              value={formatCompact(c.cacheRead)}
              title={formatExact(c.cacheRead)}
            />
            <TipRow
              label={t('占该时段', 'Share of bucket')}
              value={formatShare(c.total, b.parts.total)}
            />
            <TipRow label={t('调用', 'Calls')} value={formatExact(c.calls)} />
          </>
        );
      }
    }
  }

  const topModel = data.by_model[0];
  const unitText = unitWord(unit);
  const iceTitle =
    unit === 'hour'
      ? t('每小时 Token · 冰山', 'Hourly tokens · iceberg')
      : unit === 'week'
        ? t('每周 Token · 冰山', 'Weekly tokens · iceberg')
        : t('每日 Token · 冰山', 'Daily tokens · iceberg');
  const hasWrite = sum.cacheWrite > 0;
  const showWrite = data.by_model.some((m) => m.cache_write_tokens > 0);

  const axisLabels = (y: number) =>
    buckets.map((b, i) => (
      <text
        key={b.key}
        className={`um-dl${showTick(i) ? ' tick' : ''}${colOn(i) ? ' on' : ''}`}
        x={cx(i)}
        y={y}
        textAnchor="middle"
      >
        {b.label}
      </text>
    ));

  return (
    <section
      className="um-scope um-panel"
      aria-label={t('用量仪表', 'Usage instrument')}
      onPointerMove={onPointerMove}
      onPointerLeave={clear}
      onFocus={onFocus}
      onBlur={clear}
      onKeyDown={onKeyDown}
    >
      <div ref={measureRef} className="um-measure">
        <div className="um-stats">
          <div className="um-stat">
            <span className="um-k">{t('本期总 Token', 'Total tokens')}</span>
            <b title={formatExact(sum.total)}>{formatCompact(sum.total)}</b>
            <span className="um-s">
              {t(
                `${activeCount} / ${N} ${unitText}有用量 · ${formatExact(sum.calls)} 次调用`,
                `${activeCount} / ${N} ${unitText} with usage · ${formatExact(sum.calls)} calls`,
              )}
            </span>
          </div>
          <div className="um-stat">
            <span className="um-k">{t('水线以上 · 新增', 'Above the line · fresh')}</span>
            <b title={formatExact(sumFresh)}>{formatCompact(sumFresh)}</b>
            <span className="um-s">
              {formatShare(sumFresh, sum.total)}
              {` · ${t('输入 ', 'in ')}${formatCompact(sum.uncached)}`}
              {hasWrite
                ? ` + ${t('缓存写入 ', 'cache write ')}${formatCompact(sum.cacheWrite)}`
                : ''}
              {` + ${t('输出 ', 'out ')}${formatCompact(sum.output)}`}
            </span>
          </div>
          <div className="um-stat">
            <span className="um-k">{t('水线以下 · 缓存读取', 'Below the line · cache read')}</span>
            <b title={formatExact(sum.cacheRead)}>{formatCompact(sum.cacheRead)}</b>
            <span className="um-s">
              {t(
                `${formatShare(sum.cacheRead, sum.total)} 来自缓存`,
                `${formatShare(sum.cacheRead, sum.total)} served from cache`,
              )}
            </span>
          </div>
          <div className="um-stat">
            <span className="um-k">{t('用得最多', 'Most used')}</span>
            <b className="um-stat-name" title={topModel?.model}>
              {topModel?.model ?? '—'}
            </b>
            <span className="um-s">
              {topModel
                ? `${formatShare(topModel.total_tokens, sum.total)} · ${formatCompact(topModel.total_tokens)}`
                : ''}
            </span>
          </div>
        </div>

        <div className="um-sec-head">
          <div>
            <h2>{iceTitle}</h2>
            <p>
              {t(
                '水线以上是真正新增的输入与输出，水线以下是缓存读取，上下共用同一比例尺。',
                'Above the waterline is fresh input and output; below it is cache read. Both halves share one scale.',
              )}
              {maxCache <= 0
                ? t(
                    ' 当前范围没有缓存读取记录，只有水线以上部分。',
                    ' No cache reads in this range, so only the upper half is drawn.',
                  )
                : ''}
            </p>
          </div>
          <div className="um-legend">
            <span>
              <i className="um-sw solid" />
              {t('新增', 'Fresh')}
            </span>
            <span>
              <i className="um-sw hatch" />
              {t('缓存读取', 'Cache read')}
            </span>
          </div>
        </div>
      </div>

      <div className="um-scroll">
        <svg
          ref={iceRef}
          className="um-chart"
          viewBox={`0 0 ${VB_W} ${iceH}`}
          role="img"
          aria-label={t(
            'Token 冰山图：水线以上为新增，水线以下为缓存读取',
            'Token iceberg: fresh above the waterline, cache read below',
          )}
        >
          <defs>
            <pattern
              id={hatchId}
              width="3.6"
              height="3.6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect className="um-hatch-bg" width="3.6" height="3.6" />
              <line className="um-hatch-line" x1="0" y1="0" x2="0" y2="3.6" />
            </pattern>
            <pattern
              id={hatchHotId}
              width="3.6"
              height="3.6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect className="um-hatch-bg" width="3.6" height="3.6" />
              <line className="um-hatch-line hot" x1="0" y1="0" x2="0" y2="3.6" />
            </pattern>
          </defs>
          {hot && hot.b !== null && hot.kind !== 'row' ? (
            <rect className="um-band" x={L + hot.b * CELL} y={0} width={CELL} height={bottom + 6} />
          ) : null}

          {stepTicks(maxFresh).map((v) => {
            const y = wl - GAP - v * k;
            return (
              <g key={`u${v}`}>
                <line className="um-grid" x1={L} x2={L + PLOT_W} y1={y} y2={y} />
                {v * k >= 11 ? (
                  <text className="um-num" x={L - 8} y={y + 3.5} textAnchor="end">
                    {formatAxis(v)}
                  </text>
                ) : null}
              </g>
            );
          })}
          {stepTicks(maxCache).map((v) => {
            const y = wl + GAP + v * k;
            return (
              <g key={`d${v}`}>
                <line className="um-grid" x1={L} x2={L + PLOT_W} y1={y} y2={y} />
                {v * k >= 11 ? (
                  <text className="um-num" x={L - 8} y={y + 3.5} textAnchor="end">
                    {formatAxis(v)}
                  </text>
                ) : null}
              </g>
            );
          })}
          <text className="um-num" x={L - 8} y={wl + 3.5} textAnchor="end">
            0
          </text>

          <text className="um-label" x={0} y={upperY - 2}>
            {t('新增', 'Fresh')}
          </text>
          <text className="um-sub" x={0} y={upperY + 12}>
            {hasWrite
              ? t('输入 + 缓存写入 + 输出', 'In + cache write + out')
              : t('未缓存输入 + 输出', 'Uncached in + out')}
          </text>
          {maxCache > 0 ? (
            <>
              <text className="um-label" x={0} y={lowerY - 2}>
                {t('缓存读取', 'Cache read')}
              </text>
              <text className="um-sub" x={0} y={lowerY + 12}>
                {t('命中缓存的输入', 'Input served from cache')}
              </text>
            </>
          ) : null}

          {buckets.map((b, i) => {
            if (b.parts.total <= 0) return null;
            const x = cx(i) - BAR_W / 2;
            const on = colOn(i);
            return (
              <g key={b.key}>
                {fresh[i] > 0 ? (
                  <path
                    className={`um-bar fresh${on ? ' on' : ''}`}
                    d={roundTop(
                      x,
                      wl - GAP - Math.max(1.5, fresh[i] * k),
                      BAR_W,
                      Math.max(1.5, fresh[i] * k),
                      3,
                    )}
                  />
                ) : null}
                {cache[i] > 0 ? (
                  <path
                    className={`um-bar cache${on ? ' on' : ''}`}
                    fill={`url(#${on ? hatchHotId : hatchId})`}
                    d={roundBottom(x, wl + GAP, BAR_W, Math.max(1.5, cache[i] * k), 3)}
                  />
                ) : null}
              </g>
            );
          })}

          <line className="um-water" x1={L - 4} x2={L + PLOT_W + 4} y1={wl} y2={wl} />
          {buckets.map((b, i) =>
            b.parts.total <= 0 ? (
              <circle key={b.key} className="um-rest" cx={cx(i)} cy={wl} r={2.2} />
            ) : null,
          )}

          <text className="um-num ink" x={L + PLOT_W + 12} y={wl - 7}>
            {t('新增 ', 'Fresh ')}
            {formatShare(sumFresh, sum.total)}
          </text>
          <text className="um-num ink" x={L + PLOT_W + 12} y={wl + 15}>
            {t('缓存 ', 'Cache ')}
            {formatShare(sum.cacheRead, sum.total)}
          </text>

          {buckets[peak] && buckets[peak].parts.total > 0 ? (
            <text
              className="um-num"
              x={cx(peak)}
              y={wl - GAP - fresh[peak] * k - 7}
              textAnchor="middle"
            >
              {t('峰值 ', 'Peak ')}
              {formatCompact(buckets[peak].parts.total)}
            </text>
          ) : null}

          {axisLabels(bottom + 20)}

          {buckets.map((b, i) => (
            <rect
              key={b.key}
              className="um-hit"
              data-hit="day"
              data-b={i}
              tabIndex={0}
              aria-label={`${b.title} · ${b.parts.total > 0 ? formatCompact(b.parts.total) : t('无用量', 'no usage')}`}
              x={L + i * CELL}
              y={0}
              width={CELL}
              height={iceH}
            />
          ))}
        </svg>
      </div>

      <div className="um-sec-head">
        <div>
          <h2>{t('模型 × 时段 · 打孔卡', 'Model × time · punch card')}</h2>
          <p>
            {t(
              `每行一个模型，按本期总量排序；圆的面积代表该时段的 Token。点击模型名可筛选。`,
              'One row per model, sorted by total; circle area is tokens in that bucket. Click a model name to filter.',
            )}
          </p>
        </div>
        {d.hasPerModel && sizeRefs.length ? (
          <div className="um-legend">
            <SizeLegend refs={sizeRefs} rOf={rOf} rMax={R_MAX} />
          </div>
        ) : null}
      </div>
      {d.hasPerModel ? (
        <div className="um-scroll">
          <svg
            className="um-chart"
            data-row-focus={rowFocus ? '1' : '0'}
            viewBox={`0 0 ${VB_W} ${punchH}`}
            role="img"
            aria-label={t(
              '模型与时段矩阵，圆面积代表该时段 Token',
              'Model by time matrix; circle area is tokens',
            )}
          >
            {hot && hot.b !== null && hot.kind !== 'row' ? (
              <rect className="um-band" x={L + hot.b * CELL} y={0} width={CELL} height={punchH} />
            ) : null}
            {axisLabels(12)}
            <text className="um-sub" x={VB_W} y={12} textAnchor="end">
              {t('合计', 'Total')}
            </text>
            {rows.map((r, ri) => {
              const yc = ROWS_TOP + ri * ROW_H + ROW_H / 2;
              const labelOn = hot !== null && hot.m === r.key;
              return (
                <g key={r.key}>
                  <text
                    className={`um-rl${labelOn ? ' on' : ''}${r.key === OTHER ? ' other' : ''}`}
                    x={0}
                    y={yc + 4}
                  >
                    <title>
                      {r.provider
                        ? `${r.model} · ${providerLabel[r.provider] ?? r.provider}`
                        : r.label}
                    </title>
                    {truncate(r.label, rowChars)}
                  </text>
                  <text className="um-num" x={VB_W} y={yc + 3.5} textAnchor="end">
                    {formatCompact(r.parts.total)}
                  </text>
                  {r.cells.map((c, i) =>
                    c.total > 0 ? (
                      <circle
                        key={i}
                        className={`um-dot${dotOn(i, r.key) ? ' on' : ''}${rowFocus && hot?.m === r.key ? ' keep' : ''}`}
                        cx={cx(i)}
                        cy={yc}
                        r={rOf(c.total).toFixed(2)}
                      />
                    ) : (
                      <circle key={i} className="um-zero" cx={cx(i)} cy={yc} r={1} />
                    ),
                  )}
                </g>
              );
            })}
            {/* Hit areas, later ones win: column < row label < cell. */}
            {buckets.map((b, i) => (
              <rect
                key={`c${b.key}`}
                className="um-hit"
                data-hit="day"
                data-b={i}
                x={L + i * CELL}
                y={0}
                width={CELL}
                height={punchH}
              />
            ))}
            {rows.map((r, ri) => (
              <g key={`h${r.key}`}>
                <rect
                  className={`um-hit${r.key === OTHER ? '' : ' pick'}`}
                  data-hit="row"
                  data-m={r.key}
                  x={0}
                  y={ROWS_TOP + ri * ROW_H}
                  width={L - 12}
                  height={ROW_H}
                  onClick={() => selectRow(r.key)}
                />
                {r.cells.map((c, i) =>
                  c.total > 0 ? (
                    <rect
                      key={i}
                      className="um-hit"
                      data-hit="cell"
                      data-b={i}
                      data-m={r.key}
                      x={L + i * CELL}
                      y={ROWS_TOP + ri * ROW_H}
                      width={CELL}
                      height={ROW_H}
                    />
                  ) : null,
                )}
              </g>
            ))}
          </svg>
        </div>
      ) : (
        <p className="um-note">
          {t(
            '当前后端没有返回按模型的分时段数据（timeseries_by_model），重启后端后显示打孔卡。',
            'This backend does not return per-model buckets (timeseries_by_model) yet. Restart the backend to see the punch card.',
          )}
        </p>
      )}

      <div className="um-sec-head">
        <div>
          <h2>{t('按模型明细', 'By model')}</h2>
          <p>
            {t(
              '点击任意行按该模型筛选，再点一次取消。',
              'Click a row to filter by that model; click again to clear.',
            )}
          </p>
        </div>
      </div>
      {/* No horizontal scroll: numbers are compact (bounded width, exact value in
          the tooltip), the model column absorbs the slack with ellipsis, and
          secondary columns drop out via container queries when space runs out. */}
      <div className="um-table-wrap">
        <table className="um-table">
          <thead>
            <tr>
              <th className="name">{t('模型', 'Model')}</th>
              <th>{t('总 Token', 'Total')}</th>
              <th className="um-col-opt2">{t('未缓存输入', 'Uncached in')}</th>
              <th>{t('缓存读取', 'Cache read')}</th>
              {showWrite ? <th className="um-col-opt2">{t('缓存写入', 'Cache write')}</th> : null}
              <th className="um-col-opt1">{t('输出', 'Output')}</th>
              <th className="um-col-opt1">{t('调用', 'Calls')}</th>
              <th
                title={t(
                  '缓存读取 ÷ 全部输入（未缓存 + 缓存读取 + 缓存写入）',
                  'Cache read ÷ all input (uncached + cache read + cache write)',
                )}
              >
                {t('缓存命中', 'Cache hit')}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.by_model.map((m) => {
              const rowKey = rowOf.get(modelKey(m.provider, m.model)) ?? OTHER;
              const on = hot !== null && hot.m === rowKey;
              // Hit rate over the input side only: output tokens can never be cached,
              // so including them in the denominator understates the rate.
              const inputAll = m.input_tokens + m.cache_read_tokens + m.cache_write_tokens;
              const share = inputAll > 0 ? (m.cache_read_tokens / inputAll) * 100 : 0;
              return (
                <tr
                  key={modelKey(m.provider, m.model)}
                  className={on ? 'on' : undefined}
                  data-active={activeModel === m.model ? '1' : '0'}
                  data-hit="row"
                  data-m={rowKey}
                  data-model={m.model}
                  tabIndex={0}
                  aria-label={t(`按 ${m.model} 筛选`, `Filter by ${m.model}`)}
                  onClick={() => onSelectModel(m.model)}
                >
                  <td className="name">
                    <span className="um-name-line">
                      <span className="um-model" title={m.model}>
                        {m.model}
                      </span>
                      <span className="um-provider">{providerLabel[m.provider] ?? m.provider}</span>
                    </span>
                  </td>
                  <td className="total" title={formatExact(m.total_tokens)}>
                    {formatCompact(m.total_tokens)}
                  </td>
                  <td className="um-col-opt2" title={formatExact(m.input_tokens)}>
                    {formatCompact(m.input_tokens)}
                  </td>
                  <td title={formatExact(m.cache_read_tokens)}>
                    {formatCompact(m.cache_read_tokens)}
                  </td>
                  {showWrite ? (
                    <td className="um-col-opt2" title={formatExact(m.cache_write_tokens)}>
                      {formatCompact(m.cache_write_tokens)}
                    </td>
                  ) : null}
                  <td
                    className="um-col-opt1"
                    title={
                      m.reasoning_tokens > 0
                        ? `${formatExact(m.output_tokens)} (${t('含推理 ', 'incl. reasoning ')}${formatExact(m.reasoning_tokens)})`
                        : formatExact(m.output_tokens)
                    }
                  >
                    {formatCompact(m.output_tokens)}
                  </td>
                  <td className="um-col-opt1" title={formatExact(m.calls)}>
                    {formatCompact(m.calls)}
                  </td>
                  <td>
                    <span className="um-ratio">
                      <i style={{ ['--w' as string]: `${share.toFixed(1)}%` }} />
                      {share.toFixed(1)}%
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={tipRef}
              className="um-scope um-tip"
              data-show={tipBody ? '1' : '0'}
              role="tooltip"
              aria-hidden={tipBody ? undefined : true}
            >
              {tipBody}
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}

function SizeLegend({
  refs,
  rOf,
  rMax,
}: {
  refs: number[];
  rOf: (v: number) => number;
  rMax: number;
}) {
  const lh = Math.ceil(rMax * 2) + 2;
  let x = 0;
  const marks = refs.map((v) => {
    const r = rOf(v);
    x += r;
    const cx = x;
    x += r + 4 + formatAxis(v).length * 6.4 + 14;
    return { v, r, cx };
  });
  const w = Math.max(1, x - 14);
  return (
    <svg
      className="um-size-legend"
      width={w}
      height={lh}
      viewBox={`0 0 ${w} ${lh}`}
      role="img"
      aria-label={t(
        `圆面积参照：${refs.map(formatAxis).join('、')}`,
        `Circle area reference: ${refs.map(formatAxis).join(', ')}`,
      )}
    >
      {marks.map((m) => (
        <g key={m.v}>
          <circle className="um-dot" cx={m.cx} cy={lh / 2} r={m.r} />
          <text className="um-num" x={m.cx + m.r + 4} y={lh / 2 + 3.5}>
            {formatAxis(m.v)}
          </text>
        </g>
      ))}
    </svg>
  );
}
