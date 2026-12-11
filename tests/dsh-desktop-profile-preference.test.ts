import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preferDshDesktopProfile } from '../packages/agent-host/src/agent-loader.ts';

const official = { 'deepseek-official': {} };

test('unpinned DSH profiles import Desktop when web is absent or Desktop picks a custom route', () => {
  // Desktop-only install: profiles/web is missing and reads as empty, so Desktop's official
  // default (and its model catalogue) must be imported instead of being dropped.
  assert.equal(
    preferDshDesktopProfile(
      { providers: {}, defaults: {} },
      { providers: official, defaults: { provider: 'deepseek-official' } },
    ),
    true,
  );
  // web already carries the official route: keep it unless Desktop selects a custom one.
  assert.equal(
    preferDshDesktopProfile(
      { providers: official, defaults: { provider: 'deepseek-official' } },
      { providers: official, defaults: { provider: 'deepseek-official' } },
    ),
    false,
  );
  assert.equal(
    preferDshDesktopProfile(
      { providers: official, defaults: {} },
      { providers: { ...official, relay: {} }, defaults: { provider: 'relay' } },
    ),
    true,
  );
  // Missing or unusable Desktop profile never wins.
  assert.equal(preferDshDesktopProfile({ providers: {}, defaults: {} }, undefined), false);
  assert.equal(
    preferDshDesktopProfile({ providers: {}, defaults: {} }, { providers: {}, defaults: { provider: 'relay' } }),
    false,
  );
  assert.equal(
    preferDshDesktopProfile({ providers: {}, defaults: {} }, { providers: official, defaults: {} }),
    false,
  );
});
