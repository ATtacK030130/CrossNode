import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConversationUpdateParams,
  enqueueQuickEntry,
  updateConversationWithRebase,
  type QuickEntry,
} from '../packages/workbench/src/sessions/quick-settings.ts';
import type { Conversation } from '../packages/workbench/src/sessions/session-helpers.tsx';
import { modelCatalogKey, sharedModelCatalogCache } from '../packages/workbench/src/lib-model-catalog-cache.ts';
import { modelCatalogLookupProfile } from '../packages/workbench/src/lib-model-catalog-profile.ts';

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'chat-1',
    project_id: 'proj-1',
    agent_profile_id: 'prof-1',
    expected_profile_revision: 1,
    agent_profile: {
      id: 'prof-1',
      provider: 'claude',
      name: 'Claude Code',
      node_id: 'local',
      revision: 1,
    },
    title: 'Test',
    title_source: 'default',
    revision: 10,
    runtime_options: { model: 'claude-opus-4-6', model_provider: null, reasoning_effort: 'medium' },
    settings: {
      work_mode: 'default',
      native_controls: { provider: 'claude', permission_mode: 'bypassPermissions' },
      authorization: {
        permission_mode: 'full_access',
        full_access_confirmed: true,
        modes: ['read', 'edit', 'execute'],
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        ttl_seconds: 3600,
      },
      disabled_extension_ids: [],
      timeout_ms: null,
      auto_renew_grant: true,
      idle_warning_ms: 900000,
    },
    created_at: '2026-11-23T00:00:00.000Z',
    updated_at: '2026-11-23T00:00:00.000Z',
    last_activity_at: '2026-11-23T00:00:00.000Z',
    turn_count: 1,
    active_session_id: null,
    last_session_id: 'turn-1',
    status: 'succeeded',
    archived: false,
    deleted: false,
    ...overrides,
  } as Conversation;
}

test('enqueueQuickEntry coalesces effort and fast-mode edits while keeping permission edits separate', () => {
  let queue: QuickEntry[] = [];
  queue = enqueueQuickEntry(queue, { kind: 'model', patch: { effort: 'high' } });
  queue = enqueueQuickEntry(queue, { kind: 'claude_modes', patch: { claudeModes: { fast_mode: true } } });
  queue = enqueueQuickEntry(queue, { kind: 'model', patch: { effort: 'xhigh' } });
  assert.equal(queue.length, 1);
  assert.deepEqual(queue[0]?.patch, {
    effort: 'xhigh',
    claudeModes: { fast_mode: true },
  });

  const base = makeConversation({ revision: 12 });
  const params = buildConversationUpdateParams(base, queue[0]!.patch);
  assert.equal(params.expected_revision, 12);
  assert.deepEqual(params.runtime_options, {
    model: 'claude-opus-4-6',
    model_provider: null,
    reasoning_effort: 'xhigh',
  });
  assert.equal(params.settings?.native_controls?.fast_mode, true);
  assert.equal(params.settings?.native_controls?.permission_mode, 'bypassPermissions');

  // Effort-only edits must preserve an unset model (undefined) instead of coercing it to null.
  const inherited = makeConversation({ revision: 13, runtime_options: {} });
  const inheritedParams = buildConversationUpdateParams(inherited, { effort: 'high' });
  assert.deepEqual(inheritedParams.runtime_options, { reasoning_effort: 'high' });

  queue = enqueueQuickEntry(queue, { kind: 'permission', patch: { permission: 'ask' } });
  queue = enqueueQuickEntry(queue, { kind: 'claude_modes', patch: { claudeModes: { fast_mode: null } } });
  assert.equal(queue.length, 3);
  assert.equal(queue[1]?.kind, 'permission');
  assert.equal(queue[2]?.kind, 'claude_modes');
});

