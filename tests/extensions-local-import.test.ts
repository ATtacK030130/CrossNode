import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';
import { ExtensionMcpRuntime } from '../packages/extensions/src/mcp-runtime.ts';
import { ManagedExtensions } from '../packages/coordinator/src/extensions.ts';
import {
  discoverLocalMcps,
  discoverLocalSkills,
  parseCodexMcpToml,
  parseMcpJsonSnippet,
  resolveExecutableCommand,
} from '../packages/extensions/src/local-import.ts';

async function tempDir(t: TestContext, prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('discoverLocalSkills scans multi-app dirs, parses frontmatter, filters secrets, and deduplicates', async (t) => {
  const home = await tempDir(t, 'crossnode-skills-scan-');
  const agentsSkill = path.join(home, '.agents', 'skills', 'paper-polish');
  const codexSkill = path.join(home, '.codex', 'skills', 'idea-eval');
  const agySkill = path.join(home, '.gemini', 'antigravity', 'skills', 'figure-pro');
  await fs.mkdir(agentsSkill, { recursive: true });
  await fs.mkdir(codexSkill, { recursive: true });
  await fs.mkdir(agySkill, { recursive: true });

  await fs.writeFile(
    path.join(agentsSkill, 'SKILL.md'),
    `---\nname: Paper Polish\ndescription: Polish academic drafts cleanly\nversion: 1.2.0\n---\n# Body\n`,
  );
  await fs.writeFile(path.join(agentsSkill, '.env'), 'SECRET=never-import\n');
  await fs.mkdir(path.join(agentsSkill, 'references'), { recursive: true });
  await fs.writeFile(path.join(agentsSkill, 'references', 'style.md'), '# Style guide\n');

  await fs.writeFile(
    path.join(codexSkill, 'SKILL.md'),
    `# Idea Evaluator\n\nEvaluate research ideas rigorously.\n`,
  );
  await fs.writeFile(
    path.join(agySkill, 'SKILL.md'),
    `---\nname: Figure Pro\ndescription: Publication figures: vector & raster\n---\nUse carefully.\n`,
  );

  const found = await discoverLocalSkills({
    home,
    env: {},
    existingIds: new Set(['idea-eval']),
    archivedIds: new Set(['figure-pro']),
  });

  assert.equal(found.length, 3);
  const paper = found.find((s) => s.suggested_id === 'paper-polish')!;
  assert.equal(paper.name, 'Paper Polish');
  assert.equal(paper.description, 'Polish academic drafts cleanly');
  assert.equal(paper.version, '1.2.0');
  assert.equal(paper.source_label, '~/.agents/skills');
  assert.equal(paper.status, 'available');
  assert.equal(paper.file_count, 2); // SKILL.md + references/style.md (.env skipped!)
  assert.ok(paper.skipped_files.includes('.env'));

  const idea = found.find((s) => s.source_label === 'Codex')!;
  assert.equal(idea.status, 'already_imported');
  assert.equal(idea.existing_extension_id, 'idea-eval');

  const fig = found.find((s) => s.source_label === 'Antigravity')!;
  assert.equal(fig.status, 'available');
  assert.equal(fig.suggested_id, 'figure-pro-2'); // avoids archived ID collision
});

test('parseCodexMcpToml and discoverLocalMcps parse Claude/Codex/Antigravity configs without leaking secrets', async (t) => {
  const home = await tempDir(t, 'crossnode-mcp-scan-');
  const binDir = path.join(home, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  const fakeCmd = path.join(binDir, process.platform === 'win32' ? 'mytool.cmd' : 'mytool');
  await fs.writeFile(fakeCmd, '@echo off\n');

  await fs.writeFile(
    path.join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        crossnode: { command: 'node', args: ['ignored.mjs'] },
        docs_http: {
          url: 'https://mcp.example.test/mcp',
          headers: { Authorization: 'Bearer super-secret-token' },
        },
      },
    }),
  );

  await fs.mkdir(path.join(home, '.codex'), { recursive: true });
  await fs.writeFile(
    path.join(home, '.codex', 'config.toml'),
    `
model = "gpt-5"

[mcp_servers.node_repl]
command = "mytool"
args = ["--stdio", "--quiet"]
env_vars = ["OPENAI_EXTRA_KEY"]

[mcp_servers.node_repl.env]
CUSTOM_TOKEN = "raw-secret-value-must-never-leak"
NODE_OPTIONS = "--inspect"
`,
  );

  const parsedToml = parseCodexMcpToml(
    await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8'),
  );
  assert.ok(parsedToml.node_repl);
  assert.equal(parsedToml.node_repl.command, 'mytool');
  assert.deepEqual(parsedToml.node_repl.args, ['--stdio', '--quiet']);

  const env = { PATH: binDir, CUSTOM_TOKEN: 'present' };
  const resolved = await resolveExecutableCommand('mytool', env, process.platform);
  assert.equal(resolved.found, true);
  assert.equal(path.basename(resolved.resolved).toLowerCase(), path.basename(fakeCmd).toLowerCase());

  const mcps = await discoverLocalMcps({ home, env, platform: process.platform });
  assert.equal(mcps.length, 2);
  assert.equal(mcps.some((m) => m.name === 'crossnode'), false);

  const serialized = JSON.stringify(mcps);
  assert.doesNotMatch(serialized, /raw-secret-value-must-never-leak|super-secret-token/);

  const repl = mcps.find((m) => m.name === 'node_repl')!;
  assert.equal(repl.source_label, 'Codex');
  assert.equal(repl.transport.type, 'stdio');
  assert.equal(repl.transport.command_resolved, true);
  assert.deepEqual(repl.transport.environment_keys.sort(), ['CUSTOM_TOKEN', 'OPENAI_EXTRA_KEY']);
  assert.deepEqual(repl.missing_env_keys, ['OPENAI_EXTRA_KEY']); // CUSTOM_TOKEN is set, NODE_OPTIONS skipped

  const docs = mcps.find((m) => m.name === 'docs_http')!;
  assert.equal(docs.transport.type, 'http');
  assert.ok(docs.warnings.some((w) => w.includes('Authorization')));

  const fromJson = await parseMcpJsonSnippet(
    JSON.stringify({ mcpServers: { quick: { url: 'https://api.example.test/mcp' } } }),
    { home, env },
  );
  assert.equal(fromJson.length, 1);
  assert.equal(fromJson[0]!.suggested_id, 'quick');
});

