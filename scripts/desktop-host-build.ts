import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, transform } from 'esbuild';
import { stageCharacterMediaTools } from './build-character-media-tools.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Lazy-loaded, native, or optional packages stay external so startup never touches node_modules.
 * Pure-JS startup dependencies (zod, ignore) are bundled inline to avoid hundreds of NTFS file opens. */
const EXTERNAL_HOST_PACKAGES = [
  'ssh2',
  'ws',
  'yaml',
  'diff',
  'ajv',
  '@modelcontextprotocol/sdk',
  '@modelcontextprotocol/sdk/*',
  'playwright-core',
  '@napi-rs/canvas',
  'pdfjs-dist',
  'mammoth',
  '@anthropic-ai/claude-agent-sdk',
  '@deepseek-ai/dsh-token-meter',
];

/** Keep source-relative helper/asset URLs while avoiding the TS module graph at launch.
 * `sourceRoot` is the checkout those URLs point to, when it is not the one being built. */
export async function buildDesktopHost(
  outfile = path.join(root, 'dist/native/workbench-host.mjs'),
  options: { installed?: boolean; entry?: string; sourceRoot?: string } = {},
) {
  const sourceRoot = options.sourceRoot ?? root;
  if (!options.installed) await stageCharacterMediaTools(sourceRoot);
  await build({
    absWorkingDir: root,
    entryPoints: [options.entry ?? 'scripts/workbench.ts'],
    outfile,
    bundle: true,
    preserveSymlinks: true, // A worktree links node_modules; keep its paths inside the checkout.
    platform: 'node',
    format: 'esm',
    external: EXTERNAL_HOST_PACKAGES,
    minifyWhitespace: true,
    minifySyntax: true,
    target: 'node24',
    ...(options.installed ? { banner: { js: 'const __crossnodeRuntimeRoot = new URL("../../", import.meta.url);' }, legalComments: 'external' as const } : {}),
    plugins: [
      {
        name: 'source-module-urls',
        setup(builder) {
          builder.onLoad({ filter: /\.[cm]?tsx?$/ }, async ({ path: filename }) => {
            const source = await transform(await fs.readFile(filename, 'utf8'), {
              loader: filename.endsWith('.tsx') ? 'tsx' : 'ts',
              target: 'node24',
              define: { 'import.meta.url': options.installed ? '__crossnodeModuleUrl' : JSON.stringify(pathToFileURL(path.join(sourceRoot, path.relative(root, filename))).href) },
            });
            const relative = path.relative(root, filename).split(path.sep).join('/');
            if (options.installed && (relative.startsWith('../') || path.isAbsolute(relative)))
              throw new Error('Installed bundle input left the source root.');
            return { contents: (options.installed
              ? `const __crossnodeModuleUrl = new URL(${JSON.stringify(relative)}, __crossnodeRuntimeRoot).href;\n` : '') + source.code, loader: 'js' };
          });
        },
      },
    ],
  });
  return outfile;
}
