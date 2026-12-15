import { actionVisual, type BrowserVisualStepInput } from './browser-visual-overlay.ts';
import { resolveUploadPaths, type UploadContext } from '../../p0-host/src/browser-upload.ts';
import type { CDPSession, ElementHandle, Locator, Page } from 'playwright-core';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import type { BrowserAxTracker } from './browser-ax.ts';
import type { BrowserObserver } from './browser-observer.ts';

export { resolveUploadPaths, type UploadContext };

export type BrowserActionKind =
  | 'click'
  | 'dblclick'
  | 'hover'
  | 'fill'
  | 'type'
  | 'select'
  | 'press'
  | 'check'
  | 'uncheck'
  | 'scroll'
  | 'drag'
  | 'upload'
  | 'dialog'
  | 'wait_for';

export type BrowserKeyModifier = 'Alt' | 'Control' | 'Meta' | 'Shift';

export interface BrowserActionStepInput {
  action: BrowserActionKind;
  ref?: string;
  selector?: string;
  point?: { x: number; y: number };
  target_ref?: string;
  target_selector?: string;
  target_point?: { x: number; y: number };
  value?: string;
  clear?: boolean;
  button?: 'left' | 'right' | 'middle';
  click_count?: number;
  modifiers?: BrowserKeyModifier[];
  delta_x?: number;
  delta_y?: number;
  paths?: string[];
  accept?: boolean;
  wait_text?: string;
  wait_url?: string;
  wait_state?: 'visible' | 'hidden' | 'attached' | 'detached' | 'network_idle';
  timeout_ms?: number;
}

export interface BrowserActionExecutionContext extends UploadContext {
  visual?: {
    showVisualCursor(input: BrowserVisualStepInput): Promise<number>;
    showAttentionCursor(label: string): Promise<void>;
    showThinkingCursor(): Promise<void>;
  };
  visualDeadline?: number;
  page: Page;
  ax: BrowserAxTracker;
  observer: BrowserObserver;
  docEpoch: () => number;
  assertControl?: () => void;
  onUpload?: (state: 'uploading' | 'done' | 'error', total: number) => void;
}

export interface BrowserBatchStepOutcome {
  index: number;
  action: BrowserActionKind;
  status: 'succeeded' | 'failed';
  duration_ms: number;
  error?: { code: string; message: string };
}

export interface BrowserEvalInput {
  expression: string;
  await_promise?: boolean;
  timeout_ms?: number;
}

export interface BrowserEvalResult {
  value: unknown;
  type: string;
  truncated: boolean;
}

export interface BrowserScreenshotOptions {
  full_page?: boolean;
  ref?: string;
  selector?: string;
  format?: 'auto' | 'png' | 'jpeg';
  quality?: number;
}

export interface BrowserSmartScreenshotResult {
  bytes: Buffer;
  mime_type: 'image/png' | 'image/jpeg';
  compressed: boolean;
}

export interface BrowserEmulateInput {
  preset?: 'desktop' | 'laptop' | 'tablet' | 'mobile';
  width?: number;
  height?: number;
  device_scale_factor?: number;
  is_mobile?: boolean;
  color_scheme?: 'light' | 'dark' | 'system';
}

export const VIEWPORT_PRESETS: Record<
  NonNullable<BrowserEmulateInput['preset']>,
  { width: number; height: number; device_scale_factor: number; is_mobile: boolean }
> = {
  desktop: { width: 1440, height: 900, device_scale_factor: 1, is_mobile: false },
  laptop: { width: 1280, height: 800, device_scale_factor: 1, is_mobile: false },
  tablet: { width: 768, height: 1024, device_scale_factor: 2, is_mobile: true },
  mobile: { width: 390, height: 844, device_scale_factor: 2, is_mobile: true },
};

const MAX_EVAL_JSON_BYTES = 64 * 1024;

type ResolvedTarget =
  | { kind: 'element'; handle: ElementHandle<Element>; center?: { x: number; y: number } }
  | { kind: 'locator'; locator: Locator }
  | { kind: 'point'; point: Pick<BrowserVisualStepInput, 'targetBox'> & { x: number; y: number } };