test('setExtensionProviders toggles per-Agent bindings cleanly, overrides global rules when unchecking, and supports all 4 Agents', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const registry = new ExtensionRegistry(db);
  registry.create({
    id: 'shared-skill',
    kind: 'skill',
    enabled: true,
    metadata: {
      name: 'Shared Skill',
      description: 'Works everywhere',
      version: '1.0.0',
      providers: ['claude'],
      required_mcp_ids: [],
    },
    files: [{ path: 'SKILL.md', content: '# Shared\n', encoding: 'utf8' }],
  });

  // Legacy global binding allows it everywhere
  registry.createBinding({
    id: 'legacy-global',
    scope: { type: 'global' },
    allow: ['shared-skill'],
    deny: [],
    enabled: true,
  });

  // Enable only for Claude and Antigravity -> updates skill.metadata.providers AND denies Codex/DSH
  registry.setExtensionProviders('shared-skill', ['claude', 'antigravity']);

  const ctx = (provider: 'claude' | 'codex' | 'dsh' | 'antigravity') => ({
    project_id: 'proj-1',
    session_id: `sess-${provider}`,
    provider,
  });

  assert.deepEqual(
    registry.resolve(ctx('claude')).snapshot!.extensions.map((e) => e.definition.id),
    ['shared-skill'],
  );
  assert.deepEqual(
    registry.resolve(ctx('antigravity')).snapshot!.extensions.map((e) => e.definition.id),
    ['shared-skill'],
  );
  assert.deepEqual(registry.resolve(ctx('codex')).snapshot!.extensions, []);
  assert.deepEqual(registry.resolve(ctx('dsh')).snapshot!.extensions, []);

  // Re-enabling Codex removes its provider deny and restores it
  registry.setExtensionProviders('shared-skill', ['claude', 'codex', 'antigravity']);
  assert.deepEqual(
    registry.resolve(ctx('codex')).snapshot!.extensions.map((e) => e.definition.id),
    ['shared-skill'],
  );
});

