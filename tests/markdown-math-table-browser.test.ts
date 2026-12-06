import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

async function buildMarkdownHarness() {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const entry = `
    import 'temml/dist/Temml-Local.css';
    import '${src}/styles.css';
    import '${src}/styles-theme.css';
    import '${src}/styles-chat.css';
    import '${src}/styles-redesign.css';
    import { createRoot } from 'react-dom/client';
    import { Markdown } from '${src}/ui-markdown.tsx';

    const sample = ${JSON.stringify(
      [
        '### 公式与表格回归检查',
        '',
        '1. 目标类先验均值 $\\bar{\\text{lg}}_{\\text{pool}}$ 乘上 `(1 - a)`。',
        '2. 池均值对齐融合（Mean-Matched `Bayes-KME`）：$\\tilde{\\ell}(x) = \\bar{\\text{lg}}_{\\text{pool}} + \\text{scale}\\cdot(\\ell^{\\text{KME}}(x) - \\bar{\\ell}^{\\text{KME}}_{\\text{pool}})$，保证 $\\mathbb{E}_P[\\text{out}] \\equiv \\bar{\\text{lg}}_{\\text{pool}}$（先验漂移严格为 0）。',
        '3. 贝叶斯对数先验（$\\log \\hat{\\pi}_{\\text{pool}}$），价格 $5-$10 不误伤，路径 $HOME/$USER 不误伤。',
        '',
        '$$',
        '\\begin{aligned}',
        '\\tilde{\\ell}(x) &= \\bar{\\text{lg}}_{\\text{pool}} + \\text{scale}\\cdot\\left(\\ell^{\\text{KME}}(x) - \\bar{\\ell}^{\\text{KME}}_{\\text{pool}}\\right) \\\\',
        '\\mathbb{E}_P[\\tilde{\\ell}(x)] &= \\bar{\\text{lg}}_{\\text{pool}}',
        '\\end{aligned}',
        '$$',
        '',
        '#### 宽表（多列消融实验）',
        '',
        '| 方法 / 消融项 | DFER Pure Visual (WAR / UAR / F1) | Classroom H2U / U2H | Cross-Domain Avg (Delta) | Cls Detail |',
        '| --- | --- | --- | --- | --- |',
        '| Density (LinKME) | 69.10 / 77.90 / 56.15 | 68.58 / 78.15 | 47.46 / 52.81 / 46.68 (`+0.00`) | Cls Base |',
        '| `L00-3: w/o Moment Calib` | 69.06 / 77.88 / 56.12 | 68.54 / 78.11 | 47.25 / 52.60 / 46.47 (`-0.21`) | Cls -0.21 |',
        '| `L00-4: w/o 36-Shot LOO Gate` | 69.00 / 77.85 / 56.10 | 68.48 / 78.12 | 47.45 / 52.88 / 46.64 (`-0.50`) | Cls -0.50 |',
        '| `L00-5: w/o Prob-Space Norm` | 69.12 / 77.89 / 56.14 | 68.60 / 78.15 | 47.47 / 52.80 / 46.63 (`-0.03`) | Cls -0.03 |',
        '',
        '#### 含 `<br>` 换行的路线表',
        '',
        '| 路线 | 核心改动（为什么能破天花板） | 预期双任务幅度 | `server2` 成本 |',
        '| --- | --- | --- | --- |',
        '| **路线 1：解耦 `Block-CORAL` 锚点增强 + GPU 轻量多流特征适配器（推荐先试）** | ① `REPORT_CEILING_PROBE.md` 曾测出零标签 `Block-CORAL`（v7f2）在 `ferv_to_dfew` 单项暴涨 **+5.77 pp**（50.37→56.14），立刻吃下这部分红利。<br>② 在 RTX 3090 上对缓存特征训轻量 **Residual Metric Adapter**，拉伸情感判别维度。 | **DFER +1.0 ~ +2.5 pp <br>Classroom +1.5 ~ +3.5 pp** | **极快（~3 分钟快筛，零视频重抽）** |',
        '| **路线 2：通用精细 Facial AU + VLM 情感语义流** | 抽一套真正跨 7 类表情与 3 类课堂通用的精细 AU / 视觉-语言情感语义特征。 | **DFER +1.0 ~ +2.5 pp <br>Classroom +3.0 ~ +6.0 pp** | **中等（需抽特征，~30–60 分钟）** |',
        '',
        '错误公式兜底：$\\frac{1}{$',
      ].join('\n'),
    )};

    const streamingSample = '$$\\n\\\\sum_{i=1}^n x_i';

    createRoot(document.getElementById('root')!).render(
      <div className="chat-page" style={{ background: 'var(--bg)', minHeight: '100vh', padding: '24px' }}>
        <div className="chat-column" style={{ margin: '0 auto' }}>
          <div className="msg-agent" data-main-reply>
            <Markdown text={sample} />
          </div>
          <div className="msg-agent" data-streaming-reply>
            <Markdown text={streamingSample} streaming />
          </div>
        </div>
      </div>,
    );
  `;

  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: entry },
    bundle: true,
    write: false,
    splitting: true,
    outdir: 'memory',
    chunkNames: 'chunks/[name]-[hash]',
    assetNames: 'assets/[name]-[hash]',
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    loader: {
      '.woff': 'file',
      '.woff2': 'file',
      '.png': 'empty',
      '.jpg': 'empty',
      '.webp': 'empty',
      '.svg': 'empty',
      '.mp4': 'empty',
    },
  });

  const files = new Map<string, Uint8Array>();
  for (const file of result.outputFiles) {
    const rel = path.relative(path.resolve('memory'), file.path).replaceAll('\\', '/');
    files.set(rel, file.contents);
  }
  return files;
}

