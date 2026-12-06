import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import vm from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';

const script = await fs.readFile('native/desktop/resize-bridge.js', 'utf8');
type Listener = (event: any) => unknown;
type State = { maximized: boolean; fullscreen: boolean; resizable: boolean };

function eventTarget() {
  const listeners = new Map<string, Array<{ callback: Listener; once: boolean }>>();
  return {
    addEventListener(name: string, callback: Listener, options?: boolean | { once?: boolean }) {
      const entries = listeners.get(name) ?? [];
      entries.push({ callback, once: typeof options === 'object' && options.once === true });
      listeners.set(name, entries);
    },
    async dispatch(name: string, event: unknown = {}) {
      const entries = [...(listeners.get(name) ?? [])];
      listeners.set(
        name,
        entries.filter((entry) => !entry.once),
      );
      await Promise.all(entries.map((entry) => entry.callback(event)));
    },
    listenerCount(name: string) {
      return listeners.get(name)?.length ?? 0;
    },
  };
}

function mouse(extra: Record<string, unknown> = {}) {
  const event = {
    isTrusted: true,
    button: 0,
    isPrimary: true,
    pointerType: 'mouse',
    pointerId: 1,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    ...extra,
  };
  return event;
}

function fixture(options: { bridge?: boolean; iframe?: boolean; loading?: boolean } = {}) {
  let state: State = { maximized: false, fullscreen: false, resizable: true };
  let failReads = false;
  let holdReads = false;
  const pending: Array<{ command: string; resolve: (value: boolean) => void }> = [];
  const calls: Array<{ command: string; args: unknown }> = [];
  const elements: Array<ReturnType<typeof createElement>> = [];
  function createElement() {
    return {
      ...eventTarget(),
      id: '',
      title: '',
      style: {} as Record<string, string>,
      attributes: {} as Record<string, string>,
      setAttribute(name: string, value: string) {
        this.attributes[name] = value;
      },
    };
  }
  const value = (command: string, current: State) => {
    if (command === 'plugin:window|is_maximized') return current.maximized;
    if (command === 'plugin:window|is_fullscreen') return current.fullscreen;
    if (command === 'plugin:window|is_resizable') return current.resizable;
    throw new Error('Unexpected native state request: ' + command);
  };
  const win: any = { ...eventTarget() };
  win.top = options.iframe ? {} : win;
  if (options.bridge !== false)
    win.__TAURI_INTERNALS__ = {
      invoke(command: string, args: unknown) {
        calls.push({ command, args });
        if (command === 'plugin:window|start_resize_dragging') return Promise.resolve();
        if (failReads) return Promise.reject(new Error('Native state unavailable'));
        if (holdReads) return new Promise<boolean>((resolve) => pending.push({ command, resolve }));
        return Promise.resolve(value(command, state));
      },
    };
  const document = {
    ...eventTarget(),
    readyState: options.loading ? 'loading' : 'complete',
    getElementById: (id: string) => elements.find((element) => element.id === id),
    createElement,
    documentElement: {
      appendChild: (element: ReturnType<typeof createElement>) => elements.push(element),
    },
  };
  const context = vm.createContext({ window: win, document });
  const run = () => vm.runInContext(script, context);
  run();
  return {
    win,
    document,
    elements,
    calls,
    run,
    get corner() {
      assert.equal(elements.length, 1);
      return elements[0];
    },
    setState(next: Partial<State>) {
      state = { ...state, ...next };
    },
    failReads(value: boolean) {
      failReads = value;
    },
    holdReads(value: boolean) {
      holdReads = value;
    },
    takeReads() {
      const batch = pending.splice(0);
      return (resolved: State = state) => {
        for (const request of batch) request.resolve(value(request.command, resolved));
      };
    },
    resizes: () => calls.filter((call) => call.command === 'plugin:window|start_resize_dragging'),
  };
}

