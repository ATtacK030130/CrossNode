import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { readSidebarWindow } from '../packages/workbench/src/sessions/sidebar-window.ts';
import { pollActivity, snapshotReader, watchMobileChanges } from '../packages/workbench/src/mobile/api.ts';

const textKey = 'crossnode.chat-text.v1.project.chat';
const docKey = 'crossnode.chat-doc.v1.project.chat';
const journal = 'crossnode.pending-chat-draft.';
type StorageModule = typeof import('../packages/workbench/src/lib-chat-storage.ts');

function globalValue(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
  });
}

function environment(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const values = new Map<string, string>();
  const local = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => values.delete(key),
  };
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: { dataset: {} },
    getElementById: () => ({ textContent: '[]', remove() {} }),
  });
  const win = Object.assign(new EventTarget(), { setTimeout });
  globalValue(t, 'document', doc);
  globalValue(t, 'window', win);
  globalValue(t, 'localStorage', local);
  const visible = (show: boolean) => {
    doc.hidden = !show;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  const storage = async (): Promise<StorageModule> =>
    import('../packages/workbench/src/lib-chat-storage.ts?test=' + randomUUID());
  return { values, local, win, visible, storage };
}

test('300 fast-ack edits of a 12k quote keep a synchronous journal and bounded Host writes', async t => {
  const { storage, values } = environment(t);
  const { readChatDraft, writeChatDraft, setChatStorageTransport } = await storage();
  const latest = new Map<string, string | null>();
  let calls = 0, bytes = 0;
  setChatStorageTransport(async (key, value) => {
    latest.set(key, value);
    calls++;
    bytes += Buffer.byteLength(value ?? '');
  });
  const quote = '引'.repeat(12000);
  let text = '', doc = '';
  for (let i = 1; i <= 300; ++i) {
    text = quote + 'a'.repeat(i);
    doc = JSON.stringify([{ quote }, { text: 'a'.repeat(i) }]);
    writeChatDraft(docKey, doc);
    writeChatDraft(textKey, text);
    assert.equal(readChatDraft(textKey), text);
    assert.equal(values.get(journal + docKey), JSON.stringify(doc));
    assert.equal(values.get(journal + textKey), JSON.stringify(text));
    t.mock.timers.tick(20);
    await settle();
    if (i === 15) assert.equal(calls, 2, 'continuous input also checkpoints');
  }
  t.mock.timers.tick(250);
  await settle();
  t.diagnostic('Host writes ' + calls + ', value bytes ' + bytes);
  assert.ok(calls <= 50);
  assert.ok(bytes < 2 * 1024 * 1024);
  assert.equal(latest.get(textKey), text);
  assert.equal(latest.get(docKey), doc);
  assert.deepEqual([...values.keys()].filter(key => key !== 'crossnode.locale'), []);
});

test('route, closing and hidden flush immediately, stale windows cannot overwrite a newer journal', async t => {
  const { storage, values, win, visible, local } = environment(t);
  const a = await storage(), b = await storage();
  const saved: (string | null)[] = [];
  a.setChatStorageTransport(async (_, value) => { saved.push(value); });
  b.setChatStorageTransport(async (_, value) => { saved.push(value); });
  a.writeChatDraft(textKey, 'old window');
  b.writeChatDraft(textKey, '新窗口');
  win.dispatchEvent(new Event('hashchange'));
  await settle();
  assert.deepEqual(saved, ['新窗口']);
  assert.deepEqual([...values.keys()].filter(key => key !== 'crossnode.locale'), []);
  for (const event of ['blur', 'pagehide', 'crossnode:closing']) {
    b.writeChatDraft(textKey, event);
    win.dispatchEvent(new Event(event));
    assert.equal(saved.at(-1), event);
    await settle();
  }
  b.writeChatDraft(textKey, '切后台');
  visible(false);
  assert.equal(saved.at(-1), '切后台');
  await settle();
  visible(true);
  b.writeChatDraft(textKey, 'pending');
  b.writeChatDraft(textKey, null);
  assert.equal(saved.at(-1), null);
  await settle();
  b.writeChatDraft(textKey, 'short entry');
  local.setItem = () => { throw Error('quota'); };
  b.writeChatDraft(textKey, 'unavailable journal');
  assert.equal(saved.at(-1), 'unavailable journal');
  t.mock.timers.tick(300);
  await settle();
  assert.ok(!saved.includes('pending'));
  assert.ok(!saved.includes('short entry'));
  assert.ok(!values.has(journal + textKey), 'a stale smaller entry cannot resurrect on reload');
});

