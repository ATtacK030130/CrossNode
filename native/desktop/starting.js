// No project data, IPC or external resources in the early document.
//
// The emblem is drawn exactly where the workbench boot shell (ui-boot-stage.tsx,
// styles-boot-stage.css) will draw it: centred in the main pane right of the
// 248px rail and below the 40px titlebar, inside the same 64px tile. Keep the
// numbers here in step with those files so the handoff does not move it.
((dark) => {
  if (window.top !== window || location.href !== 'about:blank') return;
  const PERIOD = 1900;
  const GLIDE = 1550;
  const c = dark
    ? { bg: '#0a0a0a', paper: '#111111', tile: '#171717', line: '#232323', ink: '#ededed', ink2: '#adadad',
        persimmon: '#d97757', plum: '#a993e6', halo: [217, 119, 87, 169, 147, 230, 0.2],
        shadow: '0 1px 0 rgb(255 255 255 / 0.05) inset, 0 16px 36px -18px rgb(0 0 0 / 0.75)' }
    : { bg: '#f0eee6', paper: '#faf9f5', tile: '#faf9f5', line: '#e2dfd5', ink: '#141413', ink2: '#4d4c48',
        persimmon: '#c96442', plum: '#7c5cc4', halo: [201, 100, 66, 124, 92, 196, 0.14],
        shadow: '0 1px 0 rgb(250 249 245 / 0.8) inset, 0 10px 28px -18px rgb(0 0 0 / 0.22)' };
  const [r1, g1, b1, r2, g2, b2, a] = c.halo;
  const zh = /^zh/i.test(navigator.language || '');
  const css = `
#cn-start{position:fixed;left:0;right:0;bottom:0;top:0;display:grid;grid-template-columns:248px minmax(0,1fr);
  grid-template-rows:40px minmax(0,1fr);background:${c.bg};user-select:none;-webkit-user-select:none;cursor:default}
#cn-start .t{grid-column:1/-1;border-bottom:1px solid ${c.line};box-sizing:border-box}
#cn-start .r{border-right:1px solid ${c.line};box-sizing:border-box}
#cn-start .m{display:grid;place-items:center;min-height:0;padding:40px 24px 56px;box-sizing:border-box;background:${c.paper}}
#cn-start .i{display:flex;flex-direction:column;align-items:center;gap:14px;max-width:280px;text-align:center;
  opacity:0;transform:scale(.985);transition:opacity .2s cubic-bezier(.2,.7,.2,1),transform .28s cubic-bezier(.2,.7,.2,1)}
#cn-start[data-ready] .i{opacity:1;transform:none}
#cn-start .e{position:relative;display:grid;place-items:center;width:64px;height:64px;border-radius:18px;
  border:1px solid ${c.line};background:${c.tile};box-shadow:${c.shadow};box-sizing:border-box}
#cn-start .h{position:absolute;inset:-14px;border-radius:26px;filter:blur(8px);pointer-events:none;
  background:radial-gradient(circle at 30% 65%,rgb(${r1} ${g1} ${b1} / ${a}),transparent 62%),
    radial-gradient(circle at 72% 34%,rgb(${r2} ${g2} ${b2} / ${a}),transparent 62%)}
#cn-start svg{position:relative;z-index:1;overflow:visible}
#cn-start .na,#cn-start .nb{transform-box:fill-box;transform-origin:center}
#cn-start p{margin:0;color:${c.ink2};font:500 13.5px/1.45 "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;
  letter-spacing:-.005em}
#cn-start .k{position:relative;width:132px;height:2px;overflow:hidden;border-radius:999px;background:${c.line}}
#cn-start .b{position:absolute;top:0;bottom:0;left:0;width:44%;border-radius:999px;
  background:linear-gradient(90deg,${c.persimmon},${c.plum});transform:translateX(-110%)}
@media (max-width:820px){#cn-start{grid-template-columns:minmax(0,1fr)}#cn-start .r{display:none}}
@media (prefers-reduced-motion:no-preference){
  #cn-start .na{animation:cn-node ${PERIOD}ms ease-in-out var(--p) infinite}
  #cn-start .nb{animation:cn-node ${PERIOD}ms ease-in-out calc(var(--p) + ${PERIOD / 2}ms) infinite}
  #cn-start .bt{animation:cn-baton ${PERIOD}ms ease-in-out var(--p) infinite}
  #cn-start .b{animation:cn-glide ${GLIDE}ms cubic-bezier(.45,.05,.25,1) var(--g) infinite}}
@media (prefers-reduced-motion:reduce){#cn-start .i{transition:none}#cn-start .b{width:38%;transform:translateX(80%);opacity:.75}}
@keyframes cn-node{0%,100%{transform:scale(1);opacity:.88}50%{transform:scale(1.07);opacity:1}}
@keyframes cn-baton{0%,100%{opacity:.78}50%{opacity:1}}
@keyframes cn-glide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}`;

  // Until the Owner page loads, the window keeps its system caption. The
  // workbench then removes it and its client area starts at the window's top
  // edge. Lay out against that final client area so nothing shifts at handoff.
  function captionOffset() {
    const sides = Math.max(0, window.outerWidth - window.innerWidth);
    const vertical = Math.max(0, window.outerHeight - window.innerHeight);
    // Maximized windows push their frame off screen on every side.
    const maximized = window.innerWidth >= screen.availWidth - 1;
    const offset = vertical - (maximized ? sides : sides / 2);
    return offset > 0 && offset < 96 ? Math.round(offset) : 0;
  }

  function paint() {
    if (location.href !== 'about:blank' || !document.body || document.getElementById('cn-start')) return;
    document.documentElement.style.background = c.bg;
    const style = document.createElement('style');
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
    const stage = document.createElement('div');
    stage.id = 'cn-start';
    stage.setAttribute('role', 'status');
    stage.setAttribute('aria-live', 'polite');
    // The boot shell derives its pulse from the same clock, so it picks up in phase.
    const now = Date.now();
    stage.style.setProperty('--p', `-${now % PERIOD}ms`);
    stage.style.setProperty('--g', `-${now % GLIDE}ms`);
    stage.innerHTML = `<div class="t"></div><div class="r"></div><div class="m"><div class="i">
      <div class="e" aria-hidden="true"><span class="h"></span><svg width="40" height="40" viewBox="0 0 32 32">
        <g class="na"><circle cx="9" cy="20" r="6" fill="${c.persimmon}"/>
          <circle cx="7.4" cy="19" r="1.1" fill="#2a211a"/><circle cx="10.6" cy="19" r="1.1" fill="#2a211a"/></g>
        <circle class="nb" cx="23" cy="12" r="6" fill="${c.plum}"/>
        <rect class="bt" x="11" y="14.2" width="10" height="3.6" rx="1.8" fill="${c.ink}" transform="rotate(-34 16 16)"/>
      </svg></div><p>${zh ? '正在启动' : 'Starting'}</p><div class="k" aria-hidden="true"><span class="b"></span></div>
    </div></div>`;
    document.body.appendChild(stage);

    // The hidden window is created at its builder size and only then resized
    // and shown. A frame rendered before that would put the emblem off centre,
    // so reveal it once the viewport has held still for a few visible frames.
    let width = -1, height = -1, still = 0;
    const settle = () => {
      if (!stage.isConnected || location.href !== 'about:blank') return;
      const offset = captionOffset();
      if (window.innerWidth === width && window.innerHeight === height && document.visibilityState === 'visible') {
        still += 1;
      } else {
        width = window.innerWidth;
        height = window.innerHeight;
        still = 0;
      }
      stage.style.top = offset ? `-${offset}px` : '0';
      if (still >= 3) stage.setAttribute('data-ready', '');
      else requestAnimationFrame(settle);
    };
    stage.style.top = `-${captionOffset()}px`;
    requestAnimationFrame(settle);
    // Later resizes (maximize, display change) keep the caption offset in step.
    window.addEventListener('resize', () => { stage.style.top = `-${captionOffset()}px`; });
  }
  if (document.body) paint();
  else document.addEventListener('DOMContentLoaded', paint, {once: true});
})(__CROSSNODE_DARK__);
