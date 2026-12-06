import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { modelIdentifierSchema } from '../packages/contracts/src/model-identifier.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import {
  inferenceOptionsSchema,
  InferenceOptionsStore,
} from '../packages/agent-host/src/inference-options.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { ClaudeLiveSettings } from '../packages/agent-host/src/claude-live-settings.ts';

test('native context suffix remains exact across profile, saved choices and resumed CLI arguments', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new InferenceOptionsStore(db);
  for (const model of ['claude-fable-5-1[1m]', 'opus[1m]', 'sonnet[1m]', 'claude-opus-5-5']) {
    const profile = agentProfileSchema.parse({
      id: 'fixture',
      name: 'Fixture',
      node_id: 'local',
      provider: 'claude',
      model,
    });
    const saved = store.set('conversation', model, 0, {
      model: profile.model,
      reasoning_effort: 'high',
    });
    assert.equal(saved.options.model, model);
    assert.equal(store.get('conversation', model).options.model, model);
    const opts = {
      mcpConfig: path.resolve('fixture-mcp.json'),
      model: saved.options.model!,
      resume: 'original-native-id',
    };
    const spec = claudeLaunchSpec(opts);
    assert.equal(spec.args[spec.args.indexOf('--model') + 1], model);
    assert.equal(spec.args[spec.args.indexOf('--resume') + 1], 'original-native-id');
    assert.deepEqual(
      spec.args.filter((_, i) => i !== spec.args.indexOf('--model') + 1),
      claudeLaunchSpec({ ...opts, model: 'opus' }).args.filter(
        (_, i) => i !== spec.args.indexOf('--model') + 1,
      ),
      'Changing only model identifier must not alter permission/tool/resume arguments',
    );
  }
});

test('model names remain bounded and reject malformed context syntax and control characters', () => {
  for (const good of [
    'a'.repeat(200),
    'a'.repeat(196) + '[1m]',
    'provider/model:version@route+variant',
  ])
    assert.equal(modelIdentifierSchema.parse(good), good);
  for (const bad of [
    '',
    'a'.repeat(201),
    'a'.repeat(197) + '[1m]',
    'opus[2m]',
    'opus[1M]',
    'opus[1m][1m]',
    '[1m]',
    'opus[]',
    'opus[1m]x',
    'opus[1m]\n',
    'opus\n',
    'opus\r',
    'opus model',
    'opus;whoami',
    'opus$(id)',
    '--model',
    'opus\u0000',
  ]) {
    assert.equal(modelIdentifierSchema.safeParse(bad).success, false, JSON.stringify(bad));
    assert.equal(
      inferenceOptionsSchema.safeParse({ model: bad }).success,
      false,
      JSON.stringify(bad),
    );
  }
});

test('native live model overlay transmits the original suffix and requires its acknowledgement', async () => {
  const frames: any[] = [];
  const settings = new ClaudeLiveSettings({ model: 'opus' }, (frame) => frames.push(frame));
  const model = inferenceOptionsSchema.parse({ model: 'claude-fable-5-1[1m]' }).model!;
  const result = settings.apply({ model }, new AbortController().signal);
  assert.deepEqual(frames[0].request, { subtype: 'apply_flag_settings', settings: { model } });
  assert.equal(
    settings.receive({
      type: 'control_response',
      response: { request_id: 'foreign', subtype: 'success' },
    }),
    false,
  );
  settings.receive({
    type: 'control_response',
    response: { request_id: frames[0].request_id, subtype: 'success' },
  });
  assert.equal(await result, true);
  assert.equal(await settings.apply({ model }, new AbortController().signal), true);
  assert.equal(frames.length, 1);
});
