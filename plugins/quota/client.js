export default function (cn) {
  const { h, React, ui } = cn;
  const { useEffect, useRef, useState, useSyncExternalStore } = React;
  const t = (zh, en) => (cn.locale() === 'en' ? en : zh);
  const MINUTE = 60_000;
  const FRESH_MS = 10 * MINUTE;

  /* ---------- readings, kept while the popover is closed ---------- */

  // `ready` turns true once every Agent has given its first answer, so the dials appear together.
  let state = { agents: null, readings: {}, pending: new Set(), ready: false, loading: false, error: null };
  let active = true;
  const listeners = new Set();
  const update = (change) => {
    if (!active) return;
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const useQuota = () => useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => state,
  );
  cn.onDispose(() => { active = false; });

  const settle = (id) => {
    const pending = new Set(state.pending);
    pending.delete(id);
    update({ pending });
  };
  const accept = (id, quota) => update({ readings: { ...state.readings, [id]: quota } });

  /**
   * The first read returns what Crossnode already has. Waiting for a new one is only worth it when a
   * read is already running, or the numbers are old and the provider's own cool-down is over.
   */
  async function readAgent(project_id, agent, force, answered) {
    const read = async (refresh) => {
      const { quota } = await cn.rpc('dashboard.profile_quota', { project_id, agent_profile_id: agent.id, refresh });
      return quota;
    };
    try {
      if (!force) {
        const quota = await read(false);
        const now = Date.now();
        const old = !quota.observed_at || now - Date.parse(quota.observed_at) > FRESH_MS
          || quota.windows.some((window) => window.resets_at && Date.parse(window.resets_at) <= now);
        const cooling = Date.parse(quota.retry_after ?? '') > now;
        if (!quota.refreshing && (!old || cooling)) return accept(agent.id, quota);
        if (rows(quota, now).length) accept(agent.id, quota);
        answered(agent.id);
      }
      accept(agent.id, await read(true));
    } catch (error) {
      accept(agent.id, { ...(state.readings[agent.id] ?? { windows: [] }), status: 'error', reason: 'read_failed', message: error.message });
    } finally {
      settle(agent.id);
      answered(agent.id);
    }
  }

  async function load(force) {
    if (state.loading) return;
    update({ loading: true, error: null });
    try {
      const project = cn.route().project ?? (await cn.rpc('projects.list'))[0]?.id;
      if (!project) throw new Error(t('先添加一个项目，才能读取额度。', 'Add a project first, then quotas can be read.'));
      const [profiles, nodes] = await Promise.all([cn.rpc('agent_profiles.list'), cn.rpc('nodes.list').catch(() => [])]);
      const names = new Map(nodes.map((node) => [node.id, node.name]));
      const agents = profiles.filter((profile) => !profile.archived_at).map(({ id, name, provider, node_id }) => ({
        id, name, provider, node: node_id === 'local' ? t('本机', 'This computer') : names.get(node_id) ?? node_id,
      }));
      const silent = new Set(agents.map((agent) => agent.id));
      const answered = (id) => {
        silent.delete(id);
        if (!silent.size && !state.ready) update({ ready: true });
      };
      update({ agents, pending: new Set(silent) });
      await Promise.all(agents.map((agent) => readAgent(project, agent, force, answered)));
    } catch (error) {
      update({ error: error.message });
    } finally {
      update({ loading: false });
    }
  }

  /* ---------- wording ---------- */

  const isMoney = (window) => window.unit === 'CNY' || window.unit === 'USD';
  const number = (value, digits = 1) => new Intl.NumberFormat(cn.locale(), { maximumFractionDigits: digits }).format(value);
  const money = (value, unit) => new Intl.NumberFormat(cn.locale(), { style: 'currency', currency: unit, currencyDisplay: 'narrowSymbol' }).format(value);
  const amount = (value, digits) => (value > 0 && value < 0.1 ? '<0.1' : number(value, digits));
  const percent = (value) => `${amount(value)}%`;

  function usedPercent(window) {
    if (typeof window.used_percent === 'number') return window.used_percent;
    if (typeof window.remaining !== 'number') return null;
    if (window.unit === 'percent') return 100 - window.remaining;
    return window.limit > 0 ? Math.max(0, Math.min(100, 100 - (window.remaining / window.limit) * 100)) : null;
  }
  const periodMinutes = (window) => window.window_minutes
    ?? (window.calendar_period === 'month' ? 43_200 : window.calendar_period === 'day' ? 1440 : null);
  function periodName(window) {
    const minutes = window.window_minutes;
    if (window.calendar_period === 'month') return t('每月', 'Monthly');
    if (window.calendar_period === 'day' || minutes === 1440) return t('每日', 'Daily');
    if (minutes === 10080) return t('每周', 'Weekly');
    if (!minutes) return window.label || t('额度', 'Quota');
    if (minutes % 1440 === 0) return t(`${minutes / 1440} 天`, `${minutes / 1440} days`);
    return minutes % 60 === 0 ? t(`${minutes / 60} 小时`, `${minutes / 60} hours`) : t(`${minutes} 分钟`, `${minutes} min`);
  }
  /** For the small dials, where a full name does not fit. */
  function shortPeriod(minutes) {
    if (!minutes) return '';
    if (minutes === 43_200) return t('月', 'mo');
    if (minutes === 10_080) return t('周', 'wk');
    if (minutes % 1440 === 0) return t(minutes === 1440 ? '日' : `${minutes / 1440}天`, `${minutes / 1440}d`);
    return minutes % 60 === 0 ? t(`${minutes / 60}时`, `${minutes / 60}h`) : t(`${minutes}分`, `${minutes}m`);
  }
  function duration(ms) {
    const minutes = Math.max(1, Math.ceil(ms / MINUTE));
    const [days, hours] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60)];
    if (days) return hours ? t(`${days}天${hours}时`, `${days}d ${hours}h`) : t(`${days}天`, `${days}d`);
    if (hours) return minutes % 60 ? t(`${hours}时${minutes % 60}分`, `${hours}h ${minutes % 60}m`) : t(`${hours}小时`, `${hours}h`);
    return t(`${minutes}分钟`, `${minutes}m`);
  }
  function age(ms) {
    const minutes = Math.floor(ms / MINUTE);
    if (minutes < 60) return t(`${Math.max(1, minutes)} 分钟前`, `${Math.max(1, minutes)}m ago`);
    return minutes < 1440 ? t(`${Math.floor(minutes / 60)} 小时前`, `${Math.floor(minutes / 60)}h ago`)
      : t(`${Math.floor(minutes / 1440)} 天前`, `${Math.floor(minutes / 1440)}d ago`);
  }
  function why(agent, quota) {
    if (agent.provider === 'minimax' && quota?.reason === 'unsupported_provider')
      return t('没有配置 M Plan 订阅 Key（环境变量 CROSSNODE_MINIMAX_CN_QUOTA_KEY）', 'No M Plan key is set (CROSSNODE_MINIMAX_QUOTA_KEY)');
    switch (quota?.reason) {
      case 'unsupported_provider':
      case 'unsupported_auth': return t('当前接入方式不支持查询额度', 'This connection does not report a quota');
      case 'auth_required': return t('需要重新登录', 'Sign in again');
      case 'permission_required': return t('当前登录没有查询额度的权限', 'This sign-in may not read quotas');
      case 'rate_limited': return t('查询太频繁，稍后再试', 'Asked too often, try again later');
      case 'node_disconnected': return t('节点未连接', 'Node not connected');
      case 'reader_unavailable': return t('找不到对应的命令行程序', 'Its command-line program was not found');
      case 'read_failed': return quota.message ?? t('读取失败，可在 Agent 设置里重新检测', 'Reading failed. Check it again in Agent settings');
      default: return t('没有返回额度数据', 'No quota was reported');
    }
  }

  /* ---------- from a reading to a dial ---------- */

  /** What can honestly be shown of a reading; an empty list means the Agent goes to the bottom. */
  function rows(quota, now) {
    const windows = quota?.windows ?? [];
    const balances = windows.filter((window) => isMoney(window) && window.id !== 'extra_usage' && typeof window.remaining === 'number');
    const funded = balances.filter((window) => window.remaining > 0);
    const allowances = windows.flatMap((window) => {
      if (window.id === 'extra_usage') {
        if (window.enabled !== true || typeof window.used !== 'number' || !isMoney(window)) return [];
        return [{ id: window.id, order: Infinity, label: t('额外用量', 'Extra usage'), big: money(window.used, window.unit), small: t('已用', 'used'),
          foot: typeof window.limit === 'number' ? t(`上限 ${money(window.limit, window.unit)}`, `of ${money(window.limit, window.unit)}`) : '' }];
      }
      if (balances.includes(window)) return [];
      const used = usedPercent(window);
      const scope = window.scope?.replace(/\s+models?$/i, '').replace(/\s+and\s+/i, '/').trim();
      const period = periodName(window);
      const minutes = periodMinutes(window);
      const adjective = period.replace(/ (hour|day)s$/, '-$1');
      const common = { id: window.id, scope, order: minutes ?? 99_999, minutes, label: scope ? `${scope} · ${period}` : period, subject: scope ? `${scope} ${adjective}` : adjective };
      if (used === null) return typeof window.remaining === 'number'
        ? [{ ...common, big: number(window.remaining, 0), small: t('剩余', 'left'), foot: '' }] : [];
      const reset = Date.parse(window.resets_at ?? '');
      const passed = reset <= now;
      const left = reset > now ? reset - now : null;
      const shown = passed ? 0 : used;
      // How far into the period we are. Unknown while the period has not started.
      const spent = left !== null && minutes ? minutes * MINUTE - left : -1;
      const elapsed = spent >= 0 ? (spent / (minutes * MINUTE)) * 100 : null;
      const full = !passed && (window.limited || shown >= 99.95);
      // At the average speed so far. A period that has barely started, or was barely used, predicts nothing.
      const lasts = !full && elapsed >= 5 && shown >= 15 ? (spent * (100 - shown)) / shown : Infinity;
      const runsOut = left !== null && lasts < left * 0.9 ? lasts : null;
      return [{
        ...common, used: shown, elapsed, left, runsOut,
        level: full ? 'full' : shown >= 79.95 ? 'high' : runsOut !== null ? 'fast' : 'normal',
        big: amount(shown), unit: '%', small: t('已用', 'used'),
        foot: passed ? t('已到重置时间', 'Reset is due') : left !== null ? t(`${duration(left)}后重置`, `resets in ${duration(left)}`) : '',
        resetAt: Number.isFinite(reset) ? new Date(reset).toLocaleString(cn.locale()) : undefined,
      }];
    });
    // Models that share an allowance stay together, in the provider's order, shortest period first.
    const scopes = [...new Set(allowances.map((row) => row.scope))];
    allowances.sort((a, b) => scopes.indexOf(a.scope) - scopes.indexOf(b.scope) || a.order - b.order);
    // An empty second currency says nothing while the first still has money in it.
    return [...allowances, ...(funded.length ? funded : balances).map((window) => ({
      id: window.id, balance: true, label: t('余额', 'Balance'), big: money(window.remaining, window.unit), small: '', foot: '', level: funded.length ? 'normal' : 'full',
    }))];
  }

  const URGENCY = { full: 3, high: 2, fast: 2, normal: 0 };
  const urgency = (row) => (URGENCY[row.level] ?? 0) * 1000 + (row.used ?? 0);

  /**
   * Two entries signed in to one account report the same allowance. No account id reaches the page, but
   * reset times that agree in every window, together with the same usage, do not happen by chance.
   */
  function sameAllowance(a, b) {
    const timed = (quota) => quota.windows.filter((window) => window.resets_at && usedPercent(window) > 0);
    const [left, right] = [timed(a), timed(b)];
    return left.length > 0 && left.length === right.length && a.windows.length === b.windows.length && left.every((window) => {
      const other = right.find((entry) => entry.id === window.id);
      return other && Math.abs(Date.parse(other.resets_at) - Date.parse(window.resets_at)) < MINUTE
        && Math.abs(usedPercent(other) - usedPercent(window)) <= 2;
    });
  }
  const seen = (quota) => Date.parse(quota.observed_at ?? '') || 0;

  function buildDials(agents, readings, now) {
    const dials = [];
    for (const agent of agents) {
      const quota = readings[agent.id];
      if (!rows(quota, now).length) continue;
      const twin = dials.find((dial) => dial.agents[0].provider === agent.provider && sameAllowance(dial.quota, quota));
      if (twin) {
        twin.agents.push(agent);
        if (seen(quota) > seen(twin.quota)) twin.quota = quota;
      } else dials.push({ id: agent.id, provider: agent.provider, agents: [agent], quota });
    }
    return dials.map((dial) => {
      const list = rows(dial.quota, now);
      const focus = list.reduce((best, row) => (urgency(row) > urgency(best) ? row : best));
      // The longest period is the outermost ring.
      const rings = list.filter((row) => row.used !== undefined).sort((a, b) => b.order - a.order).slice(0, 4);
      return { ...dial, rows: list, focus, rings,
        name: [...new Set(dial.agents.map((agent) => agent.name))].join(' / '),
        where: [...new Set(dial.agents.map((agent) => agent.node))].join(' · ') };
    });
  }

  /** One sentence on the window that matters most: will it last? */
  function verdict({ focus }) {
    if (focus.balance) return focus.level === 'full' ? t('余额已用完。', 'The balance is used up.') : t('按余额计费，没有重置时间。', 'Billed from a balance; nothing resets.');
    if (focus.used === undefined) return '';
    const quota = t(`${focus.subject}额度`, `The ${focus.subject.replace(/(Weekly|Daily|Monthly)$/, (word) => word.toLowerCase())} quota`);
    const past = focus.elapsed === null ? null : `${number(focus.elapsed, 0)}%`;
    if (focus.level === 'full') return focus.left === null ? t(`${quota}已用完。`, `${quota} is used up.`)
      : t(`${quota}已用完，${duration(focus.left)}后重置。`, `${quota} is used up and resets in ${duration(focus.left)}.`);
    if (focus.runsOut !== null) return t(`时间过了 ${past}，${quota}用了 ${percent(focus.used)}。照这个速度，约\u00a0${duration(focus.runsOut)}后用完。`,
      `${quota} is ${percent(focus.used)} used with ${past} of the time gone. At this rate it runs out in about ${duration(focus.runsOut)}.`);
    if (focus.level === 'high' && focus.left !== null) return t(`${quota}还剩 ${percent(100 - focus.used)}，${duration(focus.left)}后重置。`,
      `${quota} has ${percent(100 - focus.used)} left and resets in ${duration(focus.left)}.`);
    if (past === null) return focus.used ? '' : t('还没开始用。', 'Not used yet.');
    const enough = focus.used <= focus.elapsed ? t('，照这个速度够用到重置', ', enough to last until it resets') : '';
    return t(`时间过了 ${past}，${quota}用了 ${percent(focus.used)}${enough}。`, `${quota} is ${percent(focus.used)} used with ${past} of the time gone${enough}.`);
  }

  /* ---------- the large dial ---------- */

  // A 5-hour ring has five parts of 5-minute ticks, a weekly one seven parts of 2-hour ticks.
  const PARTS = { 300: [5, 12], 1440: [8, 9], 10080: [7, 12], 43200: [10, 8] };
  // Outer radius of each ring and the length of its ticks, by number of rings.
  const RINGS = { 1: [[88, 15]], 2: [[92, 14], [70, 14]], 3: [[93, 11], [76, 11], [59, 11]], 4: [[94, 9.5], [79, 9.5], [64, 9.5], [49, 9.5]] };

  function Ring({ ring, radius, length, lit, dim }) {
    const [parts, per] = PARTS[ring.minutes] ?? [6, 12];
    const count = parts * per;
    const share = lit && ring.used ? ring.used / 100 : 0;
    const on = share >= 0.9995 ? count : share ? Math.min(count - 1, Math.max(1, Math.round(share * count))) : 0;
    const ahead = ring.runsOut != null ? (ring.elapsed / 100) * count : Infinity;
    return h('g', { className: 'quota-ring', 'data-level': ring.level, 'data-dim': dim || undefined },
      Array.from({ length: count }, (_, index) => {
        const part = Math.floor(index / per);
        const turn = (part + 0.04 + (0.92 * (index % per + 0.5)) / per) / parts;
        return h('line', {
          key: index, className: 'quota-tick', 'data-on': index < on || undefined, 'data-ahead': (index < on && index >= ahead) || undefined,
          x1: 100, x2: 100, y1: 100 - radius, y2: 100 - radius + length, transform: `rotate(${(turn * 360).toFixed(3)} 100 100)`,
          style: { '--at': (index / count).toFixed(3), '--mix': (on > 1 ? Math.min(1, index / (on - 1)) : 1).toFixed(3) },
        });
      }),
      ring.elapsed == null ? null : h('g', { className: 'quota-now', style: { transform: `rotate(${lit ? ring.elapsed * 3.6 : 0}deg)` } },
        h('line', { x1: 100, x2: 100, y1: 98 - radius, y2: 102 - radius + length }),
        h('line', { x1: 100, x2: 100, y1: 98 - radius, y2: 102 - radius + length }),
        h('circle', { cx: 100, cy: 97.5 - radius, r: 2.7 })));
  }

  /** A balance has no period, so its dial is a coin with a milled edge. */
  const Coin = () => h('g', { className: 'quota-coin' },
    h('circle', { cx: 100, cy: 100, r: 89, pathLength: 288 }), h('circle', { cx: 100, cy: 100, r: 78 }));

  const IDLE = [{ id: 'week', minutes: 10_080 }, { id: 'hours', minutes: 300 }];
  function Dial({ dials, dial, traced }) {
    // Starts dark, then lights up to the reading.
    const [lit, setLit] = useState(false);
    useEffect(() => {
      let second;
      const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setLit(true)); });
      return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    }, []);
    const rings = dial ? dial.rings : IDLE;
    const places = RINGS[rings.length];
    return h('div', { className: 'quota-dial', 'data-reading': !dial || undefined,
      title: dial?.rings.length ? t('亮起的刻度是已用的额度，指针是现在的时间。', 'Lit ticks are the quota used; the hand is the time now.') : undefined },
      h('svg', { viewBox: '0 0 200 200', 'aria-hidden': true },
        rings.length ? rings.map((ring, index) => h(Ring, {
          // Same scale, same place: the ticks change in place instead of being drawn again.
          key: `${rings.length}-${index}-${ring.minutes}`, ring, radius: places[index][0], length: places[index][1], lit: lit && !!dial, dim: !!traced && traced !== ring.id,
        })) : h(Coin)),
      dials.map((entry) => h('span', { key: entry.id, className: 'quota-emblem', 'data-current': entry === dial || undefined },
        h(cn.ProviderMark, { provider: entry.provider, size: entry.rings.length > 2 ? 28 : 38 }))));
  }

  /** Which ring a number belongs to. */
  function RingKey({ rings, id }) {
    if (rings.length < 2) return null;
    const step = rings.length > 2 ? 1.75 : 3;
    return h('svg', { className: 'quota-key', width: 14, height: 14, viewBox: '0 0 14 14', 'aria-hidden': true },
      rings.map((ring, index) => h('circle', { key: ring.id, cx: 7, cy: 7, r: 6.1 - index * step, 'data-current': ring.id === id || undefined })));
  }

  function Reading({ dial, current, now, onTrace }) {
    const old = now - seen(dial.quota) > FRESH_MS;
    const words = verdict(dial);
    const alarming = URGENCY[dial.focus.level] > 0;
    return h('div', { className: 'quota-reading', 'data-current': current || undefined, 'aria-hidden': !current },
      h('div', { className: 'quota-title' },
        h('b', { title: dial.name }, dial.name),
        h('span', { title: dial.agents.length > 1 ? t('这几处的用量和重置时间一致，合并显示。', 'These report the same usage and reset times, so they are shown once.') : dial.where }, dial.where,
          old ? h('em', { title: new Date(seen(dial.quota)).toLocaleString(cn.locale()) }, t(`${age(now - seen(dial.quota))}的读数`, `read ${age(now - seen(dial.quota))}`)) : null)),
      h('dl', { className: 'quota-cells' }, dial.rows.map((row) => h('div', {
        key: row.id, className: 'quota-cell', 'data-level': row.level,
        onPointerEnter: () => onTrace(row.used === undefined ? null : row.id), onPointerLeave: () => onTrace(null),
      },
        h('dt', { title: row.label }, h(RingKey, { rings: row.used === undefined ? [] : dial.rings, id: row.id }), h('span', null, row.label)),
        h('dd', { className: 'quota-figure' }, row.big, row.unit ? h('i', null, row.unit) : null, row.small ? h('small', null, row.small) : null),
        row.foot ? h('dd', { className: 'quota-foot', title: row.resetAt }, row.foot) : null))),
      words ? h('p', { className: 'quota-verdict', 'data-level': dial.focus.level }, alarming ? h(cn.Icon, { name: 'alert', size: 14 }) : null, h('span', null, words)) : null);
  }

  /* ---------- the small dials ---------- */

  function MiniDial({ rings }) {
    return h('svg', { className: 'quota-mini', viewBox: '0 0 64 64', 'aria-hidden': true },
      rings.length ? rings.map((ring, index) => {
        const place = { cx: 32, cy: 32, r: rings.length === 1 ? 28 : 29 - index * 7, pathLength: 100, transform: 'rotate(-90 32 32)' };
        const sure = ring.runsOut !== null ? Math.min(ring.elapsed, ring.used) : ring.used;
        return h('g', { key: ring.id, 'data-level': ring.level },
          h('circle', { ...place, className: 'quota-track' }),
          ring.used > 0 ? h('circle', { ...place, className: 'quota-arc', style: { strokeDasharray: `${Math.max(1.2, sure)} 100` } }) : null,
          ring.used > sure ? h('circle', { ...place, className: 'quota-arc quota-arc-ahead', style: { strokeDasharray: `${ring.used - sure} 100`, strokeDashoffset: -sure } }) : null,
          ring.elapsed === null ? null : h('line', { className: 'quota-mark', x1: 32, x2: 32, y1: 32 - place.r - 2.5, y2: 32 - place.r + 2.5, transform: `rotate(${(ring.elapsed * 3.6).toFixed(2)} 32 32)` }));
      }) : h('circle', { className: 'quota-milled', cx: 32, cy: 32, r: 28, pathLength: 144 }));
  }

  function Tile({ dial, current, onPick }) {
    const timer = useRef();
    useEffect(() => () => clearTimeout(timer.current), []);
    // Room for one pair of rings: the models whose quota is the tightest.
    const rings = dial.rings.filter((ring) => ring.scope === dial.focus.scope).slice(0, 2);
    const figures = rings.length ? [...rings].reverse() : [dial.focus];
    return h('button', {
      type: 'button', className: 'quota-tile', 'data-provider': dial.provider, 'aria-pressed': current, title: `${dial.name} · ${dial.where}`,
      onClick: onPick, onFocus: onPick,
      // Passing over a dial on the way to another one does not turn the large one.
      onPointerEnter: (event) => { if (event.pointerType === 'mouse') timer.current = setTimeout(onPick, 70); },
      onPointerLeave: () => clearTimeout(timer.current),
    },
      h('span', { className: 'quota-face' }, h(MiniDial, { rings }), h(cn.ProviderMark, { provider: dial.provider, size: rings.length > 1 ? 18 : 22 })),
      h('b', null, dial.name),
      h('span', { className: 'quota-where' }, dial.where),
      h('span', { className: 'quota-figures' }, figures.map((row) => h('span', { key: row.id, 'data-level': row.level },
        row.used === undefined ? row.big : [h('i', { key: 'period' }, shortPeriod(row.minutes)),
          row.level === 'full' ? t('用完', 'used up') : `${amount(row.used, row.used < 1 ? 1 : 0)}%`]))));
  }

  /* ---------- popover ---------- */

  // Rows of equal length where that is possible, never a single dial left over.
  const columns = (count) => (count <= 4 ? count : count % 4 === 1 || count === 6 ? 3 : 4);

  function Popover({ close }) {
    const { agents, readings, pending, ready, loading, error } = useQuota();
    const [now, setNow] = useState(Date.now);
    const [picked, setPicked] = useState(null);
    const [traced, setTraced] = useState(null);
    const [showHidden, setShowHidden] = useState(false);
    useEffect(() => { void load(false); }, []);
    useEffect(() => { setNow(Date.now()); }, [readings]);
    useEffect(() => {
      const timer = setInterval(() => setNow(Date.now()), 30_000);
      return () => clearInterval(timer);
    }, []);
    const dials = ready ? buildDials(agents ?? [], readings, now) : [];
    const shown = new Set(dials.flatMap((dial) => dial.agents));
    const rest = ready ? agents.filter((agent) => !shown.has(agent)) : [];
    // An Agent that could not be read before stays at the bottom while it is asked again.
    const waiting = rest.filter((agent) => pending.has(agent.id) && !readings[agent.id]);
    const hidden = rest.filter((agent) => !waiting.includes(agent));
    const dial = dials.find((entry) => entry.id === picked)
      ?? dials.reduce((best, entry) => (!best || urgency(entry.focus) > urgency(best.focus) ? entry : best), null);
    const reading = !dial && (loading || waiting.length > 0);
    const tiles = dials.length + waiting.length;
    const refresh = h(ui.Button, { small: true, variant: 'quiet', icon: 'refresh', iconOnly: true, busy: loading, onClick: () => load(true),
      title: t('全部重新读取', 'Read all again') }, t('全部重新读取', 'Read all again'));
    return h('div', { className: 'quota-popover' },
      h('div', { className: 'quota-refresh' }, refresh),
      dial || reading ? h('div', { className: 'quota-hero', 'data-provider': dial?.provider },
        h(Dial, { dials, dial, traced }),
        // Every reading keeps its place, so the popover does not change height between Agents.
        h('div', { className: 'quota-readings' }, dial
          ? dials.map((entry) => h(Reading, { key: entry.id, dial: entry, current: entry === dial, now, onTrace: setTraced }))
          : h('p', { className: 'quota-verdict', role: 'status' }, t('正在读取额度…', 'Reading quotas…')))) : null,
      error ? h('p', { className: 'quota-note', role: 'alert' }, error) : null,
      ready && !tiles && !error ? h('p', { className: 'quota-note' }, agents.length ? t('没有能读到额度的 Agent。', 'No Agent reports a quota.') : t('还没有接入 Agent。', 'No Agents yet.')) : null,
      tiles > 1 ? h('div', { className: 'quota-tray', role: 'group', 'aria-label': t('选择 Agent', 'Choose an Agent'), style: { '--columns': columns(tiles) } },
        dials.map((entry) => h(Tile, { key: entry.id, dial: entry, current: entry === dial, onPick: () => setPicked(entry.id) })),
        waiting.map((agent) => h('div', { key: agent.id, className: 'quota-tile', 'data-waiting': true, role: 'status' },
          h('span', { className: 'quota-face' }, h(MiniDial, { rings: [] }), h(cn.ProviderMark, { provider: agent.provider, size: 18 })),
          h('b', null, agent.name),
          h('span', { className: 'quota-where' }, agent.node),
          h('span', { className: 'quota-figures' }, t('正在读取', 'Reading'))))) : null,
      hidden.length ? h('section', null,
        h('button', { type: 'button', className: 'quota-fold', 'aria-expanded': showHidden, onClick: () => setShowHidden(!showHidden) },
          t(`${hidden.length} 个未显示`, `${hidden.length} not shown`), h(cn.Icon, { name: 'chev', size: 13 })),
        showHidden ? h(React.Fragment, null, h('ul', { className: 'quota-hidden' }, hidden.map((agent) => h('li', { key: agent.id },
          h(cn.ProviderMark, { provider: agent.provider, size: 14 }),
          h('div', null,
            h('span', null, agent.name, h('span', { className: 'quota-where' }, agent.node)),
            h('p', null, why(agent, readings[agent.id])))))),
          h(ui.Button, { small: true, className: 'quota-settings', onClick: () => { close(); cn.go({ view: 'agents', item: null }); } },
            t('打开 Agent 设置', 'Open Agent settings'))) : null) : null,
    );
  }

  cn.addTitlebarItem({ id: 'main', title: t('Agent 额度', 'Agent quotas'), icon: 'gauge', width: 560, render: Popover });
}
