import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import vm from 'node:vm';

test('Native-only theme bridge follows explicit and OS themes and serializes transitions', async () => {
  const script = await fs.readFile('native/desktop/theme-bridge.js', 'utf8');
  let attribute = 'dark',
    observer = () => {},
    onMedia = () => {};
  const calls: unknown[] = [];
  const media = {
    matches: false,
    addEventListener(_name: string, cb: () => void) {
      onMedia = cb;
    },
  };
  const win: any = {
    matchMedia: () => media,
    dispatchEvent() {},
    __TAURI_INTERNALS__: {
      async invoke(command: string, args: unknown) {
        assert.equal(command, 'plugin:window|set_theme');
        calls.push(args);
      },
    },
  };
  win.top = win;
  vm.runInNewContext(script, {
    window: win,
    document: { readyState: 'complete', documentElement: { getAttribute: () => attribute } },
    MutationObserver: class {
      constructor(cb: () => void) {
        observer = cb;
      }
      observe() {}
    },
    CustomEvent: class {},
  });
  await win.crossnodeDesktop.setTheme('dark');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ label: 'main', value: 'dark' }]);
  attribute = 'light';
  observer();
  await win.crossnodeDesktop.setTheme('light');
  attribute = 'auto';
  media.matches = true;
  onMedia();
  await win.crossnodeDesktop.setTheme('auto');
  await assert.rejects(win.crossnodeDesktop.setTheme('arbitrary'));
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { label: 'main', value: 'dark' },
    { label: 'main', value: 'light' },
    { label: 'main', value: 'dark' },
  ]);
  const all = Promise.all([
    win.crossnodeDesktop.setTheme('light'),
    win.crossnodeDesktop.setTheme('dark'),
  ]);
  await all;
  assert.equal((calls.at(-1) as { value: string }).value, 'dark');
});

test('Theme bridge merges native browser methods and themes the viewer without granting main-window methods', async () => {
  const script = await fs.readFile('native/desktop/theme-bridge.js', 'utf8');
  for (const label of ['main', 'browser-dock']) {
    const calls: unknown[] = [];
    const setBrowserDock = async (value: unknown) => value;
    const closeBrowserViewer = async () => {};
    const dock = label === 'main'
      ? { windowLabel: label, setBrowserDock, getBrowserDock: async () => ({ mode: 'closed' }) }
      : { windowLabel: label, closeBrowserViewer };
    const win: any = {
      __crossnodeBrowserDock: dock,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      dispatchEvent() {},
      __TAURI_INTERNALS__: { invoke: async (_command: string, args: unknown) => { calls.push(args); } },
    };
    win.top = win;
    vm.runInNewContext(script, { window: win,
      document: { readyState: 'complete', documentElement: { getAttribute: () => 'light' } },
      MutationObserver: class { observe() {} }, CustomEvent: class {},
    });
    await win.crossnodeDesktop.setTheme('dark');
    assert.equal(win.crossnodeDesktop.protocol, 2);
    assert.equal(win.crossnodeDesktop.windowLabel, label);
    assert.equal(Object.isFrozen(win.crossnodeDesktop), true);
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), { label, value: 'dark' });
    if (label === 'main') {
      assert.equal(win.crossnodeDesktop.setBrowserDock, setBrowserDock);
      assert.equal(win.crossnodeDesktop.closeBrowserViewer, undefined);
    } else {
      assert.equal(win.crossnodeDesktop.closeBrowserViewer, closeBrowserViewer);
      assert.equal(win.crossnodeDesktop.setBrowserDock, undefined);
    }
  }
});

