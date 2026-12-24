import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import type { Page } from 'playwright-core';
import { testBrowser } from './helpers/browser.ts';

/** What the reader sees in one frame, with positions relative to the transcript's viewport. */
type Frame = { t: number; live: number; liveOpacity: number; lives: number; sameLive: boolean; sameIcon: boolean; words: string; earlier: number; scrolled: number };

async function openTranscript(t: Parameters<typeof testBrowser>[0], options: { reducedMotion?: 'reduce' } = {}) {
  const browser = await testBrowser(t);
  if (!browser) return null;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const from = (file: string) => JSON.stringify(source + '/' + file);
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useLayoutEffect, useRef, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { TurnTimeline } from ${from('ui-turn-timeline.tsx')};
        import { ChatMessage } from ${from('ui-conversation.tsx')};
        import ${from('styles.css')};
        import ${from('styles-theme.css')};
        import ${from('styles-chat.css')};
        import ${from('styles-redesign.css')};
        import ${from('styles-conversation-motion.css')};
        import ${from('styles-step-detail.css')};
        const native = (sequence, type, id, content) => ({ sequence, kind: 'native.event', payload: { native: { type, message: { id, content } } } });
        const use = (sequence, id, command) => native(sequence, 'assistant', 'm' + sequence, [{ type: 'tool_use', id, name: 'Bash', input: { command } }]);
        const done = (sequence, id) => native(sequence, 'user', undefined, [{ type: 'tool_result', tool_use_id: id, content: 'ok' }]);
        window.sessionEvents = [use(1, 'c1', 'npm run lint'), done(2, 'c1'), use(3, 'c2', 'npm test')];
        window.fetch = async (_url, init = {}) => {
          const request = JSON.parse(init.body);
          const data = request.method === 'sessions.events' ? window.sessionEvents.filter(event => event.sequence > (request.params.after ?? 0)) : {};
          return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: request.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };
        const startedAt = new Date(Date.now() - 65000).toISOString();
        function Harness() {
          const [messages, setMessages] = useState([]);
          const [live, setLive] = useState(true);
          const log = useRef(null);
          window.say = (id, sequence, text) => setMessages(list => [...list, { id, text, channel: 'progress', status: 'streaming', basis: 'protocol', event_sequence: sequence }]);
          window.finish = () => setLive(false);
          // Follows the bottom the way the conversation does.
          useLayoutEffect(() => {
            const element = log.current;
            const observer = new ResizeObserver(() => { if (window.follow !== false) element.scrollTop = element.scrollHeight; });
            observer.observe(element.firstElementChild);
            return () => observer.disconnect();
          }, []);
          const output = { version: 1, messages, final_message_id: null, status: live ? 'streaming' : 'completed', truncated: false };
          return <div className="chat-page" style={{ width: 700 }}>
            <div ref={log} id="log" className="chat-log" style={{ height: 300, overflowY: 'auto', padding: 20 }}><div>
              <p id="earlier" style={{ height: 420, margin: 0 }}>Earlier</p>
              <div className="chat-turn"><TurnTimeline
                element={<ChatMessage role="assistant" agentName="Claude" hideHeader text="" assistantOutput={output} streaming={live} pending={false} />}
                parts={[{ kind: 'reply', text: '', output }]} projectId="p"
                execution={{ provider: 'claude', sessionId: 'motion', live, startedAt }}
                renderInput={() => null} onQuestionChanged={() => {}} /></div>
            </div></div>
          </div>;
        }
        createRoot(document.getElementById('root')).render(<Harness />);
        // Spinners repeat; everything else comes to rest.
        window.resting = () => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect.getComputedTiming().iterations === Infinity);
        // Records every frame until the text is there and at rest, however slow the machine is.
        window.watch = (text, act) => new Promise(resolve => {
          const log = document.getElementById('log'), row = log.querySelector('.turn-work[data-live]'), icon = row.querySelector('.live-icon svg');
          const frames = [], start = performance.now();
          // Frame callbacks run before the transcript follows its bottom; what they see is never painted.
          // The same goes for rows committed between the paint and the sample.
          let unpainted = false;
          new MutationObserver(() => { unpainted = true; }).observe(log, { childList: true, subtree: true });
          const next = () => requestAnimationFrame(() => { unpainted = false; const port = new MessageChannel(); port.port1.onmessage = sample; port.port2.postMessage(0); });
          const sample = () => {
            if (unpainted) return next();
            const top = log.getBoundingClientRect().top, lives = [...log.querySelectorAll('.turn-work[data-live]')], live = lives[0];
            frames.push({ t: performance.now() - start, lives: lives.length, sameLive: live === row, sameIcon: live?.querySelector('.live-icon svg') === icon,
              live: live ? live.getBoundingClientRect().top - top : NaN, liveOpacity: live ? Number(getComputedStyle(live).opacity) : 0,
              words: live?.querySelector('.live-text:not(.live-ghost)')?.textContent ?? '',
              earlier: document.getElementById('earlier').getBoundingClientRect().top - top, scrolled: log.scrollTop });
            const over = performance.now() - start;
            if (over < 6000 && (over < 600 || !log.textContent.includes(text) || !window.resting())) next(); else resolve(frames);
          };
          sample();
          act();
        });
      `,
    },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    const [type, body] = req.url === '/app.js' ? ['text/javascript', js] : req.url === '/app.css' ? ['text/css', css]
      : ['text/html', '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'];
    res.setHeader('Content-Type', type as string);
    res.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const page = await browser.newPage({ viewport: { width: 760, height: 360 }, ...options });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.locator('.turn-work[data-live]').getByText('npm test').waitFor();
  await page.waitForTimeout(500);
  await page.waitForFunction(() => (window as any).resting());
  return { page, errors };
}

/** No inline style is left behind once the motion is over. */
const settled = (page: Page) => page.waitForFunction(() => !document.querySelector('#log [style*="translate"], #log [style*="opacity"]'), undefined, { timeout: 5000 });

const say = (text: string, id = 'claude:t1', sequence = 4) =>
  `window.watch(${JSON.stringify(text)}, () => window.say(${JSON.stringify(id)}, ${sequence}, ${JSON.stringify(text)}))`;

test('text that follows a command slides in above a live row that never blinks or moves', { timeout: 45000 }, async t => {
  const opened = await openTranscript(t);
  if (!opened) return;
  const { page, errors } = opened;
  const frames = await page.evaluate(say('The tests are still running.')) as Frame[];
  const first = frames[0]!, last = frames.at(-1)!;
  const moved = first.earlier - last.earlier;
  assert.ok(moved > 40, `the new rows pushed the transcript up (${moved}px)`);
  for (const frame of frames) {
    const at = ` at ${Math.round(frame.t)} ms`;
    assert.equal(frame.lives, 1, 'there is one live row' + at);
    assert.ok(frame.sameLive && frame.sameIcon, 'the live row and its glyph are still the same elements' + at);
    assert.equal(frame.liveOpacity, 1, 'the live row does not fade' + at);
    assert.ok(Math.abs(frame.live - first.live) <= 1.5, `the live row stays where it is${at}: ${frame.live} vs ${first.live}`);
  }
  // Older content glides up: the scroll itself is instant, but no painted frame shows the whole jump.
  const jumped = frames.findIndex(frame => frame.scrolled !== first.scrolled);
  assert.ok(jumped > 0);
  const between = frames.filter(frame => frame.earlier < first.earlier - 1 && frame.earlier > last.earlier + 1);
  assert.ok(between.length >= 3, `older content passes through ${between.length} positions in between`);
  for (let i = 1; i < frames.length; i++)
    assert.ok(frames[i]!.earlier <= frames[i - 1]!.earlier + 0.5, 'older content only ever moves up');
  await settled(page);
  // The finished work is a row of its own above the text.
  assert.deepEqual(await page.locator('.turn-timeline > :is(.turn-work, .timeline-message)').evaluateAll(rows =>
    rows.map(row => row.matches('[data-live]') ? 'live' : row.matches('.turn-work') ? 'work' : 'text')), ['work', 'text', 'live']);
  assert.deepEqual(errors, []);
});

for (const [name, delay] of [['during a running glide continues from where the first one is', 90], ['before the first one is painted joins it', 0]] as const)
test('a second insertion ' + name, { timeout: 45000 }, async t => {
  const opened = await openTranscript(t);
  if (!opened) return;
  const { page, errors } = opened;
  const frames = await page.evaluate(`window.watch('Second line.', () => {
    window.say('claude:t1', 4, 'First line.');
    const second = () => window.say('claude:t2', 5, 'Second line.');
    if (${delay}) requestAnimationFrame(() => setTimeout(second, ${delay})); else queueMicrotask(second);
  })`) as Frame[];
  for (const frame of frames) assert.ok(Math.abs(frame.live - frames[0]!.live) <= 1.5, `the live row stays put at ${Math.round(frame.t)} ms: ${frame.live} vs ${frames[0]!.live}`);
  for (let i = 1; i < frames.length; i++)
    assert.ok(frames[i]!.earlier <= frames[i - 1]!.earlier + 0.5, 'older content never jumps back');
  await settled(page);
  assert.deepEqual(errors, []);
});

test('someone reading further up is not moved, and an opened operation stays open when its block settles', { timeout: 45000 }, async t => {
  const opened = await openTranscript(t);
  if (!opened) return;
  const { page, errors } = opened;
  await page.locator('.turn-work[data-live] .steps-head').click();
  await page.locator('.step', { hasText: 'npm run lint' }).locator('.step-line').click();
  assert.equal(await page.locator('.step-detail').count(), 1);
  await page.evaluate(() => { (window as any).follow = false; document.getElementById('log')!.scrollTop = 100; });
  await page.waitForTimeout(400);
  const frames = await page.evaluate(say('More text.')) as Frame[];
  for (const frame of frames) assert.ok(Math.abs(frame.earlier - frames[0]!.earlier) <= 0.5, 'the reading position holds');
  const settled = page.locator('.turn-work:not([data-live])');
  assert.equal(await settled.getAttribute('data-open'), '1', 'the list the reader opened goes with its block');
  assert.equal(await settled.locator('.step-detail').count(), 1, 'and so does the opened row');
  assert.equal(await page.locator('.turn-work[data-live] .steps-body').count(), 0);
  assert.deepEqual(errors, []);
});

test('with reduced motion rows appear in place at once', { timeout: 45000 }, async t => {
  const opened = await openTranscript(t, { reducedMotion: 'reduce' });
  if (!opened) return;
  const { page, errors } = opened;
  const frames = await page.evaluate(say('Plain text.')) as Frame[];
  assert.equal(new Set(frames.map(frame => Math.round(frame.earlier))).size, 2, 'one step, nothing in between');
  assert.ok(frames.every(frame => frame.sameLive && frame.liveOpacity === 1));
  assert.deepEqual(errors, []);
});

test('a turn keeps its height, and the transcript its scroll position, when the next turn follows it', { timeout: 45000 }, async t => {
  const opened = await openTranscript(t);
  if (!opened) return;
  const { page, errors } = opened;
  const seen = await page.evaluate(async () => {
    const log = document.getElementById('log')!, turn = log.querySelector<HTMLElement>('.chat-turn')!;
    const tall = document.createElement('div');
    tall.style.height = '900px';
    turn.append(tall);
    for (let i = 0; i < 3; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    log.scrollTop = log.scrollHeight;
    const before = { height: turn.offsetHeight, top: log.scrollTop };
    const next = document.createElement('div');
    next.className = 'chat-turn';
    turn.after(next);
    // Read in the same task, as the layout effects of the commit that adds a turn do.
    return { before, after: { height: turn.offsetHeight, top: log.scrollTop } };
  });
  assert.ok(seen.before.height > 900);
  assert.ok(seen.after.height >= seen.before.height, `the turn does not collapse: ${seen.after.height} from ${seen.before.height}`);
  assert.equal(seen.after.top, seen.before.top);
  assert.deepEqual(errors, []);
});
