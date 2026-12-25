import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { fail } from '../packages/contracts/src/index.ts';
import { splitAntigravitySlashPrompt } from '../packages/agent-host/src/antigravity-slash-commands.ts';
import { stripCrossnodePromptContext } from '../packages/agent-host/src/native-title.ts';
import { MEMORY_PROMPT_MARKER } from '../packages/coordinator/src/memory-store.ts';
import {
  PROJECT_RULES_MARKER,
  PROJECT_RULES_MAX_BYTES,
  loadsProjectRulesItself,
  projectRulesContext,
} from '../packages/coordinator/src/project-rules.ts';

const reader = (contents: Record<string, string | Error>) =>
  ({
    read: async (name: string) => {
      const content = contents[name];
      if (content === undefined) fail('NOT_FOUND', 'Requested file does not exist.');
      if (content instanceof Error) throw content;
      return { content };
    },
  }) as unknown as Parameters<typeof projectRulesContext>[0];

test('only a CLI running in the project loads its rule files, and DeepSeek Harness never does', () => {
  assert.equal(loadsProjectRulesItself('claude', true), true);
  assert.equal(loadsProjectRulesItself('codex', true), true);
  assert.equal(loadsProjectRulesItself('dsh', true), false);
  for (const provider of ['claude', 'codex', 'dsh', 'antigravity', 'minimax', 'zcode', 'grok', 'pi'])
    assert.equal(loadsProjectRulesItself(provider, false), false, provider);
});

test('rule files are attached whole, once each, and stay out of titles and slash commands', async () => {
  assert.deepEqual(await projectRulesContext(reader({})), { text: '', files: [] });
  assert.deepEqual(await projectRulesContext(reader({ 'AGENTS.md': ' \n' })), { text: '', files: [] });

  const both = await projectRulesContext(reader({ 'AGENTS.md': '# 规则\n先建工作树。\n', 'CLAUDE.md': 'Use tabs.' }));
  assert.ok(both.text.startsWith(`\n\n${PROJECT_RULES_MARKER}\n`));
  assert.ok(both.text.includes('<project_rules path="AGENTS.md">\n# 规则\n先建工作树。\n</project_rules>'));
  assert.ok(both.text.includes('<project_rules path="CLAUDE.md">\nUse tabs.\n</project_rules>'));
  assert.deepEqual(both.files.map((file) => file.path), ['AGENTS.md', 'CLAUDE.md']);
  assert.ok(both.files.every((file) => file.tokens > 0));

  const copied = await projectRulesContext(reader({ 'AGENTS.md': 'Same.\n', 'CLAUDE.md': 'Same.' }));
  assert.deepEqual(copied.files.map((file) => file.path), ['AGENTS.md']);

  assert.equal(stripCrossnodePromptContext('Fix login' + both.text).trim(), 'Fix login');
  const blocks = splitAntigravitySlashPrompt('/boost fix login' + both.text);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].text, '/boost fix login');
});

test('an oversized or unreadable rule file says so instead of vanishing or failing the turn', async () => {
  const size = Buffer.byteLength('规') * PROJECT_RULES_MAX_BYTES;
  const long = await projectRulesContext(reader({ 'AGENTS.md': '规'.repeat(PROJECT_RULES_MAX_BYTES) }));
  assert.ok(long.text.includes(`[Cut here: ${PROJECT_RULES_MAX_BYTES} of ${size} bytes attached.`));
  assert.ok(!long.text.includes('\uFFFD'), 'the cut never leaves half a character');
  assert.ok(Buffer.byteLength(long.text) < PROJECT_RULES_MAX_BYTES + 2048);

  const exact = await projectRulesContext(reader({ 'AGENTS.md': 'a'.repeat(PROJECT_RULES_MAX_BYTES) }));
  assert.ok(!exact.text.includes('[Cut here'));

  const broken = await projectRulesContext(
    reader({ 'AGENTS.md': Object.assign(new Error('binary'), { code: 'UNSUPPORTED_ENCODING' }), 'CLAUDE.md': 'Use tabs.' }),
  );
  assert.match(broken.text, /AGENTS\.md exists but could not be attached\. Read it with files_read/);
  assert.ok(broken.text.includes('Use tabs.'));
});