test('Native protocol 3 retains exact browser mounting methods on the frozen Owner bridge', async () => {
  const script = await fs.readFile('native/desktop/theme-bridge.js', 'utf8');
  const setBrowserView = async (value: unknown) => value;
  const releaseBrowserView = async (value: unknown) => value;
  const focusBrowserView = async (value: unknown) => value;
  const win: any = {
    __crossnodeBrowserDock: { windowLabel: 'main', nativeBrowser: true,
      setBrowserView, releaseBrowserView, focusBrowserView },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    dispatchEvent() {}, __TAURI_INTERNALS__: { invoke: async () => {} },
  };
  win.top = win;
  vm.runInNewContext(script, { window: win,
    document: { readyState: 'complete', documentElement: { getAttribute: () => 'light' } },
    MutationObserver: class { observe() {} }, CustomEvent: class {},
  });
  assert.equal(win.crossnodeDesktop.protocol, 3);
  assert.equal(win.crossnodeDesktop.nativeBrowser, true);
  assert.equal(win.crossnodeDesktop.setBrowserView, setBrowserView);
  assert.equal(win.crossnodeDesktop.releaseBrowserView, releaseBrowserView);
  assert.equal(win.crossnodeDesktop.focusBrowserView, focusBrowserView);
  assert.equal(Object.isFrozen(win.crossnodeDesktop), true);
  assert.equal(win.crossnodeDesktop.closeBrowserViewer, undefined);
  assert.equal(win.crossnodeDesktop.windowControls, undefined);
});

test('Custom Windows chrome exposes frozen windowControls on main only and routes plugin:window commands', async () => {
  const script = await fs.readFile('native/desktop/theme-bridge.js', 'utf8');
  const calls: Array<{ command: string; args: unknown }> = [];
  const mainWin: any = {
    __crossnodeCustomChrome: true,
    __crossnodeBrowserDock: { windowLabel: 'main', nativeBrowser: true },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    dispatchEvent() {},
    __TAURI_INTERNALS__: {
      async invoke(command: string, args: unknown) {
        calls.push({ command, args });
        if (command === 'plugin:window|is_maximized') return true;
        if (command === 'plugin:window|is_fullscreen') return false;
        return undefined;
      },
    },
  };
  mainWin.top = mainWin;
  vm.runInNewContext(script, {
    window: mainWin,
    document: { readyState: 'complete', documentElement: { getAttribute: () => 'light' } },
    MutationObserver: class { observe() {} },
    CustomEvent: class {},
  });

  const controls = mainWin.crossnodeDesktop.windowControls;
  assert.ok(controls, 'windowControls must be exposed on main when __crossnodeCustomChrome is true');
  assert.equal(Object.isFrozen(mainWin.crossnodeDesktop), true);
  assert.equal(Object.isFrozen(controls), true);
  assert.equal(controls.platform, 'win32');

  // Wait for the initial attach() -> sync() microtask to finish before recording windowControls calls.
  await mainWin.crossnodeDesktop.setTheme('light');
  calls.length = 0;
  await controls.minimize();
  await controls.toggleMaximize();
  await controls.close();
  await controls.startDragging();
  await controls.startResizeDragging('North');
  const state = await controls.getState();

  assert.deepEqual(JSON.parse(JSON.stringify(state)), { maximized: true, fullscreen: false });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { command: 'plugin:window|minimize', args: { label: 'main' } },
    { command: 'plugin:window|toggle_maximize', args: { label: 'main' } },
    { command: 'plugin:window|close', args: { label: 'main' } },
    { command: 'plugin:window|start_dragging', args: { label: 'main' } },
    { command: 'plugin:window|start_resize_dragging', args: { label: 'main', value: 'North' } },
    { command: 'plugin:window|is_maximized', args: { label: 'main' } },
    { command: 'plugin:window|is_fullscreen', args: { label: 'main' } },
  ]);

  const dockWin: any = {
    __crossnodeCustomChrome: true,
    __crossnodeBrowserDock: { windowLabel: 'browser-dock', closeBrowserViewer: async () => {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    dispatchEvent() {},
    __TAURI_INTERNALS__: { invoke: async () => {} },
  };
  dockWin.top = dockWin;
  vm.runInNewContext(script, {
    window: dockWin,
    document: { readyState: 'complete', documentElement: { getAttribute: () => 'light' } },
    MutationObserver: class { observe() {} },
    CustomEvent: class {},
  });
  assert.equal(dockWin.crossnodeDesktop.windowControls, undefined);
});
