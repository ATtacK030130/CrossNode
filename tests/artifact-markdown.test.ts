import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const { buildHostPreview } = await import(new URL('../plugins/crossnode-artifact/src/host/markdown-images.mjs', import.meta.url).href);
const { validateStaticBody, createSandboxServer } = await import(new URL('../plugins/crossnode-artifact/src/host/sandbox-server.mjs', import.meta.url).href);
const { createCapabilityStore } = await import(new URL('../plugins/crossnode-artifact/src/host/capability.mjs', import.meta.url).href);

const thumbnail = { dataUrl: 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', width: 1, height: 1 };
type Preview = (paths: string[], options: { errors: string[]; thumbnailSide: number }) => (typeof thumbnail | null)[];
const build = (text: string, preview: Preview = () => [thumbnail], panel = false) =>
  buildHostPreview({ type: 'markdown', text }, () => ({ preview }), panel);
const safe = (doc: {html: string; imageManifest: object}) => validateStaticBody(doc.html, 'markdown', doc.imageManifest).ok;
const body = (doc: {html: string}) => doc.html.split('<div class="cn-art-static-root">')[1];

test('independent slot identities, ordered captions and one resource per repeated path', async () => {
  const calls: string[][] = [];
  const doc = await build('![<a>&"](a.png)\n![second](a.png)\nparagraph\n![third](a.png)', paths => {
    calls.push(paths); return [thumbnail];
  });
  assert.deepEqual(calls, [['a.png']]);
  assert.equal(doc.attachments.length, 3);
  assert.equal(body(doc).match(/<figure>/g)?.length, 3);
  assert.match(body(doc), /cn-md-grid.*<figcaption>&lt;a&gt;&amp;&quot;<\/figcaption>.*second/);
  assert.match(body(doc), /<p>paragraph<\/p>\n<div class="cn-md-single">/);
  assert.doesNotMatch(body(doc), /a\.png|<p><figure/);
  assert.ok(safe(doc));
});

test('only image-only blocks group; inline images stay in paragraphs, lists, tables and headings', async () => {
  const doc = await build(['![a](a.png) ![b](b.png)', '## title', '![c](c.png)', '- ![d](d.png)',
    '![e](e.png)', 'prefix ![f](f.png) suffix', 'a|b', '--|--', '![g](g.png)|text'].join('\n'));
  assert.equal(body(doc).match(/cn-md-grid/g)?.length, 1);
  assert.equal(body(doc).match(/cn-md-single/g)?.length, 2);
  assert.match(body(doc), /<p>prefix <span class="cn-md-inline"><img .*?suffix<\/p>/);
  assert.match(body(doc), /<td><span class="cn-md-inline"><img /);
  assert.doesNotMatch(body(doc), /<(p|li|td)>[^<]*<figure/);
  assert.ok(safe(doc));
});

test('a picture in a table heading cannot move or merge neighbouring figures', async () => {
  const doc=await build('![first](a.png)\n![header](b.png) | two\n---|---\n1|2\n![last](c.png)');
  assert.match(body(doc), /first[\s\S]*<table>.*header.*<\/table>[\s\S]*last/);
  assert.doesNotMatch(body(doc), /cn-md-grid/);
  assert.ok(safe(doc));
});

test('literal and unmatched slot lookalikes cannot claim an image or swallow surrounding text', async () => {
  const doc = await build('left\0IMG0\0right\n`![x](a.png)`\n```\n\0slot:0b\0\n```\n![real](ok.png)\nend\0slot:55b\0');
  assert.equal(doc.attachments.length, 1);
  assert.equal(body(doc).match(/<img /g)?.length, 1);
  assert.match(body(doc), /left.*IMG0.*right/);
  assert.match(body(doc), /slot:0b.*<\/code>/);
  assert.match(body(doc), /end.*slot:55b/);
  assert.ok(safe(doc));
});

test('a missing file, decoder exception and invalid data do not suppress neighbours', async () => {
  const doc = await build(['a','b','c','d','e'].map(x=>'!['+x+']('+x+'.png)').join('\n'), ([p], opts) => {
    if (p==='b.png') throw Error('private details');
    if (p==='c.png') { opts.errors.push('not_found'); return [null]; }
    if (p==='d.png') return [{...thumbnail,dataUrl:'file:///test'}];
    return [thumbnail];
  });
  assert.equal(body(doc).match(/<img /g)?.length, 2);
  assert.match(body(doc), /预览服务不可用.*未找到图片.*图片格式不支持/);
  assert.doesNotMatch(body(doc), /private details|file:/);
  assert.ok(safe(doc));
});

test('320px retry before byte-budget overflow; every repeated data URL is charged and all attachments survive', async () => {
  const sides: number[] = [];
  const service: Preview = (_, {thumbnailSide:s}) => {
    sides.push(s);
    return [{...thumbnail, dataUrl:'data:image/webp;base64,UklGR' + 'A'.repeat(s===320 ? 74003 : 140003)}];
  };
  const source = '![sample](a.png)\n';
  const fits = await build(source.repeat(30),service);
  assert.deepEqual(sides, [480,320]);
  assert.equal(fits.deferred,0);
  const middle = await build(source.repeat(10), (_, {thumbnailSide:s}) =>
    [{...thumbnail, width:s, dataUrl:'data:image/webp;base64,UklGR' + 'A'.repeat(s===960 ? 330003 : 110003)}],true);
  assert.equal(middle.deferred,0);
  assert.match(body(middle), /width="480"/);
  const large = await build(source.repeat(52),service,true);
  assert.deepEqual(sides, [480,320,960,480,320]);
  assert.equal(large.attachments.length,52);
  assert.ok(large.deferred>0 && large.deferred<52);
  assert.equal(body(large).match(/<img /g)?.length,52-large.deferred);
  assert.match(body(large),/图 52 · 请在上方图库查看/);
  assert.ok(safe(large));
});

test('intrinsic dimensions survive wide and tall thumbnails with both axes bounded', async () => {
  const doc=await build('![a](a.png)\n![b](b.png)', ([p]) => [{...thumbnail,
    width:p==='a.png'?480:1, height:p==='a.png'?1:480}]);
  assert.match(body(doc),/width="480" height="1"/);
  assert.match(body(doc),/width="1" height="480"/);
  assert.match(doc.html,/object-fit:contain; width:100%; height:auto; max-height:/);
  assert.ok(safe(doc));
});

test('untrusted URL schemes and user HTML cannot confer image or script permission', async () => {
  const text = ['![]('+thumbnail.dataUrl+')','![](https://invalid.test/a.png)','![](file:///a.png)',
    '<img src="'+thumbnail.dataUrl+'"><script>bad()</script>', '![real](a.png)'].join('\n');
  const doc = await build(text);
  assert.equal(doc.attachments.length,1);
  assert.equal(body(doc).match(/<img /g)?.length,1);
  assert.doesNotMatch(body(doc),/<script>/);
  assert.ok(safe(doc));
  for (const raw of [doc.html+'<script>bad()</script>',doc.html.replace('<img ','<img onerror="1" '),
    doc.html.replace('data:image/webp','data:image/svg+xml'),doc.html.replace('UklGR','UklGRX')]) {
    assert.equal(validateStaticBody(raw,'markdown',doc.imageManifest).ok,false);
  }
  assert.equal(validateStaticBody(doc.html,'html',doc.imageManifest).ok,false);
  assert.equal(validateStaticBody(doc.html,'markdown',{}).ok,false);
  assert.equal(validateStaticBody(doc.html).ok,false);
});

test('real inline and panel responses scope data to trusted Markdown, retaining sandbox, no script and no network', async t => {
  const workbenchOrigin = 'http://127.0.0.1:12345';
  const store = createCapabilityStore();
  const server = createSandboxServer({allowedWorkbenchOrigins:[workbenchOrigin], capabilityStore:store});
  const origin = await server.start();
  t.after(()=>server.stop());
  const doc = await build('![image](a.png)');
  const contentBytes = Buffer.from('![image](a.png)');
  const base = {workbenchOrigin, contentBytes, sha256:createHash('sha256').update(contentBytes).digest('hex'),
    type:'markdown', staticHtml:doc.html, imageManifest:doc.imageManifest };
  const request = async (url: string) => {
    const res=await fetch(url,{headers:{'Sec-Fetch-Dest':'iframe'}});
    assert.equal(res.status,200);
    return [res.headers.get('content-security-policy') ?? '',await res.text()];
  };
  for (const [extra,allowed] of [[{},true],[{imageManifest:null},false],[{type:'html'},false],
    [{staticHtml:'<p>text</p>'},false],[{staticHtml:'<img src="'+thumbnail.dataUrl+'">'},false]] as const) {
    const session={...base,...extra};
    const inline=store.issueInlinePreview(session);
    const panel=store.issuePreviewSession(session);
    const shell=store.consumeShellToken(panel.shellToken);
    for (const url of [server.buildInlineUrl(inline.inlineToken),origin+'/frame/'+shell.frameToken]) {
      const [csp,html]=await request(url);
      assert.match(csp,/^sandbox;/);
      assert.match(csp,/script-src 'none'/);
      assert.match(csp,/connect-src 'none'/);
      assert.doesNotMatch(csp,/allow-scripts|allow-same-origin|img-src [^;]*https/);
      assert.match(csp,allowed?/img-src data:;/:/img-src 'none';/);
      assert.equal(html.includes('<img src='),allowed);
    }
  }
});
