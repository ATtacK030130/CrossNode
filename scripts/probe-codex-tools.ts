import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createFixture } from './fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { runCodex, codexDynamicTools } from '../packages/agent-host/src/codex.ts';
const base = path.resolve('.crossnode', 'codex-tools-probe-' + Date.now());
const fixture = await createFixture(base);
const host = await Host.open(fixture.config);
try {
  const endpoint = await host.listen();
  const events = new Set<string>();
  const executable = process.argv[2] ?? 'codex';
  const result = await runCodex({
    executable,
    cwd: fixture.state,
    prompt: '',
    probeOnly: true,
    bridge: new BridgeClient({ endpoint, token_file: fixture.tokenFile }),
    signal: AbortSignal.timeout(45000),
    emit: (e) => {
      if (typeof e.method === 'string') events.add(e.method);
    },
    stderr: () => {},
  });
  const report = {
    at: new Date().toISOString(),
    status: result.status,
    dynamic_tools_registered: codexDynamicTools().length,
    model_called: false,
    native_tool_behavior_verified: false,
    ephemeral_thread_created: true,
    events: [...events],
  };
  await fs.writeFile(path.join(base, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, report: path.join(base, 'report.json') }));
} finally {
  await host.close();
}
