import { resolve4 } from 'node:dns/promises';
import type { Browser } from 'playwright-core';
import { fail } from '../../contracts/src/index.ts';
import type { Grant } from '../../contracts/src/index.ts';
import { hash } from './hash.ts';

export interface VisualRequest {
  url: string;
  width: number;
  height: number;
  scroll_y: number;
  hover_selector?: string;
  color_scheme: 'light' | 'dark';
  frame_offsets_ms: number[];
}

export function publicIpv4(address: string) {
  const octets = address.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  )
    return false;
  const [a, b, c] = octets;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function visualTarget(url: string, grant: Grant) {
  const target = new URL(url);
  if (
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    target.port ||
    !grant.visual_origins.includes(target.origin)
  )
    fail('SCOPE_DENIED', 'Visual capture requires an explicitly granted public HTTPS origin.');
  return target;
}

export class VisualBrowser {
  private active = false;
  private closed = false;
  private browser?: Browser;
  async close() {
    this.closed = true;
    await this.browser?.close().catch(() => {});
  }
  async capture(grant: Grant, input: VisualRequest) {
    if (this.closed) fail('STATE_UNKNOWN', 'Visual browser host is closed.');
    if (this.active) fail('BUSY', 'Another visual capture is already running.');
    const target = visualTarget(input.url, grant);
    const offsets = input.frame_offsets_ms;
    if (offsets.some((value, index) => index && value <= offsets[index - 1]))
      fail('INVALID_REQUEST', 'Frame offsets must be strictly increasing.');
    this.active = true;
    let browser: Browser | undefined;
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      void browser?.close().catch(() => {});
    }, 38000);
    try {
      const origins = grant.visual_origins;
      const pinned = await Promise.all(
        origins.map(async (origin) => {
          const hostname = new URL(origin).hostname;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const addresses = await Promise.race([
            resolve4(hostname),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('Visual DNS lookup timed out')), 5000);
            }),
          ]).finally(() => clearTimeout(timer));
          if (!addresses.length || addresses.some((address) => !publicIpv4(address)))
            fail('SCOPE_DENIED', 'Visual origin must resolve only to public IPv4 addresses.');
          return { hostname, address: addresses[0] };
        }),
      );
      const { chromium } = await import('playwright-core');
      if (this.closed || timedOut)
        fail('STATE_UNKNOWN', 'Visual capture was stopped before browser launch.');
      browser = await chromium.launch({
        channel: 'msedge',
        headless: true,
        timeout: 15000,
        args: [
          '--no-proxy-server',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
          '--host-resolver-rules=' +
            pinned.map(({ hostname, address }) => 'MAP ' + hostname + ' ' + address).join(',') +
            ',MAP * ~NOTFOUND',
        ],
      });
      this.browser = browser;
      if (this.closed || timedOut)
        fail('STATE_UNKNOWN', 'Visual capture was stopped before navigation.');
      const context = await browser.newContext({
        viewport: { width: input.width, height: input.height },
        colorScheme: input.color_scheme,
        acceptDownloads: false,
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(15000);
      const blocked = new Set<string>();
      let requests = 0;
      await context.route('**/*', async (route) => {
        let url: URL;
        try {
          url = new URL(route.request().url());
        } catch {
          await route.abort();
          return;
        }
        if (
          url.protocol === 'https:' &&
          origins.includes(url.origin) &&
          !url.username &&
          !url.password &&
          !url.port &&
          ['GET', 'HEAD'].includes(route.request().method()) &&
          ++requests <= 300
        )
          await route.continue();
        else {
          if (blocked.size < 30) blocked.add(url.origin);
          await route.abort();
        }
      });
      await context.routeWebSocket('**/*', (socket) => socket.close());
      context.on('page', (popup) => {
        if (popup !== page) void popup.close();
      });
      page.on('dialog', (dialog) => void dialog.dismiss());
      await page.goto(target.href, { waitUntil: 'domcontentloaded' });
      if (!origins.includes(new URL(page.url()).origin))
        fail('SCOPE_DENIED', 'Visual page redirected outside its granted origins.');
      let fontTimer: ReturnType<typeof setTimeout> | undefined;
      const fontsReady = await Promise.race([
        page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => false),
        new Promise<boolean>((resolve) => {
          fontTimer = setTimeout(() => resolve(false), 2000);
        }),
      ]).finally(() => clearTimeout(fontTimer));
      if (input.scroll_y) await page.evaluate((y) => window.scrollTo(0, y), input.scroll_y);
      if (input.hover_selector) {
        const targetElement = page.locator(input.hover_selector);
        if ((await targetElement.count()) !== 1)
          fail('INVALID_REQUEST', 'Hover selector must match exactly one element.');
        await targetElement.hover();
      }
      const styles = await page.evaluate(() => {
        return ['body', 'h1', 'h2', 'button']
          .map((selector) => {
            const element = document.querySelector(selector);
            if (!element) return null;
            const style = getComputedStyle(element);
            return {
              selector,
              font_family: style.fontFamily.slice(0, 180),
              font_size: style.fontSize,
              font_weight: style.fontWeight,
              color: style.color,
              background: style.backgroundColor,
            };
          })
          .filter(Boolean);
      });
      const frames = [];
      const sequenceStart = performance.now();
      for (const offset of offsets) {
        await page.waitForTimeout(Math.max(0, offset - (performance.now() - sequenceStart)));
        const elapsed = Math.round(performance.now() - sequenceStart);
        const bytes = await page.screenshot({ type: 'png', fullPage: false, timeout: 10000 });
        if (bytes.length > 1024 * 1024)
          fail('OUTPUT_LIMIT', 'Visual frame exceeds 1 MiB; reduce the viewport size.');
        frames.push({
          offset_ms: offset,
          actual_offset_ms: elapsed,
          mime_type: 'image/png' as const,
          sha256: hash(bytes),
          bytes: bytes.length,
          image_base64: bytes.toString('base64'),
        });
      }
      return {
        url: page.url(),
        title: await page.title(),
        viewport: page.viewportSize(),
        color_scheme: input.color_scheme,
        scroll_y: input.scroll_y,
        hover_selector: input.hover_selector ?? null,
        styles,
        frames,
        blocked_cross_origin_resources: true,
        blocked_origins: [...blocked],
        fonts_ready: fontsReady,
        requests_attempted: requests,
        isolated_profile: true,
      };
    } finally {
      clearTimeout(deadline);
      try {
        await browser?.close();
      } finally {
        this.browser = undefined;
        this.active = false;
      }
    }
  }
}
