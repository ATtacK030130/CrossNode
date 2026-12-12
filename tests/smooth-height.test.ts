import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import type {
  SmoothHeightBox,
  SmoothHeightContent,
  SmoothHeightEnv,
} from '../packages/workbench/src/ui-smooth-height.tsx';

type AttachSmoothHeight = (
  box: SmoothHeightBox,
  content: SmoothHeightContent,
  env?: SmoothHeightEnv,
) => () => void;

let cachedAttach: AttachSmoothHeight | null = null;

async function loadAttachSmoothHeight(): Promise<AttachSmoothHeight> {
  if (cachedAttach) return cachedAttach;
  const entry = path.resolve('packages/workbench/src/ui-smooth-height.tsx');
  const bundled = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    plugins: [
      {
        name: 'stub-react-and-hooks',
        setup(b) {
          b.onResolve({ filter: /^react($|\/)/ }, () => ({
            path: 'react',
            namespace: 'stub',
          }));
          b.onResolve({ filter: /lib-hooks\.ts$/ }, () => ({
            path: 'lib-hooks',
            namespace: 'stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lib-hooks') {
              return { contents: 'export function useReducedMotion() { return false; }', loader: 'js' };
            }
            return {
              contents:
                'export function useLayoutEffect() {} export function useRef(v) { return { current: v }; } export function jsx() {} export function jsxs() {}',
              loader: 'js',
            };
          });
        },
      },
    ],
  });
  const code = bundled.outputFiles[0]?.text ?? '';
  const mod = (await import(
    `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  )) as { attachSmoothHeight: AttachSmoothHeight };
  cachedAttach = mod.attachSmoothHeight;
  return cachedAttach;
}

interface MockAnimation {
  keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  options: number | KeyframeAnimationOptions | undefined;
  cancelled: boolean;
  onfinish: ((this: Animation, ev: AnimationPlaybackEvent) => unknown) | null;
  oncancel: ((this: Animation, ev: AnimationPlaybackEvent) => unknown) | null;
  cancel(): void;
  finish(): void;
}

function createHarness(initial: { width: number; height: number; hidden?: boolean }) {
  let hidden = initial.hidden ?? false;
  let paintedHeight = initial.height;
  const content = { offsetWidth: initial.width, offsetHeight: initial.height };
  const animations: MockAnimation[] = [];

  const box: SmoothHeightBox = {
    style: { overflow: '' },
    getBoundingClientRect: () => ({ height: paintedHeight }),
    animate(keyframes, options) {
      const anim: MockAnimation = {
        keyframes,
        options,
        cancelled: false,
        onfinish: null,
        oncancel: null,
        cancel() {
          if (anim.cancelled) return;
          anim.cancelled = true;
          anim.oncancel?.call(anim as unknown as Animation, {} as AnimationPlaybackEvent);
        },
        finish() {
          anim.onfinish?.call(anim as unknown as Animation, {} as AnimationPlaybackEvent);
        },
      };
      animations.push(anim);
      return anim as unknown as Animation;
    },
  };

  const docListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const winListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  let observerCallback: (() => void) | null = null;
  let observerDisconnected = false;

  let nextRafId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];

  const add = (
    map: Map<string, Set<EventListenerOrEventListenerObject>>,
    type: string,
    listener: EventListenerOrEventListenerObject,
  ) => {
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(listener);
  };

  const remove = (
    map: Map<string, Set<EventListenerOrEventListenerObject>>,
    type: string,
    listener: EventListenerOrEventListenerObject,
  ) => {
    map.get(type)?.delete(listener);
  };

  const dispatch = (
    map: Map<string, Set<EventListenerOrEventListenerObject>>,
    type: string,
  ) => {
    for (const listener of [...(map.get(type) ?? [])]) {
      if (typeof listener === 'function') listener(new Event(type));
      else listener.handleEvent(new Event(type));
    }
  };

  const env: SmoothHeightEnv = {
    document: {
      get hidden() {
        return hidden;
      },
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        add(docListeners, type, listener),
      removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        remove(docListeners, type, listener),
    },
    window: {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        add(winListeners, type, listener),
      removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
        remove(winListeners, type, listener),
    },
    createResizeObserver: (callback) => {
      observerCallback = callback;
      return {
        observe: () => {
          observerDisconnected = false;
        },
        disconnect: () => {
          observerDisconnected = true;
          observerCallback = null;
        },
      };
    },
    requestAnimationFrame: (callback) => {
      const id = nextRafId++;
      rafQueue.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (handle) => {
      cancelledRafIds.push(handle);
      rafQueue.delete(handle);
    },
  };

  return {
    box,
    content,
    env,
    animations,
    setPaintedHeight: (value: number) => {
      paintedHeight = value;
    },
    setHidden: (value: boolean) => {
      hidden = value;
    },
    dispatchVisibilityChange: () => dispatch(docListeners, 'visibilitychange'),
    dispatchWindowResize: () => dispatch(winListeners, 'resize'),
    triggerResizeObserver: () => {
      observerCallback?.();
    },
    flushNextFrame: () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(performance.now());
      return entries.length;
    },
    pendingFrames: () => rafQueue.size,
    cancelledRafIds,
    isDisconnected: () => observerDisconnected,
    listenerCounts: () => ({
      doc: docListeners.get('visibilitychange')?.size ?? 0,
      win: winListeners.get('resize')?.size ?? 0,
    }),
  };
}

test('SmoothHeight animates normal same-width height changes when visible and settles cleanly', async () => {
  const attachSmoothHeight = await loadAttachSmoothHeight();
  const h = createHarness({ width: 500, height: 100 });
  const detach = attachSmoothHeight(h.box, h.content, h.env);

  h.content.offsetHeight = 220;
  h.triggerResizeObserver();

  assert.equal(h.animations.length, 1);
  assert.deepEqual(h.animations[0]?.keyframes, [{ height: '100px' }, { height: '220px' }]);
  assert.equal(h.box.style.overflow, 'clip');

  // Interrupted ease continues from currently painted height.
  h.setPaintedHeight(160);
  h.content.offsetHeight = 300;
  h.triggerResizeObserver();

  assert.equal(h.animations.length, 2);
  assert.equal(h.animations[0]?.cancelled, true);
  assert.deepEqual(h.animations[1]?.keyframes, [{ height: '160px' }, { height: '300px' }]);
  assert.equal(h.box.style.overflow, 'clip');

  h.animations[1]?.finish();
  assert.equal(h.box.style.overflow, '');

  detach();
});

test('SmoothHeight holds the starting height inline through the pending first frame, then releases it', async () => {
  const attachSmoothHeight = await loadAttachSmoothHeight();
  const h = createHarness({ width: 500, height: 499 });
  const detach = attachSmoothHeight(h.box, h.content, h.env);

  h.content.offsetHeight = 475;
  h.triggerResizeObserver();
  // Without this the box would paint 475px for one frame before easing down from 499px.
  assert.equal(h.box.style.height, '499px');
  h.animations[0]?.finish();
  assert.equal(h.box.style.height, '');

  // A tiny change settles immediately and leaves no inline height behind.
  h.content.offsetHeight = 476;
  h.triggerResizeObserver();
  assert.equal(h.box.style.height, '');

  // A resize cancels an in-flight ease and releases the held height too.
  h.content.offsetHeight = 600;
  h.triggerResizeObserver();
  assert.equal(h.box.style.height, '476px');
  h.dispatchWindowResize();
  assert.equal(h.box.style.height, '');

  detach();
});

test('SmoothHeight does NOT animate on width change (horizontal reflow), then animates subsequent same-width growth', async () => {
  const attachSmoothHeight = await loadAttachSmoothHeight();
  const h = createHarness({ width: 500, height: 100 });
  const detach = attachSmoothHeight(h.box, h.content, h.env);

  // Width narrows -> text wraps taller; must snap silently without animating.
  h.content.offsetWidth = 420;
  h.content.offsetHeight = 165;
  h.triggerResizeObserver();

  assert.equal(h.animations.length, 0);
  assert.equal(h.box.style.overflow, '');

  // Subsequent height change at the new width (420) eases from the snapped height (165).
  h.content.offsetHeight = 240;
  h.triggerResizeObserver();

  assert.equal(h.animations.length, 1);
  assert.deepEqual(h.animations[0]?.keyframes, [{ height: '165px' }, { height: '240px' }]);

  detach();
});

test('SmoothHeight preserves last valid dimensions and never animates while document.hidden or offsetWidth === 0', async () => {
  const attachSmoothHeight = await loadAttachSmoothHeight();
  const h = createHarness({ width: 500, height: 180 });
  const detach = attachSmoothHeight(h.box, h.content, h.env);

  // Start an in-flight animation, then minimize (document.hidden = true) and collapse to 0x0.
  h.content.offsetHeight = 260;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 1);
  assert.equal(h.box.style.overflow, 'clip');

  h.setHidden(true);
  h.dispatchVisibilityChange();
  assert.equal(h.animations[0]?.cancelled, true);
  assert.equal(h.box.style.overflow, '');

  h.content.offsetWidth = 0;
  h.content.offsetHeight = 0;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 1, 'must not animate while hidden/collapsed');

  // Even if ResizeObserver fires with 0 width while visible, tracked height (260) is preserved.
  h.setHidden(false);
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 1);

  // Restoring to the exact prior visible size (500x260) must NOT animate from 0 to 260.
  h.content.offsetWidth = 500;
  h.content.offsetHeight = 260;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 1, 'must not animate from stale 0px height');

  detach();
});

test('SmoothHeight suppresses animations immediately on restore from hidden across the 2-RAF settle window', async () => {
  const attachSmoothHeight = await loadAttachSmoothHeight();
  const h = createHarness({ width: 500, height: 180 });
  const detach = attachSmoothHeight(h.box, h.content, h.env);

  // Minimize & collapse to 0x0.
  h.setHidden(true);
  h.dispatchVisibilityChange();
  h.content.offsetWidth = 0;
  h.content.offsetHeight = 0;
  h.triggerResizeObserver();

  // Restore with changed height while layout settles.
  h.setHidden(false);
  h.content.offsetWidth = 500;
  h.content.offsetHeight = 240;
  h.dispatchVisibilityChange();

  // ResizeObserver firing immediately on restore or during frame 1 snaps silently.
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 0);

  assert.equal(h.flushNextFrame(), 1);
  h.content.offsetHeight = 265;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 0, 'still suppressed until second RAF completes');

  // Second RAF finishes suppression and resyncs dimensions.
  assert.equal(h.flushNextFrame(), 1);
  assert.equal(h.pendingFrames(), 0);

  // Subsequent genuine content growth animates normally from the settled height (265).
  h.content.offsetHeight = 340;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 1);
  assert.deepEqual(h.animations[0]?.keyframes, [{ height: '265px' }, { height: '340px' }]);

  detach();
});

test('SmoothHeight cancels active animation on window.resize and snaps silently during resize settle frames', async () => {
  const attachSmoothHeight = await loadAttachSmoothHeight();
  const h = createHarness({ width: 500, height: 100 });
  const detach = attachSmoothHeight(h.box, h.content, h.env);

  h.content.offsetHeight = 200;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 1);
  assert.equal(h.box.style.overflow, 'clip');

  h.dispatchWindowResize();
  assert.equal(h.animations[0]?.cancelled, true);
  assert.equal(h.box.style.overflow, '');

  // Same-width ResizeObserver churn during window resize suppression does not animate.
  h.content.offsetHeight = 250;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 1);

  h.flushNextFrame();
  h.flushNextFrame();

  // After suppression settles, normal same-width height changes animate again.
  h.content.offsetHeight = 310;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 2);
  assert.deepEqual(h.animations[1]?.keyframes, [{ height: '250px' }, { height: '310px' }]);

  detach();
});

test('SmoothHeight mounted with 0 width snaps on first non-zero layout and cleans up all listeners and RAFs on unmount', async () => {
  const attachSmoothHeight = await loadAttachSmoothHeight();
  const h = createHarness({ width: 0, height: 0 });
  const detach = attachSmoothHeight(h.box, h.content, h.env);

  // First non-zero layout snaps silently instead of animating from 0px.
  h.content.offsetWidth = 480;
  h.content.offsetHeight = 140;
  h.triggerResizeObserver();
  assert.equal(h.animations.length, 0);

  // Start a resize suppression RAF and unmount before it fires.
  h.dispatchWindowResize();
  assert.equal(h.pendingFrames(), 1);
  assert.deepEqual(h.listenerCounts(), { doc: 1, win: 1 });

  detach();
  assert.equal(h.isDisconnected(), true);
  assert.deepEqual(h.listenerCounts(), { doc: 0, win: 0 });
  assert.equal(h.pendingFrames(), 0);
  assert.equal(h.cancelledRafIds.length, 1);
});
