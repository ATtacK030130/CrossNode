import { useLayoutEffect, useRef } from 'react';
import { Icon } from '../packages/workbench/src/ui-icons.tsx';
import { ProviderMark } from '../packages/workbench/src/ui-provider-mark.tsx';
import { memberCardArt } from '../packages/workbench/src/lib-member-card.ts';
import { cast, t } from './i18n.js';

export const deckOrder = [5, 4, 0, 1, 3, 2];
const clamp = (x) => Math.min(1, Math.max(0, x));
const ease = (t) => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;

// The two marks ride the same engraved curves on the way in and out.
function Meridians() {
  return (
    <svg className="meridians" viewBox="0 0 1600 820" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <path id="spark" d="M0 -15Q1 -2 13 0Q1 2 0 15Q-1 2 -13 0Q-1 -2 0 -15Z" />
        <linearGradient id="arch-ink">
          <stop stopColor="var(--persimmon)" />
          <stop offset=".5" stopColor="#c79261" />
          <stop offset="1" stopColor="var(--plum)" />
        </linearGradient>
        <linearGradient id="paper-fade">
          <stop stopColor="white" stopOpacity=".3" />
          <stop offset=".16" stopColor="white" />
          <stop offset=".31" stopColor="white" stopOpacity=".62" />
          <stop offset=".39" stopColor="white" stopOpacity="0" />
          <stop offset=".61" stopColor="white" stopOpacity="0" />
          <stop offset=".69" stopColor="white" stopOpacity=".62" />
          <stop offset=".84" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity=".3" />
        </linearGradient>
        <mask id="arch-fade">
          <rect width="1600" height="820" fill="url(#paper-fade)" />
        </mask>
      </defs>
      <g mask="url(#arch-fade)" fill="none" stroke="url(#arch-ink)">
        <path d="M-120 754Q800 -489 1720 754" opacity=".25" />
        <path
          d="M-160 722Q800 -532 1760 722"
          opacity=".38"
          strokeDasharray="2 8"
          strokeWidth="1.5"
        />
        <path d="M-100 328Q800 920 1700 328" opacity=".18" />
        <path id="west-arc" d="M-68 589Q180 156 612 63" stroke="var(--persimmon)" opacity=".31" />
        <path id="east-arc" d="M1668 589Q1420 156 988 63" stroke="var(--plum)" opacity=".31" />
      </g>
      {[
        ['west', -1],
        ['east', 1],
      ].map(([side, d]) => (
        <g key={side} fill={d < 0 ? 'var(--persimmon)' : 'var(--plum)'}>
          <g data-path={side + '-arc'}>
            <circle
              r="13"
              fill="var(--paper)"
              fillOpacity=".75"
              stroke="currentColor"
              strokeOpacity=".12"
            />
            <circle r="5.5" />
          </g>
          <use href="#spark" x={800 + d * 366} y={d < 0 ? 183 : 234} />
          <use
            href="#spark"
            transform={'translate(' + (800 + d * 611) + ' ' + (d < 0 ? 297 : 264) + ') scale(.6)'}
          />
          <circle cx={800 + d * 489} cy={d < 0 ? 132 : 122} r="2.8" />
          <circle cx={800 + d * 560} cy="370" r="3.8" />
          <circle cx={800 + d * 309} cy="308" r="2.5" />
        </g>
      ))}
    </svg>
  );
}