async function resolveTarget(
  ctx: BrowserActionExecutionContext,
  spec: { ref?: string; selector?: string; point?: { x: number; y: number } },
  allowPoint: boolean,
): Promise<ResolvedTarget> {
  if (spec.ref) {
    const resolved = await ctx.ax.resolveRef(ctx.page, spec.ref, ctx.docEpoch());
    if (resolved.element) {
      return { kind: 'element', handle: resolved.element, center: resolved.center };
    }
    if (allowPoint && resolved.center) {
      return { kind: 'point', point: resolved.center };
    }
    fail(
      'ELEMENT_NOT_ACTIONABLE',
      `Element ref "${spec.ref}" could not be resolved to an actionable DOM element.`,
    );
  }
  if (spec.selector) {
    const locator = ctx.page.locator(spec.selector);
    let count: number;
    try {
      count = await locator.count();
    } catch {
      fail('INVALID_REQUEST', 'Invalid element selector.');
    }
    if (count !== 1) {
      fail('INVALID_REQUEST', 'Use a selector matching exactly one element.');
    }
    return { kind: 'locator', locator };
  }
  if (allowPoint && spec.point) {
    return { kind: 'point', point: spec.point };
  }
  fail(
    'INVALID_REQUEST',
    allowPoint
      ? 'Provide ref, selector, or point {x, y} for this browser action.'
      : 'Provide ref or selector for this browser action.',
  );
}

async function glide(
  ctx: BrowserActionExecutionContext, step: BrowserActionStepInput, target?: ResolvedTarget, release = false,
) {
  if (!ctx.visual) return;
  let point: Pick<BrowserVisualStepInput, 'x' | 'y' | 'targetBox'> = {};
  let name: string | undefined;
  if (target?.kind === 'point') point = target.point;
  else if (target) {
    const element = target.kind === 'element' ? target.handle : target.locator;
    const timeout = Math.max(1, (ctx.visualDeadline ?? Date.now()) - Date.now());
    try {
      if (await element.isVisible()) await element.scrollIntoViewIfNeeded({ timeout });
      const box = await element.boundingBox({ timeout });
      if (box && box.width && box.height) {
        const info = await ctx.page.evaluate(`(() => {
          const el = document.elementFromPoint(${box.x + box.width / 2}, ${box.y + box.height / 2});
          const button = el?.closest('button,a,[role=button]');
          return {
            name: (el?.getAttribute('aria-label') || button?.getAttribute('aria-label') || button?.textContent || '').trim().slice(0,12),
            radius: el ? parseFloat(getComputedStyle(button || el).borderRadius) || 0 : 0
          };
        })()`) as { name: string; radius: number };
        name = info.name;
        point = { x: box.x + box.width / 2, y: box.y + box.height / 2,
          targetBox: { left: box.x, top: box.y, width: box.width, height: box.height, radius: info.radius } };
      }
    } catch { /* The action retains its own target checks. */ }
  }
  const ms = await ctx.visual.showVisualCursor({ ...actionVisual(step, name), ...point, ...(release ? { ripple: true } : {}) });
  const delay = Math.min(ms, (ctx.visualDeadline ?? Date.now()) - Date.now());
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  ctx.assertControl?.();
}

function visualCenter(box: { x: number; y: number; width: number; height: number }) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2,
    targetBox: { left: box.x, top: box.y, width: box.width, height: box.height } };
}

async function resolveCenter(
  ctx: BrowserActionExecutionContext,
  spec: { ref?: string; selector?: string; point?: { x: number; y: number } },
): Promise<Extract<ResolvedTarget, { kind: 'point' }>['point']> {
  const target = await resolveTarget(ctx, spec, true);
  if (target.kind === 'point') return target.point;
  if (target.kind === 'element') {
    try {
      await target.handle.scrollIntoViewIfNeeded().catch(() => {});
      const box = await target.handle.boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        return visualCenter(box);
      }
      if (target.center) return target.center;
      fail('ELEMENT_NOT_ACTIONABLE', 'Target element has no visible bounding box.');
    } finally {
      await target.handle.dispose().catch(() => {});
    }
  }
  await target.locator.scrollIntoViewIfNeeded().catch(() => {});
  const box = await target.locator.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) {
    fail('ELEMENT_NOT_ACTIONABLE', 'Target element has no visible bounding box.');
  }
  return visualCenter(box);
}

