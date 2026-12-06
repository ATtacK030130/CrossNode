/**
 * Benchmark for opening a project HTML file in the task browser (P0 of
 * docs/HTML_PREVIEW_OPEN_LATENCY_PLAN_20261124.md).
 *
 * Runs an isolated, in-process Host + Owner server on a temporary fixture and
 * calls the real Owner RPC `task_browsers.open` / `task_browsers.close`.
 * Without the desktop shell this exercises the streamed (headless Edge)
 * presentation; native WebView2 timing is reported by the desktop build itself.
 *
 *   node scripts/bench-html-preview.ts [--runs 10] [--html path/to/page.html] [--mode all|cold|prewarm|streaming] [--legacy-snapshot] [--json]
 */
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createFixture } from './fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import type { BrowserOpenTimingReport } from '../packages/coordinator/src/browser-open-timing.ts';

const argument = (name: string) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const runs = Math.max(2, Math.min(50, Number(argument('--runs') ?? 10) || 10));
const htmlSource = argument('--html');
const mode = (argument('--mode') ?? 'all') as 'all' | 'cold' | 'prewarm' | 'streaming';
const legacySnapshot = process.argv.includes('--legacy-snapshot');
const asJson = process.argv.includes('--json');

const DEFAULT_HTML = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Bench page</title>
<style>body{display:grid;place-items:center;height:100vh;margin:0;background:#f4e8ca}svg{width:min(100%,150vh)}</style>
<main><svg viewBox="0 0 900 600"><circle id="wheel" cx="300" cy="420" r="80" fill="none" stroke="#344942" stroke-width="10"/>
<circle cx="600" cy="420" r="80" fill="none" stroke="#344942" stroke-width="10"/></svg>
<button id="count" onclick="this.textContent=Number(this.textContent)+1">0</button></main>
<script>let a=0;(function spin(){a+=2;document.getElementById('wheel').setAttribute('transform','rotate('+a+' 300 420)');requestAnimationFrame(spin)})();</script></html>`;

function percentile(values: number[], p: number) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
const fmt = (value: number) => (Number.isFinite(value) ? value.toFixed(1).padStart(8) : '       -');

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-bench-html-preview-'));
let host: Host | undefined;
let owner: WorkbenchServer | undefined;
try {
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const file = path.join(fixture.root, 'bench-page.html');
  await fs.writeFile(file, htmlSource ? await fs.readFile(htmlSource) : DEFAULT_HTML);
  host = await Host.open(fixture.config);
  await host.listen();
  owner = new WorkbenchServer(host, { connectionServiceDirectory: path.join(directory, 'no-connections'), allowQuotaReads: false });
  owner.backend.teamService.scheduler.ports.availableSlots = () => 0;
  owner.backend.teamService.scheduler.tick = async () => {};
  const { launch_url } = await owner.listen();
  const login = await fetch(launch_url, { redirect: 'manual' });
  if (login.status !== 303) throw new Error('Owner login failed: ' + login.status);
  const cookie = login.headers.get('set-cookie')!.split(';', 1)[0];
  await login.body?.cancel();
  const endpoint = owner.endpoint;
  const call = async (method: string, params: Record<string, unknown>) => {
    const response = await fetch(endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: endpoint, 'Content-Type': 'application/json', 'X-Crossnode-Control': '1' },
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
    const body = (await response.json()) as { ok: boolean; data?: any; error?: { code?: string; message?: string } };
    if (!body.ok) throw Object.assign(new Error(body.error?.message), { code: body.error?.code });
    return body.data;
  };
  const project = host.config.workspace.id;
  await call('agent_profiles.create', { id: 'bench-metadata', name: 'Never launched bench profile', provider: 'claude',
    node_id: 'local', executable: process.execPath, web_search: 'disabled' });
  await call('conversations.create', { id: 'bench-chat', project_id: project, agent_profile_id: 'bench-metadata', expected_profile_revision: 1 });
  const scope = { project_id: project, target: { kind: 'conversation' as const, id: 'bench-chat' } };
  await call('task_browsers.configure', { ...scope, enabled: true, service_ids: [], web_enabled: false });
  const url = pathToFileURL(file).href;
  const pageBytes = (await fs.stat(file)).size;

  type Sample = { rpc_ms: number; presentation: string; timing: BrowserOpenTimingReport };
  const summarize = (name: string, samples: Sample[]) => {
    const warm = samples.slice(1);
    const stageNames = [...new Set(samples.flatMap((sample) => Object.keys(sample.timing?.stages ?? {})))];
    const prewarmCounts = { hit: 0, miss: 0, stale: 0 };
    for (const s of samples) {
      if (s.timing?.prewarm === 'hit') prewarmCounts.hit++;
      else if (s.timing?.prewarm === 'miss') prewarmCounts.miss++;
      else if (s.timing?.prewarm === 'stale') prewarmCounts.stale++;
    }
    return {
      name,
      runs: samples.length,
      presentation: [...new Set(samples.map((sample) => sample.presentation))],
      page_bytes: pageBytes,
      prewarm: prewarmCounts,
      hit_rate: samples.length ? Math.round((prewarmCounts.hit / samples.length) * 1000) / 10 : 0,
      first: { rpc_ms: samples[0].rpc_ms, total_ms: samples[0].timing.total_ms, stages: samples[0].timing.stages },
      warm: {
        rpc_ms: { p50: percentile(warm.map((s) => s.rpc_ms), 50), p95: percentile(warm.map((s) => s.rpc_ms), 95) },
        total_ms: { p50: percentile(warm.map((s) => s.timing.total_ms), 50), p95: percentile(warm.map((s) => s.timing.total_ms), 95) },
        stages: Object.fromEntries(stageNames.map((stage) => {
          const values = warm.map((s) => s.timing.stages[stage]).filter((value): value is number => typeof value === 'number');
          return [stage, { p50: percentile(values, 50), p95: percentile(values, 95) }];
        })),
        event_loop_p99_ms: {
          p50: percentile(warm.map((s) => s.timing.event_loop?.p99_ms ?? NaN).filter(Number.isFinite), 50),
          max: Math.max(...warm.map((s) => s.timing.event_loop?.max_ms ?? 0)),
        },
      },
    };
  };

  const runSuite = async (name: string, options: { usePrewarm: boolean; initialSnapshot: boolean; useOpenFile: boolean; streamingLoad?: boolean }) => {
    await owner!.backend.browsers.discardStandby();
    let stopLoad: (() => void) | undefined;
    if (options.streamingLoad) {
      let running = true;
      const timer = setInterval(() => {
        if (!running) return;
        // Simulate periodic Host activity / DB writes comparable to Agent streaming bursts.
        const now = new Date().toISOString();
        owner!.backend.db.prepare('INSERT INTO management_events(kind,payload_json,created_at) VALUES(?,?,?)')
          .run('bench.stream_tick', '{"tick":1}', now);
      }, 25);
      timer.unref();
      stopLoad = () => { running = false; clearInterval(timer); };
    }
    const samples: Sample[] = [];
    try {
      for (let index = 0; index < runs; index++) {
        if (options.usePrewarm) {
          await call('task_browsers.prewarm', { ...scope, width: 900, height: 724 });
        } else {
          await owner!.backend.browsers.discardStandby();
        }
        const id = `bench-${name}-${index}-${randomUUID().slice(0, 8)}`;
        const started = performance.now();
        let tab: any;
        let timing: BrowserOpenTimingReport;
        if (options.useOpenFile) {
          const res = await call('task_browsers.open_file', {
            ...scope, id, path: 'bench-page.html', width: 900, height: 724,
            initial_snapshot: options.initialSnapshot,
          });
          tab = res.tab;
          timing = res.timing;
        } else {
          tab = await call('task_browsers.open', {
            ...scope, id, url, width: 900, height: 724,
            initial_snapshot: options.initialSnapshot,
          });
          timing = tab.timing;
        }
        const rpc_ms = Math.round((performance.now() - started) * 10) / 10;
        samples.push({ rpc_ms, presentation: tab.state?.presentation ?? 'stream', timing });
        await call('task_browsers.close', { ...scope, browser_id: tab.browser_id });
      }
    } finally {
      stopLoad?.();
    }
    return summarize(name, samples);
  };

  const results: Array<ReturnType<typeof summarize>> = [];
  if (mode === 'all' || mode === 'cold') {
    results.push(await runSuite('cold', { usePrewarm: false, initialSnapshot: legacySnapshot, useOpenFile: !legacySnapshot }));
  }
  if (mode === 'all' || mode === 'prewarm') {
    results.push(await runSuite('prewarm', { usePrewarm: true, initialSnapshot: legacySnapshot, useOpenFile: true }));
  }
  if (mode === 'all' || mode === 'streaming') {
    results.push(await runSuite('streaming_prewarm', { usePrewarm: true, initialSnapshot: legacySnapshot, useOpenFile: true, streamingLoad: true }));
  }

  if (asJson) console.log(JSON.stringify(results.length === 1 ? results[0] : { runs, page_bytes: pageBytes, suites: results }, null, 2));
  else {
    for (const summary of results) {
      const stageNames = Object.keys(summary.warm.stages);
      console.log(`\n=== [${summary.name}] ${summary.runs} runs, presentation=${summary.presentation.join(',')}, page=${summary.page_bytes} bytes, prewarm=${JSON.stringify(summary.prewarm)} (hit_rate=${summary.hit_rate}%) ===`);
      console.log('stage                 first      p50      p95   (ms; p50/p95 over runs 2..N)');
      for (const stage of stageNames)
        console.log(stage.padEnd(18) + fmt(summary.first.stages[stage] ?? NaN) + fmt(summary.warm.stages[stage].p50) + fmt(summary.warm.stages[stage].p95));
      console.log('total (Host)'.padEnd(18) + fmt(summary.first.total_ms) + fmt(summary.warm.total_ms.p50) + fmt(summary.warm.total_ms.p95));
      console.log('rpc round trip'.padEnd(18) + fmt(summary.first.rpc_ms) + fmt(summary.warm.rpc_ms.p50) + fmt(summary.warm.rpc_ms.p95));
      console.log(`event-loop delay p99 (median of runs) ${fmt(summary.warm.event_loop_p99_ms.p50).trim()} ms, max ${fmt(summary.warm.event_loop_p99_ms.max).trim()} ms`);
    }
  }
} finally {
  await owner?.close().catch(() => {});
  await host?.close().catch(() => {});
  const real = await fs.realpath(directory).catch(() => directory);
  if (path.dirname(real) === (await fs.realpath(os.tmpdir())) && path.basename(real).startsWith('crossnode-bench-html-preview-'))
    await fs.rm(real, { recursive: true, force: true }).catch(() => {});
}
