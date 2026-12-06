# Workbench interface languages

Crossnode supports Simplified Chinese (`zh-CN`, default) and English (`en`). Select the interface language under **Settings → Preferences → Language**. Selection applies immediately without remounting active forms or restarting Agent sessions.

## Persistence and API

- `system.preferences.get` returns `{ locale: 'zh-CN' | 'en' }`.
- `system.preferences.set` accepts the same object. Existing authenticated Owner API rules apply. Unsupported locales and unrelated fields are rejected.
- The preference is saved in the catalogue database, separate from Agent configuration. It survives backend restarts and desktop port changes.
- The local web server embeds the saved, validated locale into the root HTML before the first render. No remote translation service is used.
- Same-origin windows receive live updates through the browser storage event. The UI changes only after the save succeeds; failures remain visible.

## Adding interface copy

Use `t('中文文案', 'English copy', { optional: 'interpolation' })` from `lib-i18n.ts`, and subscribe with `useLocale()` in components that display translations. Use named placeholders rather than translating interpolated user content. Recompute translated `useMemo` values when the locale changes.

Do not translate protocol identifiers, model IDs, paths, user-created names, user messages, model responses, code, or raw diagnostics. Interface language never becomes an Agent language instruction. Existing stored activity text, notices, and audit records keep their original text; app-owned live status labels follow the selected language.

For module-level label tables, use locale-aware getters or `liveMessages(() => ...)`. Do not evaluate `t()` once at module load and retain the result forever. Only application-owned static labels may use these helpers; never wrap API data in a translation proxy. UI labels are not stable IDs and must not control task state or tool classification.

The current routed React application is localized. Older unused prototype entrypoints remain historical source, not a separately shipped English interface. OS file-picker controls and raw native/Agent diagnostics follow their originating environment.

## Verification

- `npm run check` and `npm run build:workbench`
- `node --test tests/workbench-localization.test.ts tests/chat-localization.test.ts tests/chat-localization-browser.test.ts tests/workbench-localization-browser.test.ts`
- Browser checks cover bidirectional switching, composer and registration drafts, permission selection, same-origin windows, light/dark and narrow layouts, and fresh-context startup after restarting the real local backend on a new port.
- Fixtures do not connect to real servers or call models.

Screenshots from the local acceptance fixture are in `.scratch/i18n-acceptance/`.
