import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { TeamEvent } from '../packages/teams/src/contracts.ts';

test('team interaction plays real media through the first pass, then stops on handoff and never redraws an event', { timeout: 60000 }, async t => {
  const source = path.resolve(process.env.CROSSNODE_TEAM_SOURCE_ROOT ?? 'packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: { resolveDir: source, loader: 'tsx', contents: `
      import React,{useState}from'react';import{createRoot}from'react-dom/client';
      import ${JSON.stringify(source + '/styles.css')};
      import{TeamStrip}from ${JSON.stringify(source + '/ui-team-strip.tsx')};
      window.roll=0;Math.random=()=>window.roll;
      window.finishedVideos=[];window.clickedMembers=[];
      document.addEventListener('ended',event=>{
        if(event.target.matches?.('.ts-interaction-video'))window.finishedVideos.push({
          src:event.target.currentSrc,time:event.target.currentTime,duration:event.target.duration,at:performance.now()
        });
      },true);
      window.fetch=async(url,init)=>{
        const request=JSON.parse(init.body);
        return new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data:{packs:[],bindings:[]}}),{headers:{'Content-Type':'application/json'}});
      };
      const names={dragon:'龙娘 · Codex',whale:'小肥鱼 · DeepSeek',claude:'Claude'};
      const members=[{member_id:'dragon',agent_profile_id:'codex'},{member_id:'whale',agent_profile_id:'dsh'},{member_id:'claude',agent_profile_id:'claude'}];
      const roster=members.map(member=>({...member,name:names[member.member_id],provider:member.agent_profile_id,
        presence:{state:'standby',reason:'no_job',job_id:null},appearance:null}));
      function App(){const[props,setProps]=useState({supervisorId:'dragon',handoffEvents:[],jobs:[]}),[shown,setShown]=useState(true);
        window.update=patch=>setProps(previous=>({...previous,...patch}));
        window.show=setShown;
        return <main><h1>编队状态</h1>{shown&&<TeamStrip {...props} teamId="team" members={members} roster={roster}
          bound streamState="live" messages={[]} nameFor={id=>names[id]} onMemberClick={member=>window.clickedMembers.push(member.member_id)}/>}</main>;}
      createRoot(document.getElementById('root')).render(<App/>);
    ` },
    bundle: true, write: false, outdir: 'memory', assetNames: 'assets/[name]-[hash]', publicPath: '/',
    format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.mp4': 'file', '.png': 'file', '.jpg': 'file', '.webp': 'file', '.svg': 'file', '.woff': 'file', '.woff2': 'file' },
  });
  const root = path.resolve('memory');
  const assets = new Map(bundle.outputFiles.map(file => ['/' + path.relative(root, file.path).replaceAll('\\', '/'), file.contents]));
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!;
  const jsUrl = '/' + path.relative(root, js.path).replaceAll('\\', '/');
  const cssUrl = '/' + path.relative(root, css.path).replaceAll('\\', '/');
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const data = assets.get(url);
    if (data) {
      const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
      res.setHeader('Content-Type', types[path.extname(url)] ?? 'application/octet-stream');
      res.setHeader('Accept-Ranges', 'bytes');
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      if (range) {
        const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
        res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1 });
        res.end(data.subarray(start, end + 1));
      } else { res.setHeader('Content-Length', data.length); res.end(data); }
    } else if (url === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<html><head><link rel="stylesheet" href="${cssUrl}"><style>
        :root{--paper:#f8f4ec;--paper-2:#eee7db;--ink:#342b25;--ink-2:#746657;--ink-3:#9c8e7d;--line:#ded4c4;--persimmon:#bd583c;--plum-ink:#775367}
        *{box-sizing:border-box}body{margin:0;background:#ede5d8;font:14px Arial,sans-serif}main{margin:24px;padding:20px;background:var(--paper);border-radius:16px}h1{font-size:15px;margin:0 0 12px}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
      </style></head><body><div id="root"></div><script type="module" src="${jsUrl}"></script></body></html>`);
    } else { res.statusCode = 404; res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 860, height: 300 }, reducedMotion: 'no-preference' });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(error.message); t.diagnostic(error.message); });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.waitForFunction(() => document.querySelectorAll('.ts-seat').length === 3);
  const update = (patch: object) => page.evaluate(patch => (window as any).update(patch), patch);
  const assignment = (sequence: number, from = 'dragon', to = 'whale'): TeamEvent => ({
    sequence, team_id: 'team', kind: 'job.queued', created_at: new Date().toISOString(),
    payload: { kind: 'work', job_id: 'job-' + sequence, member_id: to, assigned_by: { member_id: from, job_id: 'lead-job' } },
  });
  const job = (sequence: number, member_id: string, status: string) => ({ id: 'job-' + sequence, team_id: 'team', member_id, kind: 'work', status, title: '实现本轮任务', updated_at: new Date().toISOString() });
  const noInteraction = async () => {
    await page.waitForFunction(() => !document.querySelector('.ts-interaction'));
    assert.equal(await page.locator('.ts-seat').count(), 3);
  };

  // The receiver starts before the five-second clip ends: the first full pass remains visible.
  const first = assignment(10);
  await update({ handoffEvents: [first], jobs: [job(10, 'whale', 'queued')] });
  await page.waitForFunction(() => (document.querySelector('.ts-interaction-video') as HTMLVideoElement)?.currentTime > 0.5);
  assert.match(await page.locator('.ts-interaction-video').getAttribute('src') ?? '', /codex-to-dsh-1x/);
  assert.equal(await page.locator('.ts-seat').count(), 1, 'the two participants become one capsule');
  assert.equal(await page.locator('.ts-interaction-copy').innerText(), '交接任务中');
  assert.equal(await page.locator('.ts-interaction-copy button').count(), 0, 'the caption has no member-name or role controls');
  const media = await page.locator('.ts-interaction-video').evaluate((video: HTMLVideoElement) => ({ muted: video.muted, rate: video.playbackRate, duration: video.duration, width: video.videoWidth, height: video.videoHeight }));
  assert.equal(media.muted, true); assert.equal(media.rate, 1); assert.ok(media.duration >= 5 && media.duration < 5.1);
  assert.equal(media.width, 168); assert.equal(media.height, 74);
  await update({ jobs: [job(10, 'whale', 'running')] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('.ts-interaction-copy').innerText(), '交接任务中', 'first-pass retention keeps the single caption after handoff completes');
  assert.equal(await page.locator('.ts-interaction').count(), 1);
  await page.waitForFunction(() => (document.querySelector('.ts-interaction-video') as HTMLVideoElement)?.currentTime > 1);
  assert.equal(await page.evaluate(() => (window as any).finishedVideos.length), 0);
  const capsuleShape = await page.locator('.ts-interaction-capsule').evaluate(element => {
    const bounds = element.getBoundingClientRect(), style = getComputedStyle(element);
    const teammate = document.querySelector('.ts-seat .ts-avatar')!.getBoundingClientRect();
    return { width: bounds.width, height: bounds.height, top: bounds.top, teammateHeight: teammate.height, teammateTop: teammate.top, radius: parseFloat(style.borderTopLeftRadius) };
  });
  assert.equal(capsuleShape.width, 168); assert.equal(capsuleShape.height, 74);
  assert.equal(capsuleShape.height, capsuleShape.teammateHeight, 'capsule and independent avatar share the same height');
  assert.equal(capsuleShape.top, capsuleShape.teammateTop, 'equal-height surfaces align vertically');
  assert.ok(capsuleShape.radius >= capsuleShape.height / 2);
  const screenshot = path.resolve('.scratch/team-interaction-20261101/preview.png');
  await fs.mkdir(path.dirname(screenshot), { recursive: true });
  await page.screenshot({ path: screenshot });
  await page.waitForFunction(() => (window as any).finishedVideos.length === 1);
  await noInteraction();
  const firstEnd = await page.evaluate(() => (window as any).finishedVideos[0]);
  assert.ok(firstEnd.time >= firstEnd.duration - 0.05, 'the actual media reached its end');
  await update({ handoffEvents: [{ ...first }] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await noInteraction();
  await page.evaluate(() => (window as any).show(false));
  await page.waitForFunction(() => !document.querySelector('.team-strip'));
  await page.evaluate(() => (window as any).show(true));
  await page.waitForFunction(() => document.querySelectorAll('.ts-seat').length === 3);
  await noInteraction();

  // The reverse clip loops after its first pass; handoff during a later pass interrupts it immediately.
  const second = assignment(20, 'whale', 'dragon');
  await update({ supervisorId: 'whale', handoffEvents: [second], jobs: [job(20, 'dragon', 'queued')] });
  await page.waitForFunction(() => (document.querySelector('.ts-interaction-video') as HTMLVideoElement)?.currentTime > 0.5);
  assert.match(await page.locator('.ts-interaction-video').getAttribute('src') ?? '', /dsh-to-codex-1x/);
  assert.equal(await page.locator('.ts-interaction-copy').innerText(), '交接任务中');
  await page.waitForFunction(() => (window as any).finishedVideos.length === 2);
  await page.waitForFunction(() => {
    const video = document.querySelector('.ts-interaction-video') as HTMLVideoElement;
    return video && !video.paused && video.currentTime > 0.3 && video.currentTime < 3;
  });
  await update({ jobs: [job(20, 'dragon', 'running')] });
  await page.waitForFunction(() => !document.querySelector('.ts-interaction'), undefined, { timeout: 1000 });
  assert.equal(await page.evaluate(() => (window as any).finishedVideos.length), 2, 'the second loop was interrupted before ending');
  await noInteraction();

  // A failed draw is consumed as well; changing the random source cannot replay the same event.
  await page.evaluate(() => { (window as any).roll = 0.6; });
  const boundary = assignment(30, 'whale', 'dragon');
  await update({ handoffEvents: [boundary], jobs: [job(30, 'dragon', 'queued')] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await noInteraction();
  await page.evaluate(() => { (window as any).roll = 0; });
  await update({ handoffEvents: [{ ...boundary }] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await noInteraction();
  const owner = { ...assignment(31, 'whale', 'dragon'), payload: { kind: 'work', job_id: 'job-31', member_id: 'dragon' } };
  const chat = { ...assignment(32, 'whale', 'dragon'), kind: 'message.sent' };
  await update({ handoffEvents: [owner, chat], jobs: [job(31, 'dragon', 'queued')] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await noInteraction();

  // Higher-density displays use the matching office asset without enlarging the UI.
  const retina = await browser.newPage({ viewport: { width: 860, height: 300 }, deviceScaleFactor: 2, reducedMotion: 'no-preference' });
  retina.on('pageerror', error => { errors.push(error.message); t.diagnostic(error.message); });
  await retina.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await retina.waitForFunction(() => document.querySelectorAll('.ts-seat').length === 3);
  await retina.evaluate(patch => (window as any).update(patch), { handoffEvents: [assignment(40)], jobs: [job(40, 'whale', 'queued')] });
  await retina.waitForFunction(() => (document.querySelector('.ts-interaction-video') as HTMLVideoElement)?.currentTime > 0.5);
  assert.match(await retina.locator('.ts-interaction-video').getAttribute('src') ?? '', /codex-to-dsh-2x/);
  const denseMedia = await retina.locator('.ts-interaction-video').evaluate((video: HTMLVideoElement) => ({ width: video.videoWidth, height: video.videoHeight, cssHeight: video.getBoundingClientRect().height }));
  assert.deepEqual(denseMedia, { width: 336, height: 148, cssHeight: 74 });
  assert.equal(await retina.locator('.ts-interaction-copy').innerText(), '交接任务中');
  await retina.close();
  assert.deepEqual(errors, []);
});
