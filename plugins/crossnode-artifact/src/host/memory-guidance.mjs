import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACT_INTENSITIES as levels } from '../shared/contracts.mjs';

export const GUIDANCE_MEMORY_SLUG = 'crossnode-artifact';
export const GUIDANCE_MEMORY_SCOPE = 'global';
export const GUIDANCE_SCHEMA_VERSION = 6;
export const GUIDANCE_MANAGED_TAG = 'crossnode-artifact-managed';
export const GUIDANCE_MODES = Object.freeze({
  GLOBAL_MEMORY: 'global_memory', SKILL_FALLBACK: 'skill_fallback', OFF: 'off',
});
export const SKILL_CONFLICT_POLICIES = Object.freeze({
  GLOBAL_MEMORY_PRIORITY: 'global_memory_priority', YIELD_TO_SKILL: 'yield_to_skill',
});
export const MEMORY_BUDGET_CONSTANTS = Object.freeze({
  MEMORY_PROMPT_MAX_CHARS: 4000, PROMPT_PREFERENCE_SHARE: 0.5, PREFERENCE_SHARE_CHARS: 2000,
  MEMORY_MAX_SUMMARY_CHARS: 300, MEMORY_MAX_ACTIVE_PER_SCOPE: 128,
});

const target = Object.freeze({ slug: GUIDANCE_MEMORY_SLUG, scope_kind: GUIDANCE_MEMORY_SCOPE });
const tags = [GUIDANCE_MANAGED_TAG, 'schema-v' + GUIDANCE_SCHEMA_VERSION];
const count = text => [...text].length;
const percent = (n, max) => Number((n * 100 / max).toFixed(2));

const visualCases = '纯文字说不清的架构流程图、示意图、可调工具或独立网页';
const standardCases = visualCases + '、多方案对比结论、图文对比报告、可独立保存或复用的完整文档、长任务完工汇报（修改 ≥3 个文件或执行 ≥5 步工具调用）';
const rules = {
  [levels.MINIMAL]: {
    brief: '精简仅建纯文字说不清的图或交互，拿不准放正文',
    scenes: '精简档仅在用户明确要求或需要' + visualCases + '时建产物。拿不准就放正文。',
    examples: '建架构流程图，不建方案文字对比或长任务完工总结。',
  },
  [levels.STANDARD]: {
    brief: '标准默认建图/交互、多方案或图文对比、长任务完工(改≥3文件或≥5次工具)、完整文档，宜存档或横看就建',
    scenes: '标准档默认建产物的场景包括' + standardCases + '。拿不准时适合单独保存或横屏查看就建，否则放正文。',
    examples: '建 A/B 对比表、长任务完工总结，不建短解释或单段代码。',
  },
  [levels.ACTIVE]: {
    brief: '积极建图/交互、对比、长任务完工(改≥3文件或≥5次工具)、文档、分点方案、评审、排查、总结，非简单问答优先建',
    scenes: '积极档默认建产物的场景包括' + standardCases + '、分点方案、代码评审清单、多步排查指南和结构化总结。拿不准时，非简单问答优先建。',
    examples: '建分点排查步骤，不建一句话问答或简单确认。',
  },
};
const example = ['```cn-artifact', 'v=1', 'id=req-flow', 'rev=1', '```'].join('\n');

