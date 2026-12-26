// node scripts/build-site.mjs — refresh the self-contained site/ bundle from this checkout.
// The Pages workflow runs this before it publishes, so the site always shows the current release.
// With --check it only bundles in memory: the demo uses workbench components, and a refactor there
// must not leave the site unbuildable (tests/site-build.test.ts).
// Do not include the desktop runtime or account data.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = resolve(root, 'site/assets');
const source = resolve(root, 'packages/workbench/src/assets');
const check = process.argv.includes('--check');

async function copyAssets() {
  await mkdir(resolve(target, 'fonts'), { recursive: true });
  for (const family of ['figtree', 'source-serif-4', 'geist-mono']) {
    const from = resolve(root, 'node_modules/@fontsource-variable', family);
    await copyFile(
      resolve(from, 'files', family + '-latin-wght-normal.woff2'),
      resolve(target, 'fonts', family + '.woff2'),
    );
    await copyFile(resolve(from, 'LICENSE'), resolve(target, 'fonts', family + '-LICENSE.txt'));
  }
  for (const member of ['claude', 'codex', 'deepseek', 'antigravity', 'minimax', 'grok']) {
    await mkdir(resolve(target, member), { recursive: true });
    for (const state of ['working', 'milestone-a']) {
      const clip = member === 'minimax' && state === 'working' ? 'working-a' : state;
      for (const ext of ['webp', 'mp4']) {
        await copyFile(
          resolve(source, member, 'session', clip + '-148.' + ext),
          resolve(target, member, state + '.' + ext),
        );
      }
    }
  }

  // Keep the terminal renderer and its licenses with the offline site.
  for (const module of ['xterm', 'addon-fit']) {
    await copyFile(
      resolve(root, 'node_modules/@xterm', module, 'LICENSE'),
      resolve(target, module + '-LICENSE.txt'),
    );
  }
}
if (!check) await copyAssets();

await build({
  write: !check,
  absWorkingDir: root,
  entryPoints: ['site/app.js'],
  bundle: true,
  format: 'iife',
  jsx: 'automatic',
  target: 'es2022',
  minify: true,
  legalComments: 'eof',
  loader: { '.js': 'jsx', '.svg': 'dataurl', '.webp': 'file' },
  // Card images in lib-member-card.ts are resolved relative to index.html.
  assetNames: '[dir]/[name]',
  outbase: source,
  publicPath: './assets',
  outfile: 'site/assets/crossnode.js',
  plugins: [
    {
      name: 'site-workbench',
      setup(builder) {
        // Only replace data dependencies of the native strip / account components.
        builder.onResolve(
          { filter: /^\.\/(ui-avatar\.tsx|lib-hooks\.ts|lib-claude-account-cache\.ts)$/ },
          (args) => {
            if (!/(ui-solo-agent-strip|ui-claude-account)\.tsx$/.test(args.importer)) return;
            return { path: resolve(root, 'site/desk-adapters.js') };
          },
        );
        // The desktop keeps its original artwork. This print is several times heavier than the
        // others, so the page loads a smaller copy.
        builder.onLoad({ filter: /[\\/]minimax[\\/]collectible-card\.webp$/ }, async () => ({
          contents: await readFile(resolve(root, 'site/minimax-card.webp')),
          loader: 'file',
        }));
        // Card labels follow the website language without changing a desktop preference.
        builder.onResolve({ filter: /\/lib-(i18n|agent-activity)\.ts$/ }, () => ({
          path: resolve(root, 'site/i18n.js'),
        }));
      },
    },
  ],
  logLevel: check ? 'warning' : 'info',
});
