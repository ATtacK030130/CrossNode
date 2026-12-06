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

export async function readDshNativeProfile(home: string, profile = 'web') {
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
  const manifest = await read(packageFile, true);
  const bundles = manifest?.dsh?.profile?.bundles ?? [];
  if (!Array.isArray(bundles) || bundles.length > 64)
    fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle list.');
  const seen = new Set<string>();
  const root = await read(path.join(directory, 'cordis.yml'), true);
  if (root !== null) apply(root, packageFile);
  for (const name of bundles) {
    if (typeof name !== 'string' || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name))
      fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle reference.');
    let filename: string;
    try {
      filename = createRequire(packageFile).resolve(name + '/package.json');
    } catch {
      fail('NATIVE_CONFIG_UNAVAILABLE', 'A declared DSH bundle is unavailable.');
    }
    if (seen.has(filename)) continue;
    seen.add(filename);
    const data = await read(filename);
    const declared = data?.dsh?.bundle?.patch;
    const patches = Array.isArray(declared) ? declared : [declared];
    if (patches.length > 64) fail('NATIVE_CONFIG_UNSUPPORTED', 'Too many DSH bundle patches.');
    for (const patch of patches) {
      if (typeof patch !== 'string' || path.isAbsolute(patch))
        fail('NATIVE_CONFIG_UNSUPPORTED', 'Invalid DSH bundle patch.');
      const patchFile = path.resolve(path.dirname(filename), patch);
      if (path.relative(path.dirname(filename), patchFile).startsWith('..'))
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
          const apiPackage = createRequire(entry.anchor).resolve(
            '@deepseek-ai/dsh-llm-deepseek-api-key/package.json',
          );
          const protocol = createRequire(apiPackage).resolve('@deepseek-ai/dsh-llm-deepseek');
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
