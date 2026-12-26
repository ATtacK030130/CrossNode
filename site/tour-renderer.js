import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from '../packages/workbench/src/ui-icons.tsx';
import { t } from './i18n.js';

// Film seconds. Each frame is derived from a single playhead, including after a seek.
// No simulated click ever touches a button, the visitor's session, or the clipboard.
export const chapters = [0, 15, 22, 29];
export const duration = 42;
export const ramp = (x, a, b) => Math.max(0, Math.min(1, (x - a) / (b - a)));
export const smooth = (k) => k * k * k * (10 + k * (-15 + 6 * k));
export const type = (text, time, start, end) =>
  text.slice(0, Math.floor(text.length * ramp(time, start, end)));

export function sceneAt(s) {
  return s >= 37.5 ? 0 : chapters.findLastIndex((start) => start <= s);
}
export function mobileShowsChat(s) {
  return (s >= 0.4 && s < 3.25) || (s >= 5 && s < 8.5) || (s >= 15 && s < 16.8);
}
function caption(s) {
  if (s < 3.5)
    return t(
      'linux-us 上的 Claude 跨节点为 win-local 的手记绘制封面',
      'Claude on linux-us draws the cover in a project on win-local',
    );
  if (s < 5)
    return t('点选插画，把页面元素引用到对话', 'Pick the illustration to reference it in chat');
  if (s < 8.5)
    return t('直接补一句要求，正在进行的工作不会中断', 'Add a request mid-turn without interrupting the work');
  if (s < 11)
    return t(
      '预览随改动更新，倒影和帆船都动了起来',
      'The preview updates with reflections and a moving sailboat',
    );
  if (s < 15)
    return t(
      '切换夜景，检查月光和湖面的倒影',
      'Switch to night and check the moonlight on the lake',
    );
  if (s < 19)
    return t(
      '分屏协作，win-local 上的 Codex 接手主题偏好逻辑',
      'Codex on win-local takes theme preferences in the second pane',
    );
  if (s < 22) return t('运行测试，查看当前会话的上下文占用', 'Run tests and inspect context usage');
  if (s < 25.8)
    return t(
      'linux-us 上的 DeepSeek 在独立工作树核对窄屏布局',
      'DeepSeek on linux-us checks mobile layouts in a separate worktree',
    );
  if (s < 29) return t('两位成员的结果汇入讨论板', 'Both members report back to the Swarm board');
  if (s < 35)
    return t(
      '项目切到 linux-us，在远端启动开发服务',
      'Move to linux-us and start the dev server there',
    );
  if (s < 37.5)
    return t(
      '打开终端里的链接，把 linux-us:5173 转发到本机',
      'Open the terminal link to forward linux-us:5173 to this PC',
    );
  return t(
    '在本机任务浏览器里检查 linux-us 上的页面',
    'Review the linux-us site in the local task browser',
  );
}

