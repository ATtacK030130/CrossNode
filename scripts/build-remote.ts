import { build } from 'esbuild';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { obfuscateJs } from './protected-obfuscate.ts';

const protectedBuild = process.env.CROSSNODE_PROTECTED === '1';
const output = path.resolve(process.env.CROSSNODE_BUILD_OUTPUT ?? 'dist', 'remote');
await fs.mkdir(output, { recursive: true });
const entries = [
  ['packages/mcp-bridge/src/main.ts', 'crossnode-mcp.mjs'],
  ['scripts/run-claude.ts', 'crossnode-claude.mjs'],
  ['packages/agent-host/src/session-runner.ts', 'crossnode-session.mjs'],
  ['packages/agent-host/src/codex-runner.ts', 'crossnode-codex-session.mjs'],
  ['packages/agent-host/src/dsh-runner.ts', 'crossnode-dsh-session.mjs'],
  ['packages/agent-host/src/dsh-desktop-runner.ts', 'crossnode-dsh-desktop.mjs'],
  ['packages/agent-host/src/persistent-runner.ts', 'crossnode-persistent-session.mjs'],
  ['packages/agent-host/src/remote-control-runner.ts', 'crossnode-control-service.mjs'],
  ['packages/agent-host/src/compact-job-runner.ts', 'crossnode-compact-job.mjs'],
  ['packages/agent-host/src/claude-metadata-runner.ts', 'crossnode-claude-metadata.mjs'],
  ['packages/agent-host/src/claude-fork-runner.ts', 'crossnode-claude-fork.mjs'],
  ['packages/agent-host/src/antigravity-fork-runner.ts', 'crossnode-antigravity-fork.mjs'],
  ['packages/agent-host/src/native-diagnostics-runner.ts', 'crossnode-agent-diagnostics.mjs'],
  ['packages/agent-host/src/agent-version-runner.ts', 'crossnode-agent-version.mjs'],
  ['packages/agent-host/src/agent-test-runner.ts', 'crossnode-agent-test.mjs'],
  ['packages/agent-host/src/model-catalog-runner.ts', 'crossnode-agent-models.mjs'],
  ['packages/agent-host/src/quota-reader-runner.ts', 'crossnode-agent-quota.mjs'],
  ['packages/agent-host/src/agent-loader-runner.ts', 'crossnode-agent-loader.mjs'],
  [
    'packages/agent-host/src/runtime-compatibility-runner.ts',
    'crossnode-runtime-compatibility.mjs',
  ],
  ['packages/agent-host/src/runtime-recovery-runner.ts', 'crossnode-runtime-recovery.mjs'],
  ['packages/coordinator/src/agent-discovery-runner.ts', 'crossnode-agent-discovery.mjs'],
  ['packages/coordinator/src/agent-update-runner.ts', 'crossnode-agent-update.mjs'],
  ['packages/agent-host/src/node-telemetry-runner.ts', 'crossnode-node-telemetry.mjs'],
  ['packages/operator-bridge/src/mcp-stdio.ts', 'crossnode-operator-mcp.mjs'],
  ['scripts/cn.ts', 'crossnode-operator-cli.mjs'],
] as const;
const artifacts = [];
for (const [entry, filename] of entries) {
  await build({
    entryPoints: [entry],
    outfile: path.join(output, filename),
    bundle: true,
    preserveSymlinks: true, // A worktree links node_modules; keep its paths inside the checkout.
    platform: 'node',
    target: 'node18',
    format: 'esm',
    charset: 'ascii',
    minify: protectedBuild,
    legalComments: protectedBuild ? 'none' : 'external',
    drop: protectedBuild ? ['debugger'] : [],
    sourcemap: false,
    banner: {
      js: 'import { createRequire as crossnodeCreateRequire } from "node:module"; const require = crossnodeCreateRequire(import.meta.url);',
    },
  });
  let generated = await fs.readFile(path.join(output, filename), 'utf8');
  if (protectedBuild) {
    generated = await obfuscateJs(generated, { format: 'esm', target: 'node18' });
  }
  // esbuild leaves Unicode in some regex literals and comments even with charset=ascii.
  const ascii = generated.replace(
    /[^\x00-\x7f]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  await fs.writeFile(path.join(output, filename), ascii);
  const bytes = await fs.readFile(path.join(output, filename));
  if (bytes.some((byte) => byte > 127)) throw new Error('Remote bundle must be ASCII-only.');
  if (/\bimport\s*(?:[{*\w][^;\n]*?\bfrom\s*)?['"]node:sqlite['"]/.test(ascii)) {
    throw new Error(`Remote bundle ${filename} must not statically import node:sqlite (target is node18).`);
  }
  artifacts.push({
    filename,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}
await fs.writeFile(
  path.join(output, 'manifest.json'),
  JSON.stringify({ version: '0.0.2-p0', target: 'node18', artifacts }, null, 2) + '\n',
);
console.log(JSON.stringify({ output, artifacts }, null, 2));