export function getManagedGuidanceSpec(artifactIntensity = levels.STANDARD) {
  if (!Object.values(levels).includes(artifactIntensity)) fail('INVALID_SETTINGS');
  const rule = rules[artifactIntensity];
  const title = '产物引导';
  const summary = '每轮交付前memory_read(global,crossnode-artifact)查档，用户优先。' + rule.brief +
    '。进度/中间态/短答/确认/无成果失败不建。合并1份，原id升rev，正文仅结论。声明式json，明要HTML照写(隔离交互预览)。' +
    '.crossnode-artifacts/<id>.r<rev>.<ext>写成后在引用处放cn-artifact围栏三行v=1/id=/rev=';
  const policy = [
    '交付前按本轮档位判断，优先遵从用户明确要求或禁止。' + rule.scenes + rule.examples,
    '进度播报、中间态、短问答、简单确认、无实质成果的失败汇报、单段代码、命令、改正则、diff、日志、报错堆栈默认不建。勿按行数判断。',
    '每条回复最多 1 个主产物，多项合并。已有产物优先更新，沿用原 id，rev + 1。正文只给结论或短摘要，不复述全文。',
  ];
  const pointer = [
    '确认文件已写入后，根据回复结构自行选择位置，让围栏与引用它的段落自然衔接。每份只放一次，不附额外字段。写入失败、文件缺失或指针不合法时不发指针，不反复报错。',
    '例如写入 .crossnode-artifacts/req-flow.r1.mmd 后使用下列围栏，实际使用时替换 id 和 rev。',
    example,
  ];
  const turnGuidance = [
    ...policy,
    '写项目内 .crossnode-artifacts/<id>.r<rev>.<ext>，mmd/md/json/html/svg 离线单文件≤2MiB，禁外链、父页和覆盖旧版。声明式 json ≤128KiB，详见 memory_read。图文报告用 md 嵌本地图片，无整批张数与总量上限，大图建议适当压缩保流畅。图片按原位显示，图注写在方括号内，连续图片自动排成网格。',
    '写成后在引用处放一次围栏，替换示例 id 和 rev，失败或格式错误不发。',
    example,
  ].join('\n');
  const content = [
    '已有对话每轮交付前请重读 memory_read(global, crossnode-artifact)，以最新有效规则为准。若已停用或归档，不再沿用旧规则。',
    ...policy,
    '正文图片预览独立于档位，本地位图逐张独立加载，不设整批张数与总大小上限。大图建议适当压缩以加快预览，也可直接用原图。图文报告用 md 内嵌项目内本地图片，如 ![优化前](docs/before.png)，图片原位显示，方括号内的图注跟在图片下方。连续独立图片自动排成网格，插入正文即可分组。超出预览预算的图片在下方图库查看。',
    '看结构用 mmd（流程、时序、状态图），并排对比表或长文档用 md，测算器和参数图优先用声明式 json（气泡内可调，无脚本）。明确要求 HTML、网页或复杂排版时写 html（隔离子进程交互，默认断网禁外链），关键结果仍写进回复。纯静态示意图可用 svg。',
    '在本轮项目根目录写离线单文件 .crossnode-artifacts/<id>.r<rev>.<ext>，≤2MiB（声明式 json ≤128KiB），不联网、不引用外链或父页。id 用 2–64 位小写字母、数字、下划线或连字符，以字母或数字开头，避开设备名；rev 从 1 起递增，不覆盖旧文件。',
    '声明式交互 json 仅支持 calculator（测算器）与 param-chart（参数图表），禁止看板筛选、禁止任意 Chart.js/ECharts 配置或 HTML 富文本。顶层严格白名单字段：schema="cn-artifact-interactive/v1"、kind("calculator"|"param-chart")、title(≤80字)、summary?(≤180字)、images?(项目内本地位图路径的字符串数组，无整批张数上限，大图建议适当压缩保流畅)、controls(1–16项)、presets?(0–8项)、formulas?(0–24项无环DAG)、metrics(0–12项，calculator必填)、notice?({when,text,tone?:"info"|"warn"})、breakdown?({title?,items:[{label,expr,tone?:"a"|"b"|"c"|"d"}]})、table?({title?,sweepControl,values:[2–12数],includeCurrent?,columns:[{label,expr,format?,unit?,decimals?}]})、chart?(param-chart必填：{type:"line"|"bar"|"area"|"scatter",title?,x:{param,label?,min,max,steps(2–60),unit?},yLabel?,yUnit?,yFormat?,markerControl?,series:[{name,expr,tone?}]})。',
    'controls 项字段：slider/number 用 {id,label,type,min,max,step,default,unit?}（禁 options）；select 用 {id,label,type,options:[{label,value}],default,unit?}（2–12个有限数值选项，禁 min/max/step）。id 匹配 ^[a-zA-Z_][a-zA-Z0-9_]{0,31}$；format 限 number|integer|percent|currency|duration_ms|ratio，decimals 限 0–4，emphasis 限 primary|neutral|warn|good。',
    '所有 expr/when（≤240字符、AST深度≤12、≤64节点）仅用数值/布尔运算（+ - * / % > >= < <= == != && || ! ? :）及白名单函数（min/max/abs/round/floor/ceil/sqrt/log/log10/exp/pow/clamp/if），禁字符串、属性访问与脚本。',
    ...pointer,
  ].join('\n');
  const titleChars = count(title);
  const summaryChars = count(summary);
  const totalIndexChars = titleChars + summaryChars;
  const budget = MEMORY_BUDGET_CONSTANTS;
  return {
    ...target, schemaVersion: GUIDANCE_SCHEMA_VERSION, artifactIntensity, title, summary, content, turnGuidance, tags: [...tags],
    metrics: {
      titleChars, summaryChars, totalIndexChars, contentChars: count(content),
      preferenceSharePct: percent(totalIndexChars, budget.PREFERENCE_SHARE_CHARS),
      totalPromptBudgetPct: percent(totalIndexChars, budget.MEMORY_PROMPT_MAX_CHARS),
      summaryCapPct: percent(summaryChars, budget.MEMORY_MAX_SUMMARY_CHARS),
      savedCharsVsV1: 268 - totalIndexChars,
    },
  };
}

