import * as fs from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Marks which load of a plugin a module belongs to. Node keeps one ES module per address. */
const MARK = 'crossnode';
type Load = {
  mark: string;
  /** Every `require` that led to a file of the plugin: the file it was in, and what it asked for. */
  required: Map<string, { parent: string; specifier: string }>;
};
/** The current load of each plugin folder, by the folder's address with a trailing slash. */
const loads = new Map<string, Load>();
let hooked = false;
let forgetting = false;

function hookImports() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (forgetting) throw new Error('Forgotten.');
      const result = next(specifier, context);
      const { parentURL } = context;
      if (!parentURL) return result;
      for (const [folder, load] of loads) {
        // Files elsewhere, such as Crossnode's own, stay shared.
        if (!parentURL.startsWith(folder) || !result.url.startsWith(folder)) continue;
        // `require` goes by file name and has caches of its own.
        if (context.conditions.includes('require')) {
          load.required.set(parentURL + '\n' + specifier, { parent: parentURL, specifier });
          return result;
        }
        const url = new URL(result.url);
        // A CommonJS parent carries no mark.
        url.searchParams.set(MARK, new URL(parentURL).searchParams.get(MARK) ?? load.mark);
        return { ...result, url: url.href };
      }
      return result;
    },
  });
}

/** Makes `require` read the files below `root` again. */
function forgetRequired(root: string, load: Load | undefined) {
  const { cache } = createRequire(root);
  // Many native addons cannot be loaded twice in one process.
  for (const name of Object.keys(cache)) if (name.startsWith(root) && !name.endsWith('.node')) delete cache[name];
  // Node also remembers which file each relative `require` meant. With that left over, a module that
  // only passes another one on (`module.exports = require('./x')`) gets an empty object from its
  // second load. Node drops the entry when the file is not cached, just before it resolves again.
  forgetting = true;
  try {
    for (const { parent, specifier } of load?.required.values() ?? [])
      try { createRequire(fileURLToPath(parent))(specifier); } catch { /* Stopped by the hook. */ }
  } finally {
    forgetting = false;
  }
}

/**
 * Imports a plugin's entry file so that it and the plugin's other files are read again. Node still
 * remembers the content of package.json files and ES modules loaded with `require`.
 */
export async function importPlugin(directory: string, file: string, mark: string): Promise<Record<string, unknown>> {
  hookImports();
  // Node names modules by their real path.
  const root = path.join(await fs.realpath(directory), path.sep);
  const folder = pathToFileURL(root).href;
  forgetRequired(root, loads.get(folder));
  loads.set(folder, { mark, required: new Map() });
  const url = pathToFileURL(path.join(root, file));
  url.searchParams.set(MARK, mark);
  return (await import(url.href)) as Record<string, unknown>;
}