function classifyActionFailure(error: unknown, dispatched: boolean): never {
  if (error instanceof CrossnodeError) throw error;
  const message = error instanceof Error ? error.message : String(error);
  const performedAction = /performing\s+\S+\s+action/i.test(message);
  if (!dispatched || !performedAction) {
    if (
      /not attached|detached|Element is not visible|outside of the viewport|not enabled|disabled|Element is not an <input>|Element is not a <select>|Cannot select option|not a checkbox|not a radio/i.test(
        message,
      )
    ) {
      fail('ELEMENT_NOT_ACTIONABLE', message.slice(0, 400));
    }
    if (/strict mode violation|syntax|unsupported/i.test(message)) {
      fail('INVALID_REQUEST', message.slice(0, 400));
    }
    if (/Timeout/i.test(message) && (!dispatched || /waiting for (?:locator|element|selector)/i.test(message))) {
      fail('TIMEOUT', message.slice(0, 400));
    }
  }
  fail(
    'BROWSER_EFFECT_UNKNOWN',
    'The page action may have taken effect. Inspect the current page and reconcile this operation before retrying.',
  );
}

async function withModifiers<T>(
  page: Page,
  modifiers: BrowserKeyModifier[] | undefined,
  work: () => Promise<T>,
): Promise<T> {
  if (!modifiers?.length) return work();
  for (const mod of modifiers) await page.keyboard.down(mod);
  try {
    return await work();
  } finally {
    for (const mod of [...modifiers].reverse()) {
      await page.keyboard.up(mod).catch(() => {});
    }
  }
}

async function raceWithDialog(
  observer: BrowserObserver,
  work: () => Promise<unknown>,
  timeoutMs = 10_000,
): Promise<void> {
  let unsubscribe = () => {};
  let dialogOpened = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dialogPromise = new Promise<void>((resolve) => {
    unsubscribe = observer.onDialogOpened(() => {
      dialogOpened = true;
      resolve();
    });
  });
  const deadlinePromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CrossnodeError('TIMEOUT', `Browser action timed out after ${timeoutMs}ms.`)),
      Math.max(timeoutMs + 2000, 10_000),
    );
    timer.unref?.();
  });
  const actionPromise = work();
  // Prevent unhandled rejection if a synchronous JS modal dialog preempts the Playwright round-trip.
  actionPromise.catch(() => {});
  try {
    await Promise.race([actionPromise, dialogPromise, deadlinePromise]);
    if (!dialogOpened) {
      await actionPromise;
    }
  } finally {
    unsubscribe();
    if (timer) clearTimeout(timer);
  }
}

