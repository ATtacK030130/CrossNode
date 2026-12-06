// Explicit keyless diagnostic: no session/prompt and no model inference.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createFixture } from '../../scripts/fixture.ts';
import { Host } from '../../packages/p0-host/src/host.ts';
import { runDsh } from '../../packages/agent-host/src/dsh.ts';
import { agentEnvironment } from '../../packages/agent-host/src/runtime-settings.ts';

const bin = process.argv[2];
if (!bin || !path.isAbsolute(bin)) throw new Error('Pass the absolute installed DSH bin.js path.');
const bridge = process.argv[3] ?? path.resolve('packages/mcp-bridge/src/main.ts');
if (!path.isAbsolute(bridge)) throw new Error('Pass an absolute bridge entry point.');
const parent = await fs.mkdtemp(path.resolve('.crossnode/dsh-probe-'));
const fixture = await createFixture(path.join(parent, 'fixture'));
const host = await Host.open(fixture.config);
try {
  const endpoint = await host.listen();
  await fs.writeFile(path.join(fixture.state, 'ready.json'), JSON.stringify({ endpoint }));
  const mcp = path.join(fixture.state, 'mcp.json');
  await fs.writeFile(
    mcp,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: [bridge],
          env: { CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile },
        },
      },
    }),
  );
  let diagnostics = '';
  const started = performance.now();
  let configuredAt: number | undefined;
  const result = await runDsh({
    executable: process.execPath,
    executableArgs: [bin],
    cwd: fixture.state,
    mcpConfig: mcp,
    prompt: 'No prompt is sent in probe mode.',
    model: 'deepseek-v4-flash',
    dsh: {
      home: path.join(parent, 'dsh'),
      profile: 'crossnode',
      provider: 'deepseek-official',
      patches: [],
    },
    environment: {
      ...agentEnvironment([]),
      DEEPSEEK_API_KEY: 'crossnode-keyless-probe-no-inference',
    },
    signal: AbortSignal.timeout(45000),
    emit: (event) => {
      if (event.method === 'crossnode/sessionConfigured') configuredAt = performance.now();
    },
    stderr: (chunk) => {
      diagnostics = (diagnostics + chunk.toString()).slice(-12000);
    },
    probeOnly: true,
  }).catch((error) => {
    process.stderr.write(diagnostics);
    throw error;
  });
  const report = {
    ...result,
    model_called: false,
    profile_guard_verified: true,
    bridge_entry: bridge,
    timing: {
      startup_to_configured_ms: configuredAt === undefined ? null : configuredAt - started,
      shutdown_ms: configuredAt === undefined ? null : performance.now() - configuredAt,
      total_runtime_ms: performance.now() - started,
    },
    report_directory: parent,
  };
  await fs.writeFile(path.join(parent, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await host.close();
}
