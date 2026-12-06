import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