export async function executeBrowserStep(
  ctx: BrowserActionExecutionContext,
  step: BrowserActionStepInput,
): Promise<void> {
  const timeout = step.timeout_ms ?? 5000;
  if (ctx.visual) ctx = { ...ctx, visualDeadline: Date.now() + timeout };
  let dispatched = false;
  let handleToDispose: ElementHandle<Element> | undefined;

  try {
    if (step.action === 'dialog') {
      dispatched = true;
      await ctx.observer.resolveDialog(step.accept !== false, step.value);
      await ctx.visual?.showThinkingCursor();
      return;
    }

    if (ctx.observer.getPendingDialog()) {
      fail(
        'BROWSER_DIALOG_PENDING',
        'A JavaScript modal dialog (alert/confirm/prompt) is currently blocking the page. Resolve it first with browser_action({ action: "dialog", accept: true|false, value?: "..." }).',
      );
    }

    if (step.action === 'wait_for') {
      await glide(ctx, step);
      if (step.wait_state === 'network_idle') {
        await ctx.page.waitForLoadState('networkidle', { timeout });
        return;
      }
      if (step.wait_url) {
        const needle = step.wait_url;
        await ctx.page.waitForURL((url) => url.href.includes(needle), { timeout });
        return;
      }
      if (step.wait_text) {
        await ctx.page.getByText(step.wait_text).first().waitFor({
          state: step.wait_state === 'hidden' || step.wait_state === 'detached' ? step.wait_state : 'visible',
          timeout,
        });
        return;
      }
      if (step.selector) {
        await ctx.page.locator(step.selector).first().waitFor({
          state: (step.wait_state as 'visible' | 'hidden' | 'attached' | 'detached' | undefined) ?? 'visible',
          timeout,
        });
        return;
      }
      if (step.ref) {
        const resolved = await ctx.ax.resolveRef(ctx.page, step.ref, ctx.docEpoch());
        handleToDispose = resolved.element ?? undefined;
        if (handleToDispose) {
          const desired = step.wait_state ?? 'visible';
          if (desired === 'visible' || desired === 'hidden') {
            await handleToDispose.waitForElementState(desired, { timeout });
          }
        }
        return;
      }
      let wait: ReturnType<typeof setTimeout> | undefined;
      try {
        await raceWithDialog(ctx.observer, () => new Promise<void>(resolve => {
          wait = setTimeout(resolve, Math.min(timeout, 15000));
        }), timeout);
      } finally {
        clearTimeout(wait);
      }
      if (ctx.observer.getPendingDialog()) fail('BROWSER_DIALOG_PENDING', 'Resolve the dialog before waiting.');
      return;
    }

    if (step.action === 'scroll') {
      const dx = step.delta_x ?? 0;
      const dy = step.delta_y ?? 480;
      if (step.ref || step.selector || step.point) {
        const center = await resolveCenter(ctx, step);
        await glide(ctx, step, { kind: 'point', point: center });
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          async () => {
            await ctx.page.mouse.move(center.x, center.y);
            await ctx.page.mouse.wheel(dx, dy);
          },
          timeout,
        );
      } else {
        await glide(ctx, step);
        dispatched = true;
        await raceWithDialog(ctx.observer, () => ctx.page.mouse.wheel(dx, dy), timeout);
      }
      return;
    }

    if (step.action === 'drag') {
      const from = await resolveCenter(ctx, step);
      await glide(ctx, step, { kind: 'point', point: from });
      const to = await resolveCenter(ctx, {
        ref: step.target_ref,
        selector: step.target_selector,
        point: step.target_point,
      });
      dispatched = true;
      await raceWithDialog(
        ctx.observer,
        async () => {
          await ctx.page.mouse.move(from.x, from.y);
          await ctx.page.mouse.down();
          try {
            await Promise.all([
              glide(ctx, step, { kind: 'point', point: to }, true),
              ctx.page.mouse.move(to.x, to.y, { steps: 10 }),
            ]);
          } finally {
            await ctx.page.mouse.up();
          }
        },
        timeout,
      );
      return;
    }

    if (step.action === 'upload') {
      await resolveUploadPaths(ctx, step.paths);
      const target = await resolveTarget(ctx, step, false);
      if (target.kind === 'element') handleToDispose = target.handle;
      if (target.kind === 'point') fail('INVALID_REQUEST', 'Select a file input for upload.');
      const total = step.paths?.length ?? 0;
      ctx.onUpload?.('uploading', total);
      try {
        await glide(ctx, step, target);
        const paths = await resolveUploadPaths(ctx, step.paths);
        const input = target.kind === 'element' ? target.handle : target.locator;
        ctx.assertControl?.();
        dispatched = true;
        await raceWithDialog(ctx.observer, () => input.setInputFiles(paths, { timeout }), timeout);
        ctx.onUpload?.('done', total);
        await ctx.visual?.showVisualCursor({ mode: 'upload', label: '已上传' });
      } catch (error) {
        ctx.onUpload?.('error', total);
        await ctx.visual?.showAttentionCursor('上传失败');
        throw error;
      }
      return;
    }

    if (step.action === 'click' || step.action === 'dblclick') {
      const target = await resolveTarget(ctx, step, true);
      if (target.kind === 'element') handleToDispose = target.handle;
      await glide(ctx, step, target);
      const clickOpts = {
        button: step.button ?? 'left',
        clickCount: step.action === 'dblclick' ? 2 : (step.click_count ?? 1),
        modifiers: step.modifiers,
        timeout,
      };
      if (target.kind === 'point') {
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          () =>
            withModifiers(ctx.page, step.modifiers, async () => {
              await ctx.page.mouse.click(target.point.x, target.point.y, {
                button: clickOpts.button,
                clickCount: clickOpts.clickCount,
              });
            }),
          timeout,
        );
      } else if (target.kind === 'element') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.handle.click(clickOpts), timeout);
      } else {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.locator.click(clickOpts), timeout);
      }
      return;
    }

    if (step.action === 'hover') {
      const target = await resolveTarget(ctx, step, true);
      if (target.kind === 'element') handleToDispose = target.handle;
      await glide(ctx, step, target);
      if (target.kind === 'point') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => ctx.page.mouse.move(target.point.x, target.point.y), timeout);
      } else if (target.kind === 'element') {
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          () => target.handle.hover({ modifiers: step.modifiers, timeout }),
          timeout,
        );
      } else {
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          () => target.locator.hover({ modifiers: step.modifiers, timeout }),
          timeout,
        );
      }
      return;
    }

    if (step.action === 'fill') {
      const target = await resolveTarget(ctx, step, false);
      if (target.kind === 'element') handleToDispose = target.handle;
      await glide(ctx, step, target);
      const text = step.value ?? '';
      if (target.kind === 'element') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.handle.fill(text, { timeout }), timeout);
      } else if (target.kind === 'locator') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.locator.fill(text, { timeout }), timeout);
      }
      return;
    }

    if (step.action === 'type') {
      const text = step.value ?? '';
      if (step.ref || step.selector) {
        const target = await resolveTarget(ctx, step, false);
        if (target.kind === 'element') handleToDispose = target.handle;
        await glide(ctx, step, target);
        if (target.kind === 'element') {
          dispatched = true;
          await raceWithDialog(
            ctx.observer,
            async () => {
              await target.handle.click({ timeout });
              if (step.clear) await target.handle.fill('', { timeout });
              if (text) await ctx.page.keyboard.type(text);
            },
            timeout,
          );
        } else if (target.kind === 'locator') {
          dispatched = true;
          await raceWithDialog(
            ctx.observer,
            async () => {
              await target.locator.click({ timeout });
              if (step.clear) await target.locator.fill('', { timeout });
              if (text) await ctx.page.keyboard.type(text);
            },
            timeout,
          );
        }
      } else {
        await glide(ctx, step);
        dispatched = true;
        if (text) await raceWithDialog(ctx.observer, () => ctx.page.keyboard.type(text), timeout);
      }
      return;
    }

    if (step.action === 'select') {
      const target = await resolveTarget(ctx, step, false);
      if (target.kind === 'element') handleToDispose = target.handle;
      await glide(ctx, step, target);
      const val = step.value ?? '';
      if (target.kind === 'element') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.handle.selectOption(val, { timeout }), timeout);
      } else if (target.kind === 'locator') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.locator.selectOption(val, { timeout }), timeout);
      }
      return;
    }

    if (step.action === 'check' || step.action === 'uncheck') {
      const target = await resolveTarget(ctx, step, false);
      if (target.kind === 'element') handleToDispose = target.handle;
      await glide(ctx, step, target);
      if (target.kind === 'element') {
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          () => (step.action === 'check' ? target.handle.check({ timeout }) : target.handle.uncheck({ timeout })),
          timeout,
        );
      } else if (target.kind === 'locator') {
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          () => (step.action === 'check' ? target.locator.check({ timeout }) : target.locator.uncheck({ timeout })),
          timeout,
        );
      }
      return;
    }

    if (step.action === 'press') {
      const key = step.value ?? 'Enter';
      const combo = step.modifiers?.length ? `${step.modifiers.join('+')}+${key}` : key;
      if (step.ref || step.selector) {
        const target = await resolveTarget(ctx, step, false);
        if (target.kind === 'element') handleToDispose = target.handle;
        await glide(ctx, step, target);
        if (target.kind === 'element') {
          dispatched = true;
          await raceWithDialog(ctx.observer, () => target.handle.press(combo, { timeout }), timeout);
        } else if (target.kind === 'locator') {
          dispatched = true;
          await raceWithDialog(ctx.observer, () => target.locator.press(combo, { timeout }), timeout);
        }
      } else {
        await glide(ctx, step);
        dispatched = true;
        await raceWithDialog(ctx.observer, () => ctx.page.keyboard.press(combo), timeout);
      }
      return;
    }
  } catch (error) {
    classifyActionFailure(error, dispatched);
  } finally {
    if (step.action === 'wait_for' && !ctx.observer.getPendingDialog()) await ctx.visual?.showThinkingCursor();
    if (handleToDispose) {
      await handleToDispose.dispose().catch(() => {});
    }
  }
}

