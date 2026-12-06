import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { modelIdentifier } from '../packages/contracts/src/model-identifier-pattern.ts';
import { modelOptionLabel } from '../packages/workbench/src/lib-model-display.ts';
import type {
  BuildSwitchPayloadInput,
  CatalogModelOption,
  MemberSwitchModelPayload,
  MemberSwitchTargetState,
  ResolvedEffortOptions,
} from '../packages/workbench/src/ui-swarm-pane.tsx';

interface SwarmModelSwitchHelpers {
  formatMemberModelEffort: (model: string | null | undefined, effort: string | null | undefined) => string | null;
  formatPendingSwitchLabel: (
    pending: { model: string | null; reasoning_effort: string | null } | null | undefined,
    currentModel?: string | null,
  ) => string | null;
  resolveMemberSwitchInitialTarget: (member: {
    model: string | null;
    reasoning_effort: string | null;
    pending_model_switch?: { model: string | null; reasoning_effort: string | null } | null;
  }) => MemberSwitchTargetState;
  resolveEffortOptionsForModel: (
    catalogModels: ReadonlyArray<CatalogModelOption>,
    selectedModelId: string,
    currentEffort: string | null,
  ) => ResolvedEffortOptions;
  nextEffortForModelChange: (
    catalogModels: ReadonlyArray<Pick<CatalogModelOption, 'id' | 'reasoning_efforts' | 'default_reasoning_effort'>>,
    nextModelId: string,
    previousEffort: string | null,
  ) => string | null;
  catalogModelOptionText: (
    model: Pick<CatalogModelOption, 'id' | 'name' | 'is_default' | 'resolved_model'>,
    defaultSuffix?: string,
  ) => string;
  buildMemberSwitchModelPayload: (input: BuildSwitchPayloadInput) => MemberSwitchModelPayload | null;
}

const panePath = path.resolve('packages/workbench/src/ui-swarm-pane.tsx');
const paneSource = fs.readFileSync(panePath, 'utf8');

/**
 * Load the pure exported helpers directly from `ui-swarm-pane.tsx` via Node's
 * built-in `stripTypeScriptTypes` (zero child-process spawn, zero CSS/DOM imports).
 */
function loadHelpers(): SwarmModelSwitchHelpers {
  const startMarker = '// --- swarm-model-switch-helpers:start ---';
  const endMarker = '// --- swarm-model-switch-helpers:end ---';
  const start = paneSource.indexOf(startMarker);
  const end = paneSource.indexOf(endMarker);
  assert.ok(start !== -1 && end > start, 'Expected swarm-model-switch-helpers section in ui-swarm-pane.tsx');
  const slice = paneSource.slice(start, end);
  const stripped = stripTypeScriptTypes(slice, { mode: 'strip' }).replace(/^export\s+/gm, '');
  const body = `${stripped}\nreturn {
    formatMemberModelEffort,
    formatPendingSwitchLabel,
    resolveMemberSwitchInitialTarget,
    resolveEffortOptionsForModel,
    nextEffortForModelChange,
    catalogModelOptionText,
    buildMemberSwitchModelPayload,
  };`;
  const runner = new Function('modelIdentifier', 'modelOptionLabel', body);
  return runner(modelIdentifier, modelOptionLabel) as SwarmModelSwitchHelpers;
}

const helpers = loadHelpers();

const catalogModels: CatalogModelOption[] = [
  {
    id: 'claude-opus-4-6',
    name: 'Opus 4.6',
    is_default: true,
    default_reasoning_effort: 'high',
    reasoning_efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'max', name: 'Max' },
    ],
  },
  {
    id: 'claude-sonnet-4-6',
    name: 'Sonnet 4.6',
    is_default: false,
    default_reasoning_effort: 'medium',
    reasoning_efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
    ],
  },
  {
    id: 'claude-haiku-4-5',
    name: 'Haiku 4.5',
    is_default: false,
    default_reasoning_effort: null,
    reasoning_efforts: [],
  },
];

test('formatMemberModelEffort formats compact model and effort strings', () => {
  const { formatMemberModelEffort } = helpers;
  assert.equal(formatMemberModelEffort('opus', 'high'), 'opus · high');
  assert.equal(formatMemberModelEffort('gemini-4-neon', 'high'), 'gemini-4-neon · high');
  assert.equal(formatMemberModelEffort('opus', null), 'opus');
  assert.equal(formatMemberModelEffort('opus', '  '), 'opus');
  assert.equal(formatMemberModelEffort(null, 'medium'), 'medium');
  assert.equal(formatMemberModelEffort(null, null), null);
  assert.equal(formatMemberModelEffort('', ''), null);
});

test('formatPendingSwitchLabel falls back to current model and handles default reset', () => {
  const { formatPendingSwitchLabel } = helpers;
  assert.equal(formatPendingSwitchLabel(null, 'opus'), null);
  assert.equal(
    formatPendingSwitchLabel({ model: 'sonnet', reasoning_effort: 'medium' }, 'opus'),
    'sonnet · medium',
  );
  assert.equal(
    formatPendingSwitchLabel({ model: null, reasoning_effort: 'low' }, 'opus'),
    'opus · low',
  );
  assert.equal(
    formatPendingSwitchLabel({ model: 'sonnet', reasoning_effort: null }, 'opus'),
    'sonnet',
  );
  assert.equal(
    formatPendingSwitchLabel({ model: null, reasoning_effort: null }, null),
    'default',
  );
});