test(
  'a new conversation outside the project directory opens with the rules once; one inside it is left to the CLI',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-project-rules-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    await fs.writeFile(path.join(fixture.root, 'AGENTS.md'), 'RULE-FROM-AGENTS-MD\n');
    const host = await Host.open(fixture.config);
    await host.listen();
    const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service') });
    t.after(async () => {
      await backend.close();
      await host.close();
      await fs.rm(directory, { recursive: true, force: true });
    });
    const log = path.join(directory, 'prompts.jsonl');
    const cli = path.join(directory, 'fake-cli.mjs');
    await fs.writeFile(
      cli,
      `import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
const argv = process.argv.slice(2);
const session_id = argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : randomUUID();
const emit = (value) => console.log(JSON.stringify(value));
createInterface({ input: process.stdin }).on('line', (line) => {
  const input = JSON.parse(line);
  if (input.type === 'control_request')
    return emit({ type: 'control_response', response: { subtype: 'success', request_id: input.request_id, response: {} } });
  if (input.type !== 'user') return;
  const content = input.message.content;
  const prompt = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ prompt, cwd: process.cwd() }) + '\\n');
  emit({ ...input, session_id });
  emit({ type: 'system', subtype: 'init', session_id });
  emit({ type: 'assistant', session_id, message: { content: [{ type: 'text', text: 'Done.' }] } });
  emit({ type: 'result', subtype: 'success', is_error: false, session_id, uuid: randomUUID(), result: 'Done.' });
});
`,
    );
    const call = async (method: string, params: Record<string, unknown> = {}) =>
      ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;
    await call('agent_profiles.create', {
      id: 'rules-agent', name: 'Rules Agent', provider: 'claude', node_id: 'local',
      executable: process.execPath, executable_args: [cli], model: 'synthetic', web_search: 'disabled',
    });
    /** Without native tools the CLI runs in Crossnode's own directory; with them, in the project. */
    const open = async (id: string, nativeTools: boolean) => {
      const chat = await call('conversations.create', {
        id, project_id: fixture.config.workspace.id, agent_profile_id: 'rules-agent', expected_profile_revision: 1,
      });
      if (nativeTools) await call('conversations.update', {
        conversation_id: id,
        expected_revision: chat.revision,
        settings: {
          ...chat.settings,
          native_controls: { provider: 'claude', permission_mode: 'default' },
          authorization: { ...chat.settings.authorization, permission_mode: 'ask' },
        },
      });
    };
    const send = async (chat: string, id: string) => {
      const { revision } = await call('conversations.get', { conversation_id: chat });
      await call('conversations.send', {
        conversation_id: chat, expected_revision: revision, id, text: 'hello ' + id, idempotency_key: id,
      });
      for (let i = 0; i < 400; i++) {
        const session = await call('sessions.get', { session_id: id }).catch(() => undefined);
        if (session && ['succeeded', 'failed', 'cancelled', 'unknown'].includes(session.status) && !backend.sessions.live.has(id)) {
          assert.equal(session.status, 'succeeded', JSON.stringify(session.result));
          const lines = (await fs.readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
          return lines.at(-1) as { prompt: string; cwd: string };
        }
        await delay(40);
      }
      throw new Error('Synthetic turn did not finish: ' + id);
    };
    const root = await fs.realpath(fixture.root);

    await open('outside', false);
    const first = await send('outside', 'outside-first');
    assert.notEqual(await fs.realpath(first.cwd), root);
    assert.equal(first.prompt.split('RULE-FROM-AGENTS-MD').length, 2);
    assert.ok(first.prompt.indexOf(PROJECT_RULES_MARKER) < first.prompt.indexOf(MEMORY_PROMPT_MARKER));
    assert.deepEqual(
      backend.sessions.turnContextHintsForSession('outside-first')?.project_rules?.map((file) => file.path),
      ['AGENTS.md'],
    );
    const second = await send('outside', 'outside-second');
    assert.ok(second.prompt.startsWith('hello outside-second'));
    assert.ok(!second.prompt.includes(PROJECT_RULES_MARKER), 'the native history already has them');

    await open('inside', true);
    const inside = await send('inside', 'inside-first');
    assert.equal(await fs.realpath(inside.cwd), root);
    assert.ok(!inside.prompt.includes(PROJECT_RULES_MARKER), 'Claude Code reads AGENTS.md from its own directory');
  },
);