function truncateUtf8(str: string, maxBytes: number): string {
  const buf = Buffer.from(str, 'utf8');
  if (buf.byteLength <= maxBytes) return str;
  // Slice safely at UTF-8 byte boundary
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

export async function executeBrowserEval(
  page: Page,
  input: BrowserEvalInput,
  observer?: BrowserObserver,
): Promise<BrowserEvalResult> {
  if (observer?.getPendingDialog()) {
    fail(
      'BROWSER_DIALOG_PENDING',
      'A JavaScript modal dialog is blocking page execution. Resolve it with browser_action({ action: "dialog" }) first.',
    );
  }
  const timeoutMs = Math.max(100, Math.min(10_000, input.timeout_ms ?? 5000));
  const awaitPromise = input.await_promise !== false;
  const startedAt = Date.now();

  const wrappedExpr = `(async () => {
    const __res = await (async () => (${input.expression}))();
    const __kind = __res === null ? 'null' : Array.isArray(__res) ? 'array' : typeof __res;
    if (__res === undefined) return { type: 'undefined', json: 'null', truncated: false };
    let __json;
    try {
      __json = JSON.stringify(__res);
      if (__json === undefined) __json = 'null';
    } catch {
      __json = JSON.stringify(String(__res));
    }
    const __maxChars = ${MAX_EVAL_JSON_BYTES};
    if (__json.length > __maxChars) {
      return { type: __kind, json: __json.slice(0, __maxChars), truncated: true };
    }
    return { type: __kind, json: __json, truncated: false };
  })()`;

  const syncWrappedExpr = `(() => {
    const __res = (${input.expression});
    const __kind = __res === null ? 'null' : Array.isArray(__res) ? 'array' : typeof __res;
    if (__res === undefined) return { type: 'undefined', json: 'null', truncated: false };
    let __json;
    try {
      __json = JSON.stringify(__res);
      if (__json === undefined) __json = 'null';
    } catch {
      __json = JSON.stringify(String(__res));
    }
    const __maxChars = ${MAX_EVAL_JSON_BYTES};
    if (__json.length > __maxChars) {
      return { type: __kind, json: __json.slice(0, __maxChars), truncated: true };
    }
    return { type: __kind, json: __json, truncated: false };
  })()`;

  let cdp: CDPSession | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubDialog = () => {};
  try {
    const ctx = typeof page.context === 'function' ? page.context() : undefined;
    if (ctx && typeof ctx.newCDPSession === 'function') {
      cdp = await ctx.newCDPSession(page);
      const evalPromise = cdp.send('Runtime.evaluate', {
        expression: awaitPromise ? wrappedExpr : syncWrappedExpr,
        awaitPromise,
        returnByValue: true,
        timeout: timeoutMs,
      });
      evalPromise.catch(() => {});
      const dialogRace = observer
        ? new Promise<never>((_, reject) => {
            unsubDialog = observer.onDialogOpened(() => {
              reject(
                new CrossnodeError(
                  'BROWSER_DIALOG_PENDING',
                  'Expression triggered a JavaScript modal dialog. Resolve it with browser_action({ action: "dialog" }).',
                ),
              );
            });
          })
        : new Promise<never>(() => {});
      const timeoutRace = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void cdp?.send('Runtime.terminateExecution').catch(() => {});
          reject(new CrossnodeError('TIMEOUT', `browser_eval timed out after ${timeoutMs}ms.`));
        }, timeoutMs + 250);
        timer.unref?.();
      });
      const evaluated = await Promise.race([evalPromise, dialogRace, timeoutRace]);
      if (evaluated.exceptionDetails) {
        const desc =
          evaluated.exceptionDetails.exception?.description ??
          evaluated.exceptionDetails.text ??
          'Uncaught exception';
        if (/execution was terminated/i.test(desc)) {
          fail('TIMEOUT', `browser_eval timed out after ${timeoutMs}ms.`);
        }
        return fail('INVALID_REQUEST', `browser_eval failed: ${desc.slice(0, 500)}`);
      }
      const raw = (evaluated.result?.value ?? { type: 'undefined', json: 'null', truncated: false }) as {
        type: string;
        json: string;
        truncated: boolean;
      };
      const byteLen = Buffer.byteLength(raw.json, 'utf8');
      if (raw.truncated || byteLen > MAX_EVAL_JSON_BYTES) {
        return {
          value: truncateUtf8(raw.json, MAX_EVAL_JSON_BYTES),
          type: raw.type,
          truncated: true,
        };
      }
      return {
        value: JSON.parse(raw.json),
        type: raw.type,
        truncated: false,
      };
    }

    // Fallback for mocked pages without CDP session support.
    const raw = await Promise.race([
      page.evaluate<{ type: string; json: string; truncated: boolean }>(
        awaitPromise ? wrappedExpr : syncWrappedExpr,
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new CrossnodeError('TIMEOUT', `browser_eval timed out after ${timeoutMs}ms.`)),
          timeoutMs,
        );
        timer.unref?.();
      }),
    ]);
    const byteLen = Buffer.byteLength(raw.json, 'utf8');
    if (raw.truncated || byteLen > MAX_EVAL_JSON_BYTES) {
      return {
        value: truncateUtf8(raw.json, MAX_EVAL_JSON_BYTES),
        type: raw.type,
        truncated: true,
      };
    }
    return {
      value: JSON.parse(raw.json),
      type: raw.type,
      truncated: false,
    };
  } catch (error) {
    if (error instanceof CrossnodeError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    if (/Timeout|terminated/i.test(msg) || (/Internal error/i.test(msg) && Date.now() - startedAt >= timeoutMs - 50)) {
      fail('TIMEOUT', `browser_eval timed out after ${timeoutMs}ms.`);
    }
    return fail('INVALID_REQUEST', `browser_eval failed: ${msg.slice(0, 500)}`);
  } finally {
    unsubDialog();
    if (timer) clearTimeout(timer);
    if (cdp) await cdp.detach().catch(() => {});
  }
}