function useFan(root) {
  useLayoutEffect(() => {
    const wrap = root.current;
    const stage = wrap.querySelector('.hero-stage');
    const cards = [...stage.querySelectorAll('.print')];
    const copy = stage.querySelector('.headline');
    const links = stage.querySelector('.download-cluster');
    const art = stage.querySelector('.meridians');
    const paths = [...art.querySelectorAll('[data-path]')].map((node) => {
      const path = art.querySelector('#' + node.dataset.path);
      return { node, path, length: path.getTotalLength() };
    });
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const started = performance.now();
    let intro = !reduced.matches && scrollY < 5 && !location.hash;
    let frame = 0,
      geometry;
    function measure() {
      const w = stage.clientWidth,
        h = stage.clientHeight;
      const portrait = w <= 720 || w / h < 0.96;
      const small = w <= 570;
      stage.dataset.layout = portrait ? 'portrait' : 'landscape';
      const titleH = copy.offsetHeight;
      const ctaH = links.offsetHeight;
      const groupH = titleH + ctaH;
      const gap = Math.min(h * 0.041, 43);
      const width = portrait
        ? Math.min(w * (small ? 0.211 : 0.195), (h - groupH - 110) / 2.52, 221)
        : Math.min(w * 0.173, (h - groupH - gap - 82) / 1.81, 292);
      const top = portrait
        ? Math.max(15, Math.min(h * 0.109, (h - groupH - width * 2.45 - 79) * 0.28))
        : Math.max(14, (h - groupH - gap - width * 1.81 - 68) * 0.5);
      const linksY = portrait
        ? h - ctaH - Math.min(134, Math.max(68, (h - groupH - width * 2.4) * 0.3))
        : top + titleH;
      const y = portrait
        ? (top + titleH + linksY) * 0.5 - width * 0.21
        : top + groupH + gap + width * 0.744;
      const maxReach = Math.min(w / 2 - width * (portrait ? 0.896 : 0.87), width * 2.83);
      const fromReach = Math.min(
        maxReach * (portrait ? (w < 365 ? 0.95 : 0.91) : 0.73),
        width * 1.73,
      );
      const headLift = Math.min(top - 12, h * 0.022);
      geometry = {
        h,
        portrait,
        small,
        titleH,
        ctaH,
        width,
        y,
        maxReach,
        fromReach,
        headLift,
        run: wrap.offsetHeight - h,
        offset: parseFloat(getComputedStyle(stage).top) || 0,
      };
      links.style.top = linksY + 'px';
      stage.style.setProperty('--card-w', width + 'px');
      copy.style.top = top + 'px';
      draw(performance.now());
    }
    function draw(now) {
      if (!geometry) return;
      const {
        h,
        portrait,
        small,
        titleH,
        ctaH,
        width,
        y,
        maxReach,
        fromReach,
        headLift,
        run,
        offset,
      } = geometry;
      const box = wrap.getBoundingClientRect();
      const scroll = reduced.matches ? 0.66 : ease(clamp((offset - box.top) / Math.max(1, run)));
      if (reduced.matches || scroll > 0.012 || now - started >= 1100) intro = false;
      const reveal = intro ? 1 - (1 - clamp((now - started) / 1050)) ** 3.1 : 1;
      const p = reduced.matches ? 0 : scroll;
      // Keep the faces of the two overlapping neighbours in the exposed artwork.
      const overlap = portrait ? 1 : clamp((2.55 - mix(fromReach, maxReach, scroll) / width) / 0.9);
      const endAngle = portrait
        ? small
          ? 62
          : 42
        : mix(30, 23, clamp((maxReach / width - 2.1) / 0.74));
      const angle = (mix(portrait ? (small ? 36 : 23) : 13, endAngle, scroll) * Math.PI) / 180;
      const reach = mix(fromReach, maxReach, scroll);
      const radius = reach / Math.sin(angle);
      const lift = portrait ? headLift * 0.55 : headLift + (titleH + ctaH) * 0.16 + 10;
      const center = y - lift * p;
      copy.style.transform =
        'translateY(' + -headLift * p + 'px) scale(' + (1 - (portrait ? 0.06 : 0.16) * p) + ')';
      links.style.transform = portrait
        ? 'translateY(' + p * 9 + 'px)'
        : 'translateY(' + (-headLift - titleH * 0.16) * p + 'px) scale(' + (1 - 0.16 * p) + ')';
      art.style.transform = 'translateY(' + -h * 0.07 * p + 'px) scale(' + (1 + 0.08 * p) + ')';
      for (const { path, node, length } of paths) {
        const pos = path.getPointAtLength(length * (0.71 - 0.53 * p));
        node.setAttribute('transform', 'translate(' + pos.x + ' ' + pos.y + ')');
      }
      cards.forEach((card, i) => {
        const u = (i - 2.5) / 2.5;
        const a = angle * u * (0.13 + 0.87 * reveal);
        const x = radius * Math.sin(a);
        const dy = radius * (1 - Math.cos(a));
        const tilt = (a * 180) / Math.PI;
        const cy = center + dy + (1 - reveal) * width * 0.24;
        // Positions are absolute functions of scroll, never integrated deltas.
        card.style.transform =
          'translate(' +
          x.toFixed(2) +
          'px,' +
          cy.toFixed(2) +
          'px) rotate(' +
          tilt.toFixed(2) +
          'deg)';
        if (!intro) card.removeAttribute('data-aimed');
        card.style.setProperty('--counter', -tilt * 0.74 + 'deg');
        if (i === 1 || i === 4) card.style.setProperty('--crop', overlap);
        const shine = p * 2.25 - i * 0.22;
        card.style.setProperty('--shine', clamp(1 - Math.abs(shine - 0.57) * 2.5) * 0.74);
        card.style.setProperty('--glint', -135 + clamp(shine) * 285 + '%');
      });
      stage.style.setProperty('--spread', p);
      if (intro) schedule();
    }
    function schedule() {
      if (!frame)
        frame = requestAnimationFrame((now) => {
          frame = 0;
          draw(now);
        });
    }
    function onScroll() {
      const r = wrap.getBoundingClientRect();
      if (r.top <= innerHeight && r.bottom >= 0) schedule();
    }
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    observer.observe(copy);
    observer.observe(links);
    observer.observe(wrap);
    measure();
    addEventListener('scroll', onScroll, { passive: true });
    reduced.addEventListener('change', measure);
    return () => {
      observer.disconnect();
      removeEventListener('scroll', onScroll);
      reduced.removeEventListener('change', measure);
      cancelAnimationFrame(frame);
    };
  }, [root]);
}