test('resolveMemberSwitchInitialTarget pre-fills from pending_model_switch when present', () => {
  const { resolveMemberSwitchInitialTarget } = helpers;
  assert.deepEqual(
    resolveMemberSwitchInitialTarget({
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
      pending_model_switch: null,
    }),
    { model: 'claude-opus-4-6', reasoning_effort: 'high', hasPending: false },
  );
  assert.deepEqual(
    resolveMemberSwitchInitialTarget({
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
      pending_model_switch: { model: 'claude-sonnet-4-6', reasoning_effort: 'medium' },
    }),
    { model: 'claude-sonnet-4-6', reasoning_effort: 'medium', hasPending: true },
  );
  // Pending switch with reasoning_effort=null explicitly clears effort rather than leaking current effort.
  assert.deepEqual(
    resolveMemberSwitchInitialTarget({
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
      pending_model_switch: { model: null, reasoning_effort: null },
    }),
    { model: 'claude-opus-4-6', reasoning_effort: null, hasPending: true },
  );
});

test('resolveEffortOptionsForModel returns catalog efforts, preserves unknown effort, and falls back to presets', () => {
  const { resolveEffortOptionsForModel } = helpers;

  const opus = resolveEffortOptionsForModel(catalogModels, 'claude-opus-4-6', 'high');
  assert.equal(opus.fromCatalog, true);
  assert.equal(opus.defaultEffort, 'high');
  assert.deepEqual(
    opus.options.map((o) => o.id),
    ['low', 'medium', 'high', 'max'],
  );

  // Unknown effort on a known model stays visible so the user can see and change it.
  const withCustom = resolveEffortOptionsForModel(catalogModels, 'claude-sonnet-4-6', 'xhigh');
  assert.equal(withCustom.fromCatalog, true);
  assert.deepEqual(
    withCustom.options.map((o) => o.id),
    ['low', 'medium', 'high', 'xhigh'],
  );

  // Empty selection falls back to catalog default model.
  const emptySelection = resolveEffortOptionsForModel(catalogModels, '', null);
  assert.equal(emptySelection.matchedModel?.id, 'claude-opus-4-6');
  assert.equal(emptySelection.fromCatalog, true);

  // Model with no catalog efforts or unknown model gets standard presets.
  const haiku = resolveEffortOptionsForModel(catalogModels, 'claude-haiku-4-5', null);
  assert.equal(haiku.fromCatalog, false);
  assert.equal(haiku.defaultEffort, null);
  assert.deepEqual(
    haiku.options.map((o) => o.id),
    ['low', 'medium', 'high'],
  );

  const customModel = resolveEffortOptionsForModel(catalogModels, 'custom-model-v1', 'xhigh');
  assert.equal(customModel.fromCatalog, false);
  assert.deepEqual(
    customModel.options.map((o) => o.id),
    ['low', 'medium', 'high', 'xhigh'],
  );
});

test('nextEffortForModelChange keeps supported effort and falls back to model default when unsupported', () => {
  const { nextEffortForModelChange } = helpers;
  // Supported on target -> preserved.
  assert.equal(nextEffortForModelChange(catalogModels, 'claude-sonnet-4-6', 'high'), 'high');
  // Unsupported ('max' not in Sonnet) -> falls back to Sonnet's default ('medium').
  assert.equal(nextEffortForModelChange(catalogModels, 'claude-sonnet-4-6', 'max'), 'medium');
  // Target has no supported efforts & default is null -> falls back to null.
  assert.equal(nextEffortForModelChange(catalogModels, 'claude-haiku-4-5', 'high'), null);
  // Default (null) stays null across model changes.
  assert.equal(nextEffortForModelChange(catalogModels, 'claude-sonnet-4-6', null), null);
  // Unknown / custom model preserves previous effort.
  assert.equal(nextEffortForModelChange(catalogModels, 'custom-model', 'high'), 'high');
});

test('catalogModelOptionText formats model labels without duplicating name and id', () => {
  const { catalogModelOptionText } = helpers;
  assert.equal(
    catalogModelOptionText(catalogModels[0]!, ' · Default'),
    'Opus 4.6 (claude-opus-4-6) · Default',
  );
  assert.equal(
    catalogModelOptionText({ id: 'gpt-5.4', name: 'gpt-5.4', is_default: false }, ' · Default'),
    'gpt-5.4',
  );
});