export function getWithdrawalPlaceholderSpec() {
  const message = '引导已停用，当前无生效规则。';
  return { ...target, title: '产物引导（已停用）', summary: message, content: message, tags: [...tags] };
}

const placeholder = getWithdrawalPlaceholderSpec();
const injectionScope = '跨所有项目与全部支持持久记忆注入的 Provider 新会话。摘要可能受可用预算限制。已有对话需重新读取该条目才能获取最新档位。';
const withdrawalBoundary = '停用或关闭时先覆写为无害占位再 archive。成功后新会话活跃索引即刻移除此项，memory_read 仅见无害占位；已注入的会话不追溯清除。CrossNode memory.revisions 审计账本仍保留历史版本，本条目不含敏感信息。';
const explanation = '切换到 Skill 或选择退让时撤回全局记忆。全局记忆优先时不另发插件内 Skill，外部活跃绑定需在扩展库解除。关闭引导不更改外部绑定。';

function same(entry, expected) {
  return entry?.title === expected.title && entry.summary === expected.summary &&
    entry.content === expected.content && Array.isArray(entry.tags) &&
    entry.tags.length === expected.tags.length && expected.tags.every(tag => entry.tags.includes(tag));
}

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function validateEntry(entry) {
  if (typeof entry?.id !== 'string' || !entry.id || entry.slug !== target.slug ||
      entry.scope_kind !== target.scope_kind || !['active', 'archived'].includes(entry.status) ||
      !['agent_auto', 'manual', 'swarm_decision'].includes(entry.source_kind) ||
      !Number.isSafeInteger(entry.current_rev) || entry.current_rev < 1) fail('INVALID_RESPONSE');
  return entry;
}

// The dedicated global slug is our whole managed block. A matching slug,
// remembered ID, or agent_auto source alone never authorizes a replacement.
function assertManaged(entry) {
  if (!entry) return;
  if (entry.source_kind === 'manual') fail('MANUAL_ENTRY_CONFLICT');
  const version = Array.isArray(entry.tags) && entry.tags.length === 2 &&
    entry.tags.includes(GUIDANCE_MANAGED_TAG) &&
    entry.tags.find(tag => typeof tag === 'string' && /^schema-v[1-9]\d*$/.test(tag));
  if (entry.source_kind !== 'agent_auto' || !version ||
      Number(version.slice('schema-v'.length)) > GUIDANCE_SCHEMA_VERSION) fail('UNMANAGED_ENTRY_CONFLICT');
}

function liveView(entry, spec) {
  if (!entry) return null;
  return {
    id: entry.id, status: entry.status, current_rev: entry.current_rev, updated_at: entry.updated_at,
    isPlaceholder: same(entry, placeholder), matchesSpec: same(entry, spec),
  };
}

