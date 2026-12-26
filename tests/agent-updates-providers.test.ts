import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  ANTIGRAVITY_DEFAULT_RELEASE_BASE,
  codexPlatformTarget,
  fetchAntigravityReleaseChannels,
  fetchNpmDistTags,
  inspectGitSourceRepo,
  installMinimaxPrefixRelease,
  installStandaloneCodexVersion,
  queryGrokReleaseChannels,
  readAntigravityReleaseBase,
  readGrokConfiguredChannel,
  resolveGrokHome,
  updateGitSourceRepo,
  type ProviderCommandRunner,
} from '../packages/coordinator/src/agent-updates-providers.ts';
import {
  minimaxCurrentScriptForRelease,
  minimaxLauncherNodeForScript,
} from '../packages/agent-host/src/minimax-launcher.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain' },
  });
}

test('fetchNpmDistTags filters platform tags and suffixes while preserving priority order', async () => {
  const requestedUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    requestedUrls.push(String(input));
    return jsonResponse({
      'release-0.114.0': '0.114.0',
      'win32-x64': '0.114.0-win32-x64',
      'linux-x64': '0.114.0-linux-x64',
      'darwin-arm64': '0.114.0-darwin-arm64',
      'legacy-node20': '0.99.5',
      beta: '0.115.0-beta.2',
      alpha: '0.115.0-alpha.4',
      'alpha-win': '0.115.0-alpha.4-win32-x64',
      latest: '0.114.0',
      stable: '0.113.2',
      next: '0.116.0-rc.1',
      broken: 'not-a-semver',
      noisy: '0.114.0 extra text',
    });
  };

  const result = await fetchNpmDistTags('@openai/codex', { fetchImpl });
  assert.equal(result.error, null);
  assert.deepEqual(requestedUrls, [
    'https://registry.npmjs.org/-/package/%40openai%2Fcodex/dist-tags',
  ]);
  assert.deepEqual(result.channels, {
    stable: '0.113.2',
    latest: '0.114.0',
    next: '0.116.0-rc.1',
    alpha: '0.115.0-alpha.4',
    beta: '0.115.0-beta.2',
    'legacy-node20': '0.99.5',
  });
  assert.deepEqual(Object.keys(result.channels), [
    'stable',
    'latest',
    'next',
    'alpha',
    'beta',
    'legacy-node20',
  ]);

  // Custom registry strips trailing slash.
  requestedUrls.length = 0;
  const customRes = await fetchNpmDistTags('@minimax-ai/code', {
    registry: 'https://registry.npmmirror.com///',
    fetchImpl: async (input) => {
      requestedUrls.push(String(input));
      return jsonResponse({ latest: '0.8.8' });
    },
  });
  assert.equal(customRes.error, null);
  assert.deepEqual(customRes.channels, { latest: '0.8.8' });
  assert.deepEqual(requestedUrls, [
    'https://registry.npmmirror.com/-/package/%40minimax-ai%2Fcode/dist-tags',
  ]);

  // Rejects unsafe registry without issuing network requests.
  let called = false;
  const unsafe = await fetchNpmDistTags('@openai/codex', {
    registry: 'https://user:secret@registry.example.com/',
    fetchImpl: async () => {
      called = true;
      return jsonResponse({ latest: '1.0.0' });
    },
  });
  assert.equal(called, false);
  assert.deepEqual(unsafe.channels, {});
  assert.ok(unsafe.error);

  // Never throws on network or HTTP or JSON errors.
  const netErr = await fetchNpmDistTags('@openai/codex', {
    fetchImpl: async () => {
      throw new Error('ECONNRESET');
    },
  });
  assert.deepEqual(netErr.channels, {});
  assert.match(netErr.error ?? '', /ECONNRESET/);

  const httpErr = await fetchNpmDistTags('@openai/codex', {
    fetchImpl: async () => textResponse('unavailable', 503),
  });
  assert.deepEqual(httpErr.channels, {});
  assert.match(httpErr.error ?? '', /503/);

  const badJson = await fetchNpmDistTags('@openai/codex', {
    fetchImpl: async () => textResponse('<html>bad</html>', 200),
  });
  assert.deepEqual(badJson.channels, {});
  assert.ok(badJson.error);
});

