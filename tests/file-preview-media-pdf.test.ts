import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { build as esbuild } from 'esbuild';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { checkDocxZipBounds, previewProjectFile, PREVIEW_DOCX_MAX_UNCOMPRESSED_BYTES } from '../packages/coordinator/src/file-preview-read.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { isBrowserPreviewFilePath, WEB_PREVIEW_EXTENSIONS } from '../packages/workbench/src/lib-file-browser-preview.ts';

function minimalPdf(text = 'Hello PDF') {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n% ${text}\n%%EOF\n`,
    'ascii',
  );
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a ZIP archive, stored unless `deflate` is set, for testing DOCX parsing and zip-bomb guards. */
function buildStoredZip(
  sources: Array<{ name: string; content: Buffer; declaredUncompressedSize?: number; deflate?: boolean }>,
): Buffer {
  const entries = sources.map((entry) => ({
    ...entry,
    crc: crc32(entry.content),
    declaredUncompressedSize: entry.declaredUncompressedSize ?? entry.content.length,
    content: entry.deflate ? deflateRawSync(entry.content) : entry.content,
  }));
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = entry.crc;
    const declaredSize = entry.declaredUncompressedSize;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(entry.deflate ? 8 : 0, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(entry.content.length, 18);
    localHeader.writeUInt32LE(declaredSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localParts.push(localHeader, nameBuf, entry.content);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(entry.deflate ? 8 : 0, 10);
    cdHeader.writeUInt32LE(crc, 16);
    cdHeader.writeUInt32LE(entry.content.length, 20);
    cdHeader.writeUInt32LE(declaredSize, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt32LE(offset, 42);
    cdParts.push(cdHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + entry.content.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function minimalValidDocx(text: string, options: { deflate?: boolean; declaredDocumentSize?: number } = {}): Buffer {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body>
</w:document>`;
  return buildStoredZip([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8'), deflate: options.deflate },
    { name: '_rels/.rels', content: Buffer.from(rels, 'utf8'), deflate: options.deflate },
    {
      name: 'word/document.xml',
      content: Buffer.from(doc, 'utf8'),
      deflate: options.deflate,
      declaredUncompressedSize: options.declaredDocumentSize,
    },
  ]);
}

