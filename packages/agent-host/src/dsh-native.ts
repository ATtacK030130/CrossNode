import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fail } from '../../contracts/src/index.ts';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { staticConstant } from './dsh-static-metadata.ts';

/** Data only: never boot a profile, import plugins or evaluate native configuration. */
export async function readNativeYaml(file: string, optional = false): Promise<any> {
  let handle: fs.FileHandle;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024)
      fail('NATIVE_CONFIG_INVALID', 'Native configuration must be a bounded regular file.');
    handle = await fs.open(file, 'r');
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    fail('NATIVE_CONFIG_UNAVAILABLE', 'The native configuration file is unavailable.');
  }
  try {
    const bytes = Buffer.alloc(1024 * 1024 + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 1024 * 1024) throw new Error();
    const { parseDocument } = await import('yaml');
    const document = parseDocument(bytes.subarray(0, bytesRead).toString('utf8'), {
      prettyErrors: false,
      uniqueKeys: true,
    });
    if (document.errors.length) throw new Error();
    return document.toJS({ maxAliasCount: 0 });
  } catch {
    // YAML diagnostics can contain credentials or source lines.
    fail('NATIVE_CONFIG_INVALID', 'The native configuration cannot be parsed safely.');
  } finally {
    await handle.close();
  }
}

export interface DshNativeResolutionOptions {
  /** Explicit package.json (or file/dir inside the DSH package) anchoring installation dependencies. */
  installAnchor?: string;
  /** Selected DSH executable (e.g. node.exe or direct dsh script/launcher). */
  executable?: string;
  /** Arguments passed to the executable (e.g. [path/to/@deepseek-ai/dsh/lib/bin.js]). */
  executableArgs?: readonly string[];
}

export function dshNativeResolutionOptions(source?: {
  installAnchor?: string;
  executable?: string | null;
  executable_args?: readonly string[];
  executableArgs?: readonly string[];
}): DshNativeResolutionOptions | undefined {
  if (!source) return undefined;
  const installAnchor = source.installAnchor;
  const executable = source.executable ?? undefined;
  const executableArgs = source.executableArgs ?? source.executable_args;
  if (!installAnchor && !executable && !executableArgs?.length) return undefined;
  return { installAnchor, executable, executableArgs };
}

const DSH_PACKAGE_NAMES = new Set([
  '@deepseek-ai/dsh',
  '@deepseek-ai/deepseek-harness',
  'deepseek-harness',
  'deepseekharness',
]);
const DSH_BIN_NAMES = ['dsh', 'deepseek-harness', 'deepseekharness'] as const;

function isContainedPath(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** Bounded handle-based regular-file read: rejects symlinks and post-open growth past `limit`. */
async function readBoundedRegularText(file: string, limit: number): Promise<string | null> {
  let handle: fs.FileHandle;
  try {
    const preStat = await fs.lstat(file);
    if (!preStat.isFile() || preStat.isSymbolicLink() || preStat.size > limit) return null;
    handle = await fs.open(file, 'r');
  } catch {
    return null;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) return null;
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < bytes.length) {
      const part = await handle.read(bytes, size, bytes.length - size, null);
      if (!part.bytesRead) break;
      size += part.bytesRead;
    }
    if (size > limit) return null;
    return bytes.subarray(0, size).toString('utf8');
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

async function readRegularPackageManifest(
  pkgPath: string,
): Promise<{ name: string | null; bin: unknown } | undefined> {
  const raw = await readBoundedRegularText(pkgPath, 262144);
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return {
      name: typeof parsed.name === 'string' ? parsed.name : null,
      bin: parsed.bin,
    };
  } catch {
    return undefined;
  }
}