test('ManagedExtensions.importLocal imports local Skills & auto-probes local MCPs ready for selected Agents', async (t) => {
  const home = await tempDir(t, 'crossnode-import-e2e-');
  const skillDir = path.join(home, 'my-skill');
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: My Local Skill\ndescription: Helps test batch import\n---\n# Steps\nDo the work.\n`,
  );

  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE IF NOT EXISTS management_events(
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);
  const runtime = new ExtensionMcpRuntime();
  t.after(async () => {
    await runtime.closeAll();
    db.close();
  });
  const registry = new ExtensionRegistry(db);
  const managed = new ManagedExtensions(db, registry, runtime);

  // 1. Import Skill for Codex + Antigravity only
  const skillImport = await managed.importLocal({
    kind: 'skill',
    items: [{ source_path: skillDir }],
    providers: ['codex', 'antigravity'],
  });
  assert.equal(skillImport.failed.length, 0);
  assert.equal(skillImport.imported.length, 1);
  assert.equal(skillImport.imported[0]!.id, 'my-skill');

  // Original file untouched
  assert.match(await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8'), /My Local Skill/);

  // 2. Import fixture MCP server with auto_probe (no allowed_tools needed beforehand!)
  const fixtureServer = path.resolve('tests/fixtures/extension-mcp-server.mjs');
  const mcpImport = await managed.importLocal({
    kind: 'mcp',
    items: [
      {
        id: 'fixture-imported-mcp',
        name: 'Fixture Imported MCP',
        transport: {
          type: 'stdio',
          command: process.execPath,
          args: [fixtureServer],
          cwd: process.cwd(),
          environment_keys: [],
        },
        approval: 'never',
      },
    ],
    providers: ['claude', 'antigravity'],
    auto_probe: true,
  });
  assert.deepEqual(mcpImport.failed, []);
  assert.equal(mcpImport.imported.length, 1);
  assert.equal(mcpImport.imported[0]!.probed, true);
  assert.ok((mcpImport.imported[0]!.tool_count ?? 0) >= 1);

  // Immediately ready in preview for Antigravity (both skill + probed MCP!) without manual Probe!
  const agPreview = managed.preview({
    project_id: 'proj-1',
    session_id: 'sess-ag',
    provider: 'antigravity',
  });
  assert.deepEqual(agPreview.blocking_issues, []);
  assert.deepEqual(
    agPreview.snapshot!.extensions.map((e) => e.definition.id).sort(),
    ['fixture-imported-mcp', 'my-skill'],
  );

  // Claude gets only the MCP, Codex gets only the Skill, DSH gets neither
  const claudePreview = managed.preview({
    project_id: 'proj-1',
    session_id: 'sess-cl',
    provider: 'claude',
  });
  assert.deepEqual(
    claudePreview.snapshot!.extensions.map((e) => e.definition.id),
    ['fixture-imported-mcp'],
  );

  const codexPreview = managed.preview({
    project_id: 'proj-1',
    session_id: 'sess-cx',
    provider: 'codex',
  });
  assert.deepEqual(
    codexPreview.snapshot!.extensions.map((e) => e.definition.id),
    ['my-skill'],
  );

  const dshPreview = managed.preview({
    project_id: 'proj-1',
    session_id: 'sess-dsh',
    provider: 'dsh',
  });
  assert.deepEqual(dshPreview.snapshot!.extensions, []);

  // Probe cache reports ready state without re-probing
  const cache = managed.probeCache();
  assert.equal(cache['fixture-imported-mcp']?.ready, true);
});