async function setupServer(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-file-preview-'));
  const f = await createFixture(path.join(root, 'fixture'));
  const projectDir = f.config.workspace.root;
  const outsideDir = path.join(root, 'outside');
  const assetsDir = path.join(root, 'assets');
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.mkdir(assetsDir, { recursive: true });

  await fs.writeFile(path.join(projectDir, 'doc.pdf'), minimalPdf('project'));
  await fs.writeFile(path.join(projectDir, 'clip.mp4'), Buffer.from('0123456789abcdef'));
  await fs.writeFile(path.join(projectDir, 'movie.mov'), Buffer.from('movdata'));
  await fs.writeFile(path.join(projectDir, 'song.ogg'), Buffer.from('oggdata'));
  await fs.writeFile(path.join(projectDir, 'icon.ico'), Buffer.from([0, 0, 1, 0]));
  await fs.writeFile(path.join(projectDir, 'bitmap.bmp'), Buffer.from('BMxxxx'));
  await fs.writeFile(path.join(projectDir, 'vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  await fs.writeFile(path.join(projectDir, 'page.html'), '<h1>Hi</h1>');
  await fs.writeFile(path.join(projectDir, 'bad.docx'), Buffer.from('not-a-zip'));
  await fs.writeFile(path.join(projectDir, 'valid.docx'), minimalValidDocx('Hello from DOCX'));
  await fs.writeFile(
    path.join(projectDir, 'bomb.docx'),
    buildStoredZip([
      {
        name: 'word/document.xml',
        content: Buffer.from('<w:document/>', 'utf8'),
        declaredUncompressedSize: PREVIEW_DOCX_MAX_UNCOMPRESSED_BYTES + 1024,
      },
    ]),
  );
  await fs.writeFile(path.join(outsideDir, 'ext.pdf'), minimalPdf('external'));
  await fs.writeFile(path.join(outsideDir, 'ext.mp3'), Buffer.from('mp3data'));
  await fs.writeFile(path.join(assetsDir, 'pdf.worker.mjs'), 'export {};\n');
  await fs.writeFile(path.join(assetsDir, 'decoder.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]));
  await fs.writeFile(path.join(assetsDir, 'test.bcmap'), Buffer.from([1, 2, 3]));
  await fs.writeFile(path.join(assetsDir, 'test.pfb'), Buffer.from([1, 2, 3]));
  await fs.writeFile(path.join(assetsDir, 'test.ttf'), Buffer.from([0, 1, 0, 0]));
  await fs.writeFile(path.join(assetsDir, 'test.icc'), Buffer.from([0, 0, 0, 0]));

  const host = await Host.open(f.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    assetsRoot: assetsDir,
    connectionServiceDirectory: path.join(root, 'service'),
    allowQuotaReads: false,
  });
  const started = await server.listen();
  const launch = await fetch(started.launch_url, { redirect: 'manual' });
  const cookie = (launch.headers.get('set-cookie') ?? '').split(';')[0]!;
  const auth = { cookie };
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const res = await fetch(`${started.endpoint}/api/v1/rpc`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-crossnode-control': '1',
        origin: started.endpoint,
        cookie,
      },
      body: JSON.stringify({
        api_version: '1',
        request_id: randomUUID(),
        method,
        params,
      }),
    });
    const body = await res.json() as { ok: boolean; data: any };
    assert.equal(body.ok, true, `${method} failed: ${JSON.stringify(body)}`);
    return body.data;
  };

  t.after(async () => {
    await server.close();
    await host.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  return {
    endpoint: started.endpoint,
    cookie,
    auth,
    projectId: host.config.workspace.id,
    projectDir,
    outsideDir,
    rpc,
  };
}

test('WEB_PREVIEW_EXTENSIONS isolates only HTML/HTM; PDF/media/SVG/DOCX open inline in Files', () => {
  assert.deepEqual([...WEB_PREVIEW_EXTENSIONS].sort(), ['.htm', '.html']);
  assert.equal(isBrowserPreviewFilePath('demo/app.html'), true);
  assert.equal(isBrowserPreviewFilePath('PAGE.HTM'), true);
  for (const inlinePath of [
    'docs/report.pdf', 'clip.mp4', 'movie.mov', 'video.m4v', 'a.webm',
    'a.mp3', 'b.wav', 'c.ogg', 'd.m4a', 'e.flac', 'vector.svg', 'notes.docx', 'pic.png',
  ]) {
    assert.equal(isBrowserPreviewFilePath(inlinePath), false, inlinePath);
  }
});

test('previewProjectFile classifies PDF, audio/video, SVG, ICO/BMP, HTML, and external files', async (t) => {
  const f = await setupServer(t);
  const files = await Files.open(f.projectDir);

  const pdf = await previewProjectFile(files, 'doc.pdf');
  assert.deepEqual(pdf, { kind: 'pdf', path: 'doc.pdf', bytes: minimalPdf('project').length, mime_type: 'application/pdf' });

  const extPdf = await previewProjectFile(files, path.join(f.outsideDir, 'ext.pdf'));
  assert.equal(extPdf.kind, 'pdf');
  assert.equal(extPdf.external, true);

  const mov = await previewProjectFile(files, 'movie.mov');
  assert.equal(mov.kind, 'media');
  if (mov.kind === 'media') {
    assert.equal(mov.media_kind, 'video');
    assert.equal(mov.mime_type, 'video/quicktime');
  }

  const ogg = await previewProjectFile(files, 'song.ogg');
  assert.equal(ogg.kind, 'media');
  if (ogg.kind === 'media') {
    assert.equal(ogg.media_kind, 'audio');
    assert.equal(ogg.mime_type, 'audio/ogg');
  }

  const extMp3 = await previewProjectFile(files, path.join(f.outsideDir, 'ext.mp3'));
  assert.equal(extMp3.kind, 'media');
  assert.equal(extMp3.external, true);

  const svg = await previewProjectFile(files, 'vector.svg');
  assert.equal(svg.kind, 'text');

  const ico = await previewProjectFile(files, 'icon.ico');
  assert.equal(ico.kind, 'image');
  if (ico.kind === 'image') assert.equal(ico.mime_type, 'image/x-icon');

  const html = await previewProjectFile(files, 'page.html');
  assert.equal(html.kind, 'web');

  const badDocx = await previewProjectFile(files, 'bad.docx');
  assert.equal(badDocx.kind, 'unsupported');
  if (badDocx.kind === 'unsupported') assert.equal(badDocx.reason, 'binary');

  const validDocx = await previewProjectFile(files, 'valid.docx');
  assert.equal(validDocx.kind, 'docx');
  if (validDocx.kind === 'docx') {
    assert.match(validDocx.content, /Hello from DOCX/);
    assert.doesNotMatch(validDocx.content, /!\[[^\]]*\]\(\s*\)/);
  }

  const bombDocx = await previewProjectFile(files, 'bomb.docx');
  assert.equal(bombDocx.kind, 'unsupported');
  if (bombDocx.kind === 'unsupported') {
    assert.equal(bombDocx.reason, 'too_large');
    assert.equal(bombDocx.max_bytes, PREVIEW_DOCX_MAX_UNCOMPRESSED_BYTES);
  }
});

test('DOCX preview reads compressed files and refuses archives that hide their real size', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-docx-bounds-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = await Files.open(root);
  const preview = async (name: string, bytes: Buffer) => {
    await fs.writeFile(path.join(root, name), bytes);
    return previewProjectFile(files, name);
  };
  // The check itself must refuse them: mammoth would also fail, but only after unpacking everything.
  const refused = async (name: string, bytes: Buffer) => {
    assert.equal(await checkDocxZipBounds(bytes), 'invalid', name);
    const result = await preview(name, bytes);
    assert.equal(result.kind, 'unsupported', name);
  };

  const text = 'Compressed DOCX '.repeat(20_000);
  const good = minimalValidDocx(text, { deflate: true });
  assert.equal(await checkDocxZipBounds(good), 'ok');
  const shown = await preview('good.docx', good);
  assert.equal(shown.kind, 'docx');
  if (shown.kind === 'docx') assert.match(shown.content, /Compressed DOCX/);

  await refused('lie.docx', minimalValidDocx(text, { deflate: true, declaredDocumentSize: 1_000 }));
  const end = good.length - 22;
  const hiddenEntries = Buffer.from(good);
  hiddenEntries.writeUInt16LE(1, end + 8);
  hiddenEntries.writeUInt16LE(1, end + 10);
  await refused('hidden-entries.docx', hiddenEntries);
  const zip64Sentinel = Buffer.from(good);
  zip64Sentinel.writeUInt16LE(0xffff, end + 4);
  await refused('zip64-sentinel.docx', zip64Sentinel);
  await refused('prepended.docx', Buffer.concat([Buffer.alloc(64), good]));
});