// DOM updates follow the typing cadence. The moving pointer and the canvas draw
// on display frames without making the whole workbench re-render at display rate.
function createClock() {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ui = new Set(),
    painters = new Set();
  let snapshot,
    raf = 0,
    previous,
    inView = false,
    covered = false;
  // A still from the README opens at the corresponding point in the film.
  // Hold it there until the visitor clicks a control or resumes playback.
  const scene = location.hash === '#tour' && new URLSearchParams(location.search).get('scene');
  let time = scene === 'swarm' ? 25 : scene === 'ssh' ? 35 : scene === 'split' ? 19.8 : 0;
  let ambient = time;
  let status = time ? 'paused' : calm.matches ? 'manual' : 'playing';
  const frozen = () =>
    !inView ||
    covered ||
    document.hidden ||
    status === 'paused' ||
    status === 'scroll' ||
    (calm.matches && status === 'manual');
  function draw() {
    const stopped = frozen();
    const beat = status === 'playing' ? Math.floor(time * 15) / 15 : time;
    if (
      !snapshot ||
      snapshot.time !== beat ||
      snapshot.status !== status ||
      snapshot.frozen !== stopped ||
      snapshot.reduced !== calm.matches
    ) {
      snapshot = { time: beat, status, frozen: stopped, reduced: calm.matches };
      ui.forEach((fn) => fn());
    }
    painters.forEach((fn) => fn(time, ambient, status));
  }
  function requestTick() {
    if (!raf && (painters.size || status === 'playing') && !frozen())
      raf = requestAnimationFrame(tick);
  }
  function tick(now) {
    raf = 0;
    if (frozen()) return;
    const dt = previous === undefined ? 0 : Math.min(0.1, (now - previous) / 1000);
    previous = now;
    if (status === 'playing') {
      time = (time + dt) % duration;
      ambient = time;
    } else ambient += dt;
    draw();
    requestTick();
  }
  function sync() {
    cancelAnimationFrame(raf);
    raf = 0;
    previous = undefined;
    draw();
    requestTick();
  }
  draw();
  return {
    subscribe(fn) {
      ui.add(fn);
      return () => ui.delete(fn);
    },
    snapshot: () => snapshot,
    redraw: draw,
    paint(fn) {
      painters.add(fn);
      fn(time, ambient, status);
      requestTick();
      return () => {
        painters.delete(fn);
        if (!painters.size && status !== 'playing') {
          cancelAnimationFrame(raf);
          raf = 0;
          previous = undefined;
        }
      };
    },
    observe(stage) {
      const observer = new IntersectionObserver(
        ([entry]) => {
          inView = entry.isIntersecting && entry.intersectionRatio >= 0.16;
          sync();
        },
        { threshold: [0, 0.16] },
      );
      observer.observe(stage);
      const motion = () => {
        if (calm.matches && status === 'playing') status = 'paused';
        sync();
      };
      calm.addEventListener('change', motion);
      document.addEventListener('visibilitychange', sync);
      return () => {
        observer.disconnect();
        calm.removeEventListener('change', motion);
        document.removeEventListener('visibilitychange', sync);
        cancelAnimationFrame(raf);
      };
    },
    cover(value) {
      covered = value;
      sync();
    },
    seek(value, next = 'paused') {
      time = Math.min(duration, Math.max(0, value));
      ambient = time;
      status = next;
      sync();
    },
    set(next) {
      if (status === next) return;
      status = next;
      sync();
    },
  };
}

export function usePlayback(stage, covered) {
  const [clock] = useState(createClock);
  const frame = useSyncExternalStore(clock.subscribe, clock.snapshot);
  useEffect(() => clock.observe(stage.current), [clock, stage]);
  useLayoutEffect(() => clock.cover(covered), [clock, covered]);
  return { clock, ...frame, guided: frame.status !== 'manual' };
}

// Move on an arc between visible targets. Recompute anchors from the actual pane
// on every move, so the same cues work in narrow layouts, English, and zoom.
const moves = [
  [3.45, 4.68, '.cover', 0.59, 0.73],
  [6.86, 7.87, '.desktop > .sheet .send'],
  [9.87, 11, '.sunset'],
  [13.78, 15, '[data-tool="1"]'],
  [18.58, 19.54, '.peer .usage button'],
  [20.96, 22, '[data-tool="2"]'],
  [22.85, 23.78, '.worker-2', 0.63, 0.45],
  [25.22, 26.1, '.worker-0', 0.62, 0.45],
  [27.9, 29, '[data-tool="3"]'],
  [29.38, 30.25, '.terminal .seg button:last-child'],
  [36.32, 37.5, '.console button', 0.62, 0.58],
];