test('local skill import allows auth docs/dirs/styles/.env.example, skips real credentials, and surfaces skipped filenames', async (t) => {
  const home = await tempDir(t, 'crossnode-skill-paths-');
  const skillDir = path.join(home, 'auth-kit');
  await fs.mkdir(path.join(skillDir, 'references'), { recursive: true });
  await fs.mkdir(path.join(skillDir, 'auth'), { recursive: true });
  await fs.mkdir(path.join(skillDir, '.ssh'), { recursive: true });

  await fs.writeFile(path.join(skillDir, 'SKILL.md'), '# Auth Kit\nGuide for auth.\n');
  await fs.writeFile(path.join(skillDir, 'references', 'auth.md'), '# Auth reference\n');
  await fs.writeFile(path.join(skillDir, 'tokens.css'), ':root { --accent: blue; }\n');
  await fs.writeFile(path.join(skillDir, 'auth', 'oauth.ts'), 'export const flow = "pkce";\n');
  await fs.writeFile(path.join(skillDir, '.env.example'), 'PUBLIC_URL=https://example.test\n');
  await fs.writeFile(path.join(skillDir, '.env.sample'), 'SAMPLE=1\n');
  await fs.writeFile(path.join(skillDir, '.env.template'), 'TEMPLATE=1\n');

  // Real credentials that must still be skipped
  await fs.writeFile(path.join(skillDir, '.env'), 'SECRET=1\n');
  await fs.writeFile(path.join(skillDir, '.env.local'), 'SECRET=2\n');
  await fs.writeFile(path.join(skillDir, '.env.production'), 'SECRET=3\n');
  await fs.writeFile(path.join(skillDir, 'credentials.json'), '{"secret":"x"}\n');
  await fs.writeFile(path.join(skillDir, 'secrets.yaml'), 'key: val\n');
  await fs.writeFile(path.join(skillDir, 'token.json'), '{"token":"x"}\n');
  await fs.writeFile(path.join(skillDir, 'auth.json'), '{"auth":"x"}\n');
  await fs.writeFile(path.join(skillDir, 'credentials'), 'raw-cred\n');
  await fs.writeFile(path.join(skillDir, 'token'), 'raw-token\n');
  await fs.writeFile(path.join(skillDir, 'tls.key'), 'PRIVATE KEY\n');
  await fs.writeFile(path.join(skillDir, '.ssh', 'id_rsa'), 'PRIVATE KEY\n');

  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE IF NOT EXISTS management_events(
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);
  const runtime = new ExtensionMcpRuntime();
  t.after(async () => {
    await runtime.closeAll();
    db.close();
  });
  const registry = new ExtensionRegistry(db);
  const managed = new ManagedExtensions(db, registry, runtime);

  const imported = await managed.importLocal({
    kind: 'skill',
    items: [{ source_path: skillDir }],
    providers: ['claude'],
  });
  assert.equal(imported.failed.length, 0);
  assert.equal(imported.imported.length, 1);
  const item = imported.imported[0]!;
  const def = item.record.definition;
  assert.equal(def.kind, 'skill');
  if (def.kind !== 'skill') return;
  assert.deepEqual(
    def.files.map((f) => f.path).sort(),
    [
      '.env.example',
      '.env.sample',
      '.env.template',
      'SKILL.md',
      'auth/oauth.ts',
      'references/auth.md',
      'tokens.css',
    ],
  );
  assert.ok(item.skipped_files && item.skipped_files.length >= 11);
  for (const expectedSkipped of [
    '.env',
    '.env.local',
    '.env.production',
    'credentials.json',
    'secrets.yaml',
    'token.json',
    'auth.json',
    'credentials',
    'token',
    'tls.key',
    '.ssh',
  ]) {
    assert.ok(item.skipped_files.includes(expectedSkipped), `missing skipped: ${expectedSkipped}`);
  }
  assert.equal(item.warnings.length, 1);
  assert.match(item.warnings[0]!, /Skipped \d+ excluded file\(s\):/);
  assert.match(item.warnings[0]!, /\.env/);
});

