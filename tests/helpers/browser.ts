import type { TestContext } from 'node:test';
import { chromium, type LaunchOptions } from 'playwright-core';

/** Prefer installed browsers; the default also honors PLAYWRIGHT_BROWSERS_PATH. */
export async function testBrowser(t: TestContext, options: LaunchOptions = {}) {
  const channels = process.platform === 'win32' ? ['msedge', 'chrome', undefined] : ['chrome', 'msedge', undefined];
  for (const channel of channels) {
    try {
      const browser = await chromium.launch({ ...options, channel, headless: true });
      t.after(() => browser.close());
      return browser;
    } catch (error) {
      if (!/Executable doesn't exist|is not found at/.test(String(error))) throw error;
    }
  }
  t.skip('No installed Edge, Chrome or Playwright Chromium is available.');
  return null;
}