test('/api/v1/project-media serves PDF Range, sandboxed SVG, external absolute PDF, and blocks traversal/symlinks/HTML', async (t) => {
  const f = await setupServer(t);
  const base = `${f.endpoint}/api/v1/project-media?project_id=${encodeURIComponent(f.projectId)}`;

  const pdfRes = await fetch(`${base}&path=${encodeURIComponent('doc.pdf')}`, { headers: f.auth });
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
  assert.equal(pdfRes.headers.get('content-disposition'), 'inline');
  assert.equal(pdfRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(pdfRes.headers.get('x-content-type-options'), 'nosniff');

  const pdfRange = await fetch(`${base}&path=${encodeURIComponent('doc.pdf')}`, {
    headers: { ...f.auth, Range: 'bytes=0-4' },
  });
  assert.equal(pdfRange.status, 206);
  assert.equal(await pdfRange.text(), '%PDF-');

  const svgRes = await fetch(`${base}&path=${encodeURIComponent('vector.svg')}`, { headers: f.auth });
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
  assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(svgRes.headers.get('content-security-policy') ?? '', /\bsandbox\b/);
  assert.match(svgRes.headers.get('content-security-policy') ?? '', /script-src 'none'/);
  assert.match(svgRes.headers.get('content-security-policy') ?? '', /base-uri 'none'/);

  const extPdfPath = path.join(f.outsideDir, 'ext.pdf');
  const extPdfRes = await fetch(`${base}&path=${encodeURIComponent(extPdfPath)}&external=1`, { headers: f.auth });
  assert.equal(extPdfRes.status, 200);
  assert.equal(extPdfRes.headers.get('content-type'), 'application/pdf');

  // Relative traversal must stay rejected even with external=1.
  const relEscape = await fetch(`${base}&path=${encodeURIComponent('../outside/ext.pdf')}&external=1`, { headers: f.auth });
  assert.ok(relEscape.status >= 400);

  // Active HTML stays refused on /api/v1/project-media.
  const htmlRes = await fetch(`${base}&path=${encodeURIComponent('page.html')}`, { headers: f.auth });
  assert.ok(htmlRes.status >= 400);

  // Symlinks remain refused both directly and via external=1.
  const linkPath = path.join(f.projectDir, 'link.pdf');
  try {
    await fs.symlink(extPdfPath, linkPath);
    const linkRes = await fetch(`${base}&path=${encodeURIComponent('link.pdf')}`, { headers: f.auth });
    assert.ok(linkRes.status >= 400);
    const absLinkExt = await fetch(`${base}&path=${encodeURIComponent(linkPath)}&external=1`, { headers: f.auth });
    assert.ok(absLinkExt.status >= 400);
  } catch {
    // Symlink creation may be restricted in some environments.
  }

  // File URL for external preview works with external=1.
  const extFileUrlRes = await fetch(`${base}&path=${encodeURIComponent(pathToFileURL(extPdfPath).href)}&external=1`, { headers: f.auth });
  assert.equal(extFileUrlRes.status, 200);
});

test('/api/v1/attachments sniffs %PDF- as inline application/pdf and static server serves .mjs/.wasm with worker-src', async (t) => {
  const f = await setupServer(t);
  const imported = await f.rpc('artifacts.import_file', {
    project_id: f.projectId,
    name: 'sample.pdf',
    mime_type: 'application/pdf',
    data_base64: minimalPdf('attachment').toString('base64'),
  });
  const attachRes = await fetch(
    `${f.endpoint}/api/v1/attachments/${encodeURIComponent(imported.id)}?project_id=${encodeURIComponent(f.projectId)}`,
    { headers: f.auth },
  );
  assert.equal(attachRes.status, 200);
  assert.equal(attachRes.headers.get('content-type'), 'application/pdf');
  assert.match(attachRes.headers.get('content-disposition') ?? '', /^inline;/);

  const workerRes = await fetch(`${f.endpoint}/pdf.worker.mjs`, { headers: f.auth });
  assert.equal(workerRes.status, 200);
  assert.equal(workerRes.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const csp = workerRes.headers.get('content-security-policy') ?? '';
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, /'wasm-unsafe-eval'/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);

  const wasmRes = await fetch(`${f.endpoint}/decoder.wasm`, { headers: f.auth });
  assert.equal(wasmRes.status, 200);
  assert.equal(wasmRes.headers.get('content-type'), 'application/wasm');

  for (const [asset, expectedType] of [
    ['test.bcmap', 'application/octet-stream'],
    ['test.pfb', 'application/octet-stream'],
    ['test.ttf', 'font/ttf'],
    ['test.icc', 'application/vnd.iccprofile'],
  ] as const) {
    const assetRes = await fetch(`${f.endpoint}/${asset}`, { headers: f.auth });
    assert.equal(assetRes.status, 200, asset);
    assert.equal(assetRes.headers.get('content-type'), expectedType, asset);
  }
});

test('image and SVG preview container uses definite flex sizing, scoped hit area, and onError fallback', async () => {
  const css = await fs.readFile(
    new URL('../packages/workbench/src/styles-file-viewer.css', import.meta.url),
    'utf8',
  );
  assert.match(css, /\.file-pane-image\s*\{[^}]*display:\s*flex;[^}]*min-height:\s*0;/s);
  assert.match(
    css,
    /\.file-pane-image > button\s*\{[^}]*display:\s*flex;[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*pointer-events:\s*none;[^}]*cursor:\s*default;/s,
  );
  assert.match(css, /\.file-pane-image > button:focus-visible\s*\{[^}]*outline:\s*none;/s);
  assert.match(
    css,
    /\.file-pane-image > button:focus-visible > img\s*\{[^}]*outline:\s*2px solid var\(--persimmon\);/s,
  );
  assert.match(
    css,
    /\.file-pane-image > button > img\s*\{[^}]*width:\s*auto;[^}]*height:\s*auto;[^}]*pointer-events:\s*auto;[^}]*cursor:\s*zoom-in;/s,
  );
  assert.match(css, /\.file-pane-image > button > img\.file-pane-svg-fluid\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;/s);
  assert.doesNotMatch(css, /\.file-pane-svg-img\b/);
  // A descendant selector also disables controls inside the nested StepImageViewer.
  assert.doesNotMatch(css, /\.file-pane-image\s+(?:button|img)\b/);

  const viewerSource = await fs.readFile(
    new URL('../packages/workbench/src/ui-file-viewer.tsx', import.meta.url),
    'utf8',
  );
  const onErrorMatches = viewerSource.match(/onError=\{\(\) => setImgError\(true\)\}/g) ?? [];
  assert.equal(onErrorMatches.length, 3, 'all 3 preview <img> elements must handle onError');
  assert.match(viewerSource, /data-image-error="true"/);
  assert.match(viewerSource, /renderImageFallback\(true\)/);
  assert.match(viewerSource, /svgFluid \? 'file-pane-svg-fluid' : undefined/);
  assert.match(viewerSource, /if \(loadedKeyRef\.current !== requestKey\) \{\s*loadedKeyRef\.current = requestKey;\s*setPreview\(null\);/s);
});