test('readAntigravityReleaseBase and fetchAntigravityReleaseChannels validate https base and parse channels', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const exePath = path.join(root, 'agy.exe');
  const versionFile = path.join(root, 'agy.version.json');
  await fs.writeFile(exePath, 'stub');

  // Missing agy.version.json -> default base.
  assert.equal(await readAntigravityReleaseBase(exePath), ANTIGRAVITY_DEFAULT_RELEASE_BASE);
  assert.equal(await readAntigravityReleaseBase(null), ANTIGRAVITY_DEFAULT_RELEASE_BASE);

  // Non-https releaseBaseUrl -> rejected, falls back to default.
  await fs.writeFile(versionFile, JSON.stringify({ releaseBaseUrl: 'http://insecure.example.com/' }));
  assert.equal(await readAntigravityReleaseBase(exePath), ANTIGRAVITY_DEFAULT_RELEASE_BASE);

  // Credentialed releaseBaseUrl -> rejected, falls back to default.
  await fs.writeFile(versionFile, JSON.stringify({ releaseBaseUrl: 'https://u:p@example.com/' }));
  assert.equal(await readAntigravityReleaseBase(exePath), ANTIGRAVITY_DEFAULT_RELEASE_BASE);

  // Valid https releaseBaseUrl with BOM and trailing slash -> accepted and trimmed.
  await fs.writeFile(
    versionFile,
    '\uFEFF' + JSON.stringify({ releaseBaseUrl: 'https://releases.antigravity.example.com/' }),
  );
  assert.equal(
    await readAntigravityReleaseBase(exePath),
    'https://releases.antigravity.example.com',
  );

  // Parallel channel fetching from base / and /releases.
  const fetched: string[] = [];
  const res = await fetchAntigravityReleaseChannels({
    executablePath: exePath,
    fetchImpl: async (input) => {
      const url = String(input);
      fetched.push(url);
      if (url === 'https://releases.antigravity.example.com/') {
        return textResponse('<html><body><p><b>Stable Version:</b> 1.4.12</p></body></html>');
      }
      if (url === 'https://releases.antigravity.example.com/releases') {
        return jsonResponse([
          { version: '1.4.10' },
          { version: '1.5.0-beta.1' },
          { version: '1.4.15' },
          { version: 'not-valid' },
        ]);
      }
      return textResponse('not found', 404);
    },
  });
  assert.equal(res.error, null);
  assert.deepEqual(res.channels, { stable: '1.4.12', latest: '1.5.0-beta.1' });
  assert.deepEqual(fetched.sort(), [
    'https://releases.antigravity.example.com/',
    'https://releases.antigravity.example.com/releases',
  ]);

  // Partial failure still returns whichever channel succeeded.
  const partial = await fetchAntigravityReleaseChannels({
    releaseBaseUrl: 'https://custom.antigravity.example/',
    fetchImpl: async (input) => {
      if (String(input).endsWith('/')) return textResponse('Stable Version: 1.4.12\n');
      throw new Error('timeout');
    },
  });
  assert.equal(partial.error, null);
  assert.deepEqual(partial.channels, { stable: '1.4.12' });

  // Both fail -> returns error without throwing.
  const failed = await fetchAntigravityReleaseChannels({
    releaseBaseUrl: 'https://custom.antigravity.example',
    fetchImpl: async () => textResponse('down', 502),
  });
  assert.deepEqual(failed.channels, {});
  assert.ok(failed.error);
});

test('resolveGrokHome, readGrokConfiguredChannel, and queryGrokReleaseChannels handle GROK_HOME and channels', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-grok-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const grokRoot = path.join(root, 'GrokCLI');
  const grokBin = path.join(grokRoot, 'bin');
  const grokExe = path.join(grokBin, 'grok.exe');
  const grokPosix = path.join(grokBin, 'grok');
  const configToml = path.join(grokRoot, 'config.toml');
  await fs.mkdir(grokBin, { recursive: true });
  await fs.writeFile(grokExe, 'stub');
  await fs.writeFile(grokPosix, 'stub');

  // Without config.toml -> null.
  assert.equal(await resolveGrokHome(grokExe, 'win32'), null);

  // With config.toml -> returns grokRoot.
  await fs.writeFile(configToml, '# comment\n[cli]\nchannel = "alpha"\n');
  assert.equal(await resolveGrokHome(grokExe, 'win32'), grokRoot);
  assert.equal(await resolveGrokHome(grokPosix, 'linux'), grokRoot);
  assert.equal(await resolveGrokHome(path.join(grokRoot, 'grok.exe'), 'win32'), null);

  // Reads configured channel: alpha, stable, custom -> null, oversized -> null.
  assert.equal(await readGrokConfiguredChannel(grokRoot, 'win32'), 'alpha');
  await fs.writeFile(configToml, '\uFEFF[cli]\nchannel = "stable"\n');
  assert.equal(await readGrokConfiguredChannel(grokRoot, 'win32'), 'stable');
  await fs.writeFile(configToml, '[cli]\nchannel = "unified"\n');
  assert.equal(await readGrokConfiguredChannel(grokRoot, 'win32'), null);
  await fs.writeFile(configToml, '[cli]\nchannel = "alpha"\n' + 'x'.repeat(70_000));
  assert.equal(await readGrokConfiguredChannel(grokRoot, 'win32'), null);

  // queryGrokReleaseChannels injects GROK_HOME if unset and queries both channels in parallel.
  const seenCalls: Array<{ args: string[]; grokHome: string | undefined }> = [];
  const runner: ProviderCommandRunner = async (opts) => {
    seenCalls.push({ args: opts.args, grokHome: opts.env?.GROK_HOME });
    if (opts.args.includes('--stable')) {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ currentVersion: '2.0.10', latestVersion: '2.0.12', updateAvailable: true }),
        stderr: '',
      };
    }
    return {
      exitCode: 0,
      stdout: JSON.stringify({ currentVersion: '2.0.10', latestVersion: '2.1.0-alpha.3', updateAvailable: true }),
      stderr: '',
    };
  };

  const alphaQuery = await queryGrokReleaseChannels({
    executable: grokExe,
    grokHome: grokRoot,
    preferredChannel: 'alpha',
    runCommand: runner,
    baseEnv: { PATH: '/usr/bin' },
  });
  assert.equal(alphaQuery.error, null);
  assert.equal(alphaQuery.activeChannel, 'alpha');
  assert.equal(alphaQuery.latestVersion, '2.1.0-alpha.3');
  assert.equal(alphaQuery.updateAvailable, true);
  assert.deepEqual(alphaQuery.channels, { stable: '2.0.12', alpha: '2.1.0-alpha.3' });
  assert.equal(seenCalls.length, 2);
  assert.ok(seenCalls.every((c) => c.grokHome === grokRoot));

  // Preserves explicit GROK_HOME from baseEnv.
  seenCalls.length = 0;
  const stableQuery = await queryGrokReleaseChannels({
    executable: grokExe,
    grokHome: grokRoot,
    preferredChannel: 'custom',
    runCommand: runner,
    baseEnv: { GROK_HOME: '/explicit/grok' },
  });
  assert.equal(stableQuery.activeChannel, 'stable');
  assert.equal(stableQuery.latestVersion, '2.0.12');
  assert.ok(seenCalls.every((c) => c.grokHome === '/explicit/grok'));

  // Error JSON on active channel surfaces error.
  const errQuery = await queryGrokReleaseChannels({
    executable: grokExe,
    runCommand: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ error: 'config defines no custom channel' }),
      stderr: '',
    }),
    baseEnv: {},
  });
  assert.equal(errQuery.latestVersion, null);
  assert.equal(errQuery.updateAvailable, null);
  assert.ok(errQuery.error);
});