test('restored drafts retry after failure, attachments and durable sends bypass the typing timer', async t => {
  const { storage, values } = environment(t);
  values.set(journal + textKey, JSON.stringify('恢复'));
  values.set(docKey, 'legacy');
  const api = await storage();
  const saved: [string, string | null][] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let fail = true;
  api.setChatStorageTransport(async (key, value) => {
    saved.push([key, value]);
    if (key.startsWith('send:')) await gate;
    else if (key === textKey && fail) throw Error('offline');
  });
  assert.equal(api.readChatDraft(textKey), '恢复');
  assert.equal(api.readChatDraft(docKey), 'legacy');
  t.mock.timers.tick(250);
  await settle();
  assert.equal(values.get(journal + textKey), JSON.stringify('恢复'));
  assert.ok(!values.has(docKey));
  fail = false;
  api.writeChatDraft(textKey, '恢复');
  const attachmentKey = 'crossnode.chat-attachments.v1.project.chat';
  api.writeChatDraft(attachmentKey, 'ready');
  assert.deepEqual(saved.at(-1), [attachmentKey, 'ready']);
  const id = randomUUID();
  const send = api.writeChatSend(id, 'intent');
  assert.deepEqual(saved.at(-1), ['send:' + id, 'intent']);
  t.mock.timers.tick(500);
  await settle();
  assert.equal(saved.filter(([key]) => key === textKey).length, 1);
  release();
  await send;
  await settle();
  assert.deepEqual(saved.at(-1), [textKey, '恢复']);
  assert.deepEqual([...values.keys()].filter(key => key !== 'crossnode.locale'), []);
  assert.deepEqual(api.restoredChatSends(), [['send:' + id, 'intent']]);
  await api.writeChatSend(id, null);
  assert.deepEqual(api.restoredChatSends(), []);
});

const rows = Array.from({ length: 350 }, (_, i) => ({
  id: 'chat-' + (2000 - i),
  created_at: i < 150 ? '2026-12-14' : '2026-12-13',
  revision: 1,
}));
function sidebarSource(list: typeof rows) {
  const calls: [number, string | undefined][] = [];
  const read = async (limit: number, before?: string) => {
    calls.push([limit, before]);
    assert.ok(limit > 0 && limit <= 200);
    const start = before ? list.findIndex(row => row.id === before) + 1 : 0;
    if (before) assert.ok(start > 0, 'used the last successful page as the next cursor');
    return list.slice(start, start + limit);
  };
  return { read, calls };
}

test('sidebar uses one list call for 80 visible rows and preserves the previous tail on insertion', async () => {
  const older = rows.slice(40, 80);
  const source = sidebarSource(rows);
  const page = await readSidebarWindow(older, false, source.read);
  assert.deepEqual(source.calls, [[80, undefined]]);
  assert.deepEqual(page.first, rows.slice(0, 40));
  assert.deepEqual(page.older, older);
  assert.equal(page.end, false);
  const inserted = { ...rows[0], id: 'chat-2001' };
  const changed = [inserted, ...rows.map(row => ({ ...row, revision: 2 }))];
  const shifted = await readSidebarWindow(older, false, sidebarSource(changed).read);
  assert.deepEqual([...shifted.first, ...shifted.older], changed.slice(0, 81));
  assert.equal(shifted.end, false);
});

test('sidebar refresh removes archived/deleted rows across pages and handles exact end and failed reads', async () => {
  const older = rows.slice(40, 305);
  const live = rows.filter((_, i) => ![5, 145, 198, 304].includes(i));
  const source = sidebarSource(live);
  const page = await readSidebarWindow(older, false, source.read);
  assert.equal(source.calls.length, 2);
  assert.deepEqual([...page.first, ...page.older], live.slice(0, 301));
  assert.equal(page.end, false);
  const legacy = await readSidebarWindow(older, false, async limit => rows.slice(0, limit));
  assert.deepEqual(legacy.older, older, 'a repeated first page preserves the expanded list');
  const last = await readSidebarWindow(rows.slice(40, 200), true, sidebarSource(rows.slice(0, 200)).read);
  assert.equal(last.end, true);
  assert.deepEqual(last.older, rows.slice(40, 200));
  const shrunk = await readSidebarWindow(older, false, sidebarSource(rows.slice(0, 15)).read);
  assert.deepEqual(shrunk, { first: rows.slice(0, 15), older: [], end: true });
  await assert.rejects(readSidebarWindow(older, false, async (limit, before) => {
    if (before) throw Error('project switched');
    return rows.slice(0, limit);
  }), /project switched/);
});

