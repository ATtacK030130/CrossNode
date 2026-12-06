import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { claudeLaunchSpec, normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { secureDirectory } from './fixture.ts';

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const bridgeFile = option('--bridge-config'),
  promptFile = option('--prompt-file'),
  runRoot = option('--run-root'),
  bridgeEntry = option('--bridge-entry');
if (!bridgeFile || !promptFile || !runRoot) {
  console.error(
    'Usage: npm run agent:claude -- --bridge-config <absolute bridge.json> --prompt-file <prompt.txt> --run-root <existing private directory> [--bridge-entry <bundled bridge.mjs>] [--model <model>] [--execute]',
  );
  process.exitCode = 1;
} else {
  const absoluteBridge = path.resolve(bridgeFile),
    base = path.resolve(runRoot);
  const stat = await fs.lstat(base);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    path.relative(base, await fs.realpath(base)) !== ''
  )
    throw new Error('Run root must be an existing real private directory.');
  const bridge = new BridgeClient(JSON.parse(await fs.readFile(absoluteBridge, 'utf8')));
  const preview = {
    runtime_node: process.platform,
    tool_endpoint: await bridge.endpoint(),
    built_in_project_tools: 'disable_requested_by_flags_live_behavior_unverified',
    provider_auth: 'existing Claude configuration; no credentials copied',
    calls_model: process.argv.includes('--execute'),
  };
  if (!process.argv.includes('--execute'))
    console.log(JSON.stringify({ mode: 'plan_only', ...preview }, null, 2));
  else {
    const prompt = await fs.readFile(path.resolve(promptFile), 'utf8');
    if (!prompt.trim() || Buffer.byteLength(prompt) > 100000)
      throw new Error('Prompt must be nonempty and at most 100 KiB.');
    const workspace = await bridge.call('workspace_info', {});
    const directory = path.join(base, 'claude-' + randomUUID());
    await fs.mkdir(directory, { mode: 0o700 });
    await secureDirectory(directory);
    const mcpFile = path.join(directory, 'mcp.json');
    await fs.writeFile(
      mcpFile,
      JSON.stringify(
        {
          mcpServers: {
            crossnode: {
              command: process.execPath,
              args: [
                bridgeEntry
                  ? path.resolve(bridgeEntry)
                  : fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url)),
              ],
              env: { CROSSNODE_BRIDGE_CONFIG: absoluteBridge },
            },
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    const spec = claudeLaunchSpec({ mcpConfig: mcpFile, model: option('--model') });
    const output = await fs.open(path.join(directory, 'native-events.jsonl'), 'wx', 0o600);
    let lastResult: unknown = null;
    let parsed = 0;
    let unparsed = 0;
    let savedBytes = 0;
    let truncated = false;
    let pending = Promise.resolve();
    const child = spawn(spec.executable, spec.args, {
      cwd: directory,
      env: { ...process.env, CROSSNODE_BRIDGE_CONFIG: absoluteBridge },
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout });
    let diagnostic = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (diagnostic.length < 65536)
        diagnostic += chunk.toString('utf8').slice(0, 65536 - diagnostic.length);
    });
    const deadline = setTimeout(() => child.kill(), 10 * 60 * 1000);
    lines.on('line', (line) => {
      try {
        const native = JSON.parse(line);
        const event = normalizeClaudeEvent(native);
        parsed++;
        if (event.kind === 'turn.finished') lastResult = event;
        const bytes = Buffer.byteLength(line) + 1;
        if (savedBytes + bytes <= 8 * 1024 * 1024) {
          savedBytes += bytes;
          pending = pending.then(async () => {
            await output.write(line + '\n');
          });
        } else truncated = true;
      } catch {
        unparsed++;
      }
    });
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () =>
        reject(
          new Error('Claude executable unavailable. No live Claude verification was completed.'),
        ),
      );
      child.once('close', resolve);
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
    })
      .catch(async (error) => {
        await pending;
        await output.close();
        throw error;
      })
      .finally(() => clearTimeout(deadline));
    await pending;
    await output.close();
    await fs.writeFile(path.join(directory, 'stderr.log'), diagnostic, { mode: 0o600 });
    const report = {
      ...preview,
      workspace,
      exit_code: exitCode,
      final_event: lastResult,
      parsed_events: parsed,
      unparsed_lines: unparsed,
      diagnostic_bytes: Buffer.byteLength(diagnostic),
      events_truncated: truncated,
      artifact_directory: directory,
      warning:
        'Native model completion does not prove local test success. Review Crossnode operation receipts.',
    };
    await fs.writeFile(path.join(directory, 'run-report.json'), JSON.stringify(report, null, 2), {
      mode: 0o600,
    });
    console.log(JSON.stringify(report, null, 2));
    if (exitCode !== 0 || (lastResult as { status?: string } | null)?.status !== 'completed')
      process.exitCode = 1;
  }
}
