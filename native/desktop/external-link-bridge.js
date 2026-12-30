(() => {
  'use strict';
  if (window.top !== window) return;
  // WebKit (WKWebView / WebKitGTK) asks the navigation policy about a clicked target="_blank" link first,
  // and the Owner window refuses other origins there, so the new-window handler never sees the link.
  // window.open goes straight to that handler, which hands the address to the default browser.
  // Listening on window lets the page's own click handlers decide first.
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey) return;
    const rawTarget = event.composedPath()[0];
    const target = rawTarget instanceof Element ? rawTarget : rawTarget instanceof Node ? rawTarget.parentElement : null;
    const link = target ? target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement) || link.target.toLowerCase() !== '_blank' || link.hasAttribute('download')) return;
    if (!/^(https?|mailto):$/.test(link.protocol) || link.origin === location.origin) return;
    // The new-window handler does not send these to the browser; leave them refused.
    if (link.username || link.password) return;
    event.preventDefault();
    window.open(link.href, '_blank', 'noopener,noreferrer');
  });
})();
