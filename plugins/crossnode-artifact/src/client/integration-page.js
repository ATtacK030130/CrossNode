/**
 * 插件页（`cn.addPage`）：默认页 = 人话化的「产物预览」设置与状态（Linear 分组卡）；
 * 「高级与诊断」默认折叠，展开后 100% 保留原有全部诊断能力与测试契约。
 * Also serves as the official `cn.openPage` fallback when topbar panel selectors change.
 */

import {
  ARTIFACTS_REL_DIR,
  ARTIFACT_INTENSITIES as levels,
  GATE_STATES,
  GUIDANCE_MODES,
  HOST_METHODS,
  PLUGIN_BUILD_TAG,
  SKILL_CONFLICT_POLICIES,
} from '../shared/contracts.mjs';
import { runRealShellProbe } from '../gate-probe/probe-spec.mjs';
import { inspectPanelAnchor } from './panel-opener.js';
import { buildDiagnosticsPayload } from './panel.js';

const intensityOptions = [
  { value: levels.MINIMAL, label: '精简', example: '只在你明确要求或纯文字说不清时生成，例如架构流程图。文字对比留在正文。' },
  { value: levels.STANDARD, label: '标准（默认）', example: '也会生成方案或图文对比、长任务完工汇报和可复用文档，例如 A/B 对比表。' },
  { value: levels.ACTIVE, label: '积极', example: '还会把分点方案、代码评审清单、排查指南和结构化总结做成产物，例如分步排查清单。' },
];

function guidanceStateMeta(state) {
  switch (state) {
    case 'active':
      return { label: '已启用（活跃注入中）', cls: 'cn-art-pill cn-art-pill--ok' };
    case 'withdrawn_for_skill':
      return { label: '已撤回（当前走 Skill 兜底）', cls: 'cn-art-pill' };
    case 'yielded_to_skill':
      return { label: '已自动退让给 Skill（防重复注入）', cls: 'cn-art-pill cn-art-pill--warn' };
    case 'disabled':
      return { label: '已关闭并撤回', cls: 'cn-art-pill' };
    case 'blocked_manual_conflict':
      return { label: '已阻断（检测到同名手工记忆）', cls: 'cn-art-pill cn-art-pill--err' };
    case 'error':
      return { label: '同步失败（请查看错误详情）', cls: 'cn-art-pill cn-art-pill--err' };
    default:
      return { label: state || '未知', cls: 'cn-art-pill' };
  }
}

function formatHitCount(value) {
  if (value === null || value === undefined) return '未测';
  return String(value);
}

function formatProbeValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createIntegrationPageComponent(cn, sharedStore, PreviewPanelComponent) {
  const { h, React, ui } = cn;

  return function ArtifactIntegrationPage(props) {
    const [state, setState] = React.useState(() => sharedStore.getState());
    const [integrations, setIntegrations] = React.useState(null);
    const [guidance, setGuidance] = React.useState(() => sharedStore.getState()?.guidance || null);
    const [guidanceBusy, setGuidanceBusy] = React.useState(false);
    const [showGuidanceFull, setShowGuidanceFull] = React.useState(false);
    // Epoch 33：高级与诊断默认折叠，默认页零工程黑话（展开后才渲染诊断 DOM）
    const [showAdvanced, setShowAdvanced] = React.useState(false);
    const [probeRunning, setProbeRunning] = React.useState(false);
    const [probeReport, setProbeReport] = React.useState(() => sharedStore.getState()?.gateEvidence || null);
    const [activeSection, setActiveSection] = React.useState(() =>
      sharedStore.consumeFallbackPreviewFlag() ? 'preview' : 'diagnostics',
    );
    const [diagCopied, setDiagCopied] = React.useState(false);
    const diagTimerRef = React.useRef(null);

    // Epoch 30 · 清单 5：诊断页一键复制脱敏诊断信息（与侧栏同源实现，零产物正文 / 零路径 / 零凭证）
    const handleCopyDiagnostics = () => {
      let text = '';
      try {
        text = JSON.stringify(buildDiagnosticsPayload({ pluginState: state, selected: null, hostTheme: null }), null, 2);
      } catch {
        cn.toast?.('诊断信息序列化失败', 'bad');
        return;
      }
      const clip = globalThis.navigator?.clipboard;
      if (!clip || typeof clip.writeText !== 'function') {
        cn.toast?.('剪贴板不可用，无法复制诊断信息', 'bad');
        return;
      }
      clip.writeText(text).then(
        () => {
          setDiagCopied(true);
          if (diagTimerRef.current) clearTimeout(diagTimerRef.current);
          diagTimerRef.current = setTimeout(() => setDiagCopied(false), 1600);
          cn.toast?.('已复制诊断信息（已脱敏，不含产物正文、本地路径与任何凭证）', 'ok');
        },
        () => cn.toast?.('复制诊断信息失败（剪贴板被拒绝）', 'bad'),
      );
    };

    React.useEffect(() => () => {
      if (diagTimerRef.current) clearTimeout(diagTimerRef.current);
    }, []);

    const liveRoute = typeof cn.route === 'function' ? (() => { try { return cn.route(); } catch { return null; } })() : null;
    const activeProjectId = props?.projectId || liveRoute?.project || sharedStore.getContext?.()?.projectId || null;
    const [scanBusy, setScanBusy] = React.useState(false);
    const loadGenRef = React.useRef(0);

    const loadAll = React.useCallback(async () => {
      const gen = ++loadGenRef.current;
      try {
        const [st, integ, guid, gateRes] = await Promise.all([
          cn.host(HOST_METHODS.GET_STATE, activeProjectId ? { projectId: activeProjectId } : {}),
          cn.host(HOST_METHODS.GET_INTEGRATION_STATUS, {}),
          cn.host(HOST_METHODS.GET_GUIDANCE_STATUS, { refreshRemote: true }).catch(() => null),
          cn.host(HOST_METHODS.GET_GATE_STATUS, {}).catch(() => null),
        ]);
        if (loadGenRef.current !== gen) return;
        if (st) {
          sharedStore.setPluginState(st);
          setState(st);
          if (st.guidance && !guid) setGuidance(st.guidance);
          setProbeReport(st.gateEvidence || null);
        }
        if (gateRes) {
          setProbeReport(gateRes.evidence || null);
        }
        if (integ) setIntegrations(integ);
        if (guid?.status) setGuidance(guid.status);
        else if (guid && guid.slug) setGuidance(guid);
      } catch {
        // ignore
      }
    }, [activeProjectId]);

    React.useEffect(() => {
      void loadAll();
      return sharedStore.subscribe((next) => {
        setState({ ...next.pluginState });
        if (next.pluginState?.guidance) {
          setGuidance(next.pluginState.guidance);
        }
        if (Object.prototype.hasOwnProperty.call(next.pluginState || {}, 'gateEvidence')) {
          setProbeReport(next.pluginState.gateEvidence || null);
        }
        if (next.openFallbackPreview) {
          sharedStore.consumeFallbackPreviewFlag();
          setActiveSection('preview');
        }
      });
    }, [loadAll]);

    const updateSetting = async (patch) => {
      const changesGuidance = Boolean(patch.guidanceMode || patch.skillConflictPolicy || patch.artifactIntensity);
      if (changesGuidance) {
        loadGenRef.current++;
        setGuidanceBusy(true);
      }
      try {
        const next = await cn.host(HOST_METHODS.UPDATE_SETTINGS, patch);
        // A running pre-intensity host silently ignores unknown settings and still
        // returns ok. Only acknowledge the value the host actually accepted.
        if (patch.artifactIntensity && (next?.ok === false ||
            next?.settings?.artifactIntensity !== patch.artifactIntensity)) {
          cn.toast?.('出产物强度未保存。请重新加载产物预览插件后重试。', 'bad');
          await loadAll();
          return;
        }
        if (next?.settings) {
          const merged = {
            ...sharedStore.getState(),
            settings: next.settings,
            ...(next.guidance ? { guidance: next.guidance } : {}),
          };
          sharedStore.setPluginState(merged);
          setState(merged);
          if (next.guidance) setGuidance(next.guidance);
          if (next.guidanceSync && next.guidanceSync.ok === false) {
            cn.toast?.(`引导同步失败：${next.guidanceSync.error || '请查看诊断卡片详情'}`, 'bad');
          } else {
            cn.toast?.('设置已更新', 'ok');
          }
        }
      } catch (err) {
        cn.toast?.(`更新设置失败：${err?.message || String(err)}`, 'bad');
      } finally {
        if (changesGuidance) setGuidanceBusy(false);
      }
    };

    const handleSyncGuidance = async () => {
      setGuidanceBusy(true);
      try {
        const res = await cn.host(HOST_METHODS.SYNC_GUIDANCE, {});
        if (res?.status) setGuidance(res.status);
        if (res?.ok === false) {
          cn.toast?.(`全局记忆同步失败：${res.error || '未知错误'}`, 'bad');
        } else {
          cn.toast?.('全局记忆轻引导已对账同步', 'ok');
        }
      } catch (err) {
        cn.toast?.(`同步出错：${err?.message || String(err)}`, 'bad');
      } finally {
        setGuidanceBusy(false);
      }
    };

    const handleWithdrawGuidance = async () => {
      setGuidanceBusy(true);
      try {
        const res = await cn.host(HOST_METHODS.WITHDRAW_GUIDANCE, { reason: '用户在 Artifact 诊断页手动撤回全局记忆轻引导' });
        if (res?.status) setGuidance(res.status);
        if (res?.ok === false) {
          cn.toast?.(`撤回失败：${res.error || '未知错误'}`, 'bad');
        } else {
          cn.toast?.('已先覆写为无害占位并归档撤回', 'ok');
        }
      } catch (err) {
        cn.toast?.(`撤回出错：${err?.message || String(err)}`, 'bad');
      } finally {
        setGuidanceBusy(false);
      }
    };

    const handleRunRealShellProbe = async () => {
      setProbeRunning(true);
      setProbeReport(null);
      try {
        const started = await cn.host(HOST_METHODS.START_GATE_PROBE, {
          workbenchOrigin: globalThis.location?.origin || '',
        });
        if (!started?.ok || !started.url) {
          cn.toast?.(started?.reason || '无法启动实壳硬门禁探针', 'bad');
          setProbeRunning(false);
          return;
        }
        const report = await runRealShellProbe({
          url: started.url,
          origin: started.origin,
          nonce: started.nonce,
        });
        const verified = await cn.host(HOST_METHODS.REPORT_GATE_RESULT, {
          probeId: started.probeId,
          nonce: started.nonce,
          report,
          userAgent: globalThis.navigator?.userAgent || '',
        });
        if (!verified?.ok) {
          cn.toast?.(verified?.reason || '主机核验失败，未更新门禁记录', 'bad');
          return;
        }
        const hostEvidenceReport = verified.evidence || null;
        setProbeReport(hostEvidenceReport);
        if (verified.gate) {
          const nextState = {
            ...state,
            gate: verified.gate,
            ...(hostEvidenceReport ? { gateEvidence: hostEvidenceReport } : {}),
          };
          setState(nextState);
          sharedStore.setPluginState(nextState);
        }
        cn.toast?.(
          `主机核验证据已落盘（${verified.evidencePath || 'gate-evidence-realshell.json'}）；生产预览保持静态锁定`,
          'info',
        );
      } catch (err) {
        cn.toast?.(`探针执行出错：${err?.message || String(err)}`, 'bad');
      } finally {
        setProbeRunning(false);
      }
    };

    const handleReconcile = async () => {
      await cn.host(HOST_METHODS.RECONCILE_INTEGRATIONS, {});
      await loadAll();
      cn.toast?.('已重新对账托管载体与租约', 'ok');
    };

    const handleRescanProject = async () => {
      setScanBusy(true);
      try {
        if (activeProjectId) {
          await cn.host(HOST_METHODS.LIST_ARTIFACTS, { projectId: activeProjectId });
        }
        await loadAll();
        cn.toast?.('已刷新当前项目产物与运行状态', 'ok');
      } catch (err) {
        cn.toast?.(`刷新失败：${err?.message || String(err)}`, 'bad');
      } finally {
        setScanBusy(false);
      }
    };

    const settings = state?.settings || {};
    const gate = state?.gate || { state: GATE_STATES.UNVERIFIED };
    const panelAnchor = inspectPanelAnchor();
    const bubbleDiag = sharedStore.getBubbleDiagnostics
      ? sharedStore.getBubbleDiagnostics()
      : (sharedStore.getDiagnostics ? sharedStore.getDiagnostics() : null);
    const evidencePath = gate.evidencePath || null;
    const guidanceMode = settings.guidanceMode || GUIDANCE_MODES.GLOBAL_MEMORY;
    const artifactIntensity = settings.artifactIntensity;
    const intensityAvailable = intensityOptions.some(opt => opt.value === artifactIntensity);
    const intensityHint = guidanceMode !== GUIDANCE_MODES.GLOBAL_MEMORY || guidance?.effectiveState === 'yielded_to_skill'
      ? '当前未使用自动引导。启用自动引导后才会应用所选档位。'
      : guidance?.turnGuidanceAvailable
        ? '同步后从下一轮开始应用。'
        : '同步后新对话会使用新档位，已有对话需由助手重新读取引导。';
    const skillConflictPolicy = settings.skillConflictPolicy || SKILL_CONFLICT_POLICIES.GLOBAL_MEMORY_PRIORITY;
    const gStateMeta = guidanceStateMeta(guidance?.effectiveState);
    const gMetrics = guidance?.spec?.metrics || null;
    const gLastSync = guidance?.lastSync || null;
    const gConflict = guidance?.skillCoexistence || null;
    const projectDiag = state?.projectDiagnostic || null;

    /* ---------------- Epoch 33 · 默认页人话化派生状态 ---------------- */

    const artifactCount = projectDiag
      ? (projectDiag.diskArtifactCount ?? projectDiag.ledgerCount ?? null)
      : null;
    const artifactCountText = projectDiag
      ? (typeof artifactCount === 'number' ? `${artifactCount} 个产物` : '暂无产物')
      : '未选择项目';

    const overview = (() => {
      if (bubbleDiag?.tripped) {
        return { tone: 'warn', text: '需留意 · 对话卡片已暂停，可改用右侧预览栏' };
      }
      if (projectDiag && !projectDiag.rootOk) {
        return { tone: 'err', text: '受限 · 当前项目目录暂不可读写' };
      }
      return { tone: 'ok', text: '正常 · 默认离线运行' };
    })();

    const engineStatus = (() => {
      const lb = state?.liveBrowser || null;
      const iso = state?.liveIsolation || null;
      const brand = lb?.brand || iso?.browserBrand || null;
      if (lb?.available || iso?.available) {
        return {
          right: '已就绪',
          text: `已检测到本机 ${brand || '浏览器'}，交互页面会在独立隔离窗口中运行。`,
        };
      }
      return {
        right: '静态预览',
        text: '未检测到可用浏览器，当前自动使用纯静态安全预览。',
      };
    })();

    const guidanceNotice = (() => {
      if (gConflict?.detected) {
        return {
          tone: 'warn',
          text: gConflict.warning
            || '检测到你已绑定同名技能，为避免同一会话重复注入两套规则，建议改用「仅用技能」。',
          actions: ['switch', 'retry'],
        };
      }
      if (guidance?.effectiveState === 'blocked_manual_conflict') {
        return {
          tone: 'warn',
          text: '检测到同名手工记忆，自动引导已暂停；可改用「仅用技能」或重试同步。',
          actions: ['switch', 'retry'],
        };
      }
      if (guidance?.effectiveState === 'error' || (gLastSync && gLastSync.ok === false)) {
        return {
          tone: 'err',
          text: '上次自动同步没成功，可点「重试同步」再试一次。',
          actions: ['retry'],
        };
      }
      return null;
    })();

    const renderSeg = (options, current, onPick, disabled) =>
      h('div', { className: 'cn-art-seg' },
        options.map((opt) =>
          h('button', {
            key: opt.value,
            type: 'button',
            className: current === opt.value ? 'cn-art-seg-btn is-active' : 'cn-art-seg-btn',
            'aria-pressed': current === opt.value,
            'data-cn-art-intensity': options === intensityOptions ? opt.value : undefined,
            title: opt.example,
            disabled: Boolean(disabled),
            onClick: () => onPick(opt.value),
          }, opt.label),
        ),
      );

    const settingRow = (title, desc, control) =>
      h('div', { className: 'cn-art-row' },
        h('div', { className: 'cn-art-row-main' },
          h('div', { className: 'cn-art-row-title' }, title),
          h('p', { className: 'cn-art-row-desc' }, desc),
        ),
        h('div', { className: 'cn-art-row-control' }, control),
      );

    const switchControl = (checked, onChange, onText, offText) =>
      h('label', { className: 'cn-art-switch' },
        h('input', { type: 'checkbox', checked: Boolean(checked), onChange }),
        h('span', { className: 'cn-art-switch-text' }, checked ? onText : offText),
      );

    return h('div', { className: 'cn-art-page' },
      h('div', { className: 'cn-art-page-header' },
        h('div', null,
          h('h2', { className: 'cn-art-page-title' }, '产物预览'),
          h('p', { className: 'cn-art-muted' }, '在对话与侧栏中离线查看图表、文档与交互页面'),
        ),
        h('div', { className: 'cn-art-toolbar-group' },
          h('button', {
            type: 'button',
            className: activeSection === 'diagnostics' ? 'cn-art-tab is-active' : 'cn-art-tab',
            onClick: () => setActiveSection('diagnostics'),
          }, '设置与状态'),
          h('button', {
            type: 'button',
            className: activeSection === 'preview' ? 'cn-art-tab is-active' : 'cn-art-tab',
            onClick: () => setActiveSection('preview'),
          }, '打开预览'),
          h('button', {
            type: 'button',
            className: 'cn-art-diag-copy-btn',
            'data-cn-art-copied': diagCopied ? '1' : null,
            onClick: handleCopyDiagnostics,
            title: '复制诊断信息（已脱敏，不含产物正文、本地路径与任何凭证）',
          }, diagCopied ? '已复制诊断信息' : '复制诊断信息'),
        ),
      ),

      activeSection === 'preview'
        ? h(PreviewPanelComponent, { projectId: props?.projectId, onClose: () => setActiveSection('diagnostics') })
        : h('div', { className: 'cn-art-settings' },

            // 顶部概览状态条：默认可见，一眼看懂
            h('section', { className: 'cn-art-overview', 'data-cn-art-overview': '1' },
              h('div', { className: 'cn-art-overview-item' },
                h('span', { className: `cn-art-status-dot cn-art-status-dot--${overview.tone}` }),
                h('div', { className: 'cn-art-overview-text' },
                  h('span', { className: 'cn-art-overview-label' }, '运行状态'),
                  h('span', { className: 'cn-art-overview-value' }, overview.text),
                ),
              ),
              h('div', { className: 'cn-art-overview-item' },
                h('div', { className: 'cn-art-overview-text' },
                  h('span', { className: 'cn-art-overview-label' }, '当前项目产物数'),
                  h('span', { className: 'cn-art-overview-value' }, artifactCountText),
                ),
                h('button', {
                  type: 'button',
                  className: 'cn-art-quiet-btn',
                  disabled: scanBusy,
                  onClick: () => void handleRescanProject(),
                }, scanBusy ? '刷新中…' : '刷新'),
              ),
              h('div', { className: 'cn-art-overview-item' },
                h('div', { className: 'cn-art-overview-text' },
                  h('span', { className: 'cn-art-overview-label' }, '常用入口'),
                  h('span', { className: 'cn-art-overview-value' }, '右侧预览栏与对话气泡'),
                ),
                h('button', {
                  type: 'button',
                  className: 'cn-art-quiet-btn',
                  onClick: () => setActiveSection('preview'),
                }, '打开预览'),
              ),
            ),

            // 分组 1 · 通用
            h('section', { className: 'cn-art-group', 'data-cn-art-group': 'general' },
              h('div', { className: 'cn-art-group-head' },
                h('h3', { className: 'cn-art-group-title' }, '通用'),
                h('p', { className: 'cn-art-group-desc' }, '决定产物卡片在哪里出现，以及 AI 是否自动生成可预览的产物文件。'),
              ),
              settingRow(
                '对话中显示产物卡片',
                'AI 生成图表、文档或页面时，直接在对话气泡内展示预览；关闭后仅在右侧预览栏查看。',
                switchControl(
                  settings.bubbleInjectionEnabled !== false,
                  (e) => void updateSetting({ bubbleInjectionEnabled: e.target.checked }),
                  '已开启',
                  '已关闭',
                ),
              ),
              settingRow(
                'AI 自动生成引导',
                '让 AI 知道如何输出可预览的产物文件；默认自动通过全局记忆轻量告知。',
                renderSeg(
                  [
                    { value: GUIDANCE_MODES.GLOBAL_MEMORY, label: '自动（推荐）' },
                    { value: GUIDANCE_MODES.SKILL_FALLBACK, label: '仅用技能' },
                    { value: GUIDANCE_MODES.OFF, label: '关闭' },
                  ],
                  guidanceMode,
                  (value) => void updateSetting({ guidanceMode: value }),
                  guidanceBusy,
                ),
              ),
              settingRow(
                '出产物强度',
                h('span', null,
                  intensityOptions.map(opt => h('span', { key: opt.value, style: { display: 'block' } },
                    h('strong', null, opt.label + ' '), opt.example,
                  )),
                  intensityAvailable
                    ? h('span', { style: { display: 'block', marginTop: '4px' } },
                        intensityHint + '各档均会自动预览正文中的本地图片。')
                    : h('strong', { role: 'status' },
                        '插件后台尚未支持强度设置。请重新加载产物预览插件。'),
                ),
                renderSeg(intensityOptions, artifactIntensity,
                  value => void updateSetting({ artifactIntensity: value }), guidanceBusy || !intensityAvailable),
              ),
              guidanceNotice && h('div', { className: `cn-art-note cn-art-note--${guidanceNotice.tone}` },
                h('span', { className: 'cn-art-note-text' }, guidanceNotice.text),
                h('div', { className: 'cn-art-toolbar-group' },
                  guidanceNotice.actions.includes('switch') && h('button', {
                    type: 'button',
                    className: 'cn-art-quiet-btn',
                    disabled: guidanceBusy,
                    onClick: () => void updateSetting({ guidanceMode: GUIDANCE_MODES.SKILL_FALLBACK }),
                  }, '改用「仅用技能」'),
                  guidanceNotice.actions.includes('retry') && h('button', {
                    type: 'button',
                    className: 'cn-art-quiet-btn',
                    disabled: guidanceBusy,
                    onClick: () => void handleSyncGuidance(),
                  }, '重试同步'),
                ),
              ),
            ),

            // 分组 2 · 外观
            h('section', { className: 'cn-art-group', 'data-cn-art-group': 'appearance' },
              h('div', { className: 'cn-art-group-head' },
                h('h3', { className: 'cn-art-group-title' }, '外观'),
                h('p', { className: 'cn-art-group-desc' }, '卡片在对话与预览栏里的配色方式。'),
              ),
              settingRow(
                '卡片配色风格',
                '按不同 AI 模型给卡片顶部染一抹浅色便于分辨，或全部使用统一中性配色。',
                renderSeg(
                  [
                    { value: 'provider', label: '按模型轻区分（默认）' },
                    { value: 'unified', label: '统一中性' },
                  ],
                  settings.styleMode === 'unified' ? 'unified' : 'provider',
                  (value) => void updateSetting({ styleMode: value }),
                  false,
                ),
              ),
            ),

            // 分组 3 · 交互与联网
            h('section', { className: 'cn-art-group', 'data-cn-art-group': 'runtime' },
              h('div', { className: 'cn-art-group-head' },
                h('h3', { className: 'cn-art-group-title' }, '交互与联网'),
                h('p', { className: 'cn-art-group-desc' }, '交互页面如何运行，以及产物能否访问外网。'),
              ),
              settingRow(
                '交互预览引擎',
                engineStatus.text,
                h('span', { className: 'cn-art-readonly-tag' }, engineStatus.right),
              ),
              settingRow(
                '外网访问方式',
                '所有产物默认完全离线；页面请求外部资源时会先拦截，仅在你明确勾选域名后放行本次加载，加载完自动恢复离线。',
                h('span', { className: 'cn-art-readonly-tag' }, '默认离线'),
              ),
            ),

            // 分组 4 · 存储
            h('section', { className: 'cn-art-group', 'data-cn-art-group': 'storage' },
              h('div', { className: 'cn-art-group-head' },
                h('h3', { className: 'cn-art-group-title' }, '存储'),
                h('p', { className: 'cn-art-group-desc' }, '产物保存在哪里、会不会被插件删除。'),
              ),
              settingRow(
                '产物保存位置',
                `保存在当前项目的 ${ARTIFACTS_REL_DIR}/ 目录，按版本保留历史文件；停用或卸载插件不会删除你的产物。`,
                h('button', {
                  type: 'button',
                  className: 'cn-art-quiet-btn',
                  disabled: scanBusy,
                  onClick: () => void handleRescanProject(),
                }, scanBusy ? '扫描中…' : '重新扫描'),
              ),
            ),

            // 独立危险 / 谨慎操作区
            h('section', { className: 'cn-art-group cn-art-group--danger', 'data-cn-art-group': 'danger' },
              h('div', { className: 'cn-art-group-head' },
                h('h3', { className: 'cn-art-group-title' }, '危险与谨慎操作'),
                h('p', { className: 'cn-art-group-desc' }, '修改以下开关会影响交互脚本或自动引导，请确认后果后再调整。'),
              ),
              settingRow(
                '允许交互页面运行脚本',
                '开启后可在隔离环境运行页面脚本（安全检查未通过时仍会自动锁定静态）；关闭将立即中断所有运行中的交互预览并强制切回静态快照。',
                switchControl(
                  settings.interactiveScriptsEnabled !== false,
                  (e) => void updateSetting({ interactiveScriptsEnabled: e.target.checked }),
                  '已开启',
                  '已关闭',
                ),
              ),
              settingRow(
                '实验性扩展目录扫描',
                '扫描项目非标准目录可能把普通文档或网页误识别为产物，目前维持默认关闭以保护项目文件。',
                h('span', { className: 'cn-art-readonly-tag' }, settings.s3AutoScanEnabled ? '已手动开启（实验）' : '默认关闭'),
              ),
              settingRow(
                '撤回 AI 全局引导 / 停用说明',
                `撤回后会将全局引导清空为无害占位并归档，后续新会话 AI 不再自动生成产物卡片（可随时在「通用」重新开启）；如需彻底停用插件，请在 CrossNode「设置 → 插件」关闭，绝不会删除 ${ARTIFACTS_REL_DIR}/ 文件。`,
                h('button', {
                  type: 'button',
                  className: 'cn-art-quiet-btn cn-art-danger-btn',
                  disabled: guidanceBusy || guidanceMode === GUIDANCE_MODES.OFF,
                  onClick: () => void updateSetting({ guidanceMode: GUIDANCE_MODES.OFF }),
                }, guidanceMode === GUIDANCE_MODES.OFF ? '已撤回' : '撤回全局引导'),
              ),
            ),

            // 分组 5 · 高级与诊断（默认折叠）
            h('section', { className: 'cn-art-group cn-art-group--advanced', 'data-cn-art-group': 'advanced' },
              h('div', { className: 'cn-art-group-head cn-art-group-head--row' },
                h('div', { className: 'cn-art-group-head-main' },
                  h('h3', { className: 'cn-art-group-title' }, '高级与诊断'),
                  h('p', { className: 'cn-art-group-desc' }, '供版本核对、安全门禁实测与接入排障使用，日常无需展开。'),
                ),
                h('button', {
                  type: 'button',
                  className: 'cn-art-quiet-btn cn-art-advanced-toggle',
                  'data-cn-art-advanced-toggle': '1',
                  'aria-expanded': showAdvanced ? 'true' : 'false',
                  onClick: () => setShowAdvanced((v) => !v),
                }, showAdvanced ? '收起' : '展开'),
              ),

              showAdvanced && h('div', { className: 'cn-art-advanced-body' },
                h('div', { className: 'cn-art-grid' },
                  // Card 0A: Real-Shell Bubble Injector & Ledger Live Self-Check
                  h('section', { className: 'cn-art-card cn-art-card--wide' },
                    h('div', { className: 'cn-art-card-head' },
                      h('div', { className: 'cn-art-toolbar-group' },
                        h('h3', { className: 'cn-art-card-title', style: { margin: 0 } }, '气泡卡片注入实时自检（CrossNode 0.6.3 真壳诊断）'),
                        h(
                          'span',
                          {
                            className: bubbleDiag?.tripped
                              ? 'cn-art-pill cn-art-pill--err'
                              : bubbleDiag?.observerActive && (state?.projectDiagnostic ? state.projectDiagnostic.rootOk : true)
                                ? 'cn-art-pill cn-art-pill--ok'
                                : 'cn-art-pill cn-art-pill--warn',
                          },
                          bubbleDiag?.tripped
                            ? '已熔断降级'
                            : bubbleDiag?.observerActive
                              ? '客户端已加载 · Observer 运行中'
                              : '客户端已加载 · 等待启动',
                        ),
                      ),
                      h('button', {
                        type: 'button',
                        className: 'cn-art-quiet-btn',
                        disabled: scanBusy,
                        onClick: () => void handleRescanProject(),
                      }, scanBusy ? '扫描中…' : '立即重扫当前项目账本'),
                    ),
                    h('div', { className: 'cn-art-guidance-meta' },
                      h('div', null,
                        (() => {
                          const clientTag = bubbleDiag?.buildTag || PLUGIN_BUILD_TAG;
                          const hostTag = state?.buildTag || state?.runtimeFingerprint?.buildTag || '-';
                          const fp = state?.runtimeFingerprint || null;
                          const matched = hostTag !== '-' && clientTag === hostTag;
                          const fileSummary = fp?.hostFiles
                            ? Object.entries(fp.hostFiles)
                                .map(([k, v]) => `${k.split('/').pop()}=${v?.sha12 || '-'}`)
                                .join(', ')
                            : '';
                          return `① 运行版本指纹（自证）：客户端=${clientTag}（revision=${bubbleDiag?.clientRevision || cn.info?.revision || '-'}）· 宿主=${hostTag}（runtime=${fp?.hostRuntimeId || '-'} · 启动=${fp?.hostStartedAt || '-'}）· 状态=${matched ? '宿主/客户端一致' : '版本不一致（请在插件页点击重新加载）'}${fileSummary ? ` · 文件指纹[${fileSummary}]` : ''}`;
                        })(),
                      ),
                      h('div', null,
                        `② Observer 与熔断：${bubbleDiag?.observerActive ? '已启动' : '未启动'} · 开关=${bubbleDiag?.enabled !== false ? '开' : '关'} · 熔断=${bubbleDiag?.tripped ? `是（${bubbleDiag.trippedReason || '未知'}）` : '否'} · 连续异常=${bubbleDiag?.consecutiveErrors ?? 0} · 累计扫描=${bubbleDiag?.totalScans ?? 0} · 指针缓存=${bubbleDiag?.cachedPointers ?? 0}`,
                      ),
                      h('div', { className: state?.projectDiagnostic && !state.projectDiagnostic.rootOk ? 'cn-art-error-text' : '' },
                        state?.projectDiagnostic
                          ? `③ 宿主项目与账本：projectId=${state.projectDiagnostic.projectId} · node_id=${state.projectDiagnostic.nodeId || '-'} · 本机根目录校验=${state.projectDiagnostic.rootOk ? '放行（OK）' : `拒绝（${state.projectDiagnostic.rootCode}：${state.projectDiagnostic.rootReason || ''}）`} · 磁盘产物=${state.projectDiagnostic.diskArtifactCount} · ledger 登记数=${state.projectDiagnostic.ledgerCount}`
                          : `③ 宿主项目与账本：当前项目=${activeProjectId || '未选择'}（点击右上角“立即重扫当前项目账本”可实时刷新）`,
                      ),
                      (() => {
                        const snap = bubbleDiag?.lastChatScan || bubbleDiag?.lastScan || null;
                        if (!snap) {
                          return h('div', null, '④ 最近会话 DOM 扫描：尚未进入会话视图（切回包含 cn-artifact 的会话页面后将自动扫描并记录快照）');
                        }
                        const p = snap.pathCounts || {};
                        const otherProjectWarn = snap.projectId && activeProjectId && snap.projectId !== activeProjectId
                          ? `（注意：该快照属于其他项目 ${snap.projectId}，请切回当前项目会话刷新）`
                          : '';
                        return h('div', { className: snap.error ? 'cn-art-error-text' : '' },
                          `④ 最近会话 DOM 扫描（${snap.at}）：所属项目=${snap.projectId || '-'} · conversation=${snap.conversationId || '-'}${otherProjectWarn} · 扫描 turn=${snap.turnsScanned} · 命中围栏=${snap.candidateFences}（有效=${snap.validFences}，安全排除=${snap.excludedFences}）· 已注入卡片=${snap.injectedCards}（deck=${snap.injectedDecks}）· 路径分布 timeline=${p.timeline ?? 0} / output=${p.output ?? 0} / legacy=${p.legacy ?? 0}${snap.error ? ` · 异常=${snap.error}` : ''}`,
                        );
                      })(),
                      h('div', null,
                        `⑤ 顶栏右侧面板锚点（${panelAnchor.selector}）：${panelAnchor.available ? (panelAnchor.expanded ? '已命中（当前已展开）' : '已命中（点击气泡卡片可展开）') : '当前页不可见（仅在会话页顶栏出现，退路 openPage 可用）'}`,
                      ),
                    ),
                    Array.isArray((bubbleDiag?.lastChatScan || bubbleDiag?.lastScan)?.fenceResults) &&
                      (bubbleDiag?.lastChatScan || bubbleDiag?.lastScan).fenceResults.length > 0 &&
                      h('div', { className: 'cn-art-probe-list' },
                        (bubbleDiag?.lastChatScan || bubbleDiag?.lastScan).fenceResults.slice(0, 12).map((fr, idx) =>
                          h('div', { key: `${fr.turnId}-${fr.id}-${idx}`, className: 'cn-art-probe-row cn-art-probe-row--wrap' },
                            h('span', {
                              className: fr.state === 'ready'
                                ? 'cn-art-pill cn-art-pill--ok'
                                : fr.state === 'streaming'
                                  ? 'cn-art-pill cn-art-pill--warn'
                                  : 'cn-art-pill cn-art-pill--err',
                            }, String(fr.state || 'unknown').toUpperCase()),
                            h('span', { className: 'cn-art-pill' }, fr.pathKind || '-'),
                            h('strong', null, `${fr.id}${fr.rev ? ` · r${fr.rev}` : ''}`),
                            h('span', { className: 'cn-art-muted' }, `turn=${fr.turnId}${fr.reason ? ` · ${fr.reason}` : ''}`),
                          ),
                        ),
                      ),
                  ),

                  // Card 0: Global Memory Light Guidance (Priority Path) & Skill Coexistence
                  h('section', { className: 'cn-art-card cn-art-card--wide' },
                    h('div', { className: 'cn-art-card-head' },
                      h('div', { className: 'cn-art-toolbar-group' },
                        h('h3', { className: 'cn-art-card-title', style: { margin: 0 } }, '全局记忆轻引导（优先路径）与 Skill 并存去重'),
                        h('span', { className: gStateMeta.cls }, gStateMeta.label),
                      ),
                      h('div', { className: 'cn-art-toolbar-group' },
                        h('button', {
                          type: 'button',
                          className: 'cn-art-quiet-btn',
                          disabled: guidanceBusy,
                          onClick: () => void handleSyncGuidance(),
                        }, '立即同步'),
                        h('button', {
                          type: 'button',
                          className: 'cn-art-quiet-btn',
                          disabled: guidanceBusy,
                          onClick: () => void handleWithdrawGuidance(),
                        }, '立即撤回（占位+归档）'),
                      ),
                    ),

                    // Skill coexistence precedence selector
                    guidanceMode === GUIDANCE_MODES.GLOBAL_MEMORY && h('div', { className: 'cn-art-switch-row' },
                      h('span', null, '与已绑定 Skill 冲突时策略：'),
                      h('button', {
                        type: 'button',
                        disabled: guidanceBusy,
                        className: skillConflictPolicy === SKILL_CONFLICT_POLICIES.GLOBAL_MEMORY_PRIORITY ? 'cn-art-tab is-active' : 'cn-art-tab',
                        onClick: () => void updateSetting({ skillConflictPolicy: SKILL_CONFLICT_POLICIES.GLOBAL_MEMORY_PRIORITY }),
                      }, '全局记忆优先（告警提示去重）'),
                      h('button', {
                        type: 'button',
                        disabled: guidanceBusy,
                        className: skillConflictPolicy === SKILL_CONFLICT_POLICIES.YIELD_TO_SKILL ? 'cn-art-tab is-active' : 'cn-art-tab',
                        onClick: () => void updateSetting({ skillConflictPolicy: SKILL_CONFLICT_POLICIES.YIELD_TO_SKILL }),
                      }, '自动退让给已绑定 Skill（撤回全局记忆）'),
                    ),

                    // Skill conflict banner if detected
                    gConflict?.detected && h('div', { className: 'cn-art-warn-bar' },
                      h('div', { className: 'cn-art-warn-bar-title' }, '检测到已绑定的 Artifact Skill（去重提示）'),
                      h('div', { className: 'cn-art-warn-bar-item' }, gConflict.warning || '当前同时存在 Skill 绑定与全局记忆引导，请避免同会话重复注入两套契约。'),
                      guidanceMode === GUIDANCE_MODES.GLOBAL_MEMORY && h('div', { className: 'cn-art-toolbar-group', style: { marginTop: '6px' } },
                        h('button', {
                          type: 'button',
                          className: 'cn-art-quiet-btn',
                          disabled: guidanceBusy,
                          onClick: () => void updateSetting({ guidanceMode: GUIDANCE_MODES.SKILL_FALLBACK }),
                        }, '一键改用 Skill 兜底并撤回全局记忆'),
                      ),
                    ),

                    // Metadata & budget transparency
                    h('div', { className: 'cn-art-guidance-meta' },
                      h('div', null, `条目键：${guidance?.scope_kind || 'global'} / ${guidance?.slug || 'crossnode-artifact'}（schema v${guidance?.spec?.schemaVersion ?? 2}）`),
                      h('div', null, `注入范围：${guidance?.injectionScope || '跨所有项目与全部支持持久记忆注入的 Provider 新会话'}`),
                      gMetrics && h('div', null,
                        `精简体积：title ${gMetrics.titleChars} + summary ${gMetrics.summaryChars} = ${gMetrics.totalIndexChars} 码点（占偏好预算 2000 的 ${gMetrics.preferenceSharePct}% / 总预算 4000 的 ${gMetrics.totalPromptBudgetPct}%，较首版 268 节省 ${gMetrics.savedCharsVsV1} 码点；正文 ${gMetrics.contentChars} 码点）`,
                      ),
                      guidance?.liveEntry && h('div', null,
                        `宿主实时条目：status=${guidance.liveEntry.status}，rev=${guidance.liveEntry.current_rev}${guidance.liveEntry.isPlaceholder ? '（无害占位）' : ''}，updated=${guidance.liveEntry.updated_at || '-'}`,
                      ),
                      gLastSync && h('div', { className: gLastSync.ok === false ? 'cn-art-error-text' : '' },
                        `最近同步：${gLastSync.at || '-'} · action=${gLastSync.action || '-'} · ${gLastSync.ok === false ? `失败：${gLastSync.error}` : '成功'}（trigger=${gLastSync.trigger || '-'}）`,
                      ),
                    ),

                    // Expandable full summary & content viewer
                    guidance?.spec && h('div', { className: 'cn-art-guidance-box' },
                      h('div', { className: 'cn-art-card-head', style: { marginBottom: '6px' } },
                        h('strong', null, `摘要预览（${guidance.spec.title}）`),
                        h('button', {
                          type: 'button',
                          className: 'cn-art-quiet-btn',
                          onClick: () => setShowGuidanceFull((v) => !v),
                        }, showGuidanceFull ? '收起完整正文' : '展开条目全文与撤回占位文本'),
                      ),
                      h('p', { className: 'cn-art-muted', style: { margin: '0 0 6px' } }, guidance.spec.summary),
                      showGuidanceFull && h('pre', { className: 'cn-art-guidance-pre' }, guidance.spec.content),
                    ),

                    // Explicit withdrawal boundary disclosure
                    h('p', { className: 'cn-art-muted', style: { marginTop: '8px', marginBottom: 0 } },
                      (typeof guidance?.withdrawalBoundary === 'string'
                        ? guidance.withdrawalBoundary
                        : guidance?.withdrawalBoundary?.summary) ||
                        '撤回边界说明：插件停用、切至 Skill 兜底或关闭开关时，会先将条目覆写为无害占位再执行 archive——新会话活跃索引即刻消失且 memory_read 仅返回无害占位；CrossNode memory.revisions 审计账本仍会保留历史版本；整应用退出时若宿主已进入 closing（BUSY）则无法在退出回调执行撤回，将于下次启动时对账。本条目不包含任何敏感信息。',
                    ),
                  ),

                  // Card 1: Rollback switches status & bubble injection diagnostics（开关本体已上移到人话分组）
                  h('section', { className: 'cn-art-card' },
                    h('h3', { className: 'cn-art-card-title' }, '回滚开关现状与气泡注入诊断'),
                    h('div', { className: 'cn-art-switch-row' },
                      h('span', null, '开关 1（允许交互 HTML/JS）：'),
                      h('span', { className: 'cn-art-pill' }, settings.interactiveScriptsEnabled !== false ? '已开启' : '已关闭'),
                    ),
                    h('div', { className: 'cn-art-switch-row' },
                      h('span', null, '开关 2（消息气泡静态卡注入）：'),
                      h('span', { className: 'cn-art-pill' }, settings.bubbleInjectionEnabled !== false ? '已开启' : '已关闭'),
                    ),
                    h('div', { className: 'cn-art-switch-row' },
                      h('span', null, '受限 S3 自动扫描：'),
                      h('span', { className: 'cn-art-pill' }, settings.s3AutoScanEnabled ? '已手动开启（实验）' : '默认关闭（未启用）'),
                      h('span', { className: 'cn-art-muted' }, '受限 S3 维持默认关闭，不擅自扫描项目非标准目录。'),
                    ),
                    h('p', { className: 'cn-art-muted' },
                      `开关 3（整插件停用）：在 CrossNode「设置 → 插件」关闭本插件即可恢复普通消息与文件；停用同步撤销托管租约，卸载绝不删除用户项目内的 ${ARTIFACTS_REL_DIR}/ 文件。当前顶栏面板锚点检测：${panelAnchor.available ? '正常' : '未命中（已启用 openPage 退路）'}。`,
                    ),
                    bubbleDiag && h('p', { className: 'cn-art-muted' },
                      `气泡注入诊断（getDiagnostics）：${bubbleDiag.tripped ? '已熔断降级（请改用右侧预览面板）' : bubbleDiag.enabled ? '运行中' : '已关闭'} · 连续异常 ${bubbleDiag.consecutiveErrors ?? 0} · 有效指针缓存 ${bubbleDiag.cachedPointers ?? 0}`,
                    ),
                  ),

                  // Card 2: Hard Gate Real-Shell Probe
                  h('section', { className: 'cn-art-card cn-art-card--wide' },
                    h('h3', { className: 'cn-art-card-title' }, '真实 WebView2 实壳硬门禁（主机侧防伪核验与自动落盘）'),
                    h('div', { className: 'cn-art-kv' },
                      h('span', null, '当前门禁状态：'),
                      h('strong', null, gate.state || GATE_STATES.UNVERIFIED),
                    ),
                    h('p', { className: 'cn-art-muted' }, gate.summary || '尚未在真实 crossnode-desktop.exe WebView2 壳内完成 12 项正反对照。'),
                    (probeReport || evidencePath) && h('div', { className: 'cn-art-guidance-meta' },
                      h('div', null, `桌面壳版本：${probeReport?.shellVersion || gate.shellInfo?.shellVersion || '未记录'} ｜ WebView2（已安装候选/UA自报，未认证实例）：${probeReport?.webview2Version || gate.shellInfo?.webview2Version || '未记录'} ｜ 插件版本：${probeReport?.pluginVersion || gate.shellInfo?.pluginVersion || '未记录'}`),
                      h('div', null, `核验时间：${probeReport?.timestamp || gate.verifiedAt || '—'} ｜ 完整性校验（integrity）：${probeReport?.integrity || '—'} ｜ 宿主进程认证：${probeReport?.crossnodeHostVerified ? '是' : '否（仅实测审计留证）'}`),
                      probeReport?.scope && h('div', { className: probeReport.integrity && probeReport.integrity !== 'matched' ? 'cn-art-error-text' : 'cn-art-muted' }, probeReport.scope),
                      evidencePath && h('div', { className: 'cn-art-toolbar-group' },
                        h('span', null, `证据落盘路径：${evidencePath}`),
                        h('button', {
                          type: 'button',
                          className: 'cn-art-quiet-btn',
                          onClick: () => {
                            globalThis.navigator?.clipboard?.writeText(evidencePath).then(
                              () => cn.toast?.('已复制证据文件路径', 'ok'),
                              () => cn.toast?.('复制失败，请手动复制', 'bad'),
                            );
                          },
                        }, '复制路径'),
                      ),
                    ),
                    h('div', { className: 'cn-art-toolbar-group' },
                      h(ui.Button, { disabled: probeRunning, onClick: () => void handleRunRealShellProbe() },
                        probeRunning ? '正在执行 12 项正反对照…' : '在当前桌面壳运行硬门禁实测',
                      ),
                    ),
                    Array.isArray(probeReport?.rows) && probeReport.rows.length > 0 && h('div', { className: 'cn-art-probe-list' },
                      probeReport.rows.map((r, idx) => {
                        const status = r?.result || 'inconclusive';
                        const pillClass = status === 'observed'
                          ? 'cn-art-pill cn-art-pill--ok'
                          : status === 'failed'
                            ? 'cn-art-pill cn-art-pill--err'
                            : 'cn-art-pill cn-art-pill--warn';
                        const attestLabel = r?.hostAttested === true ? '主机核验' : '前端/限域';
                        return h('div', { key: r?.id || r?.name || idx, className: 'cn-art-probe-row cn-art-probe-row--wrap' },
                          h('span', { className: pillClass }, String(status).toUpperCase()),
                          h('span', { className: 'cn-art-pill' }, attestLabel),
                          h('strong', null, `${r?.id ? `#${r.id} ` : ''}${r?.name || `Item ${idx + 1}`}`),
                          h('span', { className: 'cn-art-muted' },
                            `命中数（正/负）：${formatHitCount(r?.positiveHits)} / ${formatHitCount(r?.negativeHits)}`,
                          ),
                          h('span', { className: 'cn-art-probe-detail' },
                            `正对照: ${formatProbeValue(r?.positive)} ｜ 负对照: ${formatProbeValue(r?.negative)}`,
                          ),
                          r?.scope && h('span', { className: 'cn-art-probe-scope' }, `口径：${r.scope}`),
                        );
                      }),
                    ),
                  ),

                  // Card 3: Provider Integration Check
                  h('section', { className: 'cn-art-card cn-art-card--wide' },
                    h('div', { className: 'cn-art-card-head' },
                      h('h3', { className: 'cn-art-card-title' }, '各 Provider 接入状态检查（透明只读，不偷改文件）'),
                      h('button', { type: 'button', className: 'cn-art-quiet-btn', onClick: () => void handleReconcile() }, '刷新对账'),
                    ),
                    integrations?.providers
                      ? h('table', { className: 'cn-art-table' },
                          h('thead', null,
                            h('tr', null,
                              h('th', null, 'Provider'),
                              h('th', null, 'Profile 数'),
                              h('th', null, '托管载体状态'),
                              h('th', null, '说明'),
                            ),
                          ),
                          h('tbody', null,
                            integrations.providers.map((p) =>
                              h('tr', { key: p.provider },
                                h('td', null, p.provider),
                                h('td', null, String(p.profiles?.length ?? p.profileCount ?? 0)),
                                h('td', null, p.effective || p.status || 'unknown'),
                                h('td', null, p.note || ''),
                              ),
                            ),
                          ),
                        )
                      : h('p', { className: 'cn-art-muted' }, '正在读取各 Provider 接入状态…'),
                    (integrations?.managedKit?.managedDir || integrations?.carrierDir) && h('p', { className: 'cn-art-muted' }, `私有载体目录：${integrations.managedKit?.managedDir || integrations.carrierDir}`),
                  ),
                ),
              ),
            ),
          ),
    );
  };
}
