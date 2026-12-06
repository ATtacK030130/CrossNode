import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import vm from 'node:vm';

test('Mac native smoke survives late React preference restoration and releases its previous theme watcher', async () => {
  const native = await fs.readFile('native/desktop/src/macos_main.rs', 'utf8');
  const smoke = /const SMOKE_THEME_SCRIPT: &str = r#"([\s\S]*?)"#;/.exec(native)?.[1];
  assert.ok(smoke, 'Exercise the actual script compiled into the native smoke.');
  const bridge = await fs.readFile('native/desktop/theme-bridge.js', 'utf8');
  const observers = new Set<Observer>();
  class Observer {
    readonly callback: () => void;
    constructor(callback: () => void) { this.callback = callback; }
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  }
  let attribute = 'auto', nativeTheme = '', storageValue: string | null = null;
  const dataset = Object.defineProperty({}, 'theme', {
    get: () => attribute,
    set(value: string) {
      attribute = value;
      for (const observer of observers) queueMicrotask(() => {
        if (observers.has(observer)) observer.callback();
      });
    },
  }) as {theme: string};
  const storage = {setItem(_key: string, value: string) { storageValue = value; }};
  const storageEvents: string[] = [];
  const window: any = {
    matchMedia: () => ({matches: false, addEventListener() {}}),
    dispatchEvent(event: {newValue?: string}) { if (event.newValue) storageEvents.push(event.newValue); },
    __TAURI_INTERNALS__: {async invoke(command: string, args: {value: string}) {
      assert.equal(command, 'plugin:window|set_theme');
      nativeTheme = args.value;
    }},
  };
  window.top = window;
  const context = vm.createContext({window, localStorage: storage,
    document: {readyState: 'complete', documentElement: {dataset, getAttribute: () => attribute}},
    MutationObserver: Observer, CustomEvent: class {},
    StorageEvent: class {constructor(_name: string, input: object) { Object.assign(this, input); }},
  });
  const settle = async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
    await window.crossnodeDesktop.setTheme(dataset.theme);
  };
  vm.runInContext(bridge, context);
  // Reproduce the old test: a late App effect can undo its one-off attribute write.
  dataset.theme = 'dark'; await settle(); assert.equal(nativeTheme, 'dark');
  dataset.theme = 'auto'; await settle(); assert.equal(nativeTheme, 'light');

  vm.runInContext(smoke.replaceAll('__CROSSNODE_SMOKE_THEME__', 'dark'), context);
  const previousWatcher = window.__crossnodeThemeSmoke;
  // React captured "auto" before the smoke changed the fixture preference.
  storage.setItem('crossnode.theme', '"auto"'); dataset.theme = 'auto';
  await settle();
  assert.equal(dataset.theme, 'dark');
  assert.equal(nativeTheme, 'dark');
  assert.equal(storageValue, '"dark"');
  assert.ok(storageEvents.includes('"dark"'));

  vm.runInContext(smoke.replaceAll('__CROSSNODE_SMOKE_THEME__', 'light'), context);
  assert.equal(observers.has(previousWatcher), false);
  dataset.theme = 'dark'; await settle();
  assert.equal(dataset.theme, 'light');
  assert.equal(nativeTheme, 'light');
  assert.equal(storageValue, '"light"');
  assert.equal(observers.size, 2, 'Only the production bridge and current smoke observer remain.');
});