test('codexPlatformTarget maps all supported platforms and rejects unsupported targets', () => {
  assert.deepEqual(codexPlatformTarget('win32', 'x64'), {
    npmSuffix: 'win32-x64',
    targetTriple: 'x86_64-pc-windows-msvc',
    binaryName: 'codex.exe',
  });
  assert.deepEqual(codexPlatformTarget('win32', 'arm64'), {
    npmSuffix: 'win32-arm64',
    targetTriple: 'aarch64-pc-windows-msvc',
    binaryName: 'codex.exe',
  });
  assert.deepEqual(codexPlatformTarget('linux', 'x64'), {
    npmSuffix: 'linux-x64',
    targetTriple: 'x86_64-unknown-linux-musl',
    binaryName: 'codex',
  });
  assert.deepEqual(codexPlatformTarget('linux', 'arm64'), {
    npmSuffix: 'linux-arm64',
    targetTriple: 'aarch64-unknown-linux-musl',
    binaryName: 'codex',
  });
  assert.deepEqual(codexPlatformTarget('darwin', 'arm64'), {
    npmSuffix: 'darwin-arm64',
    targetTriple: 'aarch64-apple-darwin',
    binaryName: 'codex',
  });
  assert.deepEqual(codexPlatformTarget('darwin', 'x64'), {
    npmSuffix: 'darwin-x64',
    targetTriple: 'x86_64-apple-darwin',
    binaryName: 'codex',
  });
  assert.equal(codexPlatformTarget('freebsd', 'x64'), null);
  assert.equal(codexPlatformTarget('win32', 'ia32'), null);
});

