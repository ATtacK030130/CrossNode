import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { deckOrder } from './fan-hero.js';
import { Icon, Mark } from '../packages/workbench/src/ui-icons.tsx';
import { ProviderMark } from '../packages/workbench/src/ui-provider-mark.tsx';
import { memberCardArt } from '../packages/workbench/src/lib-member-card.ts';
import '../packages/workbench/src/styles-member-card.css';
import { useClaudeCard } from '../packages/workbench/src/member-card-claude.tsx';
import { useCodexCard } from '../packages/workbench/src/member-card-codex.tsx';
import { useDeepSeekCard } from '../packages/workbench/src/member-card-deepseek.tsx';
import { useAntigravityCard } from '../packages/workbench/src/member-card-antigravity.tsx';
import { useMinimaxCard } from '../packages/workbench/src/member-card-minimax.tsx';
import { useGrokCard } from '../packages/workbench/src/member-card-grok.tsx';
import { cast, media, t } from './i18n.js';

const themes = {
  claude: useClaudeCard,
  codex: useCodexCard,
  dsh: useDeepSeekCard,
  antigravity: useAntigravityCard,
  minimax: useMinimaxCard,
  grok: useGrokCard,
};
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export function Portrait({ member, state = 'working', play = true, frozen = false }) {
  const ref = useRef(null);
  const path = media(member.id) + '/' + state;
  useEffect(() => {
    const el = ref.current;
    if (!el || !play) return;
    let visible = false;
    function update() {
      if (visible && !frozen && !calm.matches && !document.hidden) {
        if (!el.hasAttribute('src')) el.src = path + '.mp4';
        el.play().catch(() => {}); // retain the supplied still in data saver mode
      } else el.pause();
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer.observe(el);
    document.addEventListener('visibilitychange', update);
    calm.addEventListener('change', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      calm.removeEventListener('change', update);
      el.pause();
    };
  }, [path, play, frozen]);
  if (!member.motif)
    return (
      <span className="portrait">
        <ProviderMark provider={member.id} size={33} />
      </span>
    );
  return play ? (
    <video
      key={path}
      ref={ref}
      className="portrait"
      poster={path + '.webp'}
      muted
      playsInline
      loop
      preload="none"
      aria-hidden="true"
    />
  ) : (
    <img className="portrait" src={path + '.webp'} alt="" fetchPriority="low" />
  );
}

// Same 16-degree tilt and 150/17 turnover spring as the desktop reveal.
// The website has no profile, project or start-conversation action.
function useCardMotion(back) {
  const ref = useRef(null);
  const target = useRef([0, 0, 0, 0]);
  const wake = useRef(() => {});
  useEffect(() => {
    const box = ref.current;
    const x = [0, 0, 0, 0],
      v = [0, 0, 0, 0];
    let frame = 0,
      previous = 0;
    function tick(now) {
      const aim = target.current;
      let left = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      while (left > 0) {
        const dt = Math.min(left, 1 / 240);
        left -= dt;
        for (let i = 0; i < 4; i++) {
          const [k, c] = i === 3 ? [150, 17] : [210, 21];
          v[i] += (k * (aim[i] - x[i]) - c * v[i]) * dt;
          x[i] += v[i] * dt;
        }
      }
      const done =
        calm.matches || x.every((n, i) => Math.abs(n - aim[i]) < 0.0005 && Math.abs(v[i]) < 0.01);
      if (done) {
        x.splice(0, 4, ...aim);
        v.fill(0);
      }
      const [u, w, active, turn] = x;
      const vars = {
        px: u,
        py: w,
        rx: -16 * w + 'deg',
        ry: 16 * u + 'deg',
        flip: 180 * turn + 'deg',
        engage: Math.max(0, Math.min(1, active)),
        lift: 1 + 0.03 * active + 0.05 * Math.sin(Math.PI * turn),
        mx: 30 + 20 * active + u * 50 + '%',
        my: 16 + 34 * active + w * 50 + '%',
        sx: -21 * u + 'px',
        sy: 20 - 16 * w + 'px',
      };
      for (const [key, value] of Object.entries(vars)) box.style.setProperty('--' + key, value);
      frame = done ? 0 : requestAnimationFrame(tick);
    }
    wake.current = () => {
      if (frame) return;
      previous = performance.now();
      frame = requestAnimationFrame(tick);
    };
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    target.current[3] = Number(back);
    wake.current();
  }, [back]);
  function move(x, y, active) {
    if (calm.matches && active) return;
    target.current.splice(0, 3, x, y, active);
    wake.current();
  }
  function tilt(e) {
    const r = ref.current.getBoundingClientRect();
    move((2 * (e.clientX - r.left)) / r.width - 1, (2 * (e.clientY - r.top)) / r.height - 1, 1);
  }
  const reset = () => move(0, 0, 0);
  return {
    ref,
    onPointerMove: tilt,
    onPointerLeave: reset,
    onPointerCancel: reset,
    onBlur: reset,
    onPointerUp: (e) => {
      if (e.pointerType !== 'mouse') reset();
    },
  };
}

// A keyed mount keeps each provider's hooks and edition state local to that print.
function Collectible({ index }) {
  const member = cast[index];
  const art = memberCardArt(member.id);
  const useTheme = themes[member.id];
  const slots = useTheme({ art, number3: String(index + 1).padStart(3, '0') });
  const [back, flip] = useState(false);
  const motion = useCardMotion(back);
  return (
    <div className="mcard-overlay showcase" data-state="open" data-member={art.theme}>
      <button
        className="mcard-box"
        data-side={back ? 'back' : 'front'}
        style={slots.style}
        aria-label={t('翻转 {0} 档案卡', 'Flip {0} card', [member.label])}
        aria-pressed={back}
        {...motion}
        onClick={() => flip((b) => !b)}
      >
        <div className="mcard-shadow" />
        <div className="mcard-tilt" aria-hidden="true">
          <div className="mcard-face mcard-front">
            <div className="mcard-art">
              <img className="mcard-art-img" src={art.src} alt="" draggable="false" />
              <div className="mcard-layer mcard-art-shade" />
              <div className="mcard-layer mcard-foil" />
              <div
                className="mcard-layer mcard-sparkle"
                style={{ backgroundImage: 'url(' + slots.sparkle + ')' }}
              />
            </div>
            <div className="mcard-layer mcard-frame-foil" />
            <div className="mcard-layer mcard-sheen" />
            <div className="mcard-layer mcard-glare" />
          </div>
          <div className="mcard-float mcard-hdr">
            <div className="mcard-hdr-brand">
              {slots.mark}
              <span>{art.house}</span>
            </div>
            <div className="mcard-hdr-no">{slots.corner}</div>
          </div>
          <div className="mcard-float mcard-panel">
            <div className="mcard-title-row">
              <span className="mcard-title">{art.title}</span>
              <span className="mcard-by">{art.maker}</span>
            </div>
            <div className="mcard-tag">{slots.tagline}</div>
            {slots.details}
            <span className="mcard-start">
              {slots.startLead}
              <span className="mcard-start-text">{t('翻到背面', 'Turn card over')}</span>
              <span className="mcard-send">{slots.sendIcon}</span>
            </span>
          </div>
          {slots.emblem}
          <div className="mcard-face mcard-back">
            {slots.back}
            <div className="mcard-layer mcard-back-sheen" />
            <div className="mcard-layer mcard-back-glare" />
          </div>
          {slots.backEmblem}
        </div>
      </button>
      <div className="mcard-caption">
        {slots.caption || (
          <span className="edition">
            <ProviderMark provider="claude" size={24} />
            Ginkgo Edition
          </span>
        )}
      </div>
    </div>
  );
}

export function CardDialog({ index, select }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const step = (n) =>
    select(deckOrder[(deckOrder.indexOf(index) + n + deckOrder.length) % deckOrder.length]);
  return (
    <dialog
      className="viewer"
      ref={ref}
      data-art={cast[index].id}
      onCancel={() => select(null)}
      aria-label={t('成员档案卡', 'Member cards')}
      onClick={(e) => {
        if (e.target === ref.current) select(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') step(-1);
        if (e.key === 'ArrowRight') step(1);
      }}
    >
      <div className="viewer-title">
        <Mark size={24} /> Crossnode <span> / {cast[index].name}</span>
      </div>
      <button className="icon close" aria-label={t('关闭', 'Close')} onClick={() => select(null)}>
        <Icon name="close" size={21} />
      </button>
      <div className="viewer-main">
        <button className="icon" aria-label={t('上一张', 'Previous card')} onClick={() => step(-1)}>
          <Icon name="back" />
        </button>
        <Collectible key={index} index={index} />
        <button className="icon" aria-label={t('下一张', 'Next card')} onClick={() => step(1)}>
          <Icon name="back" style={{ rotate: '180deg' }} />
        </button>
      </div>
      <p>
        {t(
          '移动指针查看闪光，点击卡片翻面。',
          'Move to catch the light. Click the card to turn it over.',
        )}
      </p>
    </dialog>
  );
}

// One equal interval per member in the document's own scroll range. A flick
// can cross multiple intervals, so deal the intervening cards in order while
// the gallery is visible. Reversing or clicking retargets immediately.
function useCollectionScroll() {
  const section = useRef(null);
  const go = useRef(null);
  const [print, setPrint] = useState({ index: 0, previous: null, key: 0 });
  const [celebrate, setCelebrate] = useState(false);

  useLayoutEffect(() => {
    const root = section.current;
    const stage = root.querySelector('.collection-stage');
    const strips = [...root.querySelectorAll('.member-meter i')];
    let active = 0,
      frame = 0,
      last = 0,
      direction = 0,
      inset,
      step;
    function show(index, animate) {
      if (index === active) return;
      active = index;
      setCelebrate(false);
      setPrint((old) => ({
        index,
        previous: animate && !calm.matches ? old.index : null,
        key: old.key + 1,
      }));
    }
    function paint(now) {
      frame = 0;
      const rect = root.getBoundingClientRect();
      const units = Math.max(0, Math.min(cast.length, (inset - rect.top) / step));
      const target = Math.min(cast.length - 1, Math.floor(units));
      const sign = Math.sign(target - active);
      if (sign) {
        if (calm.matches || rect.bottom <= 0 || rect.top >= innerHeight) {
          show(target, false);
        } else if (sign !== direction || now - last >= 520) {
          show(active + sign, true);
          last = now;
          direction = sign;
        }
      }
      for (let i = 0; i < strips.length; i++) {
        // Fill each stop as the reader moves through its card.
        const fill = i < active ? 1 : i === active ? Math.min(1, Math.max(0.1, units - i)) : 0;
        strips[i].style.transform = 'scaleX(' + fill + ')';
      }
      if (active !== target) request();
    }
    function request() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function measure() {
      inset = parseFloat(getComputedStyle(stage).top);
      step = (root.offsetHeight - stage.offsetHeight) / cast.length;
      request();
    }
    go.current = (index, animate = true) => {
      // Map an explicit selection back to the same band, so the next scroll
      // continues here and does not undo a manual pick.
      const delta = root.getBoundingClientRect().top - inset + (index + 0.5) * step;
      show(index, animate);
      direction = 0;
      window.scrollBy({ top: delta, behavior: 'instant' });
      request();
    };
    // README links land in the chosen member's scroll band. The next scroll
    // or roster click continues from that member, with no extra scroll lock.
    function linkedMember() {
      const index = cast.findIndex((m) => location.hash === '#card-' + m.label.toLowerCase());
      if (index >= 0) go.current(index, false);
    }
    function motionChanged() {
      if (calm.matches) setPrint((old) => ({ ...old, previous: null }));
      request();
    }
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(stage);
    measure();
    linkedMember();
    window.addEventListener('hashchange', linkedMember);
    window.addEventListener('scroll', request, { passive: true });
    window.addEventListener('resize', measure);
    calm.addEventListener('change', motionChanged);
    return () => {
      observer.disconnect();
      window.removeEventListener('hashchange', linkedMember);
      window.removeEventListener('scroll', request);
      window.removeEventListener('resize', measure);
      calm.removeEventListener('change', motionChanged);
      cancelAnimationFrame(frame);
    };
  }, []);
  function finish(key) {
    setPrint((old) => (old.key === key ? { ...old, previous: null } : old));
  }
  return { section, print, finish, celebrate, setCelebrate, select: (i) => go.current(i) };
}

export function Collection({ open }) {
  const { section, print, finish, celebrate, setCelebrate, select } = useCollectionScroll();
  const { index, previous, key: printKey } = print;
  const member = cast[index];
  const changing = previous !== null;
  const twoDigits = (n) => String(n).padStart(2, '0');
  return (
    <section
      id="cards"
      ref={section}
      data-art={member.id}
      className="collection"
      style={{ '--steps': cast.length }}
      aria-labelledby="collection-title"
    >
      <div className="collection-stage">
        <div className="wrap duo">
          <div className="casting">
            <h2 id="collection-title">{t('认识你的搭档', 'Meet your crew')}</h2>
            <p>
              {t(
                '和你一起写代码，也和你一起庆祝。点头像选择搭档，点卡片翻看背面。目前 6 位成员有动态档案卡，ZCode 和 Pi 暂用原生标识。',
                'Watch your agents work and celebrate. Pick a member or click the card to turn it over. Six members have animated cards so far; ZCode and Pi use their native marks for now.',
              )}
            </p>
            <div className="member-progress">
              <span
                className="member-count"
                role="status"
                aria-label={member.label}
                aria-live="polite"
                aria-atomic="true"
              >
                <span className="current-member">
                  {member.label} · {t(...member.motif)}
                </span>
                <strong>{twoDigits(index + 1)}</strong> / {twoDigits(cast.length)}
              </span>
              <span className="member-meter" aria-hidden="true">
                {cast.map((m) => (
                  <span key={m.id}>
                    <i />
                  </span>
                ))}
              </span>
              <span className="scroll-hint">
                <Icon name="arrowDown" size={14} />
                {t('滚动切换', 'Scroll through')}
              </span>
            </div>
            <div className="roster" role="group" aria-label={t('选择成员', 'Select a member')}>
              {cast.map((m, i) => (
                <button
                  key={m.id}
                  aria-pressed={i === index}
                  aria-label={m.label + ' · ' + t(...m.motif)}
                  onClick={() => select(i)}
                >
                  <Portrait
                    member={m}
                    play={index === i}
                    state={index === i && celebrate ? 'milestone-a' : 'working'}
                  />
                  <span>
                    {m.label}
                    <small>{t(...m.motif)}</small>
                  </span>
                </button>
              ))}
            </div>
            <div className="state-row">
              <button className="button" onClick={() => setCelebrate(!celebrate)}>
                <Icon name={celebrate ? 'terminal' : 'flag'} />
                {celebrate
                  ? t('回到工作状态', 'Back to work')
                  : t('播放庆祝动画', 'Play celebration')}
              </button>
              <button className="textlink" onClick={() => open(index)}>
                <Icon name="expand" size={16} />
                {t('放大档案卡', 'Full screen')}
              </button>
            </div>
          </div>
          <div className="card-stage" data-direction={changing && previous > index ? 'up' : 'down'}>
            {changing && (
              <div
                className="card-layer departing"
                key={printKey - 1}
                inert
                aria-hidden="true"
                onAnimationEnd={(event) => {
                  if (event.target === event.currentTarget && event.animationName === 'file-card')
                    finish(printKey);
                }}
              >
                <Collectible index={previous} />
              </div>
            )}
            <div className={changing ? 'card-layer arriving' : 'card-layer'} key={printKey}>
              <Collectible index={index} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
