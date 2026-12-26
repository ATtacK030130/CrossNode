import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { BuildResult } from 'esbuild';

const manifestName = 'build-manifest.json';
const maxRetainedGenerations = 2;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const isValidRelativePath = (relative: string) =>
  Boolean(relative) &&
  !relative.includes('\\') &&
  !relative.startsWith('/') &&
  !relative.split('/').some((p) => !p || p === '.' || p === '..');

const resolveFile = (root: string, relative: string) => {
  if (!isValidRelativePath(relative))
    throw new Error('Invalid workbench output path: ' + relative);
  const target = path.resolve(root, relative);
  if (
    path.relative(path.resolve(root), target).startsWith('..') ||
    path.isAbsolute(path.relative(path.resolve(root), target))
  )
    throw new Error('Workbench output escapes directory');
  return target;
};

const isRetainableHashedPath = (relative: string) =>
  isValidRelativePath(relative) &&
  (relative.startsWith('chunks/') || relative.startsWith('assets/')) &&
  !relative.endsWith('.css') &&
  !relative.endsWith('.map');

interface WorkbenchManifest {
  version: 1;
  files: Array<{ path: string; bytes: number; sha256: string }>;
  retained?: string[][];
}

async function readExistingManifest(output: string): Promise<WorkbenchManifest | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(output, manifestName), 'utf8'));
    if (parsed?.version !== 1 || !Array.isArray(parsed.files)) return null;
    return parsed as WorkbenchManifest;
  } catch {
    return null;
  }
}

/** Keep the single stylesheet linked by index.html, only if it covers every lazy stylesheet input. */
export function workbenchFiles(result: BuildResult, output: string) {
  if (!result.metafile || !result.outputFiles)
    throw new Error('Workbench build needs write:false and metafile');
  const entries = Object.entries(result.metafile.outputs);
  const entryCss = entries.find(
    ([name]) => path.resolve(name) === path.resolve(output, 'app.css'),
  )?.[1];
  if (!entryCss) throw new Error('Workbench entry CSS missing');
  const covered = new Set(Object.keys(entryCss.inputs));
  for (const [name, info] of entries)
    if (name.endsWith('.css')) {
      for (const input of Object.keys(info.inputs))
        if (!covered.has(input)) throw new Error('Lazy CSS not covered by app.css: ' + input);
    }
  return result.outputFiles.filter((file) => {
    const relative = path.relative(output, file.path).replaceAll('\\', '/');
    return !(relative.startsWith('chunks/') && /\.css(?:\.map)?$/.test(relative));
  });
}

/** Compute deterministic build-id meta and modulepreload links for the entry shell and default sessions route. */
function injectModulePreloads(
  result: BuildResult,
  output: string,
  html: Uint8Array,
  buildId?: string,
): Uint8Array {
  if (!result.metafile) return html;
  const text = Buffer.from(html).toString('utf8');
  if (!/<\/head>/i.test(text)) return html;
  const outputs = result.metafile.outputs;
  const byResolved = new Map<string, { key: string; info: (typeof outputs)[string] }>();
  for (const [key, info] of Object.entries(outputs)) {
    byResolved.set(path.resolve(key), { key, info });
  }
  const collectStaticJs = (startKey: string, includeStart: boolean, target: Set<string>) => {
    const visited = new Set<string>();
    const stack = [startKey];
    while (stack.length) {
      const current = stack.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const info = outputs[current];
      if (!info) continue;
      const relative = path.relative(output, path.resolve(current)).replaceAll('\\', '/');
      if (
        (includeStart || current !== startKey) &&
        isValidRelativePath(relative) &&
        relative.startsWith('chunks/') &&
        relative.endsWith('.js')
      ) {
        target.add(relative);
      }
      for (const imp of info.imports) {
        if (imp.kind === 'import-statement' && imp.path.endsWith('.js')) {
          stack.push(imp.path);
        }
      }
    }
  };
  const preloads = new Set<string>();
  const entry = byResolved.get(path.resolve(output, 'app.js'));
  if (entry) collectStaticJs(entry.key, false, preloads);
  const sessionsEntry = Object.entries(outputs).find(
    ([, info]) =>
      info.entryPoint?.endsWith('view-sessions-entry.tsx') ||
      info.entryPoint?.endsWith('view-sessions.tsx'),
  );
  if (sessionsEntry) collectStaticJs(sessionsEntry[0], true, preloads);
  const tags: string[] = [];
  if (buildId) tags.push(`<meta name="crossnode-build" content="${buildId}">`);
  for (const rel of [...preloads].sort()) {
    tags.push(`<link rel="modulepreload" href="/${rel}">`);
  }
  if (!tags.length) return html;
  return Buffer.from(text.replace(/<\/head>/i, (match) => `${tags.join('')}${match}`), 'utf8');
}

