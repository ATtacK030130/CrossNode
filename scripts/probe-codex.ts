import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import * as fs from 'node:fs/promises';
import path from 'node:path';

const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
  shell: false,
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'pipe'],
});
const lines = createInterface({ input: child.stdout });
let settled = false;
child.stderr.on('data', () => {});
const report: Record<string, unknown> = {
  at: new Date().toISOString(),
  kind: 'codex_app_server_initialize_only',
  model_called: false,
  thread_created: false,
  capability_verified: 'initialize_only',
};
await new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => finish(new Error('Initialization timed out')), 10_000);
  function finish(error?: Error) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    child.kill();
    if (error) reject(error);
    else resolve();
  }
  child.once('error', () => finish(new Error('Codex app-server executable unavailable')));
  child.once('exit', () => {
    if (!settled) finish(new Error('App-server exited before initialize response'));
  });
  lines.on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id !== 1) return;
    if (message.error) {
      finish(new Error('App-server rejected initialize'));
      return;
    }
    report.status = 'passed';
    report.result_fields = Object.keys(message.result ?? {});
    if (typeof message.result?.platformOs === 'string')
      report.platform_os = message.result.platformOs;
    child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
    finish();
  });
  child.stdin.write(
    JSON.stringify({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'crossnode_p0_probe', title: 'Crossnode P0 probe', version: '0.0.1' },
      },
    }) + '\n',
  );
});
await fs.mkdir(path.resolve('.crossnode'), { recursive: true });
await fs.writeFile(path.resolve('.crossnode/codex-probe.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