test('autoProbe honors definition startup_timeout_ms while probeForTurn keeps a short dispatch wait', async (t) => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE IF NOT EXISTS management_events(
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);
  const delays = new Map<string, number>([
    ['slow-mcp', 180],
    ['hang-mcp', 60_000],
  ]);
  const observedTimeouts: number[] = [];
  const runtime = new ExtensionMcpRuntime();
  t.after(async () => {
    await runtime.closeAll();
    db.close();
  });
  // Stub runtime.probe to verify autoProbe's timeout budget and non-blocking probeForTurn wait.
  runtime.probe = async (definition, signal) => {
    const waitMs = delays.get(definition.id) ?? 10;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, waitMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    return {
      extension_id: definition.id,
      connector_node_id: 'local',
      execution_node_id: 'local',
      execution_location: 'node_process',
      service_origin: null,
      connected: true,
      ready: true,
      tools: [{ name: 'ping', inputSchema: { type: 'object' } }],
      missing_allowed_tools: [],
      authentication: 'connection_accepted_not_independently_verified',
      model_called: false,
      os_sandbox: false,
      process_containment: 'windows-job-object',
    };
  };

  const registry = new ExtensionRegistry(db);
  const managed = new ManagedExtensions(db, registry, runtime);
  t.after(() => managed.close());

  registry.create({
    id: 'slow-mcp',
    kind: 'mcp',
    name: 'Slow MCP',
    node_id: 'local',
    enabled: true,
    transport: { type: 'http', url: 'https://slow.example.test/mcp' },
    startup_timeout_ms: 45_000,
    allowed_tools: ['ping'],
    approval: 'never',
    trust: 'owner_trusted',
  });
  registry.create({
    id: 'hang-mcp',
    kind: 'mcp',
    name: 'Hang MCP',
    node_id: 'local',
    enabled: true,
    transport: { type: 'http', url: 'https://hang.example.test/mcp' },
    startup_timeout_ms: 140,
    allowed_tools: ['ping'],
    approval: 'never',
    trust: 'owner_trusted',
  });
  registry.createBinding({
    id: 'bind-slow',
    scope: { type: 'global' },
    allow: ['slow-mcp'],
    deny: [],
    enabled: true,
  });

  const origSetTimeout = globalThis.setTimeout;
  const wrappedSetTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    if (typeof ms === 'number' && ms >= 100) observedTimeouts.push(ms);
    return origSetTimeout(fn, ms, ...rest);
  }) as typeof setTimeout;
  globalThis.setTimeout = wrappedSetTimeout;
  try {
    // 1. probeForTurn returns after short dispatchWaitMs (40ms), NOT 45s startup_timeout_ms.
    const start = Date.now();
    await managed.probeForTurn(
      { project_id: 'proj-1', session_id: 'sess-1', provider: 'claude' },
      40,
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 160, `probeForTurn must not stall for startup_timeout_ms (took ${elapsed}ms)`);
    assert.ok(
      observedTimeouts.includes(45_000),
      `autoProbe should arm timer from startup_timeout_ms (45000), saw: ${observedTimeouts.join(',')}`,
    );

    // 2. Background autoProbe continues and populates probeCache once startup finishes.
    await new Promise((r) => origSetTimeout(r, 260));
    assert.equal(managed.probeCache()['slow-mcp']?.ready, true);

    // 3. A short startup_timeout_ms (140ms) aborts a hanging probe promptly instead of waiting 5s.
    const hangStart = Date.now();
    await managed.probeMissingLocal();
    const hangElapsed = Date.now() - hangStart;
    assert.ok(hangElapsed < 1500, `hanging autoProbe should abort at ~140ms (took ${hangElapsed}ms)`);
    assert.equal(managed.probeCache()['hang-mcp'], undefined);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('ManagedExtensions.probe caches healthy tools when one allowed tool schema is skipped, and omits skipped tool from catalog', async (t) => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE IF NOT EXISTS management_events(
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);
  const tools: Tool[] = [
    { name: 'ok', inputSchema: { type: 'object' } },
    {
      name: 'oversized',
      inputSchema: {
        type: 'object',
        properties: { big: { type: 'string', description: 'a'.repeat(70_000) } },
      },
    },
  ];
  const runtime = new ExtensionMcpRuntime({
    remoteTransportFactory: async () => {
      const transport: Transport = {
        async start() {},
        async close() {
          transport.onclose?.();
        },
        async send(message) {
          if (!('method' in message) || !('id' in message)) return;
          const result =
            message.method === 'initialize'
              ? {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'mixed', version: '1' },
                }
              : { tools };
          queueMicrotask(() => transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result }));
        },
      };
      return { transport };
    },
  });
  const registry = new ExtensionRegistry(db);
  const managed = new ManagedExtensions(db, registry, runtime);
  t.after(async () => {
    await managed.close();
    db.close();
  });

  registry.create({
    id: 'mixed-mcp',
    kind: 'mcp',
    name: 'Mixed MCP',
    node_id: 'remote-node',
    enabled: true,
    transport: { type: 'stdio', command: process.execPath, args: [], cwd: process.cwd() },
    allowed_tools: ['ok', 'oversized'],
    approval: 'never',
    trust: 'owner_trusted',
  });
  const report = await managed.probe('mixed-mcp');
  assert.equal(report.ready, true);
  assert.deepEqual(report.tools.map((entry) => entry.name), ['ok']);
  assert.match(report.warnings?.[0] ?? '', /oversized.*64 KiB/);
  assert.equal(managed.probeCache()['mixed-mcp']?.ready, true);
  assert.equal(managed.probeCache()['mixed-mcp']?.tool_count, 1);

  registry.create({
    id: 'only-bad-mcp',
    kind: 'mcp',
    name: 'Only Bad MCP',
    node_id: 'remote-node',
    enabled: true,
    transport: { type: 'stdio', command: process.execPath, args: [], cwd: process.cwd() },
    allowed_tools: ['oversized'],
    approval: 'never',
    trust: 'owner_trusted',
  });
  const badReport = await managed.probe('only-bad-mcp');
  assert.equal(badReport.connected, true);
  assert.equal(badReport.ready, false);
  assert.deepEqual(badReport.tools, []);
  assert.equal(managed.probeCache()['only-bad-mcp'], undefined);
});
