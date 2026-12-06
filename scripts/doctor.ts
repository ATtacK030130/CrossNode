import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

async function probe(executable: string, args: string[]) {
  return new Promise<{ available: boolean; exit_code?: number | null; version?: string }>(
    (resolve) => {
      const child = spawn(executable, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      let settled = false;
      const end = (result: { available: boolean; exit_code?: number | null; version?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        child.kill();
        end({ available: false });
      }, 7000);
      child.stdout.on('data', (chunk) => {
        if (output.length < 1000) output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        if (output.length < 1000) output += chunk;
      });
      child.once('error', () => end({ available: false }));
      child.once('close', (code) =>
        end({
          available: code === 0,
          exit_code: code,
          version: output.trim().split('\n')[0].slice(0, 180),
        }),
      );
    },
  );
}
const tools = await Promise.all(
  ['git', 'ssh', 'cargo', 'rustc', 'claude', 'codex'].map(async (name) => ({
    name,
    ...(await probe(name, [name === 'ssh' ? '-V' : '--version'])),
  })),
);
let sqlite = false;
try {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.close();
  sqlite = true;
} catch {}
const report = {
  at: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  sqlite,
  tools,
  remote_host_selected: false,
  model_called: false,
};
const directory = path.resolve('.crossnode');
await fs.mkdir(directory, { recursive: true });
await fs.writeFile(path.join(directory, 'environment.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
