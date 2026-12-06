import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantSchema, toolSchemas } from '../packages/contracts/src/index.ts';
import { visualTarget, publicIpv4, VisualBrowser } from '../packages/p0-host/src/visual.ts';

test('Visual website access requires an explicit public HTTPS origin', () => {
  const base = {
    id: 'visual',
    token_hash: 'a'.repeat(64),
    session_id: 'session',
    workspace_id: 'workspace',
    modes: ['read'],
    expires_at: new Date(Date.now() + 3600000).toISOString(),
    command_profiles: [],
    visual_origins: ['https://belay.coldsmirk.com'],
  };
  const grant = grantSchema.parse(base);
  assert.equal(
    visualTarget('https://belay.coldsmirk.com/product', grant).origin,
    grant.visual_origins[0],
  );
  for (const url of [
    'http://belay.coldsmirk.com/',
    'https://127.0.0.1/',
    'https://example.com/',
    'https://belay.coldsmirk.com.evil.test/',
  ])
    assert.throws(() => visualTarget(url, grant), { code: 'SCOPE_DENIED' });
  for (const origin of [
    'http://belay.coldsmirk.com',
    'https://localhost',
    'https://127.0.0.1',
    'https://belay.coldsmirk.com:8443',
  ])
    assert.equal(grantSchema.safeParse({ ...base, visual_origins: [origin] }).success, false);
  assert.equal(
    toolSchemas.visual_capture.safeParse({ url: 'https://belay.coldsmirk.com/', width: 2561 })
      .success,
    false,
  );
});

test('Visual network policy rejects private, link-local and reserved IPv4 addresses', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.1.1',
    '172.16.1.1',
    '192.168.1.1',
    '100.64.1.2',
    '169.254.169.254',
    '198.18.1.1',
    '198.51.100.2',
    '203.0.113.1',
    '0.0.0.0',
    '224.0.0.1',
    '256.1.1.1',
  ])
    assert.equal(publicIpv4(address), false, address);
  assert.equal(publicIpv4('8.8.8.8'), true);
});

test('A closed visual host rejects captures before browser launch', async () => {
  const browser = new VisualBrowser();
  await browser.close();
  await assert.rejects(browser.capture({} as never, {} as never), { code: 'STATE_UNKNOWN' });
});