async function verifiedDshPackageForEntry(entryPath: string): Promise<string | undefined> {
  const realEntry = await fs.realpath(entryPath).catch(() => null);
  if (!realEntry || !/\.[cm]?js$/i.test(realEntry)) return undefined;
  const entryStat = await fs.stat(realEntry).catch(() => null);
  if (!entryStat?.isFile()) return undefined;

  let dir = path.dirname(realEntry);
  for (let depth = 0; depth < 6; depth++) {
    const pkgPath = path.join(dir, 'package.json');
    const manifest = await readRegularPackageManifest(pkgPath);
    if (manifest && manifest.name && DSH_PACKAGE_NAMES.has(manifest.name)) {
      const bin = manifest.bin;
      const entries =
        typeof bin === 'string'
          ? [bin]
          : bin && typeof bin === 'object' && !Array.isArray(bin)
            ? DSH_BIN_NAMES.map((name) => (bin as Record<string, unknown>)[name]).filter(
                (entry): entry is string => typeof entry === 'string',
              )
            : [];
      for (const entry of entries) {
        if (!entry || entry.length > 4096 || path.isAbsolute(entry) || /[\x00-\x1f\x7f]/.test(entry))
          continue;
        const declaredPath = path.resolve(dir, entry);
        if (!isContainedPath(dir, declaredPath)) continue;
        const realDeclared = await fs.realpath(declaredPath).catch(() => null);
        if (realDeclared === realEntry) return pkgPath;
      }
      return undefined;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/**
 * Bounded, metadata-verified wrapper target resolution matching agent-discovery.ts:
 * reads the wrapper script, extracts its declared JS target (npm, pnpm global/5, .ps1),
 * and verifies the target is declared in a DSH package's `bin` field.
 */
async function resolveVerifiedDshWrapperAnchor(wrapperPath: string): Promise<string | undefined> {
  const text = await readBoundedRegularText(wrapperPath, 65536);
  if (!text) return undefined;
  const candidates = new Set<string>();
  const expression =
    /["'](?:%dp0%|%~dp0|\$basedir)[\\/]?([^"'\r\n]+?\.(?:mjs|cjs|js))["']/gi;
  for (const match of text.matchAll(expression)) {
    if (match[1]) candidates.add(match[1]);
  }
  const psJoinExpression =
    /Join-Path\s+\$PSScriptRoot\s+['"]([^'"\r\n]+?\.(?:mjs|cjs|js))['"]/gi;
  for (const match of text.matchAll(psJoinExpression)) {
    if (match[1]) candidates.add(match[1]);
  }
  const wrapperDir = path.dirname(wrapperPath);
  for (const raw of candidates) {
    const relative = raw.replace(/[\\/]/g, path.sep);
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative.split(path.sep).some((part) => part === '..' || /[$%\x00-\x1f]/.test(part))
    )
      continue;
    const target = path.join(wrapperDir, relative);
    if (!isContainedPath(wrapperDir, target)) continue;
    const verified = await verifiedDshPackageForEntry(target);
    if (verified) return verified;
  }
  return undefined;
}

/**
 * Derive the owning DSH installation's package.json anchor from the selected executable/args,
 * matching @deepseek-ai/dsh-app-boot's installation-first bundle resolution contract.
 */
export async function resolveDshInstallAnchor(
  options?: DshNativeResolutionOptions,
): Promise<string | undefined> {
  if (!options) return undefined;
  if (options.installAnchor && path.isAbsolute(options.installAnchor)) {
    const resolved = path.resolve(options.installAnchor);
    const stat = await fs.stat(resolved).catch(() => null);
    if (stat?.isDirectory()) {
      const realDir = await fs.realpath(resolved).catch(() => resolved);
      return path.join(realDir, 'package.json');
    }
    const realDir = await fs.realpath(path.dirname(resolved)).catch(() => path.dirname(resolved));
    return path.join(realDir, path.basename(resolved));
  }

  const candidates: string[] = [];
  for (const arg of options.executableArgs ?? []) {
    if (path.isAbsolute(arg) && /\.[cm]?js$/i.test(arg)) candidates.push(arg);
  }
  if (
    options.executable &&
    path.isAbsolute(options.executable) &&
    !/^(?:node|nodejs|electron)(?:\.exe)?$/i.test(path.basename(options.executable))
  ) {
    candidates.push(options.executable);
  }

  let fallback: string | undefined;
  for (const candidate of candidates) {
    const resolvedCandidate = path.resolve(candidate);
    const realEntry = await fs.realpath(resolvedCandidate).catch(() => resolvedCandidate);
    let dir = path.dirname(realEntry);
    let firstPackageJson: string | undefined;
    for (let depth = 0; depth < 6; depth++) {
      const pkgPath = path.join(dir, 'package.json');
      const manifest = await readRegularPackageManifest(pkgPath);
      if (manifest !== undefined) {
        if (manifest.name && DSH_PACKAGE_NAMES.has(manifest.name)) return pkgPath;
        firstPackageJson ??= pkgPath;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }

    // Parse and metadata-verify wrapper shims (.cmd/.bat/.ps1/extensionless shell shims)
    // without guessing unrelated neighboring node_modules directories.
    if (!/\.[cm]?js$/i.test(realEntry)) {
      const wrapperAnchor = await resolveVerifiedDshWrapperAnchor(realEntry);
      if (wrapperAnchor) return wrapperAnchor;
    }

    fallback ??= firstPackageJson ?? (/\.[cm]?js$/i.test(realEntry) ? realEntry : undefined);
  }
  return fallback;
}

/**
 * Probe Node's module resolution search paths from `anchor` without requiring the target
 * package to export `./package.json` (matching @deepseek-ai/dsh-app-boot::packageDirFromAnchor).
 */
async function resolvePackageManifestFromAnchor(
  anchor: string,
  packageName: string,
): Promise<string | undefined> {
  let searchPaths: string[] | null = null;
  try {
    searchPaths = createRequire(anchor).resolve.paths(packageName);
  } catch {
    return undefined;
  }
  const segments = packageName.split('/');
  for (const searchPath of searchPaths ?? []) {
    const candidateDir = path.join(searchPath, ...segments);
    const candidateManifest = path.join(candidateDir, 'package.json');
    let stat;
    try {
      stat = await fs.lstat(candidateManifest);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile())
      fail('NATIVE_CONFIG_INVALID', 'Native configuration must be a bounded regular file.');
    const realDir = await fs.realpath(candidateDir).catch(() => candidateDir);
    return path.join(realDir, 'package.json');
  }
  return undefined;
}

async function resolveDeepSeekProtocolEntry(anchors: readonly string[]): Promise<string | undefined> {
  for (const anchor of anchors) {
    const apiPackage = await resolvePackageManifestFromAnchor(
      anchor,
      '@deepseek-ai/dsh-llm-deepseek-api-key',
    );
    if (!apiPackage) continue;
    try {
      return createRequire(apiPackage).resolve('@deepseek-ai/dsh-llm-deepseek');
    } catch {
      // Try next anchor if this package copy cannot resolve dsh-llm-deepseek.
    }
  }
  for (const anchor of anchors) {
    try {
      return createRequire(anchor).resolve('@deepseek-ai/dsh-llm-deepseek');
    } catch {
      continue;
    }
  }
  return undefined;
}

export async function readDshNativeProfile(
  home: string,
  profile = 'web',
  options?: DshNativeResolutionOptions,
) {
  if (!path.isAbsolute(home) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(profile))
    fail('INVALID_CONFIG', 'Use an absolute DSH home and a valid profile name.');
  const directory = path.join(home, 'profiles', profile);
  const digest = createHash('sha256');
  const read = async (filename: string, optional = false) => {
    const value = await readNativeYaml(filename, optional);
    digest.update(filename).update(JSON.stringify(value));
    return value;
  };
  const entries: Array<{ row: any; anchor: string; parent?: string }> = [];
  let count = 0;
  const apply = (rows: any, anchor: string, parent?: string, patches = false, depth = 0) => {
    if (depth > 18) fail('NATIVE_CONFIG_UNSUPPORTED', 'Native profile nesting exceeds its limit.');
    if (!Array.isArray(rows) || rows.length > 2000)
      fail('NATIVE_CONFIG_UNSUPPORTED', 'This DSH profile format is not supported.');
    for (const row of rows) {
      if (++count > 10000 || !row || typeof row !== 'object')
        fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid native profile composition.');
      if (row.insert !== undefined) {
        const target = row.id ? entries.find((entry) => entry.row.id === row.id) : undefined;
        if (row.id && !target?.row.group) continue;
        apply(row.insert, anchor, target?.row.id ?? parent, false, depth + 1);
        continue;
      }
      const id = typeof row.id === 'string' ? row.id : undefined;
      const existing = id ? entries.find((entry) => entry.row.id === id) : undefined;
      if (existing) {
        if (row.name && row.name !== existing.row.name) continue;
        // Cordis patches replace the whole config, while omitted row fields inherit.
        existing.row = { ...existing.row, ...row };
      } else if (!patches) entries.push({ row: { ...row }, anchor, parent });
      else continue;
      if (Array.isArray(row.config) && (row.group || existing?.row.group)) {
        const descendant = (
          entry: (typeof entries)[number],
          visited = new Set<string>(),
        ): boolean => {
          if (!entry.parent) return false;
          if (entry.parent === id) return true;
          if (visited.has(entry.parent))
            fail('NATIVE_CONFIG_UNSUPPORTED', 'Cyclic native profile group.');
          visited.add(entry.parent);
          const ancestor = entries.find((e) => e.row.id === entry.parent);
          return ancestor ? descendant(ancestor, visited) : false;
        };
        const remove = entries.filter((entry) => descendant(entry));
        for (const entry of remove) entries.splice(entries.indexOf(entry), 1);
        apply(row.config, anchor, id, false, depth + 1);
      }
    }
  };
  const packageFile = path.join(directory, 'package.json');
  const installAnchor = await resolveDshInstallAnchor(options);
  const bundleResolutionAnchors = [
    ...new Set([...(installAnchor ? [installAnchor] : []), packageFile]),
  ];
  const manifest = await read(packageFile, true);
  const bundles = manifest?.dsh?.profile?.bundles ?? [];
  if (!Array.isArray(bundles) || bundles.length > 64)
    fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle list.');
  const seen = new Set<string>();
  const resolvedBundleAnchors: string[] = [];
  const root = await read(path.join(directory, 'cordis.yml'), true);
  if (root !== null) apply(root, packageFile);
  for (const name of bundles) {
    if (
      typeof name !== 'string' ||
      !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name) ||
      name.split('/').some((part) => part === '.' || part === '..')
    )
      fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle reference.');
    let filename: string | undefined;
    for (const anchor of bundleResolutionAnchors) {
      filename = await resolvePackageManifestFromAnchor(anchor, name);
      if (filename) break;
    }
    if (!filename) fail('NATIVE_CONFIG_UNAVAILABLE', `Declared DSH bundle "${name}" is unavailable.`);
    if (seen.has(filename)) continue;
    seen.add(filename);
    resolvedBundleAnchors.push(filename);
    const data = await read(filename);
    const declared = data?.dsh?.bundle?.patch;
    const patches = Array.isArray(declared) ? declared : [declared];
    if (patches.length > 64) fail('NATIVE_CONFIG_UNSUPPORTED', 'Too many DSH bundle patches.');
    const bundleDir = await fs.realpath(path.dirname(filename)).catch(() => path.dirname(filename));
    for (const patch of patches) {
      if (typeof patch !== 'string' || !patch.trim() || path.isAbsolute(patch))
        fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle patch.');
      const patchFile = path.resolve(bundleDir, patch);
      if (!isContainedPath(bundleDir, patchFile))
        fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle patch.');
      const realPatchDir = await fs.realpath(path.dirname(patchFile)).catch(() => null);
      if (realPatchDir && !isContainedPath(bundleDir, path.join(realPatchDir, path.basename(patchFile))))
        fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle patch.');
      apply(await read(patchFile), filename, undefined, true);
    }
  }
  for (const file of [
    path.join(directory, 'cordis.patch.yml'),
    path.join(home, 'cordis.patch.yml'),
  ]) {
    const rows = await read(file, true);
    if (rows !== null) apply(rows, packageFile, undefined, bundles.length > 0);
  }
  const providers: Record<string, any> = Object.create(null);
  let defaults: { provider?: string; model?: string; reasoningEffort?: string } = {};
  for (const entry of entries) {
    const row = entry.row;
    if (
      ![
        '@deepseek-ai/dsh-agent-default-model',
        '@deepseek-ai/dsh-llm-pi-ai',
        '@deepseek-ai/dsh-llm-deepseek-api-key',
      ].includes(row.name)
    )
      continue;
    let ancestor: typeof entry | undefined = entry;
    const visited = new Set<typeof entry>();
    let disabled = false;
    while (ancestor) {
      if (visited.has(ancestor)) fail('NATIVE_CONFIG_UNSUPPORTED', 'Cyclic native profile group.');
      visited.add(ancestor);
      if (ancestor.row.disabled != null && typeof ancestor.row.disabled !== 'boolean')
        fail(
          'NATIVE_CONFIG_UNSUPPORTED',
          'Conditional native provider activation requires explicit configuration.',
        );
      if (ancestor.row.disabled) {
        disabled = true;
        break;
      }
      ancestor = ancestor.parent ? entries.find((e) => e.row.id === ancestor!.parent) : undefined;
    }
    if (disabled) continue;
    if (row.name === '@deepseek-ai/dsh-agent-default-model' && row.config) {
      for (const key of ['provider', 'model', 'reasoningEffort'] as const)
        if (typeof row.config[key] === 'string') defaults[key] = row.config[key];
    }
    if (row.name === '@deepseek-ai/dsh-llm-pi-ai') {
      const values = row.config?.providers;
      if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
      for (const [id, p] of Object.entries(values))
        if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id)) providers[id] = p;
    }
    if (row.name === '@deepseek-ai/dsh-llm-deepseek-api-key') {
      const config = row.config ?? {};
      if (!config || typeof config !== 'object' || Array.isArray(config))
        fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid native DeepSeek configuration.');
      let installedModels: any,
        installedURL: any,
        installedEfforts: string[] = [];
      // The installed adapter owns default model names/capabilities. Read literals,
      // never execute its module or derive catalog data from historical backups.
      {
        try {
          const protocolAnchors = [
            ...new Set([
              ...(entry.anchor !== packageFile ? [entry.anchor] : []),
              ...(installAnchor ? [installAnchor] : []),
              ...resolvedBundleAnchors,
              packageFile,
            ]),
          ];
          const protocol = await resolveDeepSeekProtocolEntry(protocolAnchors);
          if (!protocol) throw new Error();
          const handle = await fs.open(protocol, 'r');
          let source: string;
          try {
            const stat = await handle.stat();
            if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error();
            const bytes = Buffer.alloc(2 * 1024 * 1024 + 1);
            let size = 0;
            while (size < bytes.length) {
              const part = await handle.read(bytes, size, bytes.length - size, null);
              if (!part.bytesRead) break;
              size += part.bytesRead;
            }
            if (size > 2 * 1024 * 1024) throw new Error();
            source = bytes.subarray(0, size).toString('utf8');
          } finally {
            await handle.close();
          }
          digest.update(protocol).update(source);
          if (config.models === undefined)
            installedModels = staticConstant(source, 'DEFAULT_MODELS');
          if (config.baseURL === undefined)
            installedURL = staticConstant(source, 'PUBLIC_BASE_URL');
          const efforts = /\breasoningEffort:\s*z\.union\((\[[\s\S]*?\])\)/.exec(source);
          if (efforts) {
            const parsed = staticConstant('const METADATA = ' + efforts[1] + ';', 'METADATA');
            if (
              Array.isArray(parsed) &&
              parsed.length <= 20 &&
              parsed.every((v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v))
            )
              installedEfforts = parsed;
          }
        } catch {
          if (config.models === undefined || config.baseURL === undefined)
            fail(
              'NATIVE_CONFIG_UNSUPPORTED',
              'Installed DeepSeek metadata is unavailable; configure its models and endpoint explicitly.',
            );
        }
      }
      const native_options = {
        ...config,
        models: config.models ?? installedModels,
        baseURL: config.baseURL ?? installedURL,
        apiKeyEnv: config.apiKeyEnv ?? 'DEEPSEEK_API_KEY',
      };
      if (!Array.isArray(native_options.models) || native_options.models.length > 256)
        fail('NATIVE_CONFIG_INVALID', 'Invalid DeepSeek model catalog.');
      const models = native_options.models.map((m: any) => ({
        id: m.id,
        ...(m.name ? { name: m.name } : {}),
        ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
        ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
        ...(m.inputModalities ? { input: m.inputModalities } : {}),
        reasoningEfforts: Object.fromEntries(
          installedEfforts
            .filter((e) => config.thinking !== 'disabled' || e === 'off')
            .map((e) => [e, e === 'off' ? null : e]),
        ),
      }));
      providers['deepseek-official'] = {
        adapter: 'deepseek-native',
        native_options,
        displayName: 'DeepSeek 官方 API',
        apiKeyEnv: native_options.apiKeyEnv,
        baseURL: native_options.baseURL,
        models,
      };
    }
  }
  if (Object.keys(providers).length > 64)
    fail('NATIVE_CONFIG_INVALID', 'The native provider catalog exceeds its limit.');
  return { providers, defaults, source_hash: digest.digest('hex') };
}

