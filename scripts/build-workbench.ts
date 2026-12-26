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
// Applies the saved appearance before the first paint; index.html loads it ahead of app.css.
const bootSource = new URL('../packages/workbench/src/boot.js', import.meta.url);
const watch = process.argv.includes('--watch');
const prune = !process.argv.includes('--no-prune');

await fs.mkdir(output, { recursive: true });

const buildOptions: BuildOptions = {
  entryPoints: ['packages/workbench/src/app.tsx'],
  outdir: outputDir,
  bundle: true,
  preserveSymlinks: true, // A worktree links node_modules; keep its paths inside the checkout.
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

const mobileSource = path.resolve('packages/workbench/src/mobile');
// Relative URLs keep the home screen app inside the gateway prefix without a pairing code.
async function mobileAppFiles(dir: string) {
  const { createCanvas } = await import('@napi-rs/canvas');
  const icon = createCanvas(180, 180);
  const ctx = icon.getContext('2d');
  ctx.fillStyle = '#f0eee6';
  ctx.fillRect(0, 0, 180, 180);
  function node(x: number, y: number, radius: number, fill: string) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  node(56, 112, 35, '#c96442');
  node(125, 68, 35, '#141413');
  ctx.beginPath();
  ctx.moveTo(74, 101);
  ctx.lineTo(112, 77);
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#141413';
  ctx.stroke();
  node(41, 109, 5, '#141413');
  node(58, 109, 5, '#141413');
  const manifest = {
    name: 'Crossnode', short_name: 'Crossnode', start_url: './', scope: './', display: 'standalone',
    background_color: '#f0eee6', theme_color: '#f0eee6',
    icons: [{ src: './apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  };
  return [
    { path: path.join(dir, 'manifest.webmanifest'), contents: Buffer.from(JSON.stringify(manifest)) },
    { path: path.join(dir, 'apple-touch-icon.png'), contents: icon.toBuffer('image/png') },
  ];
}

async function publish(result: Awaited<ReturnType<typeof build>>) {
  // Independent bundles share one publication manifest for prune, copy and protected packaging.
  const outdir = path.join(outputDir, 'mobile');
  const mobile = await build({
    ...buildOptions, entryPoints: [path.join(mobileSource,'mobile.tsx')], outdir, splitting: false,
  });
  const extraFiles = mobile.outputFiles!.map(file=>({path:file.path,contents:file.contents}));
  if (protectedBuild) for (const file of extraFiles) {
    if (file.path.endsWith('.js')) file.contents = Buffer.from(await obfuscateJs(
      Buffer.from(file.contents).toString('utf8'), {format:'esm',target:'es2022'}));
  }
  extraFiles.push({path:path.join(outdir,'mobile.html'),contents:await fs.readFile(path.join(mobileSource,'mobile.html'))});
  extraFiles.push(...await mobileAppFiles(outdir));
  extraFiles.push({path:path.join(outputDir,'boot.js'),contents:await fs.readFile(bootSource)});
  // Bundle pdf.js worker and offline CJK/font/WASM/ICC assets into dist/workbench so PDF previews work offline in dev, macOS .dmg, and Windows installers.
  const pdfjsRoot = path.resolve('node_modules/pdfjs-dist');
  extraFiles.push({
    path: path.join(outputDir, 'pdf.worker.mjs'),
    contents: await fs.readFile(path.join(pdfjsRoot, 'build/pdf.worker.min.mjs')),
  });
  const pdfAssetExts = new Set(['.bcmap', '.pfb', '.ttf', '.wasm', '.js', '.icc']);
  for (const subdir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    const srcDir = path.join(pdfjsRoot, subdir);
    const entries = await fs.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!pdfAssetExts.has(path.extname(entry.name).toLowerCase())) continue;
      extraFiles.push({
        path: path.join(outputDir, 'pdfjs', subdir, entry.name),
        contents: await fs.readFile(path.join(srcDir, entry.name)),
      });
    }
  }
  // Keep enough recent hashed chunk generations in local dist/workbench so open windows
  // do not 404 on lazy routes (e.g. Settings) when parallel sessions land builds.
  // Release packaging via copyWorkbenchBuild still copies only the current manifest.
  await publishWorkbench(result, outputDir, await fs.readFile(htmlSource), {
    extraFiles,
    maxRetained: 10,
  });
}

if (watch) {
  const ctx = await context({
    ...buildOptions,
    plugins: [
      {
        name: 'publish-workbench',
        setup(builder) {
          builder.onLoad({filter:/[/\\]app\.tsx$/},async args=>({
            contents:await fs.readFile(args.path), loader:'tsx',
            watchFiles:['mobile.tsx','chat.tsx','motion.ts','sheet.tsx','api.ts','mobile.css','mobile.html'].map(name=>path.join(mobileSource,name)),
          }));
          builder.onEnd(async (result) => {
            if (result.errors.length > 0) return;
            await publish(result);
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
  await publish(result);
  if (prune) {
    const removed = await pruneWorkbenchOutput(outputDir);
    console.log(
      `Pruned ${removed.removedFiles} stale workbench file(s) (${Math.round(removed.removedBytes / 1024)} KB)`,
    );
  }
  console.log('Built local workbench');
}