test('svgHasExplicitFixedSize distinguishes fixed-size SVGs from viewBox-only and percentage SVGs', async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const bundle = await esbuild({
    stdin: {
      contents: `export { svgHasExplicitFixedSize } from './packages/workbench/src/ui-file-viewer.tsx';`,
      resolveDir: repoRoot,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    treeShaking: true,
    plugins: [
      {
        name: 'stub-assets-and-pdf',
        setup(b) {
          b.onLoad({ filter: /\.css$/i }, () => ({ contents: '', loader: 'js' }));
          b.onLoad(
            { filter: /\.(mp4|webm|webp|png|jpe?g|gif|svg|woff2?|ttf|ico|avif|bmp|otf)$/i },
            () => ({ contents: 'export default "";', loader: 'js' }),
          );
          b.onResolve({ filter: /^\.\/ui-pdf-viewer\.tsx$/ }, (args) => ({
            path: args.path,
            namespace: 'stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export function PdfViewer() { return null; }',
            loader: 'js',
          }));
        },
      },
    ],
  });
  const code = bundle.outputFiles[0]!.text;
  const mod = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as {
    svgHasExplicitFixedSize: (source: string) => boolean;
  };
  const { svgHasExplicitFixedSize } = mod;

  assert.equal(svgHasExplicitFixedSize('<svg width="24" height="24" viewBox="0 0 24 24"></svg>'), true);
  assert.equal(svgHasExplicitFixedSize('<svg width="48px" height="32px"></svg>'), true);
  assert.equal(svgHasExplicitFixedSize('<svg width="1.5in" height="2in"></svg>'), true);
  assert.equal(svgHasExplicitFixedSize('<?xml version="1.0"?><svg width=\'32\' height=\'32\'/>'), true);
  assert.equal(svgHasExplicitFixedSize('\uFEFF<svg width=24 height=24/>'), true);

  assert.equal(svgHasExplicitFixedSize('<svg viewBox="0 0 100 100"></svg>'), false);
  assert.equal(svgHasExplicitFixedSize('<svg width="100%" height="100%" viewBox="0 0 100 100"></svg>'), false);
  assert.equal(svgHasExplicitFixedSize('<svg width="100" height="100%"></svg>'), false);
  assert.equal(svgHasExplicitFixedSize('<svg width="0" height="24"></svg>'), false);
  assert.equal(svgHasExplicitFixedSize('<svg stroke-width="2" height="24" viewBox="0 0 24 24"></svg>'), false);
  assert.equal(svgHasExplicitFixedSize('<svg width="10em" height="10em"></svg>'), false);
  assert.equal(svgHasExplicitFixedSize('<!-- <svg width="24" height="24"> --><svg viewBox="0 0 24 24"></svg>'), false);
  assert.equal(svgHasExplicitFixedSize('<svg></svg>'), false);
  assert.equal(svgHasExplicitFixedSize(''), false);
});

test('openInFilesPane uses a monotonic nonce helper to avoid same-millisecond collisions', async () => {
  const source = await fs.readFile(
    new URL('../packages/workbench/src/ui-task-browser.tsx', import.meta.url),
    'utf8',
  );
  assert.match(source, /Math\.max\(Date\.now\(\),\s*lastFileTabNonce \+ 1\)/);
  assert.match(source, /const tab=\{\.\.\.ref,nonce:nextFileTabNonce\(\)\};/);
});
