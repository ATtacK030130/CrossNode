import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { contextPolicy } from '../packages/contracts/src/context-policy.ts';

const mcpConfig = path.resolve('synthetic-claude-test.mcp.json');
const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test('Claude connection tests use an isolated nonce prompt with tools, web search and native settings disabled', () => {
  const { args } = claudeLaunchSpec({
    mcpConfig,
    connectionTest: true,
    webSearch: 'live',
    maxTurns: 99,
    model: 'synthetic-model',
    reasoningEffort: 'low',
  });
  const prompt = value(args, '--append-system-prompt');
  assert.match(prompt, /CROSSNODE_CONNECTION_TEST_NONCE=/);
  assert.match(prompt, /without the prefix, quotes, markup, or explanation/);
  assert.equal(prompt.includes(contextPolicy), false);
  assert.doesNotMatch(prompt, /Project files live|commands_status|changes_apply|crossnode tools/);
  assert.equal(value(args, '--tools'), '');
  assert.equal(value(args, '--allowedTools'), '');
  assert.equal(value(args, '--setting-sources'), '');
  assert.equal(value(args, '--max-turns'), '1');
  assert.equal(value(args, '--mcp-config'), mcpConfig);
  assert.equal(value(args, '--model'), 'synthetic-model');
  assert.equal(value(args, '--effort'), 'low');
  assert.equal(args.includes('WebSearch'), false);
  assert.equal(args.includes('WebFetch'), false);
  assert.equal(args.includes('--restricted'), true);
  assert.equal(args.includes('--strict-mcp-config'), true);
});

test('Ordinary Claude sessions retain project instructions, context policy, tools and resume settings', () => {
  const { args } = claudeLaunchSpec({
    mcpConfig,
    webSearch: 'live',
    maxTurns: 7,
    resume: 'synthetic-session',
  });
  const prompt = value(args, '--append-system-prompt');
  assert.match(prompt, /^Project files live on the Crossnode execution node\./);
  assert.equal(prompt.endsWith(contextPolicy), true);
  assert.equal(value(args, '--tools'), 'AskUserQuestion,WebSearch,WebFetch,TodoWrite,TaskCreate,TaskUpdate,TaskList,TaskGet,ToolSearch');
  assert.equal(value(args, '--allowedTools'), 'mcp__crossnode__*');
  assert.equal(args.includes('--max-turns'), false);
  assert.equal(value(args, '--resume'), 'synthetic-session');
});

test('ordinary Claude launches ignore all historical execution-turn caps, including defaults and resumed sessions', () => {
  for (const maxTurns of [undefined, 1, 7, 12, 1000]) {
    for (const resume of [undefined, 'existing-session']) {
      const { args } = claudeLaunchSpec({ mcpConfig, maxTurns, resume });
      assert.equal(args.includes('--max-turns'), false, `legacy maxTurns=${maxTurns}, resume=${resume}`);
      assert.equal(args.some(arg => arg.startsWith('--max-turns=')), false);
      assert.equal(args.includes('--strict-mcp-config'), true, 'tool scope remains independent of execution length');
    }
  }
});