export async function publishWorkbench(
  result: BuildResult,
  output: string,
  html: Uint8Array,
  options: { maxRetained?: number; extraFiles?: { path: string; contents: Uint8Array }[] } = {},
) {
  const maxRetained = options.maxRetained ?? maxRetainedGenerations;
  const previous = await readExistingManifest(output);
  const files = [...workbenchFiles(result, output), ...(options.extraFiles ?? [])].map((file) => ({
    relative: path.relative(output, file.path).replaceAll('\\', '/'),
    contents: file.contents,
    sha256: hash(file.contents),
  }));
  const appEntry = files.find((file) => file.relative === 'app.js');
  const buildId = appEntry ? appEntry.sha256.slice(0, 16) : undefined;
  const finalHtml = injectModulePreloads(result, output, html, buildId);
  files.push({ relative: 'index.html', contents: finalHtml, sha256: hash(finalHtml) });
  // Build errors never touch the previous output. Publish hashed dependencies first,
  // then the entrypoints; skip rewriting byte-identical regular files already on disk.
  files.sort((a, b) => Number(!a.relative.includes('/')) - Number(!b.relative.includes('/')));
  for (const file of files) {
    const target = resolveFile(output, file.relative);
    const stat = await fs.lstat(target).catch(() => null);
    if (stat?.isFile() && stat.size === file.contents.length) {
      const existing = await fs.readFile(target).catch(() => null);
      if (existing && hash(existing) === file.sha256) continue;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    const staging = `${target}.tmp.${process.pid}`;
    await fs.writeFile(staging, file.contents);
    await fs.rename(staging, target);
  }

  const currentPaths = new Set(files.map((file) => file.relative));
  const previousGenerations: string[][] = [];
  if (previous) {
    const prevHashed = previous.files
      .map((item) => item.path)
      .filter((item) => typeof item === 'string' && isRetainableHashedPath(item));
    if (prevHashed.some((item) => !currentPaths.has(item))) {
      previousGenerations.push(prevHashed);
    }
    if (Array.isArray(previous.retained)) {
      for (const gen of previous.retained) {
        if (!Array.isArray(gen)) continue;
        const valid = gen.filter((item): item is string => typeof item === 'string' && isRetainableHashedPath(item));
        if (valid.length > 0) previousGenerations.push(valid);
      }
    }
  }
  const retained = previousGenerations.slice(0, maxRetained);
  const evicted = previousGenerations.slice(maxRetained);

  const manifest: WorkbenchManifest = {
    version: 1,
    files: files.map((file) => ({
      path: file.relative,
      bytes: file.contents.length,
      sha256: file.sha256,
    })),
    ...(retained.length > 0 ? { retained } : {}),
  };
  const manifestStaging = path.join(output, `${manifestName}.tmp.${process.pid}`);
  await fs.writeFile(manifestStaging, JSON.stringify(manifest, null, 2));
  await fs.rename(manifestStaging, path.join(output, manifestName));

  const keep = new Set<string>([...currentPaths, ...retained.flat()]);
  for (const relative of new Set(evicted.flat())) {
    if (keep.has(relative)) continue;
    const file = resolveFile(output, relative);
    if ((await fs.lstat(file).catch(() => null))?.isFile()) {
      await fs.unlink(file).catch(() => {});
    }
  }

  // Duplicate chunk stylesheets and unreferenced sourcemaps are never requested by
  // open windows (WorkbenchServer rejects .map by contract). Remove stale ones immediately.
  for (const dir of ['', 'chunks', 'assets']) {
    const folder = dir ? path.resolve(output, dir) : path.resolve(output);
    for (const name of await fs.readdir(folder).catch(() => [])) {
      const relative = dir ? `${dir}/${name}` : name;
      if (!isValidRelativePath(relative) || keep.has(relative)) continue;
      const remove =
        (dir === 'chunks' && /\.css(?:\.map)?$/.test(name)) || name.endsWith('.map');
      if (!remove) continue;
      const file = resolveFile(output, relative);
      if ((await fs.lstat(file).catch(() => null))?.isFile()) {
        await fs.unlink(file).catch(() => {});
      }
    }
  }
  return manifest;
}

/** Sweep unmanifested historical chunks/assets while keeping the current build and retained generations. */
export async function pruneWorkbenchOutput(output: string) {
  const manifest = await readExistingManifest(output);
  if (!manifest) throw new Error('Rebuild workbench before pruning: build-manifest.json is missing');
  const keep = new Set<string>([
    manifestName,
    ...manifest.files.map((file) => file.path),
    ...(manifest.retained ?? []).flat(),
  ]);
  let removedFiles = 0;
  let removedBytes = 0;
  for (const dir of ['', 'chunks', 'assets']) {
    const folder = dir ? path.resolve(output, dir) : path.resolve(output);
    for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile()) continue;
      const relative = dir ? `${dir}/${entry.name}` : entry.name;
      if (!isValidRelativePath(relative) || keep.has(relative)) continue;
      if (!dir && !entry.name.endsWith('.map')) continue;
      const file = resolveFile(output, relative);
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      await fs.unlink(file);
      removedFiles++;
      removedBytes += stat.size;
    }
  }
  return { removedFiles, removedBytes };
}

/** Release copies the current graph, not every historical file in development dist. */
export async function copyWorkbenchBuild(source: string, destination: string) {
  const manifest = JSON.parse(
    await fs.readFile(path.join(source, manifestName), 'utf8').catch((error) => {
      if (error?.code === 'ENOENT')
        throw new Error('Rebuild workbench before packaging: build-manifest.json is missing');
      throw error;
    }),
  );
  if (manifest.version !== 1 || !Array.isArray(manifest.files))
    throw new Error('Rebuild workbench before packaging');
  const seen = new Set<string>();
  for (const item of manifest.files) {
    if (typeof item.path !== 'string' || seen.has(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256))
      throw new Error('Invalid workbench manifest');
    seen.add(item.path);
    const from = resolveFile(source, item.path),
      to = resolveFile(destination, item.path);
    if (!(await fs.lstat(from)).isFile())
      throw new Error('Workbench output must be a regular file');
    const bytes = await fs.readFile(from);
    if (bytes.length !== item.bytes || hash(bytes) !== item.sha256)
      throw new Error('Workbench changed during packaging; rebuild and retry: ' + item.path);
    if (item.path.endsWith('.map')) continue;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.writeFile(to, bytes);
  }
  for (const entry of ['index.html', 'app.js', 'app.css'])
    if (!seen.has(entry)) throw new Error('Workbench entry missing: ' + entry);
}
