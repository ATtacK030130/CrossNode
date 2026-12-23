// No project data, IPC or external resources in the early document.
//
// The emblem is drawn exactly where the workbench boot shell (ui-boot-stage.tsx,
// styles-boot-stage.css) will draw it: centred in the main pane right of the
// 248px rail and below the 40px titlebar, inside the same 64px tile. Keep the
// numbers here in step with those files so the handoff does not move it.
//
// The argument comes from startup_look.rs: the theme, palette, sidebar state and
// language saved by the previous run, and whether that run is still closing.
(({dark, classic, railOpen, locale, waiting, page}) => {
  if (window.top !== window || location.href !== 'about:blank') return;
  const PERIOD = 1900;
  const GLIDE = 1550;
  const c = dark
    ? { bg: '#0a0a0a', paper: '#111111', tile: '#171717', line: '#232323', ink: '#ededed', ink2: '#adadad', ink3: '#8c8c88', brick: '#f0625f',
        persimmon: '#d97757', plum: '#a993e6', halo: [217, 119, 87, 169, 147, 230, 0.2],
        shadow: '0 1px 0 rgb(255 255 255 / 0.05) inset, 0 16px 36px -18px rgb(0 0 0 / 0.75)' }
    : { ...(classic
          ? { bg: '#f7f7f5', paper: '#ffffff', tile: '#ffffff', line: '#e6e6e2', ink: '#0d0d0d', ink2: '#4f4f4c', ink3: '#696964' }
          : { bg: '#f0eee6', paper: '#faf9f5', tile: '#faf9f5', line: '#e2dfd5', ink: '#141413', ink2: '#4d4c48', ink3: '#696862' }), brick: '#d0393e',
        persimmon: '#c96442', plum: '#7c5cc4', halo: [201, 100, 66, 124, 92, 196, 0.14],
        shadow: `0 1px 0 rgb(${classic ? '255 255 255' : '250 249 245'} / 0.8) inset, 0 10px 28px -18px rgb(0 0 0 / 0.22)` };
  const [r1, g1, b1, r2, g2, b2, a] = c.halo;
  const system = navigator.language || '';
  const words = {
    'zh-CN': { waiting: '正在结束上次运行', waitingSlow: '上次运行还在收尾，请稍候',
      starting: '正在启动', startingSlow: '启动比平时慢，请稍候' },
    'zh-TW': { waiting: '正在結束上次執行', waitingSlow: '上次執行還在收尾，請稍候',
      starting: '正在啟動', startingSlow: '啟動比平時慢，請稍候' },
    en: { waiting: 'Closing the last session', waitingSlow: 'The last session is still closing',
      starting: 'Starting', startingSlow: 'Starting is taking longer than usual' },
  }[locale || (/^zh-(tw|hk|mo|hant)/i.test(system) ? 'zh-TW' : /^zh/i.test(system) ? 'zh-CN' : 'en')];
  // Past this, a silent splash looks stuck. Ordinary launches never reach it.
  const SLOW = 6000;
  const css = `
#cn-start{position:fixed;left:0;right:0;bottom:0;top:0;display:grid;grid-template-columns:${railOpen ? '248px ' : ''}minmax(0,1fr);
  grid-template-rows:40px minmax(0,1fr);background:${c.bg};user-select:none;-webkit-user-select:none;cursor:default}
#cn-start .t{grid-column:1/-1;display:flex;align-items:center;gap:3px;padding:0 8px 0 12px;border-bottom:1px solid ${c.line};box-sizing:border-box}
#cn-start .t>svg{margin-right:auto}
#cn-start .w{display:flex;align-items:center;justify-content:center;width:28px;height:26px;border-radius:7px;box-sizing:border-box;color:${c.ink3}}
#cn-start .w:hover{background:${c.line};color:${c.ink}}
#cn-start .w[data-action=close]:hover{background:${c.brick};color:#fff}
#cn-start .w svg{fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round}
#cn-start .re,#cn-start[data-maximized] .mx{display:none}
#cn-start[data-maximized] .re{display:block}
#cn-start .r{border-right:1px solid ${c.line};box-sizing:border-box${railOpen ? '' : ';display:none'}}
#cn-start .m{display:grid;place-items:center;min-height:0;padding:40px 24px 56px;box-sizing:border-box;background:${c.paper}}
#cn-start .i{display:flex;flex-direction:column;align-items:center;gap:14px;max-width:280px;text-align:center;visibility:hidden}
#cn-start[data-ready] .i{visibility:visible}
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
@media (prefers-reduced-motion:reduce){#cn-start .b{width:38%;transform:translateX(80%);opacity:.75}}
@keyframes cn-node{0%,100%{transform:scale(1);opacity:.88}50%{transform:scale(1.07);opacity:1}}
@keyframes cn-baton{0%,100%{opacity:.78}50%{opacity:1}}
@keyframes cn-glide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}`;

  // The window has no system caption at any point, so nothing moves when the
  // workbench takes over. splash.rs serves these; never ask through a navigation,
  // it would cancel the workbench load that may already be under way.
  const ask = (action) => window.chrome.webview.postMessage('crossnode-start:' + action);
  // Same glyphs as ui-titlebar.tsx and the boot shell.
  const glyph = (kind, shape) => `<svg class="${kind}" width="16" height="16" viewBox="0 0 16 16">${shape}</svg>`;
  const buttons = {
    minimize: glyph('', '<path d="M6.25 7.5h3.5" stroke-width="1.35" opacity=".45"/><path d="M3.75 11.5h8.5" stroke-width="1.5"/>'),
    maximize: glyph('mx', '<rect x="3.75" y="3.75" width="8.5" height="8.5" rx="1.5" stroke-width="1.4"/>') +
      glyph('re', '<path d="M5.75 4.75V4.5A1.25 1.25 0 0 1 7 3.25h4.5A1.25 1.25 0 0 1 12.75 4.5V9a1.25 1.25 0 0 1-1.25 1.25h-.25" stroke-width="1.4"/>' +
        '<rect x="3.25" y="5.75" width="7" height="7" rx="1.4" stroke-width="1.45"/>'),
    close: glyph('', '<path d="M4.25 4.25 11.75 11.75" stroke-width="1.55"/><path d="M11.75 4.25 4.25 11.75" stroke-width="1.55"/>'),
  };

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
    stage.innerHTML = `<div class="t" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 32 32">
        <circle cx="9" cy="20" r="6" fill="${c.persimmon}"/><circle cx="23" cy="12" r="6" fill="${c.plum}"/>
        <rect x="11" y="14.2" width="10" height="3.6" rx="1.8" fill="${c.ink}" transform="rotate(-34 16 16)"/>
        <circle cx="7.4" cy="19" r="1.1" fill="#2a211a"/><circle cx="10.6" cy="19" r="1.1" fill="#2a211a"/></svg>
      ${Object.entries(buttons).map(([action, svg]) => `<span class="w" data-action="${action}">${svg}</span>`).join('')}</div><div class="r"></div><div class="m"><div class="i">
      <div class="e" aria-hidden="true"><span class="h"></span><svg width="40" height="40" viewBox="0 0 32 32">
        <g class="na"><circle cx="9" cy="20" r="6" fill="${c.persimmon}"/>
          <circle cx="7.4" cy="19" r="1.1" fill="#2a211a"/><circle cx="10.6" cy="19" r="1.1" fill="#2a211a"/></g>
        <circle class="nb" cx="23" cy="12" r="6" fill="${c.plum}"/>
        <rect class="bt" x="11" y="14.2" width="10" height="3.6" rx="1.8" fill="${c.ink}" transform="rotate(-34 16 16)"/>
      </svg></div><p></p><div class="k" aria-hidden="true"><span class="b"></span></div>
    </div></div>`;
    const label = stage.querySelector('p');
    let timer = 0;
    const say = () => {
      const phase = window.__crossnodeStartPhase || (waiting ? 'waiting' : 'starting');
      label.textContent = words[phase];
      clearTimeout(timer);
      timer = setTimeout(() => { label.textContent = words[phase + 'Slow']; }, SLOW);
    };
    say();
    window.addEventListener('crossnode:start-phase', say);
    const bar = stage.querySelector('.t');
    bar.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || event.target.closest('.w')) return;
      if (event.detail === 2) ask('maximize');
      else if (event.detail === 1) ask('drag');
    });
    bar.addEventListener('click', (event) => {
      const button = event.target.closest('.w');
      if (button) ask(button.dataset.action);
    });
    document.body.appendChild(stage);

    // A frame rendered at another size than the shown window would put the emblem
    // off centre, so it needs the expected size or the one the shell reports. No
    // fade and no waiting for frames: a quick Host navigates away within a frame or
    // two, and WebView2 then keeps showing the last one until the workbench paints.
    const near = (value, target) => Math.abs(value - target) <= 2;
    const place = () => {
      const scale = window.devicePixelRatio || 1;
      const frame = window.__crossnodeFrame || { width: page[0] * scale, height: page[1] * scale };
      stage.toggleAttribute('data-maximized', !!frame.maximized);
      if (near(window.innerWidth * scale, frame.width) && near(window.innerHeight * scale, frame.height))
        stage.setAttribute('data-ready', '');
    };
    window.addEventListener('resize', place);
    window.addEventListener('crossnode:frame', place);
    place();
    // A quick Host waits for this, so the window is not left blank in between.
    new PerformanceObserver((entries, observer) => {
      if (!entries.getEntriesByName('first-contentful-paint').length) return;
      observer.disconnect();
      ask('painted');
    }).observe({ type: 'paint', buffered: true });
    // A size that never matches must not leave the splash blank.
    setTimeout(() => stage.setAttribute('data-ready', ''), 600);
  }
  if (document.body) paint();
  else document.addEventListener('DOMContentLoaded', paint, {once: true});
})(__CROSSNODE_START__);