export function FanHero({ children, open }) {
  const root = useRef(null);
  useFan(root);
  function shine(e) {
    if (e.pointerType === 'touch') return;
    e.currentTarget.setAttribute('data-aimed', '');
    const el = e.currentTarget,
      r = el.getBoundingClientRect();
    el.style.setProperty('--px', (e.clientX - r.left) / r.width);
    el.style.setProperty('--py', (e.clientY - r.top) / r.height);
  }
  return (
    <section ref={root} className="hero" id="hero" aria-label="Crossnode">
      <div className="hero-stage">
        <Meridians />
        {children}
        <div className="fan" role="group" aria-label={t('成员档案卡', 'Member cards')}>
          {deckOrder.map((index, i) => {
            const m = cast[index];
            return (
              <button
                key={m.id}
                className="print"
                data-art={m.id}
                data-side={i < 3 ? 'left' : 'right'}
                data-layer={Math.min(i, 5 - i)}
                aria-label={t('查看 {0} 档案卡', 'Open {0} card', [m.label])}
                onPointerMove={shine}
                onPointerLeave={(e) => e.currentTarget.removeAttribute('data-aimed')}
                onClick={() => open(index)}
              >
                <span className="stock">
                  <img
                    draggable="false"
                    src={memberCardArt(m.id).src}
                    alt=""
                    fetchPriority={i === 2 || i === 3 ? 'high' : 'auto'}
                  />
                  <span className="print-brand">
                    <ProviderMark provider={m.id} size={21} />
                  </span>
                  <span className="print-name">{m.label}</span>
                  <span className="foil-streak" />
                  <span className="varnish" />
                </span>
              </button>
            );
          })}
        </div>
        <a className="fan-guide" href="#tour">
          <span className="scroll-track">
            <i />
          </span>
          <span>{t('滚动探索工作台', 'Scroll to explore')}</span>
          <Icon name="arrowDown" size={15} />
        </a>
      </div>
    </section>
  );
}
