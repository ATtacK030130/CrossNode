import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { CDPSession, ElementHandle, Locator, Page } from 'playwright-core';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import type { BrowserAxTracker } from './browser-ax.ts';
import type { BrowserObserver } from './browser-observer.ts';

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

export interface BrowserActionExecutionContext {
  page: Page;
  ax: BrowserAxTracker;
  observer: BrowserObserver;
  docEpoch: () => number;
  /** Optional workspace root restricting `upload` paths to project files. */
  uploadRoot?: string;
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
  | { kind: 'point'; point: { x: number; y: number } };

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

async function resolveCenter(
  ctx: BrowserActionExecutionContext,
  spec: { ref?: string; selector?: string; point?: { x: number; y: number } },
): Promise<{ x: number; y: number }> {
  const target = await resolveTarget(ctx, spec, true);
  if (target.kind === 'point') return target.point;
  if (target.kind === 'element') {
    try {
      await target.handle.scrollIntoViewIfNeeded().catch(() => {});
      const box = await target.handle.boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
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
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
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

const SECRET_UPLOAD_BASENAME_RE = /^(?:\.env(?:\..+)?|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa|dsa))|\.(?:pem|key|p12|pfx)$/i;

function isOutsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

function resolveUploadPaths(paths: string[] | undefined, uploadRoot?: string): string[] {
  if (!paths || paths.length === 0) return [];
  const lexicalRoot = uploadRoot ? path.resolve(uploadRoot) : undefined;
  let realRoot = lexicalRoot;
  if (lexicalRoot) {
    try {
      realRoot = realpathSync(lexicalRoot);
    } catch {
      realRoot = lexicalRoot;
    }
  }
  return paths.map((raw) => {
    const resolved = path.isAbsolute(raw)
      ? path.resolve(raw)
      : lexicalRoot
        ? path.resolve(lexicalRoot, raw)
        : path.resolve(raw);
    if (lexicalRoot && isOutsideRoot(lexicalRoot, resolved)) {
      fail('SCOPE_DENIED', 'Browser file upload paths must stay inside the workspace root.');
    }
    let stats;
    try {
      stats = statSync(resolved);
    } catch {
      fail('NOT_FOUND', `Upload file does not exist: ${path.basename(resolved)}`);
    }
    if (!stats.isFile()) {
      fail('INVALID_REQUEST', `Upload path must be a regular file, not a directory: ${path.basename(resolved)}`);
    }
    let realPath = resolved;
    try {
      realPath = realpathSync(resolved);
    } catch {
      fail('NOT_FOUND', `Upload file cannot be resolved: ${path.basename(resolved)}`);
    }
    if (realRoot && isOutsideRoot(realRoot, realPath)) {
      fail('SCOPE_DENIED', 'Browser file upload symlinks cannot escape the workspace root.');
    }
    if (SECRET_UPLOAD_BASENAME_RE.test(path.basename(realPath)) || SECRET_UPLOAD_BASENAME_RE.test(path.basename(resolved))) {
      fail('SCOPE_DENIED', 'Uploading secret credential or .env files is blocked.');
    }
    return realPath;
  });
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

type ActionableDomTarget = Extract<ResolvedTarget, { kind: 'element' | 'locator' }>;

async function isContentEditableTarget(target: ActionableDomTarget): Promise<boolean> {
  const check = (el: Element): boolean =>
    el instanceof HTMLElement &&
    el.isContentEditable &&
    el.tagName !== 'INPUT' &&
    el.tagName !== 'TEXTAREA';
  try {
    if (target.kind === 'element') {
      return typeof target.handle.evaluate === 'function' ? await target.handle.evaluate(check) : false;
    }
    return typeof target.locator.evaluate === 'function' ? await target.locator.evaluate(check) : false;
  } catch {
    return false;
  }
}

async function readEditableText(target: ActionableDomTarget): Promise<string> {
  const read = (el: Element): string =>
    (el instanceof HTMLElement ? el.innerText : el.textContent ?? '').replace(/\u200B/g, '');
  return target.kind === 'element' ? target.handle.evaluate(read) : target.locator.evaluate(read);
}

async function selectAllInEditable(target: ActionableDomTarget): Promise<void> {
  const selectAll = (el: Element) => {
    if (el instanceof HTMLElement) el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  };
  if (target.kind === 'element') await target.handle.evaluate(selectAll);
  else await target.locator.evaluate(selectAll);
}

async function clearContentEditable(
  ctx: BrowserActionExecutionContext,
  target: ActionableDomTarget,
): Promise<void> {
  const existing = await readEditableText(target);
  if (existing.replace(/\r?\n/g, '').length === 0) return;
  await ctx.page.keyboard.press('ControlOrMeta+a');
  await ctx.page.keyboard.press('Backspace');
  const remaining = await readEditableText(target);
  if (remaining.replace(/\r?\n/g, '').length > 0) {
    await selectAllInEditable(target);
    await ctx.page.keyboard.press('Backspace');
  }
}

async function fillContentEditable(
  ctx: BrowserActionExecutionContext,
  target: ActionableDomTarget,
  text: string,
  timeout: number,
): Promise<void> {
  if (target.kind === 'element') {
    await target.handle.click({ timeout });
  } else {
    await target.locator.click({ timeout });
  }
  await clearContentEditable(ctx, target);
  if (!text) return;

  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let firedRealKeyAfterLastInsert = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) {
      await ctx.page.keyboard.press('Shift+Enter');
      firedRealKeyAfterLastInsert = true;
    }
    const line = lines[i]!;
    if (!line) continue;
    const isLastLine = i === lines.length - 1;
    if (isLastLine) {
      const chars = Array.from(line);
      const lastChar = chars[chars.length - 1]!;
      if (/^[\x20-\x7e]$/.test(lastChar)) {
        const prefix = chars.slice(0, -1).join('');
        if (prefix) await ctx.page.keyboard.insertText(prefix);
        await ctx.page.keyboard.type(lastChar);
        firedRealKeyAfterLastInsert = true;
        continue;
      }
    }
    await ctx.page.keyboard.insertText(line);
    firedRealKeyAfterLastInsert = false;
  }

  if (!firedRealKeyAfterLastInsert) {
    // Non-ASCII tails use Input.insertText without keydown/keyup in Chromium; some rich-text
    // frameworks only reconcile send-button state after a real keystroke.
    const beforeProbe = (await readEditableText(target)).replace(/\r?\n/g, '');
    await ctx.page.keyboard.type('a');
    const afterProbe = (await readEditableText(target)).replace(/\r?\n/g, '');
    if (afterProbe !== beforeProbe && afterProbe.endsWith('a')) {
      await ctx.page.keyboard.press('Backspace');
    }
  }
}

function canUseRichKeyboardFill(ctx: BrowserActionExecutionContext): boolean {
  const keyboard = ctx.page.keyboard as Partial<Page['keyboard']> | undefined;
  return (
    typeof keyboard?.insertText === 'function' &&
    typeof keyboard?.press === 'function' &&
    typeof keyboard?.type === 'function'
  );
}

export async function executeBrowserStep(
  ctx: BrowserActionExecutionContext,
  step: BrowserActionStepInput,
): Promise<void> {
  const timeout = step.timeout_ms ?? 5000;
  let dispatched = false;
  let handleToDispose: ElementHandle<Element> | undefined;

  try {
    if (step.action === 'dialog') {
      dispatched = true;
      await ctx.observer.resolveDialog(step.accept !== false, step.value);
      return;
    }

    if (ctx.observer.getPendingDialog()) {
      fail(
        'BROWSER_DIALOG_PENDING',
        'A JavaScript modal dialog (alert/confirm/prompt) is currently blocking the page. Resolve it first with browser_action({ action: "dialog", accept: true|false, value?: "..." }).',
      );
    }

    if (step.action === 'wait_for') {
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
      await new Promise((resolve) => setTimeout(resolve, Math.min(timeout, 15000)));
      return;
    }

    if (step.action === 'scroll') {
      const dx = step.delta_x ?? 0;
      const dy = step.delta_y ?? 480;
      if (step.ref || step.selector || step.point) {
        const center = await resolveCenter(ctx, step);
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
        dispatched = true;
        await raceWithDialog(ctx.observer, () => ctx.page.mouse.wheel(dx, dy), timeout);
      }
      return;
    }

    if (step.action === 'drag') {
      const from = await resolveCenter(ctx, step);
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
          await ctx.page.mouse.move(to.x, to.y, { steps: 10 });
          await ctx.page.mouse.up();
        },
        timeout,
      );
      return;
    }

    if (step.action === 'upload') {
      const resolvedPaths = resolveUploadPaths(step.paths, ctx.uploadRoot);
      const target = await resolveTarget(ctx, step, false);
      if (target.kind === 'element') {
        handleToDispose = target.handle;
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.handle.setInputFiles(resolvedPaths, { timeout }), timeout);
      } else if (target.kind === 'locator') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => target.locator.setInputFiles(resolvedPaths, { timeout }), timeout);
      }
      return;
    }

    if (step.action === 'click' || step.action === 'dblclick') {
      const target = await resolveTarget(ctx, step, true);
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
        handleToDispose = target.handle;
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
      if (target.kind === 'point') {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => ctx.page.mouse.move(target.point.x, target.point.y), timeout);
      } else if (target.kind === 'element') {
        handleToDispose = target.handle;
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
      const text = step.value ?? '';
      if (target.kind === 'element') {
        handleToDispose = target.handle;
        const rich = canUseRichKeyboardFill(ctx) && (await isContentEditableTarget(target));
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          () => (rich ? fillContentEditable(ctx, target, text, timeout) : target.handle.fill(text, { timeout })),
          timeout,
        );
      } else if (target.kind === 'locator') {
        const rich = canUseRichKeyboardFill(ctx) && (await isContentEditableTarget(target));
        dispatched = true;
        await raceWithDialog(
          ctx.observer,
          () => (rich ? fillContentEditable(ctx, target, text, timeout) : target.locator.fill(text, { timeout })),
          timeout,
        );
      }
      return;
    }

    if (step.action === 'type') {
      const text = step.value ?? '';
      if (step.ref || step.selector) {
        const target = await resolveTarget(ctx, step, false);
        if (target.kind === 'element') {
          handleToDispose = target.handle;
          const richClear = Boolean(step.clear) && canUseRichKeyboardFill(ctx) && (await isContentEditableTarget(target));
          dispatched = true;
          await raceWithDialog(
            ctx.observer,
            async () => {
              await target.handle.click({ timeout });
              if (step.clear) {
                if (richClear) await clearContentEditable(ctx, target);
                else await target.handle.fill('', { timeout });
              }
              if (text) await ctx.page.keyboard.type(text);
            },
            timeout,
          );
        } else if (target.kind === 'locator') {
          const richClear = Boolean(step.clear) && canUseRichKeyboardFill(ctx) && (await isContentEditableTarget(target));
          dispatched = true;
          await raceWithDialog(
            ctx.observer,
            async () => {
              await target.locator.click({ timeout });
              if (step.clear) {
                if (richClear) await clearContentEditable(ctx, target);
                else await target.locator.fill('', { timeout });
              }
              if (text) await ctx.page.keyboard.type(text);
            },
            timeout,
          );
        }
      } else {
        dispatched = true;
        if (text) await raceWithDialog(ctx.observer, () => ctx.page.keyboard.type(text), timeout);
      }
      return;
    }

    if (step.action === 'select') {
      const target = await resolveTarget(ctx, step, false);
      const val = step.value ?? '';
      if (target.kind === 'element') {
        handleToDispose = target.handle;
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
      if (target.kind === 'element') {
        handleToDispose = target.handle;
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
        if (target.kind === 'element') {
          handleToDispose = target.handle;
          dispatched = true;
          await raceWithDialog(ctx.observer, () => target.handle.press(combo, { timeout }), timeout);
        } else if (target.kind === 'locator') {
          dispatched = true;
          await raceWithDialog(ctx.observer, () => target.locator.press(combo, { timeout }), timeout);
        }
      } else {
        dispatched = true;
        await raceWithDialog(ctx.observer, () => ctx.page.keyboard.press(combo), timeout);
      }
      return;
    }
  } catch (error) {
    classifyActionFailure(error, dispatched);
  } finally {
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
      page.evaluate(
        async ({ expr, awaitResult }) => {
          const fn = new Function(`"use strict"; return (${expr});`);
          let result = fn();
          if (awaitResult && result && typeof (result as PromiseLike<unknown>).then === 'function') {
            result = await result;
          }
          const kind = result === null ? 'null' : Array.isArray(result) ? 'array' : typeof result;
          if (result === undefined) return { type: 'undefined', json: 'null', truncated: false };
          try {
            const json = JSON.stringify(result);
            return { type: kind, json: json === undefined ? 'null' : json, truncated: false };
          } catch {
            return { type: kind, json: JSON.stringify(String(result)), truncated: false };
          }
        },
        { expr: input.expression, awaitResult: awaitPromise },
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
    if (byteLen > MAX_EVAL_JSON_BYTES) {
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
