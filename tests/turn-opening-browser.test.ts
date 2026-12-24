import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

/** Rows of the open turn in one painted frame: 'w' for a block of operations, 't' for a text, 'L' for the live row. */
type Frame = { t: number; rows: string };

async function openPage(t: Parameters<typeof testBrowser>[0]) {
  const browser = await testBrowser(t);
  if (!browser) return null;
  const source = path.resolve(process.env.WORKBENCH_SRC ?? 'packages/workbench/src').replaceAll('\\', '/');
  const from = (file: string) => JSON.stringify(source + '/' + file);
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { Profiler, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { TurnTimeline } from ${from('ui-turn-timeline.tsx')};
        import { ChatMessage } from ${from('ui-conversation.tsx')};
        import { publishSharedSessionEvent, registerSharedSessionStream } from ${from('lib-live-stream.ts')};
        const native = (sequence, type, id, content) => ({ sequence, kind: 'native.event', payload: { native: { type, message: { id, content } } } });
        // One beat: a text, a command with its result, and the stream noise that goes with them.
        const NOISE = 20, BEAT = NOISE + 3;
        window.beat = (index) => {
          const at = index * BEAT;
          return [
            native(at + 1, 'assistant', 'text' + index, [{ type: 'text', text: 'Text ' + index }]),
            native(at + 2, 'assistant', 'use' + index, [{ type: 'tool_use', id: 'c' + index, name: 'Bash', input: { command: 'run ' + index } }]),
            native(at + 3, 'user', undefined, [{ type: 'tool_result', tool_use_id: 'c' + index, content: 'ok' }]),
            ...Array.from({ length: NOISE }, (_, i) => ({ sequence: at + 4 + i, kind: 'stream.event', payload: { native: { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } } } } })),
          ];
        };
        window.turn = (beats) => ({
          events: Array.from({ length: beats }, (_, i) => window.beat(i)).flat(),
          messages: Array.from({ length: beats }, (_, i) => ({ id: 'claude:text' + i, text: 'Text ' + i, channel: 'progress', status: 'complete', basis: 'protocol', event_sequence: i * BEAT + 1 })),
        });
        /** The same turn with the work of a subagent in the place of its stream noise. */
        window.delegated = (events) => events.map(event => event.kind !== 'stream.event' ? event : { ...event, kind: 'native.event', payload: { native: event.sequence % 2
          ? { method: 'crossnode/subagent', params: { native_id: 'child', status: 'running', activity: 'Step ' + event.sequence } }
          : { method: 'crossnode/subagentEvent', params: { native_id: 'child', event: { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'child' + event.sequence, name: 'Bash', input: { command: 'child' } }] } } } } } });
        window.commits = 0;
        window.host = { events: [], delay: 25, mode: 'new', reads: 0, refused: 0 };
        const childRow = (event) => /^crossnode\\/subagent/.test(event.payload.native.method ?? '');
        window.fetch = async (_url, init = {}) => {
          const request = JSON.parse(init.body), host = window.host;
          const reply = (body, status = 200) => new Response(JSON.stringify({ api_version: '1', request_id: request.request_id, ...body }), { status, headers: { 'Content-Type': 'application/json' } });
          if (request.method !== 'sessions.events') return reply({ ok: true, data: {} });
          const { after = 0, limit, exclude_kinds = [], stream_events, exclude_subagents } = request.params;
          // 'previous' knows every parameter but the newest one, 'old' only exclude_kinds.
          if (host.mode === 'old' && stream_events || ['old', 'previous'].includes(host.mode) && exclude_subagents) {
            host.refused++;
            return reply({ ok: false, error: { code: 'INVALID_PARAMS', message: 'Unrecognized key' } }, 400);
          }
          await new Promise((resolve, reject) => {
            const timer = host.mode === 'stuck' ? 0 : setTimeout(resolve, host.delay);
            init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
          });
          if (host.mode === 'broken') return reply({ ok: false, error: { code: 'INTERNAL', message: 'Read failed' } }, 500);
          const data = host.events.filter(event => event.sequence > after && !exclude_kinds.includes(event.kind) &&
            !(stream_events === 'usage' && event.kind === 'stream.event') && !(exclude_subagents && childRow(event))).slice(0, limit);
          if (data.length) host.reads++;
          return reply({ ok: true, data });
        };
        window.publish = (id, event) => publishSharedSessionEvent(id, event);
        window.share = (id) => registerSharedSessionStream(id);
        function Harness() {
          const [view, setView] = useState(null);
          window.show = (next) => flushSync(() => setView(previous => next && { ...previous, live: true, refreshing: false, ...next }));
          if (!view) return <p>Another conversation</p>;
          const output = { version: 1, messages: view.messages, final_message_id: null, status: view.live ? 'streaming' : 'completed', truncated: false };
          return <Profiler id="turn" onRender={() => { window.commits++; }}><TurnTimeline key={view.id}
            element={<ChatMessage role="assistant" agentName="Claude" hideHeader text="" assistantOutput={output} streaming={view.live} pending={false} />}
            parts={view.parts ?? [{ kind: 'reply', text: '', output }]} projectId="p"
            execution={{ provider: 'claude', sessionId: view.id, live: view.live, refreshing: view.refreshing }}
            renderInput={() => null} onQuestionChanged={() => {}} /></Profiler>;
        }
        createRoot(document.getElementById('root')).render(<Harness />);
        window.rows = () => [...document.querySelectorAll('.turn-timeline > :is(.turn-work, .timeline-message)')]
          .map(row => row.matches('[data-live]') ? 'L' : row.matches('.turn-work') ? 'w' : 't').join('');
        /** Every distinct state the page paints until it shows \`until\` and has stayed so for a moment. */
        window.watch = (act, until, limit = 5000) => new Promise(resolve => {
          const frames = [], start = performance.now();
          let since = 0;
          const sample = () => {
            const rows = window.rows(), t = performance.now() - start;
            if (frames.at(-1)?.rows !== rows) { frames.push({ t, rows }); since = t; }
            if (t > limit || rows === until && t - since > 400) resolve(frames);
            else requestAnimationFrame(() => setTimeout(sample));
          };
          act();
          sample();
        });
      `,
    },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/app.js' ? bundle.outputFiles[0]!.contents : '<!doctype html><div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.waitForFunction(() => typeof (window as any).show === 'function');
  const watch = (act: string, until: string, limit?: number) =>
    page.evaluate(`window.watch(() => { ${act} }, ${JSON.stringify(until)}, ${limit ?? 5000})`) as Promise<Frame[]>;
  return { page, errors, watch };
}

/** Texts and operations of `beats` beats in their places, the last operation in the live row. */
const running = (beats: number) => 'tw'.repeat(beats - 1) + 'tL';
const states = (frames: Frame[]) => frames.map(frame => frame.rows);

test('a running turn opened for the first time appears in one step, with operations and text in place', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  // 150 beats: 450 rows that matter, 3000 of stream noise.
  const frames = await watch(`const turn = window.turn(150); window.host.events = turn.events; window.show({ id: 'cold', messages: turn.messages });`, running(150));
  assert.deepEqual(states(frames), ['L', running(150)], 'only the live row shows until everything is in');
  assert.ok(await page.evaluate(() => (window as any).host.reads) <= 3, 'stream noise costs no reads');
  assert.deepEqual(errors, []);
});

test('a running turn left long ago shows what it had and then takes what it missed in one step', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { errors, watch } = opened;
  await watch(`const turn = window.turn(5); window.host.events = turn.events; window.show({ id: 'back', messages: turn.messages });`, running(5));
  const frames = await watch(`window.show(null); const turn = window.turn(200); window.host.events = turn.events; window.show({ id: 'back', messages: turn.messages });`, running(200));
  assert.deepEqual(states(frames), [running(5), running(200)]);
  assert.deepEqual(errors, []);
});

test('operations wait for remembered reply text to be read again', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { errors, watch } = opened;
  await watch(`window.old = window.turn(3); window.host.events = window.old.events; window.show({ id: 'text', messages: window.old.messages });`, running(3));
  const frames = await watch(`window.show(null); const turn = window.turn(20); window.host.events = turn.events;
    window.show({ id: 'text', messages: window.old.messages, refreshing: true });
    setTimeout(() => window.show({ messages: turn.messages }), 400);`, running(20));
  assert.deepEqual(states(frames), [running(3), running(20)]);
  assert.deepEqual(errors, []);
});

test('a turn that finished while the reader was away also moves once', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { errors, watch } = opened;
  await watch(`const turn = window.turn(4); window.host.events = turn.events; window.show({ id: 'done', messages: turn.messages });`, running(4));
  const frames = await watch(`window.show(null); const turn = window.turn(100); window.host.events = turn.events; window.show({ id: 'done', messages: turn.messages, live: false });`, 'tw'.repeat(100));
  assert.deepEqual(states(frames), ['tw'.repeat(4), 'tw'.repeat(100)]);
  assert.deepEqual(errors, []);
});

test('the reply shows even when its operations cannot be read or do not arrive', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { errors, watch } = opened;
  const text = 't'.repeat(6) + 'L';
  const broken = await watch(`const turn = window.turn(6); window.host.mode = 'broken'; window.show({ id: 'broken', messages: turn.messages });`, text);
  assert.equal(broken.at(-1)!.rows, text);
  assert.ok(broken.at(-1)!.t < 2500, 'a failed read is not waited out');
  const stuck = await watch(`const turn = window.turn(6); window.host.mode = 'stuck'; window.show({ id: 'stuck', messages: turn.messages });`, text, 8000);
  assert.equal(stuck.at(-1)!.rows, text);
  assert.ok(stuck.at(-1)!.t < 4500, `the text appears after ${stuck.at(-1)!.t} ms`);
  assert.deepEqual(errors, []);
});

for (const [mode, refused] of [['previous', 1], ['old', 2]] as const)
  test(`a Host that does not know the newest parameters (${mode}) still opens the turn in one step`, { timeout: 45000 }, async t => {
    const opened = await openPage(t);
    if (!opened) return;
    const { page, errors, watch } = opened;
    const frames = await watch(`const turn = window.turn(150); window.host.mode = '${mode}'; window.host.events = turn.events; window.show({ id: 'old', messages: turn.messages });`, running(150));
    assert.deepEqual(states(frames), ['L', running(150)]);
    const host = await page.evaluate(() => (window as any).host);
    assert.ok(host.reads <= 3, 'stream noise costs no reads here either');
    assert.equal(host.refused, refused, 'each parameter is refused once and not tried again');
    // Such a Host still sends subagent rows; they are left out here.
    const delegated = await watch(`const turn = window.turn(100); window.host.events = window.delegated(turn.events); window.show({ id: 'old-delegated', messages: turn.messages });`, running(100));
    assert.equal(delegated.at(-1)!.rows, running(100));
    assert.equal(await page.evaluate(() => (window as any).host.refused), refused);
    assert.deepEqual(errors, []);
  });

test('opening a turn whose subagents did most of the work costs no reads for theirs', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  const frames = await watch(`const turn = window.turn(150); window.host.events = window.delegated(turn.events);
    window.show({ id: 'child', messages: turn.messages });`, running(150));
  assert.deepEqual(states(frames), ['L', running(150)]);
  assert.ok(await page.evaluate(() => (window as any).host.reads) <= 3, 'subagent rows cost no reads');
  assert.deepEqual(errors, []);
});

test('a subagent at work does not render the main turn again', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  await watch(`const turn = window.turn(150); window.host.events = turn.events; window.share('child');
    window.show({ id: 'child', messages: turn.messages });`, running(150));
  // One event per frame, as a stream delivers them.
  const publish = (select: string, deliver = true) => page.evaluate(`(async () => {
    const before = window.commits, events = window.delegated(window.beat(150)).filter(${select});
    for (const event of events) { if (${deliver}) window.publish('child', event); await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))); }
    return { events: events.length, commits: window.commits - before, rows: window.rows() };
  })()`) as Promise<{ events: number; commits: number; rows: string }>;
  const own = await publish(`event => event.payload.native.type === 'assistant'`);
  assert.ok(own.commits >= 1, 'the turn follows its own events');
  // What the last operation started has to end first; the clock of the live row ticks on.
  await page.waitForTimeout(1500);
  const subagent = `event => !event.payload.native.type`;
  const idle = await publish(subagent, false);
  const child = await publish(subagent);
  assert.equal(child.events, 20);
  assert.ok(child.commits <= idle.commits + 1, `${child.commits} renders for ${child.events} subagent events, ${idle.commits} without them`);
  assert.equal(child.rows, own.rows);
  // The command the turn starts next still shows in its live row.
  await page.evaluate(() => { const w = window as any; for (const event of w.beat(151).slice(0, 2)) w.publish('child', event); });
  await page.waitForFunction(() => /run 151/.test(document.querySelector('[data-live]')?.textContent ?? ''), undefined, { timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('a burst of events shows its first at once and the rest in a few steps', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  await watch(`const turn = window.turn(20); window.host.events = turn.events; window.share('burst'); window.show({ id: 'burst', messages: turn.messages });`, running(20));
  await page.waitForTimeout(1000);
  const burst = await page.evaluate(async () => {
    const w = window as any, pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const shows = async (text: string) => {
      const start = performance.now();
      while (!document.querySelector('[data-live]')?.textContent?.includes(text) && performance.now() - start < 3000) await pause(1);
      return performance.now() - start;
    };
    const before = w.commits, [, call, result] = w.beat(20);
    w.publish('burst', call);
    const first = await shows('run 20');
    w.publish('burst', result);
    let events = 2;
    for (let index = 21; index < 60; index++) for (const event of w.beat(index).slice(1, index === 59 ? 2 : 3)) { w.publish('burst', event); events++; await pause(1); }
    return { events, first, last: await shows('run 59'), commits: w.commits - before };
  });
  assert.ok(burst.first < 80, `the first event shows after ${burst.first} ms`);
  assert.ok(burst.last < 1000, `the last event shows after ${burst.last} ms`);
  assert.ok(burst.commits * 2 < burst.events, `${burst.commits} renders for ${burst.events} events`);
  assert.deepEqual(errors, []);
});

/** A turn of three beats whose fourth has just arrived in one go: its first event is on screen, the others wait. */
const arriving = (id: string) => `window.next = window.turn(5); window.host.events = window.next.events.slice(0, 4 * window.beat(0).length);
  window.host.delay = 400; for (const event of window.beat(3).slice(0, 3)) window.publish('${id}', event);`;
const openThree = (id: string) => `const turn = window.turn(3); window.host.events = turn.events; window.release = window.share('${id}'); window.show({ id: '${id}', messages: turn.messages });`;

test('leaving while events wait to be added does not lose them', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  await watch(openThree('leave'), running(3));
  await page.evaluate(`(async () => { ${arriving('leave')} await new Promise(resolve => setTimeout(resolve, 20)); window.show(null); window.release(); window.host.delay = 25; })()`);
  const frames = await watch(`window.show({ id: 'leave', messages: window.next.messages.slice(0, 4), live: false });`, 'tw'.repeat(4));
  assert.equal(frames.at(-1)!.rows, 'tw'.repeat(4));
  assert.deepEqual(errors, []);
});

test('a turn that ends while results wait to be added never shows them as missing', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  await watch(openThree('end'), running(3));
  // The text is in already, so the end of the turn is all that changes.
  await page.evaluate(() => { const w = window as any; w.show({ parts: [{ kind: 'reply', text: '', output: { version: 1, messages: w.turn(4).messages, final_message_id: null, status: 'streaming', truncated: false } }] }); });
  const ended = await page.evaluate(`(() => { ${arriving('end')} window.show({ live: false }); return { rows: window.rows(), text: document.body.textContent }; })()`) as { rows: string; text: string };
  assert.equal(ended.rows, 'tw'.repeat(4));
  assert.doesNotMatch(ended.text, /incomplete/i);
  assert.deepEqual(errors, []);
});

test('new text does not show ahead of operations that wait to be added', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  await watch(openThree('order'), running(3));
  const rows = await page.evaluate(`(() => { ${arriving('order')} window.show({ messages: window.next.messages }); return window.rows(); })()`);
  assert.equal(rows, running(5));
  assert.deepEqual(errors, []);
});

test('leaving during the catch-up does not lose the rows between it and the live stream', { timeout: 45000 }, async t => {
  const opened = await openPage(t);
  if (!opened) return;
  const { page, errors, watch } = opened;
  await watch(`const turn = window.turn(3); window.host.events = turn.events; window.show({ id: 'gap', messages: turn.messages });`, running(3));
  await page.evaluate(async () => {
    const w = window as any;
    w.show(null);
    w.next = w.turn(30);
    w.host.events = w.next.events.slice(0, -w.beat(0).length);
    w.host.delay = 400;
    const release = w.share('gap');
    w.show({ id: 'gap', messages: w.next.messages });
    await new Promise(resolve => setTimeout(resolve, 100));
    // The stream delivers the newest beat while the rows before it are still being read.
    for (const event of w.beat(29)) w.publish('gap', event);
    await new Promise(resolve => setTimeout(resolve, 100));
    w.show(null);
    release();
    w.host.events = w.next.events;
    w.host.delay = 25;
  });
  const frames = await watch(`window.show({ id: 'gap', messages: window.next.messages });`, running(30));
  assert.equal(frames.at(-1)!.rows, running(30));
  assert.deepEqual(errors, []);
});
