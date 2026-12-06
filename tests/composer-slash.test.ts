import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeComposerSlash,
  buildStagedSlashSegments,
  formatNativeSlashPayload,
  parseSentSlashCommand,
  slashCommandAcceptsArgs,
  slashMatchesCommand,
  type SlashCommandDescriptor,
} from '../packages/workbench/src/lib-composer-slash.ts';
import type { ComposerSegment } from '../packages/workbench/src/lib-quote.ts';

const commands: SlashCommandDescriptor[] = [
  { name: 'plan', acceptsArgument: true },
  { name: 'boost', acceptsArgument: true, stageArgument: true, nativeInput: true },
  { name: 'btw', acceptsArgument: true, requiresArgument: true },
  { name: 'compact' },
  { name: 'new', aliases: ['clear'] },
];

test('leading slash before existing CJK or English text matches in prefix mode at caret', () => {
  const cjk = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/再详细给我剖析一下',
    legacyQuotes: [],
    selection: { start: 1, end: 1 },
    commands,
  });
  assert.equal(cjk.matched, true);
  assert.equal(cjk.chipActive, false);
  assert.equal(cjk.matchMode, 'prefix');
  assert.equal(cjk.query, '');
  assert.equal(cjk.exactFilter, false);
  assert.equal(cjk.hasTrailingContent, true);
  assert.equal(cjk.restText, '再详细给我剖析一下');

  const cjkFiltered = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/pl再详细给我剖析一下',
    legacyQuotes: [],
    selection: { start: 3, end: 3 },
    commands,
  });
  assert.equal(cjkFiltered.matched, true);
  assert.equal(cjkFiltered.query, 'pl');
  assert.equal(cjkFiltered.exactFilter, false);
  assert.equal(cjkFiltered.restText, '再详细给我剖析一下');

  const english = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plrefactor auth',
    legacyQuotes: [],
    selection: { start: 3, end: 3 },
    commands,
  });
  assert.equal(english.matched, true);
  assert.equal(english.query, 'pl');
  assert.equal(english.restText, 'refactor auth');
  assert.equal(english.exactFilter, false);
});

test('typing / before a sentence starting with a command name does not prematurely hijack it into a chip', () => {
  const beforePlanWord = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan the migration carefully',
    legacyQuotes: [],
    selection: { start: 1, end: 1 },
    commands,
  });
  assert.equal(beforePlanWord.chipActive, false);
  assert.equal(beforePlanWord.matched, true);
  assert.equal(beforePlanWord.matchMode, 'prefix');
  assert.equal(beforePlanWord.query, '');
  assert.equal(beforePlanWord.restText, 'plan the migration carefully');

  // Once caret is at/after `/plan `, chip mode activates normally.
  const asChip = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan the migration carefully',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands,
  });
  assert.equal(asChip.chipActive, true);
  assert.equal(asChip.chipCommand?.name, 'plan');
  assert.equal(asChip.chipArgsText, 'the migration carefully');
  assert.equal(asChip.args, 'the migration carefully');
});

test('leading slash before inline quotes opens popup and stages chip without losing quotes', () => {
  const q1 = { id: 'q1', text: '非 self 的内置子 Agent 默认 mcpServers: []' };
  const q2 = { id: 'q2', text: 'Crossnode 这边的错位在于：即使用户真实项目有 Git' };
  const baseQuotes: ComposerSegment[] = [
    { type: 'quote', quote: q1 },
    { type: 'text', text: ' 再详细给我剖析一下这部分内容；\n' },
    { type: 'quote', quote: q2 },
    { type: 'text', text: ' 这部分有办法解决么' },
  ];

  // Typed `/` (or `/ `) before inline quotes
  for (const [prefix, caret] of [
    ['/', 1],
    ['/ ', 2],
  ] as const) {
    const state = analyzeComposerSlash({
      useRichQuotes: true,
      segments: [{ type: 'text', text: prefix }, ...baseQuotes],
      text: '',
      legacyQuotes: [],
      selection: { start: caret, end: caret },
      commands,
    });
    assert.equal(state.matched, true);
    assert.equal(state.chipActive, false);
    assert.equal(state.query, '');
    assert.equal(state.exactFilter, false);
    assert.equal(state.hasTrailingContent, true);
    assert.equal(state.hasTrailingQuotes, true);
    assert.equal(state.restSegments.length, 4);
  }

  // Moving caret into the trailing body after `/ ` closes the popup instead of staying stuck open
  const movedIntoBody = analyzeComposerSlash({
    useRichQuotes: true,
    segments: [{ type: 'text', text: '/ ' }, ...baseQuotes],
    text: '',
    legacyQuotes: [],
    selection: { start: 8, end: 8 },
    commands,
  });
  assert.equal(movedIntoBody.matched, false);

  // Staging `/plan ` preserves both quote segments intact and activates chip mode
  const staged = buildStagedSlashSegments('plan', baseQuotes);
  const chipState = analyzeComposerSlash({
    useRichQuotes: true,
    segments: staged,
    text: '',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands,
  });
  assert.equal(chipState.chipActive, true);
  assert.equal(chipState.chipCommand?.name, 'plan');
  assert.equal(chipState.chipSegments.length, 4);
  assert.equal(chipState.hasTrailingQuotes, true);
  assert.match(chipState.args, /^> 非 self 的内置子 Agent/);
  assert.match(chipState.args, /> Crossnode 这边的错位在于/);
  assert.match(chipState.args, /这部分有办法解决么$/);

  // Native slash payload separates leading blockquote cleanly with a blank line
  const nativePayload = formatNativeSlashPayload('boost', chipState.args, chipState.hasTrailingQuotes);
  assert.ok(nativePayload.startsWith('/boost\n\n> 非 self'));
});

