import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const src = (name: string) => readFile(new URL(`../packages/workbench/src/${name}`, import.meta.url), 'utf8');

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `rule ${selector}`);
  return match[1]!;
}

test('agent reply prose follows --reply-font while serif stays the default', async () => {
  const theme = await src('styles-theme.css');
  assert.match(theme, /--reply-font:\s*var\(--serif\);/);
  // Sans/local overrides are applied inline by lib-typography.ts, not via a data-attribute rule.
  assert.ok(!theme.includes("[data-reply-font='sans']"));

  for (const [file, selector] of [
    ['styles-assistant-output.css', '.assistant-output-replies .md'],
    ['styles-chat.css', '.msg-agent .md'],
    ['styles-conversation-motion.css', '.timeline-message .md'],
  ] as const) {
    assert.match(
      ruleBody(await src(file), selector),
      /font-family:\s*var\(--reply-font,\s*var\(--serif\)\);/,
      `${file} ${selector}`,
    );
  }
});

test('brand and member-card serif typography is not tied to the reply font', async () => {
  for (const file of ['styles-member-card.css', 'styles-member-card-grok.css']) {
    const css = await src(file);
    assert.ok(!css.includes('--reply-font'), file);
    assert.ok(css.includes('var(--serif)'), file);
  }
});

test('typography is applied before first paint and there is a single reply-font control', async () => {
  const app = await src('app.tsx');
  assert.match(app, /^applyTypographyToDocument\(readStoredTypography\(\)\);/m);
  const shell = await src('view-shell.tsx');
  assert.ok(!/REPLY_FONT_KEY|crossnode\.replyFont/.test(shell), 'legacy localStorage-only reply font removed');
  const system = await src('view-system.tsx');
  assert.equal(system.match(/id="settings-reply-font"/g)?.length, 1);
});

test('settings form reloads when another window saves typography', async () => {
  const system = await src('view-system.tsx');
  assert.match(
    system,
    /event\.key !== TYPOGRAPHY_STORAGE_KEY && event\.key !== null\) return;\s*reloadPreferences\(\);/,
  );
  assert.match(system, /window\.addEventListener\('storage', sync\);/);
});
