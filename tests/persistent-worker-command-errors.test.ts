import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runner = fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url));
const privateText = 'PRIVATE_PROMPT_TOKEN_MUST_NOT_APPEAR';

test('real worker reports bounded pre-model inbox errors without leaking input or accepting invalid commands',
  { timeout: 30000 }, async (t) => {
    for (const scenario of ['invalid-json', 'invalid-schema', 'invalid-id', 'not-a-file', 'denied-read'] as const) {
      await t.test(scenario, async (t) => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-command-errors-'));
        const command = path.join(root, 'inbox.json');
        const bootstrap = path.join(root, 'bootstrap.json');
        const modelMarker = path.join(root, 'model-was-started');
        const executable = path.join(root, 'must-not-run.mjs');
        await fs.writeFile(executable, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(modelMarker)},'bad');`);
        await fs.writeFile(bootstrap, JSON.stringify({ command_file: command, runtime_directory: root, parent_stdin: true, protocol_version: 2 }));
        const input = { provider: 'claude', executable: process.execPath, executable_args: [executable],
          mcp_config: path.join(root, 'unneeded.mcp.json'), prompt: privateText };
        if (scenario === 'not-a-file') await fs.mkdir(command);
        else await fs.writeFile(command, scenario === 'invalid-json'
          ? '{"id":"turn-one","input":{"prompt":"' + privateText + '"'
          : JSON.stringify({ id: scenario === 'invalid-id' ? 'bad\n' + privateText : 'turn-one',
              input: scenario === 'invalid-schema' ? { ...input, provider: privateText } : input }));
        const preload = path.join(root, 'deny-read.mjs');
        if (scenario === 'denied-read') {
          // Run the real worker/parser, injecting only the OS read failure so
          // this test also exercises EACCES on Windows without changing ACLs.
          await fs.writeFile(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const original = fs.promises.readFile;
fs.promises.readFile = async function(file, ...args) {
  if (String(file) === ${JSON.stringify(command)}) throw Object.assign(new Error(${JSON.stringify(privateText)}), {code:'EACCES'});
  return original.call(this,file,...args);
};
syncBuiltinESMExports();
`);
        }
        const child = spawn(process.execPath,
          [...(scenario === 'denied-read' ? ['--import', pathToFileURL(preload).href] : []), runner, bootstrap],
          { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
        child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
        const closed = new Promise<number | null>((resolve, reject) => {
          child.once('close', resolve); child.once('error', reject);
        });
        const timer = setTimeout(() => child.kill(), 10000);
        t.after(async () => {
          child.stdin.end();
          if (child.exitCode === null) child.kill();
          await closed.catch(() => {});
          clearTimeout(timer);
          assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
          assert.ok(path.basename(root).startsWith('crossnode-command-errors-'));
          await fs.rm(root, { recursive: true });
        });
        const code = await closed;
        assert.equal(code, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout.includes(privateText), false);
        assert.equal(stdout.includes(root), false);
        const frames = stdout.trim().split('\n').map((line) => JSON.parse(line));
        assert.equal(frames.length, 2);
        assert.deepEqual(frames[0], { type: 'crossnode.runtime.ready' });
        assert.deepEqual(frames[1], {
          type: 'crossnode.runtime.error',
          code: scenario === 'denied-read' ? 'RUNTIME_COMMAND_UNREADABLE' : 'INVALID_RUNTIME_COMMAND',
          phase: scenario === 'denied-read' ? 'reading_command' : 'validating_command',
          model_started: false,
          cause_code: scenario === 'denied-read' ? 'EACCES' : scenario === 'invalid-json' ? 'INVALID_JSON' :
            scenario === 'not-a-file' ? 'INVALID_FILE' : 'INVALID_SCHEMA',
          ...(scenario === 'invalid-schema' ? { id: 'turn-one' } : {}),
        });
        await assert.rejects(fs.access(modelMarker), { code: 'ENOENT' });
      });
    }
  });