// Avoid retaining RPC payloads, foreign memory contents or extension config in the UI/state.
function bindingView(info, mode, policy) {
  const list = Array.isArray(info) ? info : info?.bindings ?? [];
  if (!Array.isArray(list)) fail('INVALID_SKILL_BINDINGS');
  const bindings = list.filter(b => b && b.enabled !== false && b.active !== false && !b.archived_at)
    .map(b => typeof b === 'string' ? b : Object.fromEntries(
      ['provider', 'agent_profile_id', 'profile_id', 'extension_id', 'providerId', 'profileId', 'extensionId']
        .filter(key => typeof b[key] === 'string').map(key => [key, b[key]])));
  const detected = info === true || info?.active === true || info?.hasActiveBinding === true ||
    info?.detected === true || bindings.length > 0;
  const resolution = !detected ? 'none' : mode === GUIDANCE_MODES.GLOBAL_MEMORY ? policy : mode;
  const warning = resolution === SKILL_CONFLICT_POLICIES.GLOBAL_MEMORY_PRIORITY
    ? '检测到外部 Skill 活跃绑定。全局记忆优先，外部绑定仍可能重复注入，请在扩展库解除绑定。'
    : null;
  return { detected, bindings, resolution, warning, explanation };
}

const defaults = {
  mode: GUIDANCE_MODES.GLOBAL_MEMORY, skillConflictPolicy: SKILL_CONFLICT_POLICIES.GLOBAL_MEMORY_PRIORITY,
  schemaVersion: GUIDANCE_SCHEMA_VERSION, effectiveState: 'unknown', lastSync: null,
  managedEntryId: null, managedRev: null, liveEntry: null, skillConflict: bindingView(null),
};