test(
  'Markdown renders Temml MathML under strict CSP, parses <br>, and keeps table columns readable',
  { timeout: 60000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;

    const assets = await buildMarkdownHarness();
    const mime: Record<string, string> = {
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
    };

    const server = createServer((req, res) => {
      const styleNonce = randomBytes(18).toString('base64');
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'none'; script-src 'self'; style-src 'self' 'nonce-${styleNonce}'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
      );
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(1);
      if (pathname === 'favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (!pathname) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="/stdin.css"></head><body><div id="root"></div><script type="module" src="/stdin.js"></script></body></html>`,
        );
        return;
      }
      const data = assets.get(pathname);
      if (!data) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(pathname)] ?? 'application/octet-stream' });
      res.end(data);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    t.after(() => server.close());
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/`;

    const page = await browser.newPage({ viewport: { width: 920, height: 1100 } });
    const cspViolations: string[] = [];
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    await page.addInitScript(() => {
      (window as unknown as { __csp: string[] }).__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        (window as unknown as { __csp: string[] }).__csp.push(
          `${e.violatedDirective}: ${e.blockedURI || e.sample || ''}`,
        );
      });
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForSelector('.md math', { timeout: 10000 });
    await page.waitForTimeout(150);

    const report = await page.evaluate(() => {
      const maths = Array.from(document.querySelectorAll('.md math'));
      const mathSummary = maths.map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          ns: el.namespaceURI,
          display: el.getAttribute('display') ?? 'inline',
          width: rect.width,
          height: rect.height,
        };
      });

      const listEmCount = document.querySelectorAll('[data-main-reply] .md ol em').length;
      const bodyText = document.querySelector('[data-main-reply] .md')?.textContent ?? '';
      const tables = Array.from(document.querySelectorAll('[data-main-reply] .md-table'));
      const chatColumnWidth = document.querySelector('.chat-column')!.getBoundingClientRect().width;
      const fallbackEl = document.querySelector('[data-main-reply] .md-math-fallback');
      const liveEl = document.querySelector('[data-streaming-reply] .md-math-live');

      // Table 1 (wide benchmark table): check first column width is not crushed
      const table1FirstColWidths = Array.from(tables[0].querySelectorAll('tbody tr td:first-child')).map(
        (td) => td.getBoundingClientRect().width,
      );
      const table1ColWidths = Array.from(tables[0].querySelectorAll('thead th')).map((th) =>
        Math.round(th.getBoundingClientRect().width),
      );
      const table1FirstCodeRects = Array.from(tables[0].querySelectorAll('tbody tr td:first-child code')).map((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return { text: el.textContent, width: el.getBoundingClientRect().width, lines: range.getClientRects().length };
      });

      // Table 2 (<br> table): check <br> count, no literal '<br>', balanced columns, and 'Classroom' stays on one line
      const table2ColWidths = Array.from(tables[1].querySelectorAll('thead th')).map((th) =>
        Math.round(th.getBoundingClientRect().width),
      );
      const table2Brs = tables[1].querySelectorAll('br').length;
      const table2Text = tables[1].textContent ?? '';
      const classroomSplits: number[] = [];
      const walker = document.createTreeWalker(tables[1], NodeFilter.SHOW_TEXT);
      let cur: Node | null;
      while ((cur = walker.nextNode())) {
        const text = cur.textContent ?? '';
        const idx = text.indexOf('Classroom');
        if (idx >= 0) {
          const range = document.createRange();
          range.setStart(cur, idx);
          range.setEnd(cur, idx + 'Classroom'.length);
          classroomSplits.push(range.getClientRects().length);
        }
      }

      // Verify dark-mode color inheritance on <math>
      document.documentElement.dataset.theme = 'dark';
      const darkMdColor = getComputedStyle(document.querySelector('[data-main-reply] .md')!).color;
      const darkMathColor = getComputedStyle(maths[0]).color;
      document.documentElement.dataset.theme = 'light';

      return {
        csp: (window as unknown as { __csp: string[] }).__csp,
        mathSummary,
        listEmCount,
        chatColumnWidth,
        hasCurrencyText: bodyText.includes('$5-$10') && bodyText.includes('$HOME/$USER'),
        hasRawLatexLeak: bodyText.includes('\\bar{\\text{lg}}') || bodyText.includes('\\tilde{\\ell}'),
        fallbackText: fallbackEl?.textContent ?? null,
        fallbackTitle: fallbackEl?.getAttribute('title') ?? null,
        hasLiveMathBlock: Boolean(liveEl),
        table1ColWidths,
        table1FirstColWidths,
        table1FirstCodeRects,
        table1WrapWidth: tables[0].getBoundingClientRect().width,
        table1Scrollable: tables[0].scrollWidth >= tables[0].clientWidth,
        table2ColWidths,
        table2WrapClientW: tables[1].clientWidth,
        table2WrapScrollW: tables[1].scrollWidth,
        table2Brs,
        table2HasLiteralBr: table2Text.includes('<br'),
        classroomSplits,
        darkMdColor,
        darkMathColor,
      };
    });

    if (process.env.CROSSNODE_MATH_SHOT) {
      await page.screenshot({ path: process.env.CROSSNODE_MATH_SHOT, fullPage: true });
    }

    cspViolations.push(...report.csp);
    assert.deepEqual(cspViolations, [], `unexpected CSP violations: ${cspViolations.join('; ')}`);
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);

    assert.equal(report.mathSummary.length, 5, '4 inline + 1 display MathML formulas rendered');
    for (const item of report.mathSummary) {
      assert.equal(item.ns, 'http://www.w3.org/1998/Math/MathML');
      assert.ok(item.width > 12 && item.height > 10, `math element has visible box: ${JSON.stringify(item)}`);
    }
    assert.equal(report.listEmCount, 0, 'no underscores inside formulas eaten into <em>');
    assert.equal(report.hasCurrencyText, true, 'currency and shell variables preserved');
    assert.equal(report.hasRawLatexLeak, false, 'no raw LaTeX leaked');
    assert.equal(report.fallbackText, '$\\frac{1}{$', 'invalid LaTeX falls back cleanly to raw source');
    assert.ok(report.fallbackTitle && report.fallbackTitle.length > 0, 'invalid LaTeX carries parse error tooltip');
    assert.equal(report.hasLiveMathBlock, true, 'streaming unclosed $$ renders live formula block');
    assert.equal(report.darkMathColor, report.darkMdColor, 'MathML inherits dark theme foreground color');

    // Table 1: first column is comfortably wide (not crushed to ~24px) and wrapper stays bounded in chat column
    assert.ok(report.table1WrapWidth <= report.chatColumnWidth + 1);
    for (const width of report.table1FirstColWidths) {
      assert.ok(width >= 110, `expected first column width >= 110px, got ${width}`);
    }
    for (const code of report.table1FirstCodeRects) {
      assert.ok(code.lines <= 3, `expected code label <= 3 lines, got ${JSON.stringify(code)}`);
    }

    // Table 2: fits comfortably inside desktop chat column, <br> parsed cleanly, 'Classroom' never splits mid-word
    assert.ok(
      report.table2WrapScrollW <= report.table2WrapClientW + 2,
      `expected 4-column table to fit without horizontal scroll (${report.table2WrapScrollW} vs ${report.table2WrapClientW}), cols=${JSON.stringify(report.table2ColWidths)}`,
    );
    assert.ok(report.table2ColWidths[1] >= 220, `expected prose column >= 220px, got ${JSON.stringify(report.table2ColWidths)}`);
    assert.equal(report.table2Brs, 3, 'expected 3 <br> elements in table 2');
    assert.equal(report.table2HasLiteralBr, false, 'no literal <br> text should remain');
    assert.ok(report.classroomSplits.length >= 2);
    for (const lineCount of report.classroomSplits) {
      assert.equal(lineCount, 1, 'Classroom must not break mid-word across lines');
    }

    // Narrow mobile viewport (460px): wide tables keep readable column widths and scroll horizontally inside .md-table
    await page.setViewportSize({ width: 460, height: 900 });
    await page.waitForTimeout(80);
    const narrow = await page.evaluate(() => {
      const colW = document.querySelector('.chat-column')!.getBoundingClientRect().width;
      const t1 = document.querySelectorAll('[data-main-reply] .md-table')[0];
      const t1FirstTd = t1.querySelector('tbody tr td:first-child')!.getBoundingClientRect().width;
      return { colW, t1WrapW: t1.getBoundingClientRect().width, t1ScrollW: t1.scrollWidth, t1ClientW: t1.clientWidth, t1FirstTd };
    });
    assert.ok(narrow.t1WrapW <= narrow.colW + 1, 'narrow viewport table stays contained in chat column');
    assert.ok(narrow.t1ScrollW > narrow.t1ClientW, 'wide table scrolls horizontally on narrow viewport');
    assert.ok(narrow.t1FirstTd >= 110, `first column stays readable on narrow viewport, got ${narrow.t1FirstTd}`);
  },
);