test('editing in the middle of an existing command token replaces the whole token', () => {
  const midToken = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan',
    legacyQuotes: [],
    selection: { start: 3, end: 3 },
    commands,
  });
  assert.equal(midToken.matched, true);
  assert.equal(midToken.query, 'pl');
  assert.equal(midToken.restText, '');
  assert.equal(midToken.hasTrailingContent, false);
});

test('no-argument command with trailing args stays matched for warning and rejects args', () => {
  const compactWithArgs = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/compact foo',
    legacyQuotes: [],
    selection: { start: 12, end: 12 },
    commands,
  });
  assert.equal(compactWithArgs.matched, true);
  assert.equal(compactWithArgs.chipActive, false);
  assert.equal(compactWithArgs.query, 'compact');
  assert.equal(compactWithArgs.exactFilter, true);
  assert.equal(compactWithArgs.args, 'foo');
  const filtered = commands.filter((cmd) => slashMatchesCommand(cmd, compactWithArgs.query, compactWithArgs.exactFilter));
  assert.deepEqual(filtered.map((c) => c.name), ['compact']);
  assert.equal(slashCommandAcceptsArgs(filtered[0]!, compactWithArgs.args), false);
});

test('parseSentSlashCommand extracts leading known/advertised commands and ignores paths or mid-sentence tokens', () => {
  const boostZh = parseSentSlashCommand(
    '/boost 我们今天的任务是给cross node设计一个类似/swarm的多agent协作功能',
    [{ name: 'boost', description: 'Invoke the Boost multi-agent orchestrator for complex tasks.' }],
    'zh-CN',
  );
  assert.deepEqual(boostZh, {
    name: 'boost',
    canonical: 'boost',
    description: '深度思考、多视角规划与严谨验证模式',
    rest: '我们今天的任务是给cross node设计一个类似/swarm的多agent协作功能',
    separatedByNewline: false,
  });

  const boostEn = parseSentSlashCommand(
    '/boost design multi-agent orchestration',
    [{ name: 'boost', description: 'Invoke the Boost multi-agent orchestrator for complex tasks.' }],
    'en',
  );
  assert.equal(boostEn?.description, 'Invoke the Boost multi-agent orchestrator for complex tasks.');
  assert.equal(boostEn?.rest, 'design multi-agent orchestration');

  const solo = parseSentSlashCommand('/grill-me', undefined, 'zh-CN');
  assert.deepEqual(solo, {
    name: 'grill-me',
    canonical: 'grill-me',
    description: '通过交互追问对齐需求细节与边界方案',
    rest: '',
    separatedByNewline: false,
  });

  const withQuote = parseSentSlashCommand('/boost\n\n> quoted text\n\nfollow-up', undefined, 'en');
  assert.equal(withQuote?.name, 'boost');
  assert.equal(withQuote?.separatedByNewline, true);
  assert.equal(withQuote?.rest, '> quoted text\n\nfollow-up');

  const custom = parseSentSlashCommand(
    '/deploy-preview check staging',
    [{ name: 'deploy-preview', description: 'Deploy a preview build to staging.' }],
    'zh-CN',
  );
  assert.equal(custom?.name, 'deploy-preview');
  assert.equal(custom?.description, 'Deploy a preview build to staging.');
  assert.equal(custom?.rest, 'check staging');

  assert.equal(parseSentSlashCommand('/usr/bin/env python3'), null);
  assert.equal(parseSentSlashCommand('/api/v1/users 报错了'), null);
  assert.equal(parseSentSlashCommand('/tmp 目录下有什么'), null);
  assert.equal(parseSentSlashCommand('我们设计一个类似/swarm的功能'), null);
});