test('Resize corner is native-main-frame only and mounting twice cannot duplicate the hit target', async () => {
  for (const options of [{ bridge: false }, { iframe: true }]) {
    const f = fixture(options);
    await flush();
    assert.equal(f.elements.length, 0);
    assert.equal(f.calls.length, 0);
  }
  const f = fixture({ loading: true });
  f.run();
  assert.equal(f.elements.length, 0, 'DOM must exist before installing the corner');
  await f.document.dispatch('DOMContentLoaded');
  await flush();
  assert.equal(f.elements.length, 1);
  assert.equal(f.corner.style.display, 'block');
  assert.equal(f.corner.attributes['aria-hidden'], 'true');
  assert.equal(f.win.listenerCount('resize'), 1);
  f.document.readyState = 'complete';
  f.run();
  await flush();
  assert.equal(f.elements.length, 1);
  assert.equal(f.win.listenerCount('resize'), 1);
});

test('Only a trusted primary left mouse press enters native SouthEast resize for the main window', async () => {
  const f = fixture();
  await flush();
  for (const invalid of [
    { isTrusted: false },
    { button: 2 },
    { isPrimary: false },
    { pointerType: 'touch' },
    { pointerType: 'pen' },
  ]) {
    const event = mouse(invalid);
    await f.corner.dispatch('pointerdown', event);
    assert.equal(event.prevented, false, 'unhandled input must remain available to the page');
  }
  assert.equal(f.resizes().length, 0);
  const event = mouse();
  await f.corner.dispatch('pointerdown', event);
  assert.equal(event.prevented, true);
  assert.equal(event.stopped, true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.resizes())), [
    {
      command: 'plugin:window|start_resize_dragging',
      args: { label: 'main', value: 'SouthEast' },
    },
  ]);
});

test('Maximized, fullscreen, fixed-size and unavailable native state disable the corner; restore enables it again', async () => {
  const f = fixture();
  await flush();
  for (const state of [
    { maximized: true, fullscreen: false, resizable: true },
    { maximized: false, fullscreen: true, resizable: true },
    { maximized: false, fullscreen: false, resizable: false },
  ]) {
    f.setState(state);
    await f.win.dispatch('resize');
    assert.equal(f.corner.style.display, 'none');
    await f.corner.dispatch('pointerdown', mouse());
    assert.equal(f.resizes().length, 0);
  }
  f.failReads(true);
  await f.win.dispatch('focus');
  assert.equal(f.corner.style.display, 'none');
  f.failReads(false);
  f.setState({ maximized: false, fullscreen: false, resizable: true });
  await f.win.dispatch('focus');
  assert.equal(f.corner.style.display, 'block');
  await f.corner.dispatch('pointerdown', mouse());
  assert.equal(f.resizes().length, 1);
});

test('Released pointers, native query failure and stale resize observations cannot start a late drag', async () => {
  const f = fixture();
  await flush();
  f.holdReads(true);
  for (const event of ['pointerup', 'pointercancel', 'blur']) {
    const pressing = f.corner.dispatch('pointerdown', mouse());
    const releaseReads = f.takeReads();
    await f.win.dispatch(event);
    releaseReads();
    await pressing;
    assert.equal(
      f.resizes().length,
      0,
      'late state result after ' + event + ' must not start dragging',
    );
  }
  const pressing = f.corner.dispatch('pointerdown', mouse());
  const resolvePress = f.takeReads();
  const resizing = f.win.dispatch('resize');
  const resolveResize = f.takeReads();
  resolveResize();
  await resizing;
  resolvePress();
  await pressing;
  assert.equal(f.resizes().length, 0);

  const oldRefresh = f.win.dispatch('resize');
  const resolveOld = f.takeReads();
  f.setState({ maximized: true });
  const newRefresh = f.win.dispatch('resize');
  const resolveNew = f.takeReads();
  resolveNew();
  await newRefresh;
  resolveOld({ maximized: false, fullscreen: false, resizable: true });
  await oldRefresh;
  assert.equal(
    f.corner.style.display,
    'none',
    'older native replies cannot reopen a maximized corner',
  );

  f.holdReads(false);
  f.setState({ maximized: false });
  await f.win.dispatch('focus');
  f.failReads(true);
  await f.corner.dispatch('pointerdown', mouse());
  assert.equal(f.resizes().length, 0);
});
