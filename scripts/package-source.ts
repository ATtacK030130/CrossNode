import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const outputArgument = args.indexOf('--output');
if (outputArgument < 0 || !args[outputArgument + 1])
  throw new Error('Usage: node scripts/package-source.ts --output <new directory>');
const destination = path.resolve(args[outputArgument + 1]);
if (destination === path.resolve(root)) throw new Error('Output must be a new directory.');
const privateArgument = args.indexOf('--private-literals');
const privateLiterals = privateArgument < 0 ? [] :
  (await fs.readFile(args[privateArgument + 1], 'utf8')).split(/\r?\n/).map(value => value.trim()).filter(Boolean);
await fs.mkdir(destination, { recursive: false });

// Publish source by allowlist, never the working directory or its parent Git repository.
const roots = ['packages', 'native', 'scripts', 'tests', '.github'];
const rootFiles = [
  'package.json', 'package-lock.json', 'release.json', 'tsconfig.json', 'tsconfig.workbench.json', '.gitignore', '.gitattributes', '.gitleaks.toml',
  '.prettierrc.json', '.prettierignore', 'eslint.config.mjs', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
  'Start-Crossnode.cmd', 'Start-Crossnode.vbs', 'Start-Crossnode.command',
  // Never publish makepkg's src/, pkg/, caches or local package archives.
  'packaging/arch/PKGBUILD', 'packaging/arch/crossnode-launcher.sh', 'packaging/arch/crossnode.desktop',
];
const excludedScripts = new Set([
  'restore-frontend.ts', 'remote-backend-smoke.ts', 'create-remote-fixture.ts',
  'probe-visual-mcp.mjs', 'live-codex-smoke.ts', 'verify-remote-visual.ts',
]);
// Historical machine-specific acceptance notes are retained locally, not published.
const docs = [
  'README.zh-CN.md',
  'assets/logo.svg', 'assets/readme-hero.svg',
  'assets/demo-en.svg', 'assets/download-en.svg', 'assets/demo-zh.svg', 'assets/download-zh.svg',
  'assets/hero-en-dark.webp', 'assets/hero-en-light.webp',
  'assets/hero-zh-dark.webp', 'assets/hero-zh-light.webp',
  'assets/tour-en-dark.webp', 'assets/tour-en-light.webp',
  'assets/tour-zh-dark.webp', 'assets/tour-zh-light.webp',
  'assets/topology-en-dark.webp', 'assets/topology-en-light.webp',
  'assets/topology-zh-dark.webp', 'assets/topology-zh-light.webp',
  'assets/card-claude.webp', 'assets/card-codex.webp',
  'assets/card-deepseek.webp', 'assets/card-antigravity.webp',
  'assets/card-minimax.webp', 'assets/card-grok.webp',
  'assets/members-light.webp', 'assets/members-dark.webp',
  'assets/swarm-en-dark.webp', 'assets/swarm-en-light.webp',
  'assets/swarm-zh-dark.webp', 'assets/swarm-zh-light.webp',
  'assets/tunnel-en-dark.webp', 'assets/tunnel-en-light.webp',
  'assets/tunnel-zh-dark.webp', 'assets/tunnel-zh-light.webp',
  'assets/split-en-dark.webp', 'assets/split-en-light.webp',
  'assets/split-zh-dark.webp', 'assets/split-zh-light.webp',
  'assets/undo-en-dark.webp', 'assets/undo-en-light.webp',
  'assets/undo-zh-dark.webp', 'assets/undo-zh-light.webp',
  'APP_UPDATES.md', 'MACOS.md', 'LINUX.md', 'PLUGINS.md',
  'BACKEND_API.md', 'NATIVE_AGENT_CONFIGURATION.md', 'EXTENSION_BACKEND.md',
  'CONNECTION_SERVICE.md', 'FRONTEND_CONTRACT_FIXES_20261025.md',
  'TASK_TEAMS_BACKEND.md', 'TEAM_PRESENTATION.md', 'BACKEND_FEEDBACK_FIXES.md',
  'FRONTEND_BROWSER_SESSION.md', 'CONTEXT_EFFICIENCY.md', 'AGENT_DISCOVERY_AND_SSH_AUTH.md',
  'AGENT_CONNECTION_TESTS.md', 'NODE_TELEMETRY.md', 'NODE_ONBOARDING.md',
  'AGENT_CONFIGURATION.md', 'AGENT_EXECUTION_TURNS.md', 'AGENT_NATIVE_CONTROLS.md',
  'AGENT_PATH_LOADING.md', 'ARCHIVE_TRASH_API.md', 'ASSISTANT_IMAGES.md',
  'CONVERSATIONS.md', 'CONVERSATION_ATTACHMENTS.md', 'CONVERSATION_EDIT_RESEND.md',
  'CONVERSATION_FILE_CHANGES.md', 'CONVERSATION_STARTUP.md', 'DASHBOARD.md',
  'LOCAL_CLOUD_BRIDGE.md', 'MEDIA_TOOLS.md', 'MODEL_CATALOG_CACHE.md', 'NODE_EDIT.md',
  'PERSISTENT_CONVERSATION_RUNTIMES.md', 'REMOTE_RUNTIME_DISPATCH.md', 'RUNTIME_PREPARATION.md',
  'SESSION_CONTROLS.md', 'SQUAD_BACKEND_API.md', 'TEAM_CHAT.md',
  'TEAM_CONVERSATION_MANAGEMENT.md', 'TEAM_INTERJECTIONS.md', 'TEAM_PERMISSION_EXECUTION.md',
  'TERMINALS.md', 'VISUAL_BROWSER.md', 'WORKBENCH_LOCALIZATION.md',
];
const blockedSegments = new Set(['node_modules', 'target', '.git', '.crossnode', '.scratch', 'dist', '__pycache__']);
const binaryExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.woff', '.woff2', '.ico']);
const manifest: { path: string; bytes: number; sha256: string }[] = [];
const findings: { path: string; kind: string }[] = [];
const scan = (relative: string, data: Buffer) => {
  if (binaryExtensions.has(path.extname(relative).toLowerCase())) return;
  const source = data.toString('utf8');
  for (const [kind, pattern] of [
    ['github-token', /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
    ['vendor-token', /sk-(?:ant-[A-Za-z0-9_-]{30,}|proj-[A-Za-z0-9_-]{30,})/],
    ['private-key', /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----\s+[A-Za-z0-9+/=\r\n]{80,}/],
  ] as const) {
    if (pattern.test(source)) findings.push({ path: relative, kind });
  }
  if (privateLiterals.some(value => source.includes(value))) findings.push({ path: relative, kind: 'private-literal' });
};
async function write(relative: string, data: Buffer) {
  scan(relative, data);
  const out = path.join(destination, relative);
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, data, { flag: 'wx' });
  if (relative === 'Start-Crossnode.command' && process.platform !== 'win32') await fs.chmod(out, 0o755);
  manifest.push({ path: relative.replaceAll('\\', '/'), bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
}
async function copy(relative: string) {
  const source = path.join(root, relative);
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) throw new Error(`Source link cannot be published: ${relative}`);
  if (stat.isDirectory()) {
    for (const child of (await fs.readdir(source)).sort()) {
      if (blockedSegments.has(child)) continue;
      if (relative === 'scripts' && excludedScripts.has(child)) continue;
      if (/^(?:\.env(?:\..*)?|.*\.(?:sqlite(?:-(?:shm|wal))?|log|pem|pfx|key|exe|dll|zip|pyc))$/i.test(child))
        throw new Error(`Unexpected runtime/credential/binary file in source: ${relative}/${child}`);
      await copy(path.join(relative, child));
    }
  } else if (stat.isFile()) await write(relative.replaceAll('\\', '/'), await fs.readFile(source));
  else throw new Error(`Unsupported source entry: ${relative}`);
}
for (const entry of [...roots, ...rootFiles, ...docs.map(name => 'docs/' + name)]) await copy(entry);
await write('AGENTS.md', Buffer.from(`# Crossnode development\n\nWork in this checkout. Frontend sources are in packages/workbench/src; the desktop loads dist/workbench and dist/native/workbench-host.mjs built here. Preserve unrelated changes and user data. Run npm run check and the affected tests; rebuild the frontend and Host for changes to take effect. Never commit credentials, local configuration, sessions, logs, build output, or dependency directories.\n`));
await write('FRONTEND_HANDOFF.md', Buffer.from(`# Crossnode frontend integration\n\nRead README.md, docs/BACKEND_API.md, packages/client/src and the generated contracts. Use CrossnodeClient from packages/client/src/index.ts for the typed Owner API. Work in this checkout and preserve backend interfaces and user data. Build with npm run build:workbench and validate with npm run check. The local application owns its authentication; never put credentials in browser bundles.\n`));
manifest.sort((a, b) => a.path.localeCompare(b.path, 'en'));
const report = { schema: 1, files: manifest.length, bytes: manifest.reduce((sum, file) => sum + file.bytes, 0), findings, manifest };
await fs.writeFile(destination + '.manifest.json', JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
if (findings.length) throw new Error(`Source review required; ${findings.length} finding(s) in ${destination}.manifest.json`);
console.log(JSON.stringify({ destination, files: report.files, bytes: report.bytes, findings: findings.length }));

if (args.includes('--zip')) {
  // PowerShell receives literal paths as argv, not interpolated source code.
  const zipScript = `param([string]$source, [string]$target)\nAdd-Type -AssemblyName System.IO.Compression.FileSystem\n[System.IO.Compression.ZipFile]::CreateFromDirectory($source,$target,[System.IO.Compression.CompressionLevel]::Optimal,$true)\n`;
  const script = destination + '.zip.ps1';
  await fs.writeFile(script, zipScript, { flag: 'wx' });
  try {
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, destination, destination + '.zip'], { windowsHide: true, maxBuffer: 1024 * 1024 });
  } finally { await fs.unlink(script); }
  const zip = await fs.readFile(destination + '.zip');
  await fs.writeFile(destination + '.zip.sha256', createHash('sha256').update(zip).digest('hex') + '  ' + path.basename(destination) + '.zip\n', { flag: 'wx' });
}