test('mobile slow reads finish and coalesce invalidations without crossing a route or hidden page', async t => {
  const { visible } = environment(t);
  let calls = 0, applied = 0;
  let release!: () => void;
  const reader = snapshotReader(async current => {
    ++calls;
    await new Promise<void>(resolve => { release = resolve; });
    if (current()) ++applied;
  });
  const pending = reader.refresh();
  for (let i = 0; i < 30; ++i) await reader.refresh();
  assert.equal(calls, 1);
  release();
  await settle();
  assert.equal(applied, 1);
  assert.equal(calls, 2);
  await reader.refresh();
  visible(false);
  release();
  await pending;
  await reader.refresh();
  assert.equal(calls, 2);
  visible(true);
  const last = reader.refresh();
  assert.equal(calls, 3);
  reader.close();
  release();
  await last;
  assert.equal(applied, 2);
});

test('mobile hidden stream stops, focus/online/open/changed share one refresh, reconnect catches up', t => {
  const { win, visible } = environment(t);
  const streams: Stream[] = [];
  class Stream extends EventTarget {
    closed = false;
    onopen?: () => void;
    constructor(url: string) {
      super();
      assert.equal(url, './api/events?project_id=project%201');
      streams.push(this);
    }
    close() { this.closed = true; }
  }
  globalValue(t, 'EventSource', Stream);
  let calls = 0;
  const stop = watchMobileChanges('project 1', () => { ++calls; }, () => {});
  streams[0].onopen?.();
  streams[0].dispatchEvent(new Event('changed'));
  win.dispatchEvent(new Event('online'));
  t.mock.timers.tick(150);
  assert.equal(calls, 1);
  streams[0].dispatchEvent(new Event('changed'));
  visible(false);
  win.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(5000);
  assert.equal(calls, 1);
  assert.equal(streams[0].closed, true);
  visible(true);
  win.dispatchEvent(new Event('focus'));
  win.dispatchEvent(new Event('online'));
  assert.equal(streams.length, 2);
  t.mock.timers.tick(150);
  assert.equal(calls, 2, 'catch up even while SSE is still reconnecting');
  streams[1].onopen?.();
  streams[1].dispatchEvent(new Event('changed'));
  t.mock.timers.tick(150);
  assert.equal(calls, 3);
  stop();
  assert.equal(streams[1].closed, true);
  win.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(1000);
  assert.equal(calls, 3);
});

test('mobile activity keeps its cursor and avoids overlapping reads through visibility changes', async t => {
  const { visible } = environment(t);
  let cursor = 0, release!: () => void;
  const after: number[] = [];
  const stop = pollActivity(true, async () => {
    after.push(cursor);
    await new Promise<void>(resolve => { release = resolve; });
    cursor += 3;
    return 3;
  }, error => { throw error; });
  visible(false);
  visible(true);
  assert.deepEqual(after, [0]);
  visible(false);
  release();
  await settle();
  t.mock.timers.tick(5000);
  assert.deepEqual(after, [0]);
  visible(true);
  assert.deepEqual(after, [0, 3]);
  release();
  await settle();
  t.mock.timers.tick(750);
  assert.deepEqual(after, [0, 3, 6]);
  stop();
  release();
  await settle();
  t.mock.timers.tick(2000);
  assert.deepEqual(after, [0, 3, 6]);
  let pages = 0;
  const stopHistory = pollActivity(false, async () => ++pages === 1 ? 200 : 1, error => { throw error; });
  await settle();
  t.mock.timers.tick(1);
  await settle();
  visible(false);
  visible(true);
  t.mock.timers.tick(5000);
  assert.equal(pages, 2, 'completed history pages stay complete');
  stopHistory();
});