test('installStandaloneCodexVersion verifies SRI, rejects traversal, flattens binaries, and reuses valid installs', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const tarballBytes = Buffer.from('synthetic-codex-tarball-payload');
  const validIntegrity = `sha512-${createHash('sha512').update(tarballBytes).digest('base64')}`;

  const makeMockFetch = (overrides?: { tarballUrl?: string; integrity?: string | null }): typeof fetch => {
    const tarballUrl =
      overrides?.tarballUrl ?? 'https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-win32-x64.tgz';
    return async (input) => {
      const url = String(input);
      if (url.includes('/@openai/codex/0.178.0-win32-x64')) {
        const dist: Record<string, unknown> = { tarball: tarballUrl };
        if (overrides?.integrity !== null) {
          dist.integrity = overrides?.integrity ?? validIntegrity;
        }
        return jsonResponse({ name: '@openai/codex', version: '0.178.0-win32-x64', dist });
      }
      if (url === tarballUrl) {
        return new Response(tarballBytes, { status: 200 });
      }
      return textResponse('not found', 404);
    };
  };

  // Pre-seed a broken partial dir at target location to verify clean replacement.
  const targetDir = path.join(root, 'codex-cli-0.178.0');
  await fs.mkdir(targetDir, { recursive: true });
  await fs.writeFile(path.join(targetDir, 'stale.partial'), 'broken');

  const runner: ProviderCommandRunner = async (opts) => {
    if (opts.executable === 'tar' && opts.args[0] === '-tf') {
      return {
        exitCode: 0,
        stdout: [
          'package/vendor/x86_64-pc-windows-msvc/codex/codex.exe',
          'package/vendor/x86_64-pc-windows-msvc/bin/rg.exe',
        ].join('\n'),
        stderr: '',
      };
    }
    if (opts.executable === 'tar' && opts.args[0] === '-xzf') {
      const extractDir = opts.args[3]!;
      const codexSub = path.join(extractDir, 'package', 'vendor', 'x86_64-pc-windows-msvc', 'codex');
      const binSub = path.join(extractDir, 'package', 'vendor', 'x86_64-pc-windows-msvc', 'bin');
      await fs.mkdir(codexSub, { recursive: true });
      await fs.mkdir(binSub, { recursive: true });
      await fs.writeFile(path.join(codexSub, 'codex.exe'), 'MZcodex-0.178.0');
      await fs.writeFile(path.join(binSub, 'rg.exe'), 'MZrg');
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    if (opts.args[0] === '--version') {
      return { exitCode: 0, stdout: 'codex-cli 0.178.0\n', stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
  };

  const installed = await installStandaloneCodexVersion({
    toolsRoot: root,
    targetVersion: '0.178.0',
    platform: 'win32',
    arch: 'x64',
    fetchImpl: makeMockFetch(),
    runCommand: runner,
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.verifiedVersion, '0.178.0');
  assert.equal(installed.installDir, targetDir);
  assert.equal(installed.executablePath, path.join(targetDir, 'codex.exe'));
  assert.equal(await fs.readFile(path.join(targetDir, 'codex.exe'), 'utf8'), 'MZcodex-0.178.0');
  assert.equal(await fs.readFile(path.join(targetDir, 'rg.exe'), 'utf8'), 'MZrg');
  // No leftover staging directories or stale.partial.
  const entries = await fs.readdir(root);
  assert.deepEqual(entries, ['codex-cli-0.178.0']);

  // Second call without reinstall reuses existing binary without fetching.
  let fetchCalled = false;
  const reused = await installStandaloneCodexVersion({
    toolsRoot: root,
    targetVersion: '0.178.0',
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('should not fetch');
    },
    runCommand: runner,
  });
  assert.equal(reused.ok, true);
  assert.equal(fetchCalled, false);

  // Fail-closed on non-https tarball URL.
  const insecureRes = await installStandaloneCodexVersion({
    toolsRoot: root,
    targetVersion: '0.178.0',
    platform: 'win32',
    arch: 'x64',
    reinstall: true,
    fetchImpl: makeMockFetch({ tarballUrl: 'http://registry.npmjs.org/codex.tgz' }),
    runCommand: runner,
  });
  assert.equal(insecureRes.ok, false);
  assert.match(insecureRes.error ?? '', /https/i);

  // Fail-closed on SRI integrity mismatch.
  const badSri = await installStandaloneCodexVersion({
    toolsRoot: root,
    targetVersion: '0.178.0',
    platform: 'win32',
    arch: 'x64',
    reinstall: true,
    fetchImpl: makeMockFetch({ integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}` }),
    runCommand: runner,
  });
  assert.equal(badSri.ok, false);
  assert.match(badSri.error ?? '', /完整性|sha512/i);

  // Fail-closed on tar path traversal before extracting.
  let extractCalled = false;
  const traversal = await installStandaloneCodexVersion({
    toolsRoot: root,
    targetVersion: '0.178.0',
    platform: 'win32',
    arch: 'x64',
    reinstall: true,
    fetchImpl: makeMockFetch(),
    runCommand: async (opts) => {
      if (opts.executable === 'tar' && opts.args[0] === '-tf') {
        return { exitCode: 0, stdout: 'package/../../evil.exe\n', stderr: '' };
      }
      if (opts.executable === 'tar' && opts.args[0] === '-xzf') {
        extractCalled = true;
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(traversal.ok, false);
  assert.equal(extractCalled, false);
  assert.match(traversal.error ?? '', /路径穿越/);
  // Existing valid installation remains intact and staging cleaned up.
  assert.deepEqual(await fs.readdir(root), ['codex-cli-0.178.0']);
});

test('installMinimaxPrefixRelease installs v2 launchers, validates version, updates current atomically, and reuses installs', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mcode-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const winRoot = path.join(root, 'win');
  await fs.mkdir(winRoot, { recursive: true });
  await fs.writeFile(
    path.join(winRoot, 'install.json'),
    '\uFEFF' +
      JSON.stringify({
        updateOwner: 'npm-prefix',
        packageName: '@minimax-ai/code',
        registry: 'https://registry.npmmirror.com/',
        npmExecutable: 'C:\\Program Files\\nodejs\\npm.cmd',
      }),
  );

  // Reject invalid package name and unsafe version strings.
  const badPkg = await installMinimaxPrefixRelease({
    installRoot: winRoot,
    targetVersion: '0.8.8',
    packageName: '@evil/code',
    platform: 'win32',
    runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  });
  assert.equal(badPkg.ok, false);

  const badVer = await installMinimaxPrefixRelease({
    installRoot: winRoot,
    targetVersion: '../0.8.8',
    packageName: '@minimax-ai/code',
    platform: 'win32',
    runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  });
  assert.equal(badVer.ok, false);

  const npmCalls: Array<{ executable: string; args: string[] }> = [];
  const winNode = 'C:\\Program Files\\nodejs\\node.exe';
  const winRunner: ProviderCommandRunner = async (opts) => {
    if (opts.args[0] === 'install') {
      npmCalls.push({ executable: opts.executable, args: opts.args });
      const prefixIdx = opts.args.indexOf('--prefix');
      const staging = opts.args[prefixIdx + 1]!;
      const pkgDir = path.join(staging, 'node_modules', '@minimax-ai', 'code');
      await fs.mkdir(pkgDir, { recursive: true });
      await fs.writeFile(path.join(pkgDir, 'cli.js'), '// mcode 0.8.8\n');
      await fs.writeFile(path.join(pkgDir, 'mcode-tools.js'), '// tools 0.8.8\n');
      return { exitCode: 0, stdout: 'added 1 package\n', stderr: '' };
    }
    if (opts.args[1] === '--version') {
      return { exitCode: 0, stdout: '0.8.8\n', stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: 'unexpected' };
  };

  const winRes = await installMinimaxPrefixRelease({
    installRoot: winRoot,
    targetVersion: '0.8.8',
    packageName: '@minimax-ai/code',
    nodeExecutable: winNode,
    platform: 'win32',
    runCommand: winRunner,
  });
  assert.equal(winRes.ok, true);
  assert.equal(winRes.verifiedVersion, '0.8.8');
  assert.equal(winRes.releaseDir, path.join(winRoot, 'releases', '0.8.8'));
  assert.equal(
    winRes.cliScriptPath,
    path.join(winRoot, 'releases', '0.8.8', 'node_modules', '@minimax-ai', 'code', 'cli.js'),
  );
  assert.equal(npmCalls.length, 1);
  assert.equal(npmCalls[0]!.executable, 'C:\\Program Files\\nodejs\\npm.cmd');
  assert.ok(npmCalls[0]!.args.includes('--registry'));
  assert.ok(npmCalls[0]!.args.includes('https://registry.npmmirror.com/'));
  assert.equal(await fs.readFile(path.join(winRoot, 'current'), 'utf8'), '0.8.8\n');

  // Verify all 4 Windows v2 launchers exist and match minimax-launcher.ts expectations.
  for (const name of [
    '.mcode-launcher.cmd',
    '.mcode-launcher.ps1',
    '.mcode-tools-launcher.cmd',
    '.mcode-tools-launcher.ps1',
  ]) {
    const content = await fs.readFile(path.join(winRes.releaseDir!, name), 'utf8');
    assert.ok(content.includes('node.exe'), `${name} should reference nodeExecutable`);
  }
  assert.equal(
    await minimaxLauncherNodeForScript(winRes.cliScriptPath!, 'win32'),
    winNode,
  );
  assert.equal(
    (await minimaxCurrentScriptForRelease(winRes.cliScriptPath!, 'win32'))?.toLowerCase(),
    winRes.cliScriptPath!.toLowerCase(),
  );

  // Reuse existing release without invoking npm install again.
  await fs.writeFile(path.join(winRoot, 'current'), '0.8.5\n');
  const reusedWin = await installMinimaxPrefixRelease({
    installRoot: winRoot,
    targetVersion: '0.8.8',
    packageName: '@minimax-ai/code',
    nodeExecutable: winNode,
    platform: 'win32',
    runCommand: winRunner,
  });
  assert.equal(reusedWin.ok, true);
  assert.equal(npmCalls.length, 1);
  assert.equal(await fs.readFile(path.join(winRoot, 'current'), 'utf8'), '0.8.8\n');

  // POSIX layout creates lib/node_modules/... and .mcode-launcher / .mcode-tools-launcher.
  const posixRoot = path.join(root, 'posix');
  await fs.mkdir(posixRoot, { recursive: true });
  const posixNode = "/opt/minimax/MiniMax's Node/node";
  const posixRes = await installMinimaxPrefixRelease({
    installRoot: posixRoot,
    targetVersion: '0.8.9',
    packageName: '@minimax-ai/code',
    nodeExecutable: posixNode,
    npmExecutable: '/usr/bin/npm',
    platform: 'linux',
    runCommand: async (opts) => {
      if (opts.args[0] === 'install') {
        const staging = opts.args[opts.args.indexOf('--prefix') + 1]!;
        const pkgDir = path.join(staging, 'lib', 'node_modules', '@minimax-ai', 'code');
        await fs.mkdir(pkgDir, { recursive: true });
        await fs.writeFile(path.join(pkgDir, 'cli.js'), '// posix 0.8.9\n');
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      return { exitCode: 0, stdout: '0.8.9\n', stderr: '' };
    },
  });
  assert.equal(posixRes.ok, true);
  const posixLauncherText = await fs.readFile(path.join(posixRes.releaseDir!, '.mcode-launcher'), 'utf8');
  assert.match(posixLauncherText, /lib\/node_modules\/@minimax-ai\/code\/cli\.js/);
  assert.ok(await fs.readFile(path.join(posixRes.releaseDir!, '.mcode-tools-launcher'), 'utf8'));
  const posixVirtualCli = '/virtual/releases/0.8.9/lib/node_modules/@minimax-ai/code/cli.js';
  const parsedPosixNode = await minimaxLauncherNodeForScript(
    posixVirtualCli,
    'linux',
    async () => posixLauncherText,
  );
  assert.equal(parsedPosixNode, posixNode);
});

test('inspectGitSourceRepo compares full commit hashes, displays 7-char hashes, and reports dirty/missing upstream', async () => {
  const localHash = 'abcdef1000000000000000000000000000000001';
  const remoteHashSamePrefix = 'abcdef1999999999999999999999999999999999';
  const seenLsRemote: string[][] = [];

  const info = await inspectGitSourceRepo({
    installDir: '/repo/dsh',
    runCommand: async (opts) => {
      const cmd = opts.args.join(' ');
      if (cmd === 'rev-parse HEAD') return { exitCode: 0, stdout: `${localHash}\n`, stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref HEAD') return { exitCode: 0, stdout: 'release/v2\n', stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref --symbolic-full-name @{u}') {
        return { exitCode: 0, stdout: 'origin/release/v2\n', stderr: '' };
      }
      if (cmd === 'status --porcelain') return { exitCode: 0, stdout: ' M src/index.ts\n', stderr: '' };
      if (opts.args[0] === 'ls-remote') {
        seenLsRemote.push(opts.args);
        return {
          exitCode: 0,
          stdout: `${remoteHashSamePrefix}\trefs/heads/release/v2\n`,
          stderr: '',
        };
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' };
    },
  });

  assert.equal(info.error, null);
  assert.equal(info.branch, 'release/v2');
  assert.equal(info.upstream, 'origin/release/v2');
  assert.equal(info.localCommit, 'abcdef1');
  assert.equal(info.remoteCommit, 'abcdef1');
  assert.equal(info.dirty, true);
  // Full hashes differ even though 7-char prefix matches!
  assert.equal(info.updateAvailable, true);
  assert.deepEqual(seenLsRemote, [['ls-remote', 'origin', 'refs/heads/release/v2']]);

  // Identical full hashes -> updateAvailable: false.
  const upToDate = await inspectGitSourceRepo({
    installDir: '/repo/dsh',
    runCommand: async (opts) => {
      const cmd = opts.args.join(' ');
      if (cmd === 'rev-parse HEAD') return { exitCode: 0, stdout: `${localHash}\n`, stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref HEAD') return { exitCode: 0, stdout: 'main\n', stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref --symbolic-full-name @{u}') {
        return { exitCode: 0, stdout: 'origin/main\n', stderr: '' };
      }
      if (cmd === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.args[0] === 'ls-remote') {
        return { exitCode: 0, stdout: `${localHash}\trefs/heads/main\n`, stderr: '' };
      }
      return { exitCode: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(upToDate.error, null);
  assert.equal(upToDate.dirty, false);
  assert.equal(upToDate.updateAvailable, false);

  // Missing upstream -> updateAvailable: null and informative error.
  const noUpstream = await inspectGitSourceRepo({
    installDir: '/repo/dsh',
    runCommand: async (opts) => {
      const cmd = opts.args.join(' ');
      if (cmd === 'rev-parse HEAD') return { exitCode: 0, stdout: `${localHash}\n`, stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref HEAD') return { exitCode: 0, stdout: 'HEAD\n', stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref --symbolic-full-name @{u}') {
        return { exitCode: 128, stdout: '', stderr: 'fatal: no upstream configured' };
      }
      if (cmd === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      return { exitCode: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(noUpstream.branch, null);
  assert.equal(noUpstream.upstream, null);
  assert.equal(noUpstream.localCommit, 'abcdef1');
  assert.equal(noUpstream.updateAvailable, null);
  assert.ok(noUpstream.error);

  // git status failure must surface an error rather than silently claiming clean.
  const statusFailed = await inspectGitSourceRepo({
    installDir: '/repo/dsh',
    runCommand: async (opts) => {
      const cmd = opts.args.join(' ');
      if (cmd === 'rev-parse HEAD') return { exitCode: 0, stdout: `${localHash}\n`, stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref HEAD') return { exitCode: 0, stdout: 'main\n', stderr: '' };
      if (cmd === 'rev-parse --abbrev-ref --symbolic-full-name @{u}') {
        return { exitCode: 0, stdout: 'origin/main\n', stderr: '' };
      }
      if (cmd === 'status --porcelain') {
        return { exitCode: 128, stdout: '', stderr: 'fatal: index file corrupt' };
      }
      return { exitCode: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(statusFailed.updateAvailable, null);
  assert.match(statusFailed.error ?? '', /工作区状态|corrupt/i);
});

test('updateGitSourceRepo blocks dirty repos and runs ff-only pull + provider build commands', async () => {
  // 1. Dirty repo is blocked immediately before pull/install/build.
  const dirtyCommands: string[] = [];
  const dirtyRes = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: 'D:\\repos\\deepseek-harness',
    platform: 'win32',
    runCommand: async (opts) => {
      dirtyCommands.push(`${opts.executable} ${opts.args.join(' ')}`);
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return { exitCode: 0, stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'status --porcelain') {
        return { exitCode: 0, stdout: '?? untracked.txt\n', stderr: '' };
      }
      return { exitCode: 1, stdout: '', stderr: 'should not be called' };
    },
  });
  assert.equal(dirtyRes.ok, false);
  assert.equal(dirtyRes.blockedDirty, true);
  assert.equal(dirtyRes.beforeCommit, '1111111');
  assert.equal(dirtyRes.afterCommit, '1111111');
  assert.equal(
    dirtyRes.error,
    '源码仓库存在未提交改动，未执行自动更新。请先提交或暂存本地改动后重试。',
  );
  assert.deepEqual(dirtyCommands, ['git rev-parse HEAD', 'git status --porcelain']);

  // 2. dsh happy path on win32 with .NET SDK installed uses pnpm.cmd + build:artifacts without skipping CUA.
  let pulled = false;
  const dshCommands: Array<{ exe: string; args: string[]; timeoutMs: number; env?: NodeJS.ProcessEnv }> = [];
  const dshRes = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: 'D:\\repos\\deepseek-harness',
    platform: 'win32',
    baseEnv: { PATH: 'C:\\Windows\\System32' },
    runCommand: async (opts) => {
      dshCommands.push({ exe: opts.executable, args: opts.args, timeoutMs: opts.timeoutMs, env: opts.env });
      if (opts.executable === 'dotnet' && opts.args.join(' ') === '--list-sdks') {
        return { exitCode: 0, stdout: '10.0.100 [C:\\Program Files\\dotnet\\sdk]\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return {
          exitCode: 0,
          stdout: pulled
            ? '2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
            : '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n',
          stderr: '',
        };
      }
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.args.join(' ') === 'pull --ff-only') {
        pulled = true;
        return { exitCode: 0, stdout: 'Fast-forward\n', stderr: '' };
      }
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    },
  });
  assert.equal(dshRes.ok, true);
  assert.equal(dshRes.skippedCuaHelper, false);
  assert.equal(dshRes.note, null);
  assert.equal(dshRes.beforeCommit, '1111111');
  assert.equal(dshRes.afterCommit, '2222222');
  assert.deepEqual(
    dshCommands.map((c) => `${c.exe} ${c.args.join(' ')}`),
    [
      'git rev-parse HEAD',
      'git status --porcelain',
      'git pull --ff-only',
      'pnpm.cmd install',
      'dotnet --list-sdks',
      'pnpm.cmd run build:artifacts',
      'git rev-parse HEAD',
    ],
  );
  assert.equal(dshCommands[3]!.timeoutMs, 10 * 60 * 1000);
  assert.equal(dshCommands[5]!.timeoutMs, 10 * 60 * 1000);
  assert.equal(dshCommands[5]!.env?.DSH_SKIP_CUA_HELPER_BUILD, undefined);

  // 2b. dsh on win32 without .NET SDK skips native CUA helper while preserving baseEnv.
  let noSdkBuildEnv: NodeJS.ProcessEnv | undefined;
  let noSdkLog = '';
  const noSdkRes = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: 'D:\\repos\\deepseek-harness',
    platform: 'win32',
    baseEnv: { PATH: 'C:\\tools;C:\\Windows\\System32' },
    onLog: (chunk) => {
      noSdkLog += chunk;
    },
    runCommand: async (opts) => {
      if (opts.executable === 'dotnet' && opts.args.join(' ') === '--list-sdks') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return { exitCode: 0, stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.args.join(' ') === 'run build:artifacts') {
        noSdkBuildEnv = opts.env;
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      }
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    },
  });
  assert.equal(noSdkRes.ok, true);
  assert.equal(noSdkRes.skippedCuaHelper, true);
  assert.match(noSdkRes.note ?? '', /Computer Use helper/);
  assert.equal(noSdkBuildEnv?.DSH_SKIP_CUA_HELPER_BUILD, '1');
  assert.equal(noSdkBuildEnv?.PATH, 'C:\\tools;C:\\Windows\\System32');
  assert.match(noSdkLog, /DSH_SKIP_CUA_HELPER_BUILD=1/);

  // 2c. dsh on win32 with incompatible .NET SDK (only CUA helper gate fails) retries once with skip flag.
  let cuaOnlyAttempts = 0;
  const cuaRetryRes = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: 'D:\\repos\\deepseek-harness',
    platform: 'win32',
    baseEnv: { PATH: 'C:\\Windows\\System32' },
    runCommand: async (opts) => {
      if (opts.executable === 'dotnet' && opts.args.join(' ') === '--list-sdks') {
        return { exitCode: 0, stdout: '8.0.400 [C:\\Program Files\\dotnet\\sdk]\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return { exitCode: 0, stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.args.join(' ') === 'run build:artifacts') {
        cuaOnlyAttempts += 1;
        if (cuaOnlyAttempts === 1) {
          assert.equal(opts.env?.DSH_SKIP_CUA_HELPER_BUILD, undefined);
          return {
            exitCode: 1,
            stdout: 'run-gates: unsuccessful gates:\n  - FAILED Computer Use helper (6.56s, exit 1)\n    pnpm run build:native-cua\nrun-gates: 8 passed, 1 failed, 0 skipped in 160.48s.\n',
            stderr: '',
          };
        }
        assert.equal(opts.env?.DSH_SKIP_CUA_HELPER_BUILD, '1');
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      }
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    },
  });
  assert.equal(cuaRetryRes.ok, true);
  assert.equal(cuaOnlyAttempts, 2);
  assert.equal(cuaRetryRes.skippedCuaHelper, true);

  // 2d. Non-CUA gate failure must NOT retry with DSH_SKIP_CUA_HELPER_BUILD=1.
  let nonCuaAttempts = 0;
  const nonCuaFail = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: 'D:\\repos\\deepseek-harness',
    platform: 'win32',
    baseEnv: { PATH: 'C:\\Windows\\System32' },
    runCommand: async (opts) => {
      if (opts.executable === 'dotnet' && opts.args.join(' ') === '--list-sdks') {
        return { exitCode: 0, stdout: '10.0.100 [C:\\Program Files\\dotnet\\sdk]\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return { exitCode: 0, stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.args.join(' ') === 'run build:artifacts') {
        nonCuaAttempts += 1;
        return {
          exitCode: 1,
          stdout: 'run-gates: unsuccessful gates:\n  - FAILED client compiler (12.0s, exit 1)\nrun-gates: 7 passed, 2 failed, 0 skipped.\n',
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    },
  });
  assert.equal(nonCuaFail.ok, false);
  assert.equal(nonCuaAttempts, 1);

  // 2e. Standalone pnpm.exe fallback on win32 when pnpm.cmd is missing.
  const pnpmFallbackCalls: string[] = [];
  const pnpmFallbackRes = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: 'D:\\repos\\deepseek-harness',
    platform: 'win32',
    baseEnv: { PATH: 'C:\\pnpm', DSH_SKIP_CUA_HELPER_BUILD: '1' },
    runCommand: async (opts) => {
      pnpmFallbackCalls.push(`${opts.executable} ${opts.args.join(' ')}`);
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return { exitCode: 0, stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.executable === 'pnpm.cmd') {
        return { exitCode: 1, stdout: '', stderr: "'pnpm.cmd' is not recognized as an internal or external command" };
      }
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    },
  });
  assert.equal(pnpmFallbackRes.ok, true);
  assert.ok(pnpmFallbackCalls.includes('pnpm.exe install'));
  assert.ok(pnpmFallbackCalls.includes('pnpm.exe run build:artifacts'));

  // 2f. macOS without Swift skips CUA helper; Linux does not probe dotnet or xcrun.
  let macBuildEnv: NodeJS.ProcessEnv | undefined;
  const macRes = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: '/repos/deepseek-harness',
    platform: 'darwin',
    baseEnv: { PATH: '/usr/bin:/bin' },
    runCommand: async (opts) => {
      if (opts.executable === '/usr/bin/xcrun') return { exitCode: 1, stdout: '', stderr: 'xcrun: error: unable to find utility "swift"' };
      if (opts.args.join(' ') === 'rev-parse HEAD') return { exitCode: 0, stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.args.join(' ') === 'run build:artifacts') macBuildEnv = opts.env;
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    },
  });
  assert.equal(macRes.ok, true);
  assert.equal(macRes.skippedCuaHelper, true);
  assert.equal(macBuildEnv?.DSH_SKIP_CUA_HELPER_BUILD, '1');

  const linuxCalls: string[] = [];
  const linuxRes = await updateGitSourceRepo({
    provider: 'dsh',
    installDir: '/repos/deepseek-harness',
    platform: 'linux',
    baseEnv: { PATH: '/usr/bin:/bin' },
    runCommand: async (opts) => {
      linuxCalls.push(opts.executable);
      if (opts.args.join(' ') === 'rev-parse HEAD') return { exitCode: 0, stdout: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    },
  });
  assert.equal(linuxRes.ok, true);
  assert.equal(linuxRes.skippedCuaHelper, false);
  assert.ok(!linuxCalls.includes('dotnet') && !linuxCalls.includes('/usr/bin/xcrun'));

  // 3. zcode happy path on linux uses pnpm --filter @zcode/cli run build.
  const zcodeCommands: string[] = [];
  const zcodeRes = await updateGitSourceRepo({
    provider: 'zcode',
    installDir: '/repos/zcode',
    platform: 'linux',
    runCommand: async (opts) => {
      zcodeCommands.push(`${opts.executable} ${opts.args.join(' ')}`);
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return { exitCode: 0, stdout: '3333333ccccccccccccccccccccccccccccccccc\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(zcodeRes.ok, true);
  assert.deepEqual(zcodeCommands, [
    'git rev-parse HEAD',
    'git status --porcelain',
    'git pull --ff-only',
    'pnpm install',
    'pnpm --filter @zcode/cli run build',
    'git rev-parse HEAD',
  ]);

  // 4. git pull --ff-only failure stops without reset or build.
  const ffFailCommands: string[] = [];
  const ffFail = await updateGitSourceRepo({
    provider: 'zcode',
    installDir: '/repos/zcode',
    platform: 'linux',
    runCommand: async (opts) => {
      ffFailCommands.push(`${opts.executable} ${opts.args.join(' ')}`);
      if (opts.args.join(' ') === 'rev-parse HEAD') {
        return { exitCode: 0, stdout: '4444444ddddddddddddddddddddddddddddddddd\n', stderr: '' };
      }
      if (opts.args.join(' ') === 'status --porcelain') return { exitCode: 0, stdout: '', stderr: '' };
      if (opts.args.join(' ') === 'pull --ff-only') {
        return { exitCode: 128, stdout: '', stderr: 'fatal: Not possible to fast-forward, aborting.' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(ffFail.ok, false);
  assert.match(ffFail.error ?? '', /ff-only|fast-forward/i);
  assert.ok(!ffFailCommands.some((c) => c.includes('reset') || c.includes('pnpm')));
});

test('installStandaloneCodexVersion performs real tar extraction and fails closed on version mismatch', async (t) => {
  const execFileAsync = promisify(execFile);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-tar-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const packRoot = path.join(root, 'pack');
  const codexDir = path.join(packRoot, 'package', 'vendor', 'x86_64-pc-windows-msvc', 'codex');
  const binDir = path.join(packRoot, 'package', 'vendor', 'x86_64-pc-windows-msvc', 'bin');
  await fs.mkdir(codexDir, { recursive: true });
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(path.join(codexDir, 'codex.exe'), 'MZreal-tar-codex');
  await fs.writeFile(path.join(binDir, 'rg.exe'), 'MZreal-tar-rg');

  const tgzPath = path.join(root, 'codex.tgz');
  await execFileAsync('tar', ['-czf', tgzPath, '-C', packRoot, 'package']);
  const tgzBytes = await fs.readFile(tgzPath);
  const sri = `sha512-${createHash('sha512').update(tgzBytes).digest('base64')}`;

  const toolsRoot = path.join(root, 'tools');
  const tarballUrl = 'https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-win32-x64.tgz';
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/0.179.0-win32-x64')) {
      return jsonResponse({ dist: { tarball: tarballUrl, integrity: sri } });
    }
    if (url === tarballUrl) {
      return new Response(tgzBytes, { status: 200 });
    }
    return textResponse('not found', 404);
  };

  let reportVersion = '0.179.0';
  const realTarRunner: ProviderCommandRunner = async (opts) => {
    if (opts.executable === 'tar') {
      const { stdout, stderr } = await execFileAsync('tar', opts.args, { cwd: opts.cwd });
      return { exitCode: 0, stdout, stderr };
    }
    return { exitCode: 0, stdout: `codex-cli ${reportVersion}\n`, stderr: '' };
  };

  const okRes = await installStandaloneCodexVersion({
    toolsRoot,
    targetVersion: '0.179.0',
    platform: 'win32',
    arch: 'x64',
    fetchImpl,
    runCommand: realTarRunner,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.verifiedVersion, '0.179.0');
  assert.equal(await fs.readFile(path.join(toolsRoot, 'codex-cli-0.179.0', 'codex.exe'), 'utf8'), 'MZreal-tar-codex');
  assert.equal(await fs.readFile(path.join(toolsRoot, 'codex-cli-0.179.0', 'rg.exe'), 'utf8'), 'MZreal-tar-rg');

  // Version mismatch fails closed and cleans up staging without touching target dir.
  reportVersion = '0.170.0';
  const mismatchRes = await installStandaloneCodexVersion({
    toolsRoot,
    targetVersion: '0.179.0',
    platform: 'win32',
    arch: 'x64',
    reinstall: true,
    fetchImpl,
    runCommand: realTarRunner,
  });
  assert.equal(mismatchRes.ok, false);
  assert.match(mismatchRes.error ?? '', /版本校验不匹配/);
  assert.deepEqual(await fs.readdir(toolsRoot), ['codex-cli-0.179.0']);
});
