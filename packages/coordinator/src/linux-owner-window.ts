import type { BrowserType } from 'playwright-core';
import {
  linuxChromiumSandboxEnabled,
  resolveBrowserExecutable,
} from './browser-runtime-installer.ts';

/** Sanitize one-time launch URLs/tokens before surfacing Chromium startup diagnostics. */
export function sanitizeOwnerWindowError(error: unknown, launchUrl: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = raw.split(/\r?\n/).find((line) => line.trim())?.trim() ?? '';
  return firstLine
    .replaceAll(launchUrl, '<launch_url>')
    .replace(/\/launch\/[A-Za-z0-9._~%-]+/g, '/launch/<redacted>');
}

/** The Owner cookie is not scoped to a port. Never use the system profile or
 * a task browser. An empty userDataDir creates a disposable Chromium profile. */
export async function openLinuxOwnerWindow(
  launchUrl: string,
  onClose: () => void,
  launcher?: Pick<BrowserType, 'launchPersistentContext'>,
  env: NodeJS.ProcessEnv = process.env,
) {
  const { executablePath, channel } = resolveBrowserExecutable({ platform: 'linux', env });
  const chromium = launcher ?? (await import('playwright-core')).chromium;
  const context = await chromium.launchPersistentContext('', {
    executablePath,
    channel,
    headless: false,
    chromiumSandbox: linuxChromiumSandboxEnabled(env, 'linux'),
    viewport: null,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    // Only the blank app window appears in /proc/<pid>/cmdline. Playwright
    // navigates over its private pipe, not an externally reachable CDP port.
    args: ['--app=about:blank'],
    ignoreDefaultArgs: ['about:blank'],
  });
  try {
    const page = context.pages()[0];
    const response = await page.goto(launchUrl, { waitUntil: 'domcontentloaded' });
    if (!response?.ok()) throw new Error('The Owner window did not load.');
    page.once('close', onClose);
    if (page.isClosed()) onClose();
    return context;
  } catch (error) {
    await context.close();
    throw error;
  }
}
