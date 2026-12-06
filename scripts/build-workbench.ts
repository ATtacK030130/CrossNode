import { build, context, type BuildOptions } from 'esbuild';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { pruneWorkbenchOutput, publishWorkbench } from './workbench-output.ts';
import { obfuscateJs } from './protected-obfuscate.ts';

const protectedBuild = process.env.CROSSNODE_PROTECTED === '1';

const output = process.env.CROSSNODE_BUILD_OUTPUT
  ? pathToFileURL(path.resolve(process.env.CROSSNODE_BUILD_OUTPUT, 'workbench') + path.sep)
  : new URL('../dist/workbench/', import.meta.url);
const outputDir = fileURLToPath(output);
const htmlSource = new URL('../packages/workbench/src/index.html', import.meta.url);
const watch = process.argv.includes('--watch');
const prune = !process.argv.includes('--no-prune');

await fs.mkdir(output, { recursive: true });

const buildOptions: BuildOptions = {
  entryPoints: ['packages/workbench/src/app.tsx'],
  outdir: outputDir,
  bundle: true,
  write: false,
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  metafile: true,
  minify: true,
  // WorkbenchServer intentionally denies .map requests and release packaging omits them;
  // generate sourcemaps only when explicitly requested for offline inspection.
  sourcemap: !protectedBuild && process.env.CROSSNODE_WORKBENCH_SOURCEMAP === '1',
  legalComments: protectedBuild ? 'none' : undefined,
  drop: protectedBuild ? ['debugger'] : undefined,
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  loader: {
    '.woff': 'file',
    '.woff2': 'file',
    '.png': 'file',
    '.jpg': 'file',
    '.webp': 'file',
    '.svg': 'file',
    '.mp4': 'file',
  },
  assetNames: 'assets/[name]-[hash]',
  define: { 'process.env.NODE_ENV': '"production"' },
};

if (watch) {
  const ctx = await context({
    ...buildOptions,
    plugins: [
      {
        name: 'publish-workbench',
        setup(builder) {
          builder.onEnd(async (result) => {
            if (result.errors.length > 0) return;
            await publishWorkbench(result, outputDir, await fs.readFile(htmlSource));
            console.log('Built local workbench (' + new Date().toISOString() + ')');
          });
        },
      },
    ],
  });
  await ctx.watch();
  console.log('Watching workbench sources...');
  const dispose = () => {
    void ctx.dispose().finally(() => process.exit(0));
  };
  process.once('SIGINT', dispose);
  process.once('SIGTERM', dispose);
} else {
  const result = await build(buildOptions);
  if (protectedBuild && result.outputFiles) {
    for (const file of result.outputFiles) {
      if (!file.path.endsWith('.js')) continue;
      const obfuscated = await obfuscateJs(file.text, { format: 'esm', target: 'es2022' });
      const encoded = Buffer.from(obfuscated, 'utf8');
      Object.defineProperty(file, 'contents', { value: encoded, configurable: true, enumerable: true, writable: true });
      Object.defineProperty(file, 'text', { value: obfuscated, configurable: true, enumerable: true, writable: true });
    }
  }
  if (process.env.CROSSNODE_BUILD_METAFILE)
    await fs.writeFile(
      process.env.CROSSNODE_BUILD_METAFILE,
      JSON.stringify(result.metafile, null, 2),
    );
  await publishWorkbench(result, outputDir, await fs.readFile(htmlSource));
  if (prune) {
    const removed = await pruneWorkbenchOutput(outputDir);
    console.log(
      `Pruned ${removed.removedFiles} stale workbench file(s) (${Math.round(removed.removedBytes / 1024)} KB)`,
    );
  }
  console.log('Built local workbench');
}
