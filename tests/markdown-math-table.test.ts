import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { parseInline, parseMarkdown, type Block, type Inline } from '../packages/workbench/src/lib-markdown.ts';
import { loadTemml, renderMathWithTemml, temmlNodeToReact } from '../packages/workbench/src/lib-math.ts';

function collectInlineTypes(nodes: Inline[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    out.push(node.t);
    if ('c' in node) out.push(...collectInlineTypes(node.c));
  }
  return out;
}

function collectElementTags(node: ReactNode, out: string[] = []): string[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElementTags(child, out);
    return out;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<{ children?: ReactNode }>;
    if (typeof el.type === 'string') out.push(el.type);
    collectElementTags(el.props.children, out);
  }
  return out;
}

test('inline math parses LaTeX subscripts without eating underscores as emphasis', () => {
  const line =
    '1. 池均值对齐融合（Mean-Matched `Bayes-KME`）：' +
    '$\\tilde{\\ell}(x) = \\bar{\\text{lg}}_{\\text{pool}} + \\text{scale}\\cdot(\\ell^{\\text{KME}}(x) - \\bar{\\ell}^{\\text{KME}}_{\\text{pool}})$' +
    '，保证 $\\mathbb{E}_P[\\text{out}] \\equiv \\bar{\\text{lg}}_{\\text{pool}}$（先验漂移严格为 0）。';

  const nodes = parseInline(line);
  const types = collectInlineTypes(nodes);
  assert.equal(types.includes('em'), false, 'underscores inside math must not become <em>');

  const mathNodes = nodes.filter((n): n is Extract<Inline, { t: 'math' }> => n.t === 'math');
  assert.equal(mathNodes.length, 2);
  assert.equal(
    mathNodes[0].v,
    '\\tilde{\\ell}(x) = \\bar{\\text{lg}}_{\\text{pool}} + \\text{scale}\\cdot(\\ell^{\\text{KME}}(x) - \\bar{\\ell}^{\\text{KME}}_{\\text{pool}})',
  );
  assert.equal(mathNodes[0].display, false);
  assert.equal(mathNodes[1].v, '\\mathbb{E}_P[\\text{out}] \\equiv \\bar{\\text{lg}}_{\\text{pool}}');
  assert.equal(mathNodes[1].display, false);
});

test('inline math supports parentheses/brackets delimiters, escaped LaTeX punctuation, and surrounding punctuation', () => {
  const nodes = parseInline(
    '贝叶斯对数先验（$\\log \\hat{\\pi}_{\\text{pool}}$），集合 \\(a \\in \\{1, 2\\} \\, b\\) 与 \\[E = mc^2\\]。',
  );
  const mathNodes = nodes.filter((n): n is Extract<Inline, { t: 'math' }> => n.t === 'math');
  assert.equal(mathNodes.length, 3);
  assert.equal(mathNodes[0].v, '\\log \\hat{\\pi}_{\\text{pool}}');
  assert.equal(mathNodes[0].display, false);
  assert.equal(mathNodes[1].v, 'a \\in \\{1, 2\\} \\, b');
  assert.equal(mathNodes[1].display, false);
  assert.equal(mathNodes[2].v, 'E = mc^2');
  assert.equal(mathNodes[2].display, true);
});

test('inline math protects currency, shell variables, escaped dollars, and inline code from false positives', () => {
  const plainCases = [
    'Costs $5 and $10 total.',
    'Range is $100-$200 per month.',
    'Shell path $HOME/$USER or $PATH:$HOME.',
    'Price is \\$5 and \\$10.',
    'Inline code `$x + y$` stays code.',
  ];
  for (const sample of plainCases) {
    const nodes = parseInline(sample);
    assert.equal(
      nodes.some((n) => n.t === 'math'),
      false,
      `should not treat as math: ${sample}`,
    );
  }

  // Currency earlier in the same sentence must not swallow a real formula later in the sentence.
  const mixed = parseInline('Price is $5, so we compute $x_1 + x_2$.');
  const mathNodes = mixed.filter((n): n is Extract<Inline, { t: 'math' }> => n.t === 'math');
  assert.equal(mathNodes.length, 1);
  assert.equal(mathNodes[0].v, 'x_1 + x_2');
});

test('emphasis and strong delimiters skip math spans containing * or _', () => {
  const nodes = parseInline('**加权 $a^* + b^*$ 与 $\\alpha_1 + \\beta_2$ 结论**');
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].t, 'strong');
  if (nodes[0].t === 'strong') {
    const maths = nodes[0].c.filter((n): n is Extract<Inline, { t: 'math' }> => n.t === 'math');
    assert.equal(maths.length, 2);
    assert.equal(maths[0].v, 'a^* + b^*');
    assert.equal(maths[1].v, '\\alpha_1 + \\beta_2');
  }
});

