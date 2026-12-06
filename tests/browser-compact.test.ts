import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

test(
  'Real browser snapshots bound text and controls, scope regions and consume events without replay',
  { skip: process.platform !== 'win32', timeout: 40000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-browser-compact-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const backend = new Backend(host);
    const browsers = backend.browsers;
    await host.listen();
    await fs.writeFile(
      fixture.bridge.endpoint_file!,
      JSON.stringify({
        endpoint: 'http://127.0.0.1:' + String((host.server!.address() as { port: number }).port),
      }),
    );
    fixture.config.grants[0].browser_ids = ['compact-browser'];
    host.config.grants[0].browser_ids = ['compact-browser'];
    const bridge = new BridgeClient(fixture.bridge);
    const server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(
        '<!doctype html><title>Compact fixture</title>' +
          '<p>' +
          'Long page text '.repeat(5000) +
          '</p>' +
          Array.from(
            { length: 110 },
            (_, index) => '<button id="outside-' + index + '">Outside ' + index + '</button>',
          ).join('') +
          '<section id="target"><p id="state">Region content</p><button id="change" onclick="document.querySelector(\'#state\').textContent=\'Changed\'">Change region</button><input aria-label="Scoped input" /></section>' +
          '<section class="duplicate">One</section><section class="duplicate">Two</section>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + String((server.address() as { port: number }).port);
    t.after(async () => {
      await browsers.closeAll();
      await backend.close();
      await host.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      const real = await fs.realpath(directory);
      assert.equal(real, path.resolve(directory));
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-browser-compact-'));
      await fs.rm(real, { recursive: true });
    });
    await browsers.create(host, {
      id: 'compact-browser',
      url: origin,
      channel: 'msedge',
      width: 800,
      height: 600,
    });
    const full = await browsers.snapshot(host, 'compact-browser');
    const bridgeSnapshot = (await bridge.call('browser_snapshot', {
      browser_id: 'compact-browser',
    })) as { data: any };
    assert.equal(
      bridgeSnapshot.data.detail,
      'compact',
      'Bridge defaults local browser snapshots to compact',
    );
    assert.equal(bridgeSnapshot.data.text.length, 6000);
    assert.equal(Object.hasOwn(bridgeSnapshot.data, 'browser_events'), false);
    const ownerSnapshot = (await backend.invoke({
      api_version: '1',
      request_id: 'owner-full-snapshot',
      method: 'browsers.snapshot',
      params: { project_id: host.config.workspace.id, browser_id: 'compact-browser' },
    })) as { data: any };
    assert.equal(ownerSnapshot.data.detail, 'full', 'Owner API remains full by default');
    assert.equal(ownerSnapshot.data.text.length, 60000);
    const compact = await browsers.snapshot(host, 'compact-browser', { detail: 'compact' });
    assert.equal(full.detail, 'full', 'Owner default remains full');
    assert.equal(full.text.length, 60000);
    assert.equal(full.elements.length, 100);
    assert.equal(compact.text.length, 6000);
    assert.equal(compact.elements.length, 30);
    assert.equal(compact.text_truncated, true);
    assert.equal(compact.truncated, true);
    assert.equal(compact.elements_truncated, true);
    assert.equal(
      Object.hasOwn(compact, 'browser_events'),
      false,
      'No implicit historical event replay',
    );
    const fullBytes = Buffer.byteLength(JSON.stringify(full));
    const compactBytes = Buffer.byteLength(JSON.stringify(compact));
    assert.ok(compactBytes < fullBytes * 0.25, 'Compact page should be substantially smaller');
    t.diagnostic(
      JSON.stringify({
        full_bytes: fullBytes,
        compact_bytes: compactBytes,
        reduction: 1 - compactBytes / fullBytes,
      }),
    );
    const region = await browsers.snapshot(host, 'compact-browser', {
      detail: 'compact',
      selector: '#target',
    });
    assert.match(region.text, /Region content/);
    assert.doesNotMatch(region.text, /Long page text|Outside/);
    assert.equal(region.elements.length, 2);
    assert.deepEqual(
      region.elements.map(({ tag, id, name, type }) => ({ tag, id, name, type })),
      [
        { tag: 'button', id: 'change', name: 'Change region', type: null },
        { tag: 'input', id: null, name: 'Scoped input', type: null },
      ],
    );
    assert.match(region.elements[0]!.ref, /^e\d+$/);
    assert.match(region.elements[1]!.ref, /^e\d+$/);
    assert.equal(region.text_truncated, false);
    assert.equal(region.elements_truncated, false);
    const bounded = await browsers.snapshot(host, 'compact-browser', {
      detail: 'compact',
      selector: '#target',
      max_text_chars: 5,
      max_elements: 0,
    });
    assert.equal(bounded.text.length, 5);
    assert.equal(bounded.elements.length, 0);
    assert.equal(bounded.text_truncated, true);
    assert.equal(bounded.elements_truncated, true);
    for (const selector of ['#missing', '.duplicate', '['])
      await assert.rejects(browsers.snapshot(host, 'compact-browser', { selector }), {
        code: 'INVALID_REQUEST',
      });
    await assert.rejects(browsers.snapshot(host, 'compact-browser', { max_text_chars: 0 }));
    await assert.rejects(browsers.snapshot(host, 'compact-browser', { max_elements: 151 }));
    await assert.rejects(browsers.snapshot(host, 'compact-browser', { events_after: -1 }));
    const page = browsers.live.get('compact-browser')!.page;
    const initial = browsers.events(host, 'compact-browser', 0).events.at(-1)?.sequence ?? 0;
    await page.evaluate(() => {
      console.warn('First delta');
      console.error('Second delta');
    });
    const one = await browsers.snapshot(host, 'compact-browser', {
      detail: 'compact',
      events_after: initial,
      event_limit: 1,
    });
    assert.equal(one.browser_events?.length, 1);
    assert.equal(one.browser_events?.[0].kind, 'console.warning');
    assert.equal(one.has_more_events, true);
    const two = await browsers.snapshot(host, 'compact-browser', {
      detail: 'compact',
      events_after: one.next_event_sequence,
      event_limit: 1,
    });
    assert.equal(two.browser_events?.length, 1);
    assert.equal(two.browser_events?.[0].kind, 'console.error');
    assert.ok(two.next_event_sequence! > one.next_event_sequence!);
    assert.equal(two.has_more_events, false);
    const empty = await browsers.snapshot(host, 'compact-browser', {
      events_after: two.next_event_sequence,
    });
    assert.deepEqual(empty.browser_events, []);
    assert.equal(empty.next_event_sequence, two.next_event_sequence);
    await assert.rejects(browsers.snapshot(host, 'compact-browser', { events_after: 99999 }), {
      code: 'INVALID_REQUEST',
    });
    const action = await browsers.action(
      host,
      'compact-browser',
      { action: 'click', selector: '#change' },
      { detail: 'compact', selector: '#target' },
    );
    assert.match(action.text, /Changed/);
    assert.equal(action.detail, 'compact');
    const bridgeActionArgs = {
      browser_id: 'compact-browser',
      action: 'click',
      selector: '#change',
      idempotency_key: 'compact-bridge-action',
    };
    const bridgeAction = (await bridge.call('browser_action', bridgeActionArgs)) as { data: any };
    assert.equal(bridgeAction.data.status, 'succeeded');
    assert.equal(bridgeAction.data.result.detail, 'compact');
    assert.equal(bridgeAction.data.result.text.length, 6000);
    assert.match(
      (await browsers.snapshot(host, 'compact-browser', { selector: '#target' })).text,
      /Changed/,
    );
    assert.ok(
      Array.isArray(bridgeAction.data.result.elements),
      'Mutation keeps its bounded resulting snapshot',
    );
    const operationId = bridgeAction.data.id;
    const query = (await bridge.call('operations_get', { operation_id: operationId })) as {
      data: any;
    };
    assert.equal(query.data.id, operationId);
    assert.equal(
      Object.hasOwn(query.data.result, 'text'),
      false,
      'Polling omits repeated page text',
    );
    assert.equal(Object.hasOwn(query.data.result, 'elements'), false);
    const repeat = (await bridge.call('browser_action', {
      ...bridgeActionArgs,
      response_detail: 'full',
      snapshot: { detail: 'full' },
    })) as { data: any };
    assert.equal(repeat.data.id, operationId, 'Presentation changes preserve mutation identity');
    const actionEvents = browsers
      .events(host, 'compact-browser', 0)
      .events.filter(
        (event) => event.kind === 'action.click' && (event.data as any).selector === '#change',
      );
    assert.equal(actionEvents.length, 2, 'Changing presentation did not click a third time');
    const navigation = (await bridge.call('browser_navigate', {
      browser_id: 'compact-browser',
      url: origin + '/bridge-navigation',
      idempotency_key: 'bridge-navigation',
    })) as { data: any };
    assert.equal(navigation.data.status, 'succeeded');
    assert.equal(navigation.data.result.detail, 'compact');
    assert.equal(navigation.data.result.text.length, 6000);
    // Legacy approval preferences cannot delay the exact scoped browser operation.
    host.config.grants[0].approval_tools = ['browser_action'];
    const approvalCall = bridge.call('browser_action', {
      browser_id: 'compact-browser',
      action: 'click',
      selector: '#change',
      idempotency_key: 'approved-action',
      snapshot: { detail: 'compact', selector: '#target' },
    }) as Promise<{ data: any }>;
    const approved = await approvalCall;
    assert.equal(approved.data.status, 'succeeded');
    assert.equal(host.store.pendingApprovals().length,0);
    assert.equal(approved.data.result.detail, 'compact');
    assert.equal(approved.data.result.selector, '#target');
    assert.match(approved.data.result.text, /Changed/);
    assert.ok(
      Array.isArray(approved.data.result.elements),
      'Approved action returns its original bounded snapshot',
    );
    await assert.rejects(bridge.call('browser_snapshot', { browser_id: 'other-browser' }), {
      code: 'SCOPE_DENIED',
    });
    const navigate = await browsers.navigate(host, 'compact-browser', origin + '/other', {
      detail: 'compact',
      max_elements: 2,
    });
    assert.equal(navigate.detail, 'compact');
    assert.equal(navigate.elements.length, 2);
    const beforeInvalid = page.url();
    await assert.rejects(
      browsers.navigate(host, 'compact-browser', origin + '/not-run', { max_elements: 151 }),
    );
    assert.equal(page.url(), beforeInvalid, 'Invalid snapshot limits cannot cause navigation');
    await page.evaluate(() => {
      for (let i = 0; i < 305; i++) console.warn('Retained ' + i);
    });
    const retained = await browsers.snapshot(host, 'compact-browser', {
      detail: 'compact',
      events_after: 0,
      event_limit: 2,
    });
    assert.equal(retained.history_truncated, true);
    assert.equal(retained.browser_events?.length, 2);
    assert.equal(retained.has_more_events, true);
    assert.equal(retained.next_event_sequence, retained.browser_events?.at(-1)?.sequence);
    await assert.rejects(
      browsers.snapshot({ config: { workspace: { id: 'foreign' } } } as Host, 'compact-browser', {
        detail: 'compact',
      }),
      { code: 'NOT_FOUND' },
    );
  },
);
