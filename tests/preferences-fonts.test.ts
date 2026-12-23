import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { procedures } from '../packages/coordinator/src/contracts.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';
import type { Backend } from '../packages/coordinator/src/backend.ts';
import {
  LOCAL_FONTS_CACHE_TTL_MS,
  LOCAL_FONTS_EXEC_TIMEOUT_MS,
  LOCAL_FONTS_MAX_BUFFER_BYTES,
  LOCAL_FONTS_MAX_ITEMS,
  createLocalFontDiscovery,
  normalizeDiscoveredFonts,
  parseLinuxFontsOutput,
  parseMacOsFontsOutput,
  parseWindowsFontsOutput,
} from '../packages/coordinator/src/local-fonts.ts';
import { WorkbenchPreferences } from '../packages/coordinator/src/preferences.ts';

test('WorkbenchPreferences persists font preferences, normalizes empty strings, and rejects unsafe values', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const prefs = new WorkbenchPreferences(db);
    const defaults = prefs.get();
    assert.equal(defaults.reply_font_style, 'sans');
    assert.equal(defaults.local_font_family, null);
    assert.equal(defaults.ui_font_family, null);
    assert.equal(defaults.mono_font_family, null);

    const updated = prefs.set('en', undefined, undefined, undefined, undefined, undefined, {
      reply_font_style: 'serif',
      local_font_family: '  JetBrains Mono  ',
      ui_font_family: '  SF Pro Text  ',
      mono_font_family: '  Fira Code  ',
    });
    assert.equal(updated.locale, 'en');
    assert.equal(updated.reply_font_style, 'serif');
    assert.equal(updated.local_font_family, 'JetBrains Mono');
    assert.equal(updated.ui_font_family, 'SF Pro Text');
    assert.equal(updated.mono_font_family, 'Fira Code');

    // Legacy 1-arg / 6-arg calls preserve typography settings.
    const afterLocale = prefs.set('zh-TW');
    assert.equal(afterLocale.locale, 'zh-TW');
    assert.equal(afterLocale.reply_font_style, 'serif');
    assert.equal(afterLocale.local_font_family, 'JetBrains Mono');
    assert.equal(afterLocale.ui_font_family, 'SF Pro Text');
    assert.equal(afterLocale.mono_font_family, 'Fira Code');

    // Partial updates preserve untouched font fields.
    const uiOnly = prefs.set('zh-TW', undefined, undefined, undefined, undefined, undefined, {
      ui_font_family: 'Inter',
    });
    assert.equal(uiOnly.reply_font_style, 'serif');
    assert.equal(uiOnly.local_font_family, 'JetBrains Mono');
    assert.equal(uiOnly.ui_font_family, 'Inter');
    assert.equal(uiOnly.mono_font_family, 'Fira Code');

    // Empty / whitespace-only string / null normalize to null independently.
    const clearedByEmpty = prefs.set(
      'zh-CN',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        local_font_family: '',
      },
    );
    assert.equal(clearedByEmpty.local_font_family, null);
    assert.equal(clearedByEmpty.ui_font_family, 'Inter');
    assert.equal(clearedByEmpty.mono_font_family, 'Fira Code');

    prefs.set('zh-CN', undefined, undefined, undefined, undefined, undefined, {
      local_font_family: 'Inter',
    });
    const clearedBySpaces = prefs.set(
      'zh-CN',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        local_font_family: '   ',
        ui_font_family: '   ',
      },
    );
    assert.equal(clearedBySpaces.local_font_family, null);
    assert.equal(clearedBySpaces.ui_font_family, null);
    assert.equal(clearedBySpaces.mono_font_family, 'Fira Code');

    prefs.set('zh-CN', undefined, undefined, undefined, undefined, undefined, {
      local_font_family: 'PingFang SC',
      ui_font_family: 'PingFang SC',
    });
    const clearedByNull = prefs.set(
      'zh-CN',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        local_font_family: null,
        ui_font_family: null,
        mono_font_family: null,
      },
    );
    assert.equal(clearedByNull.local_font_family, null);
    assert.equal(clearedByNull.ui_font_family, null);
    assert.equal(clearedByNull.mono_font_family, null);

    // Reject control chars, CSS syntax injection chars, and >100 char font names across all 3 keys.
    for (const bad of [
      'Bad\x00Font',
      'Bad\nFont',
      'Bad\x7fFont',
      'Inter; color: red',
      'Inter{foo}',
      'Inter<tag>',
      'Inter\\Slash',
      'Inter"Quote',
      "Inter'Single",
      'Inter`Tick',
      'A'.repeat(101),
    ]) {
      for (const field of ['local_font_family', 'ui_font_family', 'mono_font_family'] as const) {
        assert.throws(
          () =>
            prefs.set('zh-CN', undefined, undefined, undefined, undefined, undefined, {
              [field]: bad,
            }),
          { code: 'INVALID_REQUEST' },
        );
      }
    }

    // Corrupted SQLite rows safely degrade to null on get().
    for (const key of ['local_font_family', 'ui_font_family', 'mono_font_family'] as const) {
      db.prepare(
        'INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run(key, 'Bad;Font');
    }
    assert.equal(prefs.get().local_font_family, null);
    assert.equal(prefs.get().ui_font_family, null);
    assert.equal(prefs.get().mono_font_family, null);
  } finally {
    db.close();
  }
});

