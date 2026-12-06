import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const mode = process.argv[2];
let imported!: () => void, finishImport!: () => void;
const started = new Promise<void>(resolve => { imported = resolve; });
const pending = new Promise<void>(resolve => { finishImport = resolve; });
const shared = globalThis as typeof globalThis & { browserImportFixture?: unknown };
let launches = 0, imports = 0;
shared.browserImportFixture = { imported, pending, chromium: {
  launch() { launches++; throw new Error('A cancelled import must not launch Chromium'); },
  connectOverCDP() { launches++; throw new Error('A cancelled import must not attach Chromium'); },
} };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== 'playwright-core') return next(specifier, context);
    imports++;
    return { url: 'fixture:playwright-core', shortCircuit: true };
  },
  load(url, context, next) {
    if (url !== 'fixture:playwright-core') return next(url, context);
    return { format: 'module', shortCircuit: true, source: `
      const fixture = globalThis.browserImportFixture;
      fixture.imported();
      await fixture.pending;
      export const chromium = fixture.chromium;
    ` };
  },
});

// Import the complete startup graph, including browser consumers.
await import('../../packages/workbench/server.ts');
assert.equal(imports, 0, 'Opening the application must not load the unused browser engine');
if (mode === 'stream-cancel') {
  const { DatabaseSync } = await import('node:sqlite');
  const { Browsers } = await import('../../packages/coordinator/src/browsers.ts');
  const { Artifacts } = await import('../../packages/coordinator/src/artifacts.ts');
  const db = new DatabaseSync(':memory:');
  const browsers = new Browsers(new Artifacts(db), db);
  const host = { config: { workspace: { id: 'fixture' } }, closed: false } as import('../../packages/p0-host/src/host.ts').Host;
  const creating = browsers.create(host, { id: 'fixture', url: 'http://127.0.0.1:1', channel: 'msedge', width: 640, height: 480 });
  const rejected = assert.rejects(creating, { name: 'AbortError' });
  await started;
  const closing = browsers.closeAll();
  finishImport();
  await Promise.all([closing, rejected]);
  assert.equal(browsers.live.size, 0);
  assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('fixture')?.status, 'failed');
  db.close();
} else assert.equal(mode, 'idle');
assert.equal(launches, 0);
assert.equal(imports, mode === 'idle' ? 0 : 1);
hooks.deregister();
delete shared.browserImportFixture;
console.log(JSON.stringify({ mode, imports, launches }));