test('updateConversationWithRebase retries confirmed-rejected VERSION_CONFLICT on fresh conversation state', async () => {
  const stale = makeConversation({
    revision: 10,
    runtime_options: { model: 'claude-opus-4-6', model_provider: null, reasoning_effort: 'medium' },
  });
  const serverLatest = makeConversation({
    revision: 11,
    title: 'Native title updated in background',
    runtime_options: { model: 'claude-sonnet-4-6', model_provider: null, reasoning_effort: 'medium' },
  });
  const seenRevisions: number[] = [];
  const accepted: Conversation[] = [];
  const updated = await updateConversationWithRebase({
    initial: stale,
    allowRebase: true,
    buildParams: (current) =>
      buildConversationUpdateParams(current, { effort: 'max', claudeModes: { fast_mode: true } }),
    update: async (params) => {
      seenRevisions.push(params.expected_revision);
      if (params.expected_revision === 10) {
        throw { code: 'VERSION_CONFLICT', message: 'Conversation settings changed.', uncertain: false };
      }
      assert.equal(params.expected_revision, 11);
      // Effort-only rebase must preserve the newer model from serverLatest.
      assert.equal(params.runtime_options?.model, 'claude-sonnet-4-6');
      assert.equal(params.runtime_options?.reasoning_effort, 'max');
      assert.equal(params.settings?.native_controls?.fast_mode, true);
      return {
        ...serverLatest,
        revision: 12,
        runtime_options: params.runtime_options!,
        settings: {
          ...serverLatest.settings,
          native_controls: params.settings?.native_controls ?? serverLatest.settings.native_controls,
        },
      };
    },
    reload: async () => serverLatest,
    onAccepted: (chat) => accepted.push(chat),
  });
  assert.deepEqual(seenRevisions, [10, 11]);
  assert.equal(updated.revision, 12);
  assert.equal(accepted.length, 2);
  assert.equal(accepted[0]?.revision, 11);
  assert.equal(accepted[1]?.revision, 12);
});

test('queued Codex Fast follows the destination model and a retry cannot enable Fast on a different unsupported model', async t => {
  const base = makeConversation();
  const profile = { ...base.agent_profile!, provider: 'codex' as const, node_id: 'codex-quick-fixture' };
  const original = makeConversation({
    agent_profile: profile,
    runtime_options: { model: 'alpha', reasoning_effort: 'high' },
    settings: { ...base.settings, native_controls: { provider: 'codex', codex_permissions: { mode: 'default' } } },
  });
  const catalog = {
    source: 'agent', reason: null, checked_at: new Date().toISOString(),
    models: [{ id: 'alpha', supports_fast_mode: true }, { id: 'beta', supports_fast_mode: false }],
  };
  sharedModelCatalogCache.seed(modelCatalogKey(modelCatalogLookupProfile(profile)), catalog);
  t.after(() => sharedModelCatalogCache.invalidate({ provider: 'codex', node_id: profile.node_id }, true));
  const enable = { codexModes: { fast_mode: true } };
  const switchModel = { runtime: { model: 'beta', effort: 'high', provider: null } };
  const queue = enqueueQuickEntry([{ kind: 'codex_modes', patch: enable }], { kind: 'model', patch: switchModel });
  const combined = buildConversationUpdateParams(original, queue[0]!.patch);
  assert.equal(combined.runtime_options?.model, 'beta');
  assert.deepEqual(combined.settings?.native_controls, { provider: 'codex', codex_permissions: { mode: 'default' }, fast_mode: false });
  assert.equal(buildConversationUpdateParams(original, switchModel).settings, undefined, 'an untouched speed setting stays inherited');
  const changed = makeConversation({ ...original, revision: original.revision + 1, runtime_options: { model: 'beta' } });
  let submissions = 0;
  await assert.rejects(updateConversationWithRebase({
    initial: original,
    allowRebase: true,
    buildParams: current => buildConversationUpdateParams(current, enable),
    update: async () => {
      submissions++;
      throw Object.assign(new Error('revision changed'), { code: 'VERSION_CONFLICT', uncertain: false });
    },
    reload: async () => changed,
  }), /快速模式|fast mode/i);
  assert.equal(submissions, 1, 'only the original model received an update attempt');
});