test('system.preferences.set and system.fonts.list schemas enforce font preference contracts', () => {
  assert.equal(procedures['system.preferences.set'].safeParse({}).success, false);
  assert.equal(
    procedures['system.preferences.set'].safeParse({ reply_font_style: 'sans' }).success,
    true,
  );
  for (const field of ['local_font_family', 'ui_font_family', 'mono_font_family'] as const) {
    assert.equal(
      procedures['system.preferences.set'].safeParse({ [field]: 'SF Pro Text' }).success,
      true,
    );
    assert.equal(procedures['system.preferences.set'].safeParse({ [field]: '' }).success, true);
    assert.equal(procedures['system.preferences.set'].safeParse({ [field]: '   ' }).success, true);
    assert.equal(procedures['system.preferences.set'].safeParse({ [field]: null }).success, true);
    assert.equal(
      procedures['system.preferences.set'].safeParse({ [field]: 'x'.repeat(101) }).success,
      false,
    );
    for (const unsafe of [
      'Font;x',
      'Font{x}',
      'Font<x>',
      'Font"x',
      "Font'x",
      'Font`x',
      'Font\\x',
      'Font\nx',
    ]) {
      assert.equal(
        procedures['system.preferences.set'].safeParse({ [field]: unsafe }).success,
        false,
        `Expected ${field}=${JSON.stringify(unsafe)} to be rejected`,
      );
    }
  }
  assert.equal(
    procedures['system.preferences.set'].safeParse({
      reply_font_style: 'serif',
      local_font_family: 'Inter',
      ui_font_family: 'SF Pro Text',
      mono_font_family: 'JetBrains Mono',
    }).success,
    true,
  );

  assert.equal(
    procedures['system.preferences.set'].safeParse({ reply_font_style: 'mono' }).success,
    false,
  );
  assert.equal(
    procedures['system.preferences.set'].safeParse({ local_font_scope: 'all' }).success,
    false,
  );

  assert.equal(procedures['system.fonts.list'].safeParse({}).success, true);
  assert.equal(procedures['system.fonts.list'].safeParse({ refresh: true }).success, true);
  assert.equal(procedures['system.fonts.list'].safeParse({ extra: 1 }).success, false);
});

test('local-fonts parsers handle macOS, Windows (single string & array), Linux, dedup, filtering, and 2000-item cap', () => {
  assert.deepEqual(
    parseMacOsFontsOutput(
      JSON.stringify([
        '.AppleSystemUIFont',
        '  Arial  ',
        'arial',
        'Bad;Font',
        'SF Pro Text',
        'Helvetica',
      ]),
    ),
    ['Arial', 'Helvetica', 'SF Pro Text'],
  );

  assert.deepEqual(parseWindowsFontsOutput('"Segoe UI"'), ['Segoe UI']);
  assert.deepEqual(parseWindowsFontsOutput('null'), []);
  assert.deepEqual(parseWindowsFontsOutput(''), []);
  assert.deepEqual(
    parseWindowsFontsOutput(JSON.stringify(['Segoe UI', '.Hidden', 'Calibri', 'calibri'])),
    ['Calibri', 'Segoe UI'],
  );

  assert.deepEqual(
    parseLinuxFontsOutput(
      'DejaVu Sans,DejaVu Sans Condensed\nNoto Sans CJK SC\n.Internal\ndejavu sans\nBad{Font}\n',
    ),
    ['DejaVu Sans', 'DejaVu Sans Condensed', 'Noto Sans CJK SC'],
  );

  const many = Array.from({ length: 2105 }, (_, i) => `Font-${String(i).padStart(4, '0')}`);
  const capped = normalizeDiscoveredFonts(many);
  assert.equal(capped.length, LOCAL_FONTS_MAX_ITEMS);
});