export function Pointer({ clock, stage }) {
  const arrow = useRef(null),
    pulse = useRef(null);
  useLayoutEffect(
    () =>
      clock.paint((s, _, state) => {
        const node = arrow.current,
          ring = pulse.current;
        const move =
          state === 'manual' ? null : moves.find(([start, end]) => s >= start && s < end + 0.5);
        if (!move) {
          node.hidden = true;
          ring.hidden = true;
          return;
        }
        const [start, end, selector, fx = 0.5, fy = 0.5] = move;
        // On a direct scene link the first paint may precede the parent ref.
        const dest = stage.current?.querySelector(selector)?.getBoundingClientRect();
        if (!dest?.width) {
          node.hidden = true;
          ring.hidden = true;
          return;
        }
        const panel = stage.current.getBoundingClientRect();
        const tx = dest.x - panel.x + dest.width * fx,
          ty = dest.y - panel.y + dest.height * fy;
        const k = smooth(ramp(s, start, end - 0.07));
        const dx = (tx > panel.width * 0.72 ? -1 : 1) * Math.min(panel.width * 0.27, 230);
        const dy = ty < panel.height * 0.42 ? 108 : -82;
        const x = tx + dx * (1 - k),
          y = ty + dy * (1 - k) - Math.sin(k * Math.PI) * 22;
        const press = ramp(s, end - 0.09, end) * (1 - ramp(s, end, end + 0.15));
        node.hidden = false;
        node.style.transform =
          'translate(' + x + 'px,' + y + 'px) scale(' + (1 - press * 0.18) + ')';
        node.style.opacity = ramp(s, start, start + 0.13) * (1 - ramp(s, end + 0.12, end + 0.42));
        ring.hidden = s < end;
        if (!ring.hidden) {
          const p = ramp(s, end, end + 0.46);
          ring.style.transform =
            'translate(' +
            tx +
            'px,' +
            ty +
            'px) scale(' +
            (0.42 + 1.65 * (1 - (1 - p) ** 3)) +
            ')';
          ring.style.opacity = 1 - p;
        }
      }),
    [clock, stage],
  );
  return (
    <>
      <span className="tap-wave" ref={pulse} hidden aria-hidden="true" />
      <span className="demo-pointer" ref={arrow} hidden aria-hidden="true">
        <svg width="24" height="29" viewBox="0 0 24 29">
          <path
            d="M2 1.6 21.6 15l-8 .9 4.52 9-4.7 2.25-4.5-9.14L2 24.4z"
            fill="#191817"
            stroke="#fff"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    </>
  );
}

function stamp(value) {
  return '0:' + String(Math.floor(value)).padStart(2, '0');
}

export function Player({ playback, hint, mode, begin }) {
  const { clock, time, status, guided } = playback;
  const playing = status === 'playing';
  const scroll = status === 'scroll';
  const label = playing
    ? t('暂停演示', 'Pause demo')
    : guided
      ? t('继续演示', 'Resume demo')
      : t('播放演示', 'Play demo');
  return (
    <div className="guide player">
      <div className="transport">
        <button
          className="play"
          aria-label={label}
          title={label}
          onClick={() => (guided ? clock.set(playing ? 'paused' : 'playing') : begin(mode))}
        >
          <Icon name={playing ? 'pause' : 'play'} size={15} />
        </button>
        <span className="stamp">
          {guided ? (
            <>
              <span className="play-label">
                {scroll
                  ? t('随滚动播放', 'Scroll tour')
                  : playing
                    ? t('自动演示', 'Auto demo')
                    : t('已暂停', 'Paused')}
              </span>
              {stamp(time)}
              <span>/ {stamp(duration)}</span>
            </>
          ) : (
            t('手动体验', 'Try it')
          )}
        </span>
      </div>
      <div className="film">
        <span className="meter">
          <span style={{ transform: 'scaleX(' + time / duration + ')' }} />
          {chapters.slice(1).map((n) => (
            <i key={n} style={{ left: (100 * n) / duration + '%' }} />
          ))}
        </span>
        <input
          aria-label={t('演示进度', 'Demo timeline')}
          type="range"
          min="0"
          max={duration}
          step=".1"
          value={time}
          aria-valuetext={stamp(time) + ' ' + caption(time)}
          onChange={(event) => clock.seek(+event.target.value)}
        />
      </div>
      <p>
        <i />
        {guided ? caption(time) : hint}
      </p>
      <button className="again" onClick={() => begin(0)} title={t('从头播放', 'Replay from start')}>
        <Icon name="rewind" size={16} />
        {t('重播', 'Replay')}
      </button>
    </div>
  );
}