export async function captureSmartScreenshot(
  page: Page,
  ax: BrowserAxTracker,
  docEpoch: number,
  options: BrowserScreenshotOptions,
  maxBytes: number,
): Promise<BrowserSmartScreenshotResult> {
  const format = options.format ?? 'auto';
  const fullPage = Boolean(options.full_page);

  let elementHandle: ElementHandle<Element> | undefined;
  let locator: Locator | undefined;
  if (options.ref) {
    const resolved = await ax.resolveRef(page, options.ref, docEpoch);
    if (!resolved.element) {
      fail('ELEMENT_NOT_ACTIONABLE', `Element ref "${options.ref}" cannot be screenshotted.`);
    }
    elementHandle = resolved.element;
  } else if (options.selector) {
    locator = page.locator(options.selector);
    if ((await locator.count()) !== 1) {
      fail('INVALID_REQUEST', 'Screenshot selector must match exactly one element.');
    }
  }

  const take = async (type: 'png' | 'jpeg', quality?: number): Promise<Buffer> => {
    const opts = type === 'jpeg' ? { type, quality: quality ?? 85 } : { type };
    if (elementHandle) return elementHandle.screenshot(opts);
    if (locator) return locator.screenshot(opts);
    return page.screenshot({ ...opts, fullPage });
  };

  try {
    if (format === 'jpeg') {
      const q = options.quality ?? 85;
      const bytes = await take('jpeg', q);
      if (bytes.byteLength <= maxBytes) {
        return { bytes, mime_type: 'image/jpeg', compressed: true };
      }
      for (const fallbackQ of [70, 50, 35]) {
        if (fallbackQ >= q) continue;
        const smaller = await take('jpeg', fallbackQ);
        if (smaller.byteLength <= maxBytes) {
          return { bytes: smaller, mime_type: 'image/jpeg', compressed: true };
        }
      }
      fail('OUTPUT_LIMIT', 'Browser screenshot exceeds 1 MiB even after JPEG compression.');
    }

    const png = await take('png');
    if (png.byteLength <= maxBytes || format === 'png') {
      if (png.byteLength > maxBytes) {
        fail('OUTPUT_LIMIT', 'PNG screenshot exceeds 1 MiB. Use format:"auto" or "jpeg".');
      }
      return { bytes: png, mime_type: 'image/png', compressed: false };
    }

    // format === 'auto' and PNG exceeded maxBytes: progressively compress as JPEG in strictly descending quality.
    const startQ = options.quality ?? 85;
    const qualityLadder = [startQ, ...[72, 55, 38, 25].filter((q) => q < startQ)];
    for (const q of qualityLadder) {
      const jpeg = await take('jpeg', q);
      if (jpeg.byteLength <= maxBytes) {
        return { bytes: jpeg, mime_type: 'image/jpeg', compressed: true };
      }
    }
    return fail('OUTPUT_LIMIT', 'Browser screenshot exceeds 1 MiB even after progressive JPEG compression.');
  } finally {
    if (elementHandle) await elementHandle.dispose().catch(() => {});
  }
}