test('display math blocks parse $$, \\[...\\], ```math fences, and streaming unclosed fences', () => {
  const doc = [
    '前文段落',
    '$$',
    '\\begin{aligned}',
    'y &= \\frac{1}{n} \\sum_{i=1}^n x_i \\\\',
    'z &= \\sqrt{y}',
    '\\end{aligned}',
    '$$',
    '\\[ E = mc^2 \\]',
    '```math',
    '\\hat{\\theta} = \\arg\\min_\\theta L(\\theta)',
    '```',
    '```latex',
    '\\documentclass{article}',
    '```',
    '$$',
    '\\sum_{k=1}^{N} a_k',
  ].join('\n');

  const blocks = parseMarkdown(doc);
  assert.deepEqual(
    blocks.map((b: Block) => b.t),
    ['para', 'math', 'math', 'math', 'code', 'math'],
  );
  assert.equal(blocks[1].t === 'math' && blocks[1].open, false);
  assert.equal(blocks[1].t === 'math' && blocks[1].text.includes('\\\\'), true);
  assert.equal(blocks[2].t === 'math' && blocks[2].text, 'E = mc^2');
  assert.equal(blocks[3].t === 'math' && blocks[3].text, '\\hat{\\theta} = \\arg\\min_\\theta L(\\theta)');
  assert.equal(blocks[4].t === 'code' && blocks[4].lang, 'latex');
  assert.equal(blocks[5].t === 'math' && blocks[5].open, true);
  assert.equal(blocks[5].t === 'math' && blocks[5].text, '\\sum_{k=1}^{N} a_k');

  // Prose starting with $$ (shell PID) without a closing $$ remains a paragraph.
  const shellBlocks = parseMarkdown('$$ is the current shell PID');
  assert.equal(shellBlocks.length, 1);
  assert.equal(shellBlocks[0].t, 'para');
});

test('tables preserve pipes inside math spans and parse <br> tags cleanly', () => {
  const md = [
    '| 指标 | 公式 | 预期双任务幅度 |',
    '| --- | --- | --- |',
    '| 条件概率 | $P(y|x) = \\|x\\|$ | **DFER +1.0 ~ +2.5 pp <br>Classroom +1.5 ~ +3.5 pp** |',
    '| 换行变体 | `$a|b$` | 第一行<br/>第二行<BR />第三行 `<br>` |',
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].t, 'table');
  if (blocks[0].t !== 'table') return;

  assert.equal(blocks[0].head.length, 3);
  assert.equal(blocks[0].rows.length, 2);

  // Row 0, col 1: math with | and \| did not split the row
  const mathCell = blocks[0].rows[0][1];
  assert.equal(mathCell.length, 1);
  assert.equal(mathCell[0].t, 'math');
  if (mathCell[0].t === 'math') {
    assert.equal(mathCell[0].v, 'P(y|x) = \\|x\\|');
  }

  // Row 0, col 2: <br> inside <strong> became { t: 'br' }
  const boldBrCell = blocks[0].rows[0][2];
  assert.equal(boldBrCell.length, 1);
  assert.equal(boldBrCell[0].t, 'strong');
  if (boldBrCell[0].t === 'strong') {
    assert.deepEqual(boldBrCell[0].c, [
      { t: 'text', v: 'DFER +1.0 ~ +2.5 pp' },
      { t: 'br' },
      { t: 'text', v: 'Classroom +1.5 ~ +3.5 pp' },
    ]);
  }

  // Row 1, col 2: <br/> and <BR /> parsed, while `<br>` inside inline code stays code
  const variantsCell = blocks[0].rows[1][2];
  assert.deepEqual(variantsCell, [
    { t: 'text', v: '第一行' },
    { t: 'br' },
    { t: 'text', v: '第二行' },
    { t: 'br' },
    { t: 'text', v: '第三行 ' },
    { t: 'code', v: '<br>' },
  ]);
});

test('Temml AST to React conversion produces safe MathML JSX with normalized CSSOM styles', async () => {
  const temml = await loadTemml();
  const inline = renderMathWithTemml(
    temml,
    '\\tilde{\\ell}(x) = \\bar{\\text{lg}}_{\\text{pool}} + \\text{scale}\\cdot(\\ell^{\\text{KME}}(x) - \\bar{\\ell}^{\\text{KME}}_{\\text{pool}})',
    false,
  );
  assert.equal(inline.ok, true);
  if (inline.ok) {
    const tags = collectElementTags(inline.node);
    assert.equal(tags[0], 'math');
    assert.ok(tags.includes('msub'));
    assert.ok(tags.includes('mover'));
    assert.ok(tags.includes('mtext'));
  }

  // Hyphenated style keys from Temml (e.g. math-depth) normalize to camelCase for React CSSOM.
  const under = renderMathWithTemml(temml, '\\underline{x} + \\underbrace{a + b}_{n}', false);
  assert.equal(under.ok, true);
  const customNormalized = temmlNodeToReact({
    type: 'mo',
    style: { 'math-depth': 0, paddingLeft: '0.2em' },
    attributes: { stretchy: 'false', onclick: 'alert(1)', href: 'javascript:alert(1)' },
    children: [{ text: '‾' }],
  }) as ReactElement<{ style?: Record<string, unknown>; onclick?: unknown; href?: unknown }>;
  assert.equal(customNormalized.type, 'mo');
  assert.equal(customNormalized.props.style?.mathDepth, 0);
  assert.equal('math-depth' in (customNormalized.props.style ?? {}), false);
  assert.equal(customNormalized.props.onclick, undefined);
  assert.equal(customNormalized.props.href, undefined);

  // Embedded Img nodes are dropped and AnchorNodes become inert spans.
  assert.equal(temmlNodeToReact({ src: 'https://evil.example/x.png' }), null);
  const inertAnchor = temmlNodeToReact({
    href: '#eq1',
    classes: ['tml-ref'],
    children: [{ text: '(1)' }],
  }) as ReactElement<{ href?: unknown }>;
  assert.equal(inertAnchor.type, 'span');
  assert.equal(inertAnchor.props.href, undefined);

  // Invalid LaTeX returns a clean error result instead of throwing.
  const bad = renderMathWithTemml(temml, '\\frac{1}{', false);
  assert.equal(bad.ok, false);
});
