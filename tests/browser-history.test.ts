import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';

const projectHost = (id: string) => ({ config: { workspace: { id } } }) as Host;

test('Browser history migrates old identities, persists restart state and pages without crossing projects', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-browser-history-'));
  const filename = path.join(directory, 'catalogue.sqlite');
  let db = new DatabaseSync(filename);
  t.after(async () => {
    db.close();
    const real = await fs.realpath(directory);
    assert.equal(real, path.resolve(directory));
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-browser-history-'));
    await fs.rm(real, { recursive: true });
  });
  db.exec(
    'CREATE TABLE browser_instances(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,origin TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL)',
  );
  const insert = db.prepare('INSERT INTO browser_instances VALUES(?,?,?,?,?)');
  const at = '2026-10-25T01:00:00.000Z';
  for (let i = 0; i < 205; i++)
    insert.run(
      'browser-' + String(i).padStart(3, '0'),
      'project-a',
      'http://127.0.0.1:19001',
      i === 0 ? 'running' : 'closed',
      at,
    );
  insert.run('foreign', 'project-b', 'http://127.0.0.1:19002', 'creating', at);
  let browsers = new Browsers(new Artifacts(db), db);
  const host = projectHost('project-a');
  assert.deepEqual(browsers.list(host), []);
  const history = [];
  let before: string | undefined;
  while (true) {
    const page = browsers.list(host, { include_closed: true, limit: 100, before });
    if (!page.length) break;
    history.push(...page);
    before = page.at(-1)!.id;
  }
  assert.equal(history.length, 205);
  assert.equal(new Set(history.map((row) => row.id)).size, 205);
  assert.equal(history[0].id, 'browser-204');
  const restarted = history.at(-1)!;
  assert.equal(restarted.id, 'browser-000');
  assert.equal(restarted.status, 'closed_after_restart');
  assert.equal(restarted.active, false);
  assert.ok(restarted.closed_at);
  assert.equal(restarted.last_url, null);
  assert.equal(restarted.url, restarted.origin);
  assert.throws(() => browsers.list(host, { include_closed: true, before: 'foreign' }), {
    code: 'NOT_FOUND',
  });
  assert.throws(() => browsers.list(host, { limit: 201 }), { code: 'INVALID_REQUEST' });
  db.close();
  db = new DatabaseSync(filename);
  browsers = new Browsers(new Artifacts(db), db);
  const afterReopen = browsers.list(host, { include_closed: true, before: 'browser-001' });
  assert.deepEqual(afterReopen, [restarted]);
  await assert.rejects(browsers.snapshot(host, restarted.id), { code: 'NOT_FOUND' });
  await assert.rejects(browsers.screenshot(host, restarted.id), { code: 'NOT_FOUND' });
  await assert.rejects(
    browsers.create(host, {
      id: restarted.id,
      url: restarted.origin,
      channel: 'msedge',
      width: 400,
      height: 400,
    }),
    { code: 'VERSION_CONFLICT' },
  );
});

test('Failed browser launches become terminal history rather than phantom creating records', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  t.mock.method(chromium, 'launch', async () => {
    throw new Error('synthetic launch failure');
  });
  const browsers = new Browsers(new Artifacts(db), db),
    host = projectHost('project-a');
  await assert.rejects(
    browsers.create(host, {
      id: 'failed-browser',
      url: 'http://127.0.0.1:19001/',
      channel: 'msedge',
      width: 400,
      height: 400,
    }),
    /synthetic launch failure/,
  );
  assert.deepEqual(browsers.list(host), []);
  const failed = browsers.list(host, { include_closed: true });
  assert.equal(failed.length, 1);
  assert.equal(failed[0].status, 'failed');
  assert.equal(failed[0].active, false);
  assert.ok(failed[0].closed_at);
});

test(
  'Actual browser close and unexpected disconnect retain redacted history without granting closed resources',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-browser-lifecycle-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db);
    const server = createServer((_request, response) =>
      response.end('<!doctype html><title>History test</title><p>Local browser lifecycle</p>'),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + String((server.address() as { port: number }).port);
    t.after(async () => {
      await browsers.closeAll();
      await host.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      db.close();
      const real = await fs.realpath(directory);
      assert.equal(real, path.resolve(directory));
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-browser-lifecycle-'));
      await fs.rm(real, { recursive: true });
    });
    await browsers.create(host, {
      id: 'disconnected',
      url: origin + '/launch/one-time-secret?password=never-save#token',
      channel: 'msedge',
      width: 400,
      height: 400,
    });
    let info = browsers.list(host)[0];
    assert.equal(info.active, true);
    assert.equal(info.status, 'running');
    assert.equal(info.last_url, origin + '/launch/[redacted]');
    assert.equal(
      JSON.stringify(db.prepare('SELECT * FROM browser_instances').all()).includes('secret'),
      false,
    );
    await browsers.navigate(host, info.id, origin + '/inspection?credential=never-save#fragment');
    await browsers.live.get(info.id)!.browser.close();
    assert.deepEqual(browsers.list(host), []);
    info = browsers.list(host, { include_closed: true })[0];
    assert.equal(info.status, 'closed_unexpected');
    assert.equal(info.active, false);
    assert.equal(info.url, origin + '/inspection');
    assert.ok(info.closed_at);
    await assert.rejects(browsers.snapshot(host, info.id), { code: 'NOT_FOUND' });
    await assert.rejects(browsers.screenshot(host, info.id), { code: 'NOT_FOUND' });
    await browsers.create(host, {
      id: 'owner-closed',
      url: origin + '/',
      channel: 'msedge',
      width: 400,
      height: 400,
    });
    await browsers.close(host, 'owner-closed');
    const history = browsers.list(host, { include_closed: true });
    assert.equal(history.length, 2);
    assert.equal(history.find((row) => row.id === 'owner-closed')!.status, 'closed');
    assert.equal(history.find((row) => row.id === 'disconnected')!.status, 'closed_unexpected');
    assert.equal(browsers.list(projectHost('other-project'), { include_closed: true }).length, 0);
  },
);