export function createMemoryGuidanceManager({ dataDir, rpc, log, getSkillBindingInfo, setTurnGuidance }) {
  const turnGuidanceAvailable = typeof setTurnGuidance === 'function';
  const filename = path.join(dataDir, 'memory-guidance-state.json');
  // A manager handles one plugin installation. Only settings choose the level.
  // This in-memory snapshot is never restored from the diagnostics file.
  let spec = getManagedGuidanceSpec();
  let state = structuredClone(defaults);
  let initialized = false;
  // Keep an overlapping dispose/settings change behind any outstanding write.
  let queue = Promise.resolve();
  function serial(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  async function save() {
    await mkdir(dataDir, { recursive: true });
    const temp = filename + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temp, filename);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }

  function failure(err, trigger, action) {
    const code = typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]{0,62}$/.test(err.code)
      ? err.code : 'RPC_ERROR';
    const manual = code === 'MANUAL_ENTRY_CONFLICT';
    const error = action === 'turn_guidance' ? '逐轮引导同步失败，请重试同步。'
      : manual ? '同名记忆由用户手工维护，插件不会覆盖或归档。'
      : code === 'UNMANAGED_ENTRY_CONFLICT' ? '同名记忆缺少可识别的插件标记或来自更新版本，已保留原文。'
      : '全局记忆同步失败（' + action + ' / ' + code + '），请核对远端状态后重试。';
    try { log?.(error); } catch { /* logging cannot prevent withdrawal */ }
    return { ok: false, state: manual ? 'blocked_manual_conflict' : 'error', code, error,
      trigger, action, at: new Date().toISOString() };
  }

  async function record(result) {
    // Publish inside the same queue as the memory CAS. A concurrent withdrawal
    // must always run after any earlier publication, including failed syncs.
    if (turnGuidanceAvailable) {
      try {
        await setTurnGuidance(result.ok && result.state === 'active' ? spec.turnGuidance : null);
      } catch (err) {
        try { await setTurnGuidance(null); } catch { /* surface the original error */ }
        result = failure(err, result.trigger, 'turn_guidance');
      }
    }
    state.effectiveState = result.state;
    state.lastSync = result;
    try { await save(); }
    catch {
      state.lastSync = failure({ code: 'STATE_WRITE_FAILED' }, result.trigger, 'save');
      state.effectiveState = 'error';
    }
    return structuredClone({ ...state.lastSync, liveEntry: state.liveEntry, skillConflict: state.skillConflict });
  }

  async function loadState() {
    if (initialized) return;
    try {
      const parsed = JSON.parse(await readFile(filename, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('INVALID_STATE');
      for (const key of Object.keys(defaults)) if (Object.hasOwn(parsed, key)) state[key] = parsed[key];
      state.schemaVersion = GUIDANCE_SCHEMA_VERSION;
    } catch (err) {
      if (err.code === 'ENOENT') await save();
      else fail('STATE_READ_FAILED');
    }
    initialized = true;
  }

  async function call(method, params) {
    if (typeof rpc !== 'function') fail('RPC_UNAVAILABLE');
    const value = await rpc(method, params);
    if (value?.error || value?.ok === false) fail(value.error?.code ?? value.code ?? 'RPC_ERROR');
    if (value === undefined) fail('INVALID_RESPONSE');
    return value;
  }

  async function readRemote() {
    // Unknown until a fresh lookup succeeds. A failed refresh must not leave
    // the last known remote status looking current.
    state.liveEntry = null;
    let value;
    try { value = await call('memory.get', { ...target }); }
    catch (err) {
      if (err?.code !== 'NOT_FOUND') throw err;
      value = null;
    }
    const entry = value && Object.hasOwn(value, 'entry') ? value.entry : value;
    if (entry !== null) validateEntry(entry);
    state.liveEntry = liveView(entry, spec);
    return entry;
  }

  async function mutate(method, params, prior, expected, status) {
    const hash = createHash('sha256').update(JSON.stringify([method, prior?.id, params])).digest('hex');
    const value = await call(method, { ...params, idempotency_key: 'cn_artifact_' + hash });
    // A replay may represent an older state, e.g. after the entry was deleted.
    const entry = value?.replayed ? await readRemote() : validateEntry(value?.entry ?? value);
    if (entry?.status !== status || !same(entry, expected) || entry.source_kind !== 'agent_auto' ||
        (prior && entry.id !== prior.id) || entry.current_rev <= (prior?.current_rev ?? 0)) fail('STALE_RESPONSE');
    state.liveEntry = liveView(entry, spec);
    state.managedEntryId = entry.id;
    state.managedRev = entry.current_rev;
    return entry;
  }

  function upsert(prior, { title, summary, content, tags }, reason) {
    return mutate('memory.upsert', {
      ...target, title, summary, content, tags: [...tags], reason, source_kind: 'agent_auto',
      expected_rev: prior?.current_rev ?? 0,
    }, prior, { title, summary, content, tags }, 'active');
  }

  function settingsOf(settings = {}) {
    return {
      mode: settings.guidanceMode ?? GUIDANCE_MODES.GLOBAL_MEMORY,
      skillConflictPolicy: settings.skillConflictPolicy ?? SKILL_CONFLICT_POLICIES.GLOBAL_MEMORY_PRIORITY,
    };
  }

  async function checkBindings(mode, policy) {
    if (!getSkillBindingInfo) return bindingView(null, mode, policy);
    return bindingView(await getSkillBindingInfo(), mode, policy);
  }

  async function sync(settings, trigger, directWithdrawal) {
    let action = 'init';
    try {
      await loadState();
      let destination = 'withdrawn';
      let reason = directWithdrawal;
      if (settings) {
        const { mode, skillConflictPolicy } = settingsOf(settings);
        if (!Object.values(GUIDANCE_MODES).includes(mode) ||
            !Object.values(SKILL_CONFLICT_POLICIES).includes(skillConflictPolicy)) fail('INVALID_SETTINGS');
        spec = getManagedGuidanceSpec(settings.artifactIntensity);
        Object.assign(state, { mode, skillConflictPolicy });
        action = 'check_skill';
        // A broken Skill query must never prevent the user from turning guidance off.
        try {
          state.skillConflict = await checkBindings(mode, skillConflictPolicy);
        } catch (err) {
          if (mode === GUIDANCE_MODES.GLOBAL_MEMORY) throw err;
          state.skillConflict = { ...bindingView(null, mode, skillConflictPolicy),
            resolution: 'unknown', warning: '无法核实外部 Skill 绑定，仍执行全局记忆撤回。' };
        }
        if (mode === GUIDANCE_MODES.OFF) {
          reason = '用户关闭 Artifact 引导';
          destination = 'disabled';
        } else if (mode === GUIDANCE_MODES.SKILL_FALLBACK) {
          reason = '已切换至 Skill 兜底模式，撤回全局记忆防止重复注入';
          destination = 'withdrawn_for_skill';
        } else if (state.skillConflict.detected && skillConflictPolicy === SKILL_CONFLICT_POLICIES.YIELD_TO_SKILL) {
          reason = '检测到已绑定 Skill，按去重策略自动退让撤回全局记忆';
          destination = 'yielded_to_skill';
        } else {
          destination = 'active';
          reason = '同步 Artifact 全局引导 v' + GUIDANCE_SCHEMA_VERSION;
        }
      }

      action = 'get';
      let entry = await readRemote();
      // Owner RPCs bypass agent-side manual protections. Never override user edits,
      // even if a user preserved our tags or retained the previous record ID.
      assertManaged(entry);
      action = 'noop';
      if (destination === 'active') {
        if (entry?.status !== 'active' || !same(entry, spec)) {
          action = entry ? 'update' : 'create';
          entry = await upsert(entry, spec, reason);
        }
      } else if (entry) {
        if (!same(entry, placeholder)) {
          action = 'placeholder';
          entry = await upsert(entry, placeholder, reason);
        }
        if (entry.status === 'active') {
          action = 'archive';
          entry = await mutate('memory.archive', {
            entry_id: entry.id, expected_rev: entry.current_rev, reason,
          }, entry, placeholder, 'archived');
        }
      }
      state.managedEntryId = entry?.id ?? null;
      state.managedRev = entry?.current_rev ?? null;
      return await record({ ok: true, state: destination, action, trigger, at: new Date().toISOString() });
    } catch (err) {
      return record(failure(err, trigger, action));
    }
  }

  function view(settings) {
    const requested = settings ? getManagedGuidanceSpec(settings.artifactIntensity) : spec;
    return structuredClone({
      ...target, ...(settings ? settingsOf(settings) : { mode: state.mode, skillConflictPolicy: state.skillConflictPolicy }),
      effectiveState: state.effectiveState, injectionScope, spec: requested,
      artifactIntensity: requested.artifactIntensity, turnGuidanceAvailable,
      liveEntry: requested.artifactIntensity === spec.artifactIntensity ? state.liveEntry : null,
      managedEntryId: state.managedEntryId, managedRev: state.managedRev, schemaVersion: GUIDANCE_SCHEMA_VERSION,
      lastSync: state.lastSync, skillCoexistence: state.skillConflict, withdrawalBoundary,
    });
  }

  return {
    init: () => serial(async () => {
      try { await loadState(); }
      catch (err) { return record(failure(err, 'init', 'init')); }
      return view();
    }),
    syncForSettings: (settings = {}, { trigger = 'manual' } = {}) =>
      serial(() => sync(settings, trigger)),
    withdraw: ({ reason = '插件停用，撤回全局记忆', trigger = 'manual' } = {}) =>
      serial(() => sync(null, trigger, reason)),
    getStatus: ({ settings, refreshRemote = false } = {}) => serial(async () => {
      try {
        await loadState();
        if (refreshRemote) {
          if (settings) spec = getManagedGuidanceSpec(settings.artifactIntensity);
          const entry = await readRemote();
          const { mode, skillConflictPolicy } = settings ? settingsOf(settings) : state;
          state.skillConflict = await checkBindings(mode, skillConflictPolicy);
          assertManaged(entry);
          if (state.effectiveState === 'active' && !(entry?.status === 'active' && same(entry, spec)))
            fail('REMOTE_STATE_CHANGED');
          if (['disabled', 'withdrawn', 'withdrawn_for_skill', 'yielded_to_skill'].includes(state.effectiveState)
              && entry && (entry.status !== 'archived' || !same(entry, placeholder))) fail('REMOTE_STATE_CHANGED');
        }
      } catch (err) { await record(failure(err, 'refresh', 'get')); }
      return view(settings);
    }),
  };
}