test('createLocalFontDiscovery caches for 5m TTL, supports refresh, and degrades gracefully on errors', async () => {
  let clock = 1_000_000;
  let calls = 0;
  const macDiscovery = createLocalFontDiscovery({
    platform: 'darwin',
    now: () => clock,
    exec: async (file, args, options) => {
      calls++;
      assert.equal(file, '/usr/bin/osascript');
      assert.equal(args[0], '-l');
      assert.equal(args[1], 'JavaScript');
      assert.equal(options.timeout, LOCAL_FONTS_EXEC_TIMEOUT_MS);
      assert.equal(options.maxBuffer, LOCAL_FONTS_MAX_BUFFER_BYTES);
      assert.equal(options.windowsHide, true);
      return {
        stdout: JSON.stringify(calls === 1 ? ['Inter', '.SFNS'] : ['Inter', 'Roboto']),
        stderr: '',
      };
    },
  });

  const first = await macDiscovery.list();
  assert.deepEqual(first, { fonts: ['Inter'], source: 'macos', cached: false });
  assert.equal(calls, 1);

  clock += 60_000;
  const second = await macDiscovery.list();
  assert.deepEqual(second, { fonts: ['Inter'], source: 'macos', cached: true });
  assert.equal(calls, 1);

  const forced = await macDiscovery.list({ refresh: true });
  assert.deepEqual(forced, { fonts: ['Inter', 'Roboto'], source: 'macos', cached: false });
  assert.equal(calls, 2);

  clock += LOCAL_FONTS_CACHE_TTL_MS + 1;
  const expired = await macDiscovery.list();
  assert.deepEqual(expired, { fonts: ['Inter', 'Roboto'], source: 'macos', cached: false });
  assert.equal(calls, 3);

  const winDiscovery = createLocalFontDiscovery({
    platform: 'win32',
    exec: async (file, args, options) => {
      assert.ok(file.toLowerCase().endsWith('\\system32\\windowspowershell\\v1.0\\powershell.exe'));
      assert.ok(args.includes('-NoProfile'));
      assert.equal(options.windowsHide, true);
      return { stdout: '"Consolas"', stderr: '' };
    },
  });
  assert.deepEqual(await winDiscovery.list(), {
    fonts: ['Consolas'],
    source: 'windows',
    cached: false,
  });

  const linuxDiscovery = createLocalFontDiscovery({
    platform: 'linux',
    exec: async (file, args) => {
      assert.equal(file, 'fc-list');
      assert.deepEqual(args, [':', 'family']);
      return { stdout: 'Ubuntu,Ubuntu Mono\n', stderr: '' };
    },
  });
  assert.deepEqual(await linuxDiscovery.list(), {
    fonts: ['Ubuntu', 'Ubuntu Mono'],
    source: 'linux',
    cached: false,
  });

  const failingDiscovery = createLocalFontDiscovery({
    platform: 'darwin',
    exec: async () => {
      throw new Error('ETIMEDOUT');
    },
  });
  assert.deepEqual(await failingDiscovery.list(), {
    fonts: [],
    source: 'unavailable',
    cached: false,
  });

  const invalidJsonDiscovery = createLocalFontDiscovery({
    platform: 'win32',
    exec: async () => ({ stdout: 'not-json', stderr: '' }),
  });
  assert.deepEqual(await invalidJsonDiscovery.list(), {
    fonts: [],
    source: 'unavailable',
    cached: false,
  });

  const unsupportedDiscovery = createLocalFontDiscovery({
    platform: 'freebsd',
  });
  assert.deepEqual(await unsupportedDiscovery.list(), {
    fonts: [],
    source: 'unavailable',
    cached: false,
  });
});

test('backend-dispatch forwards typography preferences on system.preferences.set', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const preferences = new WorkbenchPreferences(db);
    const mockBackend = { preferences } as unknown as Backend;

    const initial = (await dispatchManagementProcedure(
      mockBackend,
      'system.preferences.get',
      {},
    )) as {
      reply_font_style: string;
      local_font_family: string | null;
      ui_font_family: string | null;
      mono_font_family: string | null;
    };
    assert.equal(initial.reply_font_style, 'sans');
    assert.equal(initial.local_font_family, null);
    assert.equal(initial.ui_font_family, null);
    assert.equal(initial.mono_font_family, null);

    const updated = (await dispatchManagementProcedure(mockBackend, 'system.preferences.set', {
      reply_font_style: 'serif',
      local_font_family: 'Source Sans 3',
      ui_font_family: 'Inter',
      mono_font_family: 'JetBrains Mono',
    })) as {
      reply_font_style: string;
      local_font_family: string | null;
      ui_font_family: string | null;
      mono_font_family: string | null;
    };
    assert.equal(updated.reply_font_style, 'serif');
    assert.equal(updated.local_font_family, 'Source Sans 3');
    assert.equal(updated.ui_font_family, 'Inter');
    assert.equal(updated.mono_font_family, 'JetBrains Mono');
  } finally {
    db.close();
  }
});