test('updateConversationWithRebase never retries uncertain failures or permission updates', async () => {
  const initial = makeConversation({ revision: 10 });
  let reloads = 0;

  await assert.rejects(
    updateConversationWithRebase({
      initial,
      allowRebase: true,
      buildParams: (current) => buildConversationUpdateParams(current, { effort: 'high' }),
      update: async () => {
        throw { code: 'VERSION_CONFLICT', message: 'Uncertain outcome', uncertain: true };
      },
      reload: async () => {
        reloads++;
        return makeConversation({ revision: 11 });
      },
    }),
  );
  assert.equal(reloads, 0);

  await assert.rejects(
    updateConversationWithRebase({
      initial,
      allowRebase: false,
      buildParams: (current) => buildConversationUpdateParams(current, { permission: 'ask' }),
      update: async () => {
        throw { code: 'VERSION_CONFLICT', message: 'Rejected', uncertain: false };
      },
      reload: async () => {
        reloads++;
        return makeConversation({ revision: 11 });
      },
    }),
  );
  assert.equal(reloads, 0);
});

test('subagentPolicy quick patch merges cleanly without clobbering model or effort and preserves unset defaults', () => {
  const base = makeConversation({
    revision: 20,
    runtime_options: { model: 'gemini-4-pro', reasoning_effort: 'high' },
  });
  let queue: QuickEntry[] = [];
  queue = enqueueQuickEntry(queue, { kind: 'model', patch: { subagentPolicy: 'aggressive' } });
  queue = enqueueQuickEntry(queue, { kind: 'model', patch: { effort: 'medium' } });
  assert.equal(queue.length, 1);
  const merged = buildConversationUpdateParams(base, queue[0]!.patch);
  assert.deepEqual(merged.runtime_options, {
    model: 'gemini-4-pro',
    reasoning_effort: 'medium',
    subagent_policy: 'aggressive',
  });

  // Clearing back to profile default sends explicit null while retaining existing model/effort.
  const resetParams = buildConversationUpdateParams(
    makeConversation({
      revision: 21,
      runtime_options: { model: 'gemini-4-pro', reasoning_effort: 'medium', subagent_policy: 'off' },
    }),
    { subagentPolicy: null },
  );
  assert.deepEqual(resetParams.runtime_options, {
    model: 'gemini-4-pro',
    reasoning_effort: 'medium',
    subagent_policy: null,
  });
});

test('webSearch quick patch merges cleanly without clobbering model/effort/subagentPolicy and resets via null', () => {
  const base = makeConversation({
    revision: 25,
    runtime_options: { model: 'gemini-4-pro', reasoning_effort: 'high', subagent_policy: 'balanced' },
  });
  let queue: QuickEntry[] = [];
  queue = enqueueQuickEntry(queue, { kind: 'model', patch: { webSearch: 'live' } });
  queue = enqueueQuickEntry(queue, { kind: 'model', patch: { effort: 'medium' } });
  assert.equal(queue.length, 1);
  const merged = buildConversationUpdateParams(base, queue[0]!.patch);
  assert.deepEqual(merged.runtime_options, {
    model: 'gemini-4-pro',
    reasoning_effort: 'medium',
    subagent_policy: 'balanced',
    web_search: 'live',
  });

  // Subsequent model switch preserves active web_search override.
  const modelChanged = buildConversationUpdateParams(
    makeConversation({
      revision: 26,
      runtime_options: { model: 'gemini-4-pro', reasoning_effort: 'medium', web_search: 'live' },
    }),
    { runtime: { model: 'gemini-4-flash', effort: null, provider: null } },
  );
  assert.deepEqual(modelChanged.runtime_options, {
    model: 'gemini-4-flash',
    model_provider: null,
    reasoning_effort: null,
    web_search: 'live',
  });

  // Reverting to profile default sends explicit null while retaining existing model/effort.
  const resetParams = buildConversationUpdateParams(
    makeConversation({
      revision: 27,
      runtime_options: { model: 'gemini-4-pro', reasoning_effort: 'medium', web_search: 'live' },
    }),
    { webSearch: null },
  );
  assert.deepEqual(resetParams.runtime_options, {
    model: 'gemini-4-pro',
    reasoning_effort: 'medium',
    web_search: null,
  });
});