test('buildMemberSwitchModelPayload supports effort-only, model-only, combined, validation, and working/pending cases', () => {
  const { buildMemberSwitchModelPayload } = helpers;
  const baseMember = {
    name: 'worker-1',
    role: 'worker',
    member_state: 'waiting',
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
    pending_model_switch: null as { model: string | null; reasoning_effort: string | null } | null,
  };

  // Unchanged -> null.
  assert.equal(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: baseMember,
      nextModel: 'claude-opus-4-6',
      nextEffort: 'high',
      cancelActiveTurn: false,
      idempotencyKey: 'k1',
    }),
    null,
  );

  // Killed member -> null.
  assert.equal(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: { ...baseMember, member_state: 'killed' },
      nextModel: 'claude-sonnet-4-6',
      nextEffort: 'medium',
      cancelActiveTurn: false,
      idempotencyKey: 'k2',
    }),
    null,
  );

  // Effort-only change (including clearing to null) omits model.
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: baseMember,
      nextModel: 'claude-opus-4-6',
      nextEffort: 'medium',
      cancelActiveTurn: false,
      idempotencyKey: 'k3',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'worker-1',
      reasoning_effort: 'medium',
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k3',
    },
  );
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: baseMember,
      nextModel: 'claude-opus-4-6',
      nextEffort: null,
      cancelActiveTurn: false,
      idempotencyKey: 'k4',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'worker-1',
      reasoning_effort: null,
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k4',
    },
  );

  // Model-only change omits reasoning_effort.
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: baseMember,
      nextModel: 'claude-sonnet-4-6[1m]',
      nextEffort: 'high',
      cancelActiveTurn: false,
      idempotencyKey: 'k5',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'worker-1',
      model: 'claude-sonnet-4-6[1m]',
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k5',
    },
  );

  // Invalid custom model ID or clearing non-empty model -> null.
  assert.equal(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: baseMember,
      nextModel: 'bad model id!',
      nextEffort: 'high',
      cancelActiveTurn: false,
      idempotencyKey: 'k6',
    }),
    null,
  );
  assert.equal(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: baseMember,
      nextModel: '',
      nextEffort: 'medium',
      cancelActiveTurn: false,
      idempotencyKey: 'k7',
    }),
    null,
  );

  // Member with model=null changing only effort is valid and omits model.
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: { ...baseMember, model: null, reasoning_effort: null },
      nextModel: '',
      nextEffort: 'high',
      cancelActiveTurn: false,
      idempotencyKey: 'k8',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'worker-1',
      reasoning_effort: 'high',
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k8',
    },
  );

  // Working worker with cancelActiveTurn=true passes cancel_active_turn; coordinator never does.
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: { ...baseMember, member_state: 'working' },
      nextModel: 'claude-sonnet-4-6',
      nextEffort: 'medium',
      cancelActiveTurn: true,
      idempotencyKey: 'k9',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'worker-1',
      model: 'claude-sonnet-4-6',
      reasoning_effort: 'medium',
      cancel_active_turn: true,
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k9',
    },
  );
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: { ...baseMember, name: 'coordinator', role: 'coordinator', member_state: 'working' },
      nextModel: 'claude-sonnet-4-6',
      nextEffort: 'medium',
      cancelActiveTurn: true,
      idempotencyKey: 'k10',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'coordinator',
      model: 'claude-sonnet-4-6',
      reasoning_effort: 'medium',
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k10',
    },
  );

  // Pending switch handling: unchanged without cancel -> null; with cancel on working worker -> promotes immediately;
  // editing only effort preserves pending model in payload.
  const workingWithPending = {
    ...baseMember,
    member_state: 'working',
    pending_model_switch: { model: 'claude-sonnet-4-6', reasoning_effort: 'medium' },
  };
  assert.equal(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: workingWithPending,
      nextModel: 'claude-sonnet-4-6',
      nextEffort: 'medium',
      cancelActiveTurn: false,
      idempotencyKey: 'k11',
    }),
    null,
  );
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: workingWithPending,
      nextModel: 'claude-sonnet-4-6',
      nextEffort: 'medium',
      cancelActiveTurn: true,
      idempotencyKey: 'k12',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'worker-1',
      model: 'claude-sonnet-4-6',
      reasoning_effort: 'medium',
      cancel_active_turn: true,
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k12',
    },
  );
  assert.deepEqual(
    buildMemberSwitchModelPayload({
      swarmId: 'sw_1',
      member: workingWithPending,
      nextModel: 'claude-sonnet-4-6',
      nextEffort: 'low',
      cancelActiveTurn: false,
      idempotencyKey: 'k13',
    }),
    {
      swarm_id: 'sw_1',
      target_name: 'worker-1',
      model: 'claude-sonnet-4-6',
      reasoning_effort: 'low',
      reason: 'Switched from Swarm panel.',
      idempotency_key: 'k13',
    },
  );
});

test('SwarmPane wires SwitchMemberModelDialog, RPC call, and pending switch indicators across Overview and Members tabs', () => {
  assert.match(paneSource, /function SwitchMemberModelDialog\(/);
  assert.match(paneSource, /mutate\('swarm\.member_switch_model'/);
  assert.match(paneSource, /result\.applied === 'deferred'/);
  assert.match(paneSource, /className="swarm-spotlight-action"/);
  assert.match(paneSource, /className="swarm-pending-model-pill"/);
  assert.match(paneSource, /useAgentProfiles\(true\)/);
  assert.match(paneSource, /useModelCatalog\(/);
});