/** Resolve exactly one selected reference, in memory on the execution node only. */
export function readDshNativeCredential(home: string, reference: string): Promise<string>;
export function readDshNativeCredential(
  home: string,
  reference: string,
  optional: true,
): Promise<string | undefined>;
export async function readDshNativeCredential(home: string, reference: string, optional = false) {
  if (!path.isAbsolute(home) || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(reference))
    fail('INVALID_CONFIG', 'Invalid native credential reference.');
  const doc = await readNativeYaml(path.join(home, '.credentials.yaml'), true);
  if (
    doc !== null &&
    (typeof doc !== 'object' ||
      Array.isArray(doc) ||
      (Object.keys(doc).length > 0 && doc.version !== 1) ||
      (doc.refs !== undefined &&
        (doc.refs === null || typeof doc.refs !== 'object' || Array.isArray(doc.refs))))
  )
    fail('NATIVE_CONFIG_INVALID', 'The native credential store has an unsupported format.');
  const value =
    doc?.version === 1 && doc?.refs && Object.hasOwn(doc.refs, reference)
      ? doc.refs[reference]
      : undefined;
  if (optional && (value === undefined || value === '')) return undefined;
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > 65536 ||
    /[\x00\r\n]/.test(value)
  )
    fail(
      'ENVIRONMENT_UNAVAILABLE',
      'The selected DSH credential is unavailable. Configure it in DSH.',
    );
  return value;
}
