export default function (cn) {
  const { h, React, ui } = cn;
  const { useEffect, useState, useSyncExternalStore } = React;
  const t = (zh, en) => (cn.locale() === 'en' ? en : zh);

  const WEBHOOK_EVENTS = [
    {
      id: 'turn_finished',
      zh: '回合执行结束',
      en: 'Turn finished',
      descZh: '会话单轮回复完成、失败或中断时主动回推',
      descEn: 'Push when a conversation turn succeeds, fails, or stops',
    },
    {
      id: 'question_asked',
      zh: '待回答提问',
      en: 'Question asked',
      descZh: 'Agent 发起澄清问题并等待外部拍板',
      descEn: 'Push when an Agent asks a clarifying question',
    },
    {
      id: 'approval_requested',
      zh: '待审批操作',
      en: 'Approval requested',
      descZh: '高危命令或外部路径写入请求人工批准',
      descEn: 'Push when a command or external write awaits approval',
    },
    {
      id: 'swarm_attention',
      zh: '编队需关注',
      en: 'Swarm attention',
      descZh: 'Swarm 出现阻塞上报、唤醒预算预警或待合入审查',
      descEn: 'Push when a Swarm hits a blocker, budget warning, or review gate',
    },
    {
      id: 'swarm_settled',
      zh: '编队回合收束',
      en: 'Swarm settled',
      descZh: 'Swarm 全体成员完成当前波次并进入静默待命',
      descEn: 'Push when all Swarm members finish work and settle',
    },
    {
      id: 'usage_limit',
      zh: '额度触顶等待',
      en: 'Usage limit hit',
      descZh: 'Agent 触发 5 小时或周期速率额度上限',
      descEn: 'Push when an Agent hits a rate or quota window limit',
    },
  ];

  const ALL_EVENT_IDS = WEBHOOK_EVENTS.map((item) => item.id);

  /* ---------- Shared external store across Titlebar Popover & Sidebar Page ---------- */

  let state = {
    status: null,
    loading: false,
    toggling: false,
    error: null,
    rotatedToken: null,
    issuedToken: null,
    webhookReceipt: null,
    webhookDraft: null,
    webhookDirty: false,
    localeTick: 0,
  };
  let active = true;
  let inflightStatus = null;
  const listeners = new Set();

  const emitStore = () => {
    for (const listener of listeners) listener();
  };

  const update = (patch) => {
    if (!active) return;
    state = { ...state, ...patch };
    emitStore();
  };

  const useOperator = () =>
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => state,
    );

  function buildWebhookDraft(webhook) {
    const wh = webhook ?? {};
    const explicitEmpty =
      Array.isArray(wh.events) && wh.events.length === 0 && Boolean(wh.url || wh.enabled);
    return {
      enabled: Boolean(wh.enabled),
      url: wh.url ?? '',
      events: explicitEmpty
        ? []
        : Array.isArray(wh.events) && wh.events.length
          ? [...wh.events]
          : [...ALL_EVENT_IDS],
      secretInput: '',
      clearSecret: false,
      authHeaderName: wh.auth_header_name ?? '',
      authHeaderValueInput: '',
      clearAuthHeaderValue: false,
    };
  }

  function applyStatus(nextStatus, forceResetDraft = false) {
    if (!active || !nextStatus) return;
    const nextPatch = { status: nextStatus, error: null };
    if (forceResetDraft || !state.webhookDirty || !state.webhookDraft) {
      nextPatch.webhookDraft = buildWebhookDraft(nextStatus.webhook);
      nextPatch.webhookDirty = false;
    }
    update(nextPatch);
  }

  async function refreshStatus(quiet = false) {
    if (inflightStatus) return inflightStatus;
    if (!quiet) update({ loading: true, error: null });
    inflightStatus = (async () => {
      try {
        const nextStatus = await cn.host('status', {});
        applyStatus(nextStatus, false);
        return nextStatus;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!quiet || !state.status) update({ error: msg });
        return null;
      } finally {
        inflightStatus = null;
        if (!quiet) update({ loading: false });
      }
    })();
    return inflightStatus;
  }

  async function toggleEnabled() {
    if (state.toggling) return;
    const current = state.status?.enabled ?? true;
    const nextEnabled = !current;
    update({ toggling: true });
    try {
      const nextStatus = await cn.host('set_enabled', { enabled: nextEnabled });
      applyStatus(nextStatus, false);
      cn.toast(
        nextEnabled
          ? t('外部接管桥接已恢复导通', 'Operator bridge resumed')
          : t('外部接管已暂停隔离，外部请求将立即拒绝', 'Operator bridge paused and isolated'),
        'ok',
      );
    } catch (err) {
      cn.toast(err instanceof Error ? err.message : String(err), 'bad');
    } finally {
      update({ toggling: false });
    }
  }

  // Subscribe to host updates & document locale mutations
  cn.onHost('updated', () => {
    void refreshStatus(true);
  });

  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    const observer = new MutationObserver(() => update({ localeTick: state.localeTick + 1 }));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['lang', 'data-locale'],
    });
    cn.onDispose(() => observer.disconnect());
  }

  cn.onDispose(() => {
    active = false;
  });

  void refreshStatus(false);

  /* ---------- Formatting & Clipboard Helpers ---------- */

  function parseTimestamp(raw) {
    if (raw == null || raw === '') return null;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    const parsed = Date.parse(String(raw));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function formatClock(raw) {
    const ms = parseTimestamp(raw);
    if (ms === null) return '--:--:--';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function formatDateTime(raw) {
    const ms = parseTimestamp(raw);
    if (ms === null) return t('尚无记录', 'Never');
    try {
      return new Intl.DateTimeFormat(cn.locale(), {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(ms));
    } catch {
      return new Date(ms).toISOString();
    }
  }

  function formatRelative(raw) {
    const ms = parseTimestamp(raw);
    if (ms === null) return t('尚未使用', 'Unused');
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 10) return t('刚刚', 'just now');
    if (diffSec < 60) return t(`${diffSec} 秒前`, `${diffSec}s ago`);
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return t(`${mins} 分钟前`, `${mins}m ago`);
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return t(`${hrs} 小时前`, `${hrs}h ago`);
    const days = Math.floor(hrs / 24);
    return t(`${days} 天前`, `${days}d ago`);
  }

  async function copyText(text, label) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.append(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      cn.toast(label || t('已复制到剪贴板', 'Copied to clipboard'), 'ok');
      return true;
    } catch (err) {
      cn.toast(err instanceof Error ? err.message : t('复制失败', 'Copy failed'), 'bad');
      return false;
    }
  }

  function quoteShellArg(val) {
    const str = String(val ?? '');
    if (!str) return '""';
    return /[\s"'\\]/.test(str) ? `"${str.replace(/"/g, '\\"')}"` : str;
  }

  function buildStdioMcpJson(status) {
    const command = status?.node_command || 'node';
    const script = status?.mcp_stdio_script || '<plugin_dir>/mcp-stdio.mjs';
    const endpointFile = status?.endpoint_file || '<data_dir>/operator-endpoint.json';
    return JSON.stringify(
      {
        mcpServers: {
          'crossnode-operator': {
            command,
            args: [script, '--endpoint-file', endpointFile],
          },
        },
      },
      null,
      2,
    );
  }

  function buildHttpMcpJson(status, bearerToken) {
    const url =
      status?.mcp_http_url ||
      (status?.port ? `http://127.0.0.1:${status.port}/mcp` : 'http://127.0.0.1:<port>/mcp');
    const tokenPlaceholder = status?.default_token?.prefix
      ? `${status.default_token.prefix}...`
      : '<local_operator_token>';
    return JSON.stringify(
      {
        mcpServers: {
          'crossnode-operator': {
            type: 'http',
            url,
            headers: {
              Authorization: `Bearer ${bearerToken || tokenPlaceholder}`,
            },
          },
        },
      },
      null,
      2,
    );
  }

  function isWindowsCommandPath(cmd) {
    return /^[a-zA-Z]:[\\/]/.test(cmd) || cmd.includes('\\');
  }

  function formatCliInvocationPrefix(status) {
    const rawNode = status?.node_command || 'node';
    const rawCli = status?.cli_script || '<plugin_dir>/cn.mjs';
    const rawEp = status?.endpoint_file;
    const isWin = isWindowsCommandPath(rawNode) || isWindowsCommandPath(rawCli);
    if (isWin) {
      const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
      const callNode = rawNode === 'node' ? 'node' : `& ${psQuote(rawNode)}`;
      const epPart = rawEp ? ` --endpoint-file ${psQuote(rawEp)}` : '';
      return { base: `${callNode} ${psQuote(rawCli)}`, epPart, isWin: true };
    }
    const epPart = rawEp ? ` --endpoint-file ${quoteShellArg(rawEp)}` : '';
    return {
      base: `${quoteShellArg(rawNode)} ${quoteShellArg(rawCli)}`,
      epPart,
      isWin: false,
    };
  }

  function buildCliSnippet(status, concise = false) {
    const { base, epPart, isWin } = formatCliInvocationPrefix(status);
    if (concise) {
      return `${base} overview${epPart}`;
    }
    const projPlaceholder = isWin ? "'<project_id>'" : '"<project_id>"';
    const promptText = isWin
      ? `'${t('运行核心检查并汇报结果', 'Run core checks and report status')}'`
      : `"${t('运行核心检查并汇报结果', 'Run core checks and report status')}"`;
    return [
      t('# 1. 查看全局项目、Agent 5h/周额度与活跃会话总览', '# 1. Global overview of projects, quotas, and live sessions'),
      `${base} overview${epPart}`,
      '',
      t('# 2. 查看待回答提问、待审批请求与异常操作收件箱', '# 2. Pending questions, approvals, and attention inbox'),
      `${base} inbox${epPart}`,
      '',
      t('# 3. 驱动指定项目对话并等待回合完成', '# 3. Drive a project conversation and wait for completion'),
      `${base} chat send --project ${projPlaceholder} --text ${promptText} --wait${epPart}`,
      '',
      t('# 4. 输出本机 Grok Bot 完整自动接入指南', '# 4. Print full local Grok Bot setup & discovery report'),
      `${base} grokbot-setup${epPart}`,
    ].join('\n');
  }

  function buildGrokPrompt(status) {
    const skill = status?.skill_path || '<plugin_dir>/SKILL.md';
    const { base, epPart } = formatCliInvocationPrefix(status);
    return t(
      `请先阅读本机 Crossnode 外部接管手册 ${skill}，然后运行 ${base} overview${epPart} --json 查看当前工作台状态，替我接管后续开发与巡检。`,
      `Read the local Crossnode operator guide at ${skill}, then run ${base} overview${epPart} --json to inspect workstation state and drive tasks on my behalf.`,
    );
  }

  async function copyHttpMcpWithToken(status) {
    try {
      const revealed = await cn.host('reveal_local_token', {});
      const token = revealed?.token;
      if (!token) {
        cn.toast(
          t('未能读取本机默认令牌，请在接管台轮换生成新令牌', 'Local token unavailable; rotate it in the console'),
          'bad',
        );
        return;
      }
      await copyText(
        buildHttpMcpJson(status, token),
        t('已复制含 Bearer 令牌的 HTTP MCP 配置', 'Copied HTTP MCP config with Bearer token'),
      );
    } catch (err) {
      cn.toast(err instanceof Error ? err.message : String(err), 'bad');
    }
  }

  function deriveCircuitState(status) {
    if (!status) return 'loading';
    if (status.init_error) return 'fault';
    if (!status.enabled) return 'paused';
    if (!status.listening) return 'fault';
    return 'live';
  }

  function statusPillProps(circuit) {
    switch (circuit) {
      case 'live':
        return { tone: 'accepted', label: t('导通监听中', 'Conducting') };
      case 'paused':
        return { tone: 'wait', label: t('已暂停隔离', 'Paused') };
      case 'fault':
        return { tone: 'bad', label: t('端口异常', 'Fault') };
      default:
        return { tone: 'muted', label: t('读取中', 'Loading') };
    }
  }

  /* ---------- Custom SVG: Relay Gate Schematic (信号桥接闸刀拓扑盘) ---------- */

  function RelaySchematic({ status, toggling, onToggle, framed = false }) {
    const circuit = deriveCircuitState(status);
    const wh = status?.webhook;
    const lastDel = wh?.last_delivery;
    const webhookState =
      wh?.enabled && wh?.url ? (lastDel && !lastDel.ok ? 'bad' : 'on') : 'off';

    const hostAddr = status?.port ? `127.0.0.1:${status.port}` : '127.0.0.1:--';

    const gateWord =
      circuit === 'live'
        ? t('闭合导通 · 点击断开', 'CLOSED · CLICK TO OPEN')
        : circuit === 'paused'
          ? t('闸刀断开 · 点击恢复', 'OPEN · CLICK TO CLOSE')
          : circuit === 'fault'
            ? t('监听异常 · 点击切换', 'FAULT · TOGGLE')
            : t('正在同步状态…', 'SYNCING…');

    const webhookWord =
      webhookState === 'bad'
        ? t(
            `Webhook · 投递异常 (${lastDel?.status_code ?? 'ERR'})`,
            `Webhook · Failed (${lastDel?.status_code ?? 'ERR'})`,
          )
        : webhookState === 'on'
          ? t(
              `Webhook · 回推已启用 (${wh?.events?.length ?? 0} 类事件)`,
              `Webhook · Active (${wh?.events?.length ?? 0} events)`,
            )
          : t('Webhook · 反向唤醒未启用', 'Webhook · Reverse push off');

    const onKey = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!toggling && status) onToggle();
      }
    };

    return h(
      'div',
      {
        className: 'op-schematic-wrap' + (framed ? ' op-schematic-card' : ''),
        'data-state': circuit,
      },
      h(
        'svg',
        {
          className: 'op-schematic-svg',
          viewBox: '0 0 436 122',
          role: 'img',
          'aria-label': t('外部接管信号桥接闸刀拓扑图', 'Operator bridge relay gate schematic'),
        },
        // Subtle architectural drafting registration marks
        h('path', {
          className: 'op-grid-tick',
          d: 'M8 14h6M11 11v6M422 14h6M425 11v6M8 108h6M11 105v6M422 108h6M425 105v6',
        }),

        // Left Node: Grok Bot · MCP / CLI
        h('g', { className: 'op-node-agent' },
          h('rect', { className: 'op-node-box', x: 14, y: 20, width: 124, height: 56, rx: 8 }),
          h('rect', { className: 'op-node-badge', x: 23, y: 31, width: 24, height: 24, rx: 6 }),
          h('path', { className: 'op-node-glyph', d: 'M30 39.5 34 43l-4 3.5M36.5 46.5h4.5' }),
          h('text', { className: 'op-node-title', x: 54, y: 42 }, 'Grok Bot'),
          h('text', { className: 'op-node-sub', x: 54, y: 58 }, 'MCP · CLI'),
        ),

        // Right Node: Crossnode 127.0.0.1:<port>
        h('g', null,
          h('rect', { className: 'op-node-box op-node-host', x: 298, y: 20, width: 124, height: 56, rx: 8 }),
          h('rect', { className: 'op-node-badge', x: 307, y: 31, width: 24, height: 24, rx: 6 }),
          h('circle', { cx: 315, cy: 46, r: 2.3, fill: 'var(--persimmon)' }),
          h('circle', { cx: 323, cy: 40, r: 2.3, fill: 'var(--plum)' }),
          h('path', { className: 'op-node-glyph', d: 'M316.5 44.8 321.5 41.2' }),
          h('text', { className: 'op-node-title', x: 338, y: 42 }, 'Crossnode'),
          h('text', { className: 'op-node-sub op-node-host-sub', x: 338, y: 58 }, hostAddr),
        ),

        // Bus Wires + Throw Guide Arc
        h('line', { className: 'op-wire op-wire-in', x1: 138, y1: 48, x2: 174, y2: 48 }),
        h('line', { className: 'op-wire op-wire-out', x1: 262, y1: 48, x2: 298, y2: 48 }),
        h('path', { className: 'op-throw-guide', d: 'M 252 43 A 80 80 0 0 0 241 13' }),

        // Contact Jaw (Right)
        h('path', { className: 'op-contact-jaw', d: 'M 255 41 L 262 41 L 262 55 L 255 55' }),
        h('circle', { className: 'op-contact-post', cx: 262, cy: 48, r: 3.6 }),

        // Physical Knife-Gate Lever Blade (rotates smoothly around 174,48)
        h('g', { className: 'op-blade-group' },
          h('line', { className: 'op-blade-arm', x1: 174, y1: 48, x2: 257, y2: 48 }),
          h('rect', { className: 'op-blade-grip', x: 207, y: 41.5, width: 22, height: 6.5, rx: 3 }),
        ),

        // Pivot Post (Left)
        h('circle', { className: 'op-contact-post op-contact-pivot', cx: 174, cy: 48, r: 4.3 }),

        // Gate Status Label Pill
        h('rect', { className: 'op-gate-pill-bg', x: 152, y: 61, width: 132, height: 19, rx: 9.5 }),
        h('text', { className: 'op-gate-pill-text', x: 218, y: 74, textAnchor: 'middle' }, gateWord),

        // Interactive Switch Hit Target over the Relay Gate
        h('g', {
          className: 'op-gate-hit',
          role: 'switch',
          tabIndex: status ? 0 : -1,
          'aria-checked': Boolean(status?.enabled),
          'aria-disabled': toggling || !status || undefined,
          'aria-label': t('切换外部接管总闸刀', 'Toggle operator bridge master relay gate'),
          onClick: () => {
            if (!toggling && status) onToggle();
          },
          onKeyDown: onKey,
        },
          h('title', null, status?.enabled
            ? t('点击抬起闸刀，立即暂停一切外部接管请求', 'Click to open relay gate and pause all external requests')
            : t('点击闭合闸刀，恢复本机 127.0.0.1 接管监听', 'Click to close relay gate and resume 127.0.0.1 bridge')),
          h('rect', { className: 'op-gate-hit-rect', x: 147, y: 8, width: 142, height: 76, rx: 8 }),
        ),

        // Bottom Webhook Reverse Wake-up Return Arc (Crossnode -> Grok Bot)
        h('g', { className: 'op-webhook-group', 'data-webhook': webhookState },
          h('path', { className: 'op-webhook-arc', d: 'M 360 76 C 360 108, 76 108, 76 78' }),
          h('path', { className: 'op-webhook-arrow', d: 'M 72.2 83.5 L 76 77.5 L 79.8 83.5' }),
          h('rect', { className: 'op-webhook-badge-bg', x: 130, y: 92, width: 176, height: 20, rx: 10 }),
          h('circle', { className: 'op-webhook-dot', cx: 143, cy: 102, r: 3.2 }),
          h('text', { className: 'op-webhook-text', x: 223, y: 105.5, textAnchor: 'middle' }, webhookWord),
        ),
      ),
    );
  }

  /* ---------- Titlebar Quick-Control Popover (width: 468) ---------- */

  function Popover({ close }) {
    const { status, loading, toggling, error } = useOperator();
    useEffect(() => {
      void refreshStatus(Boolean(status));
    }, []);

    const circuit = deriveCircuitState(status);
    const pill = statusPillProps(circuit);
    const stats = status?.stats ?? { total_requests: 0, total_writes: 0, last_request_at: null };
    const wh = status?.webhook;
    const lastDel = wh?.last_delivery;
    const recent = (status?.recent_activity ?? []).slice(0, 4);

    // Cell 1: Endpoint / Discovery
    const portVal = status?.port ? `:${status.port}` : '--';
    const portTone = circuit === 'live' ? 'ok' : circuit === 'paused' ? 'warn' : circuit === 'fault' ? 'bad' : undefined;
    const portSub =
      circuit === 'live'
        ? t('127.0.0.1 自动发现就绪', '127.0.0.1 discovery ready')
        : circuit === 'paused'
          ? t('请求拦截 403 隔离态', 'Isolated · 403 blocked')
          : status?.init_error
            ? t('初始化告警', 'Init fault')
            : t('等待后台就绪', 'Awaiting host');

    // Cell 2: Streams / Cumulative Writes
    const streams = status?.active_streams ?? 0;
    const writes = stats.total_writes ?? 0;
    const totalReq = stats.total_requests ?? 0;

    // Cell 3: Webhook Latest Delivery
    let whVal = t('未启用', 'Off');
    let whTone;
    let whSub = t('可配 6 类反向唤醒', '6 wake events available');
    if (wh?.enabled && wh?.url) {
      if (lastDel) {
        whVal = lastDel.ok
          ? `HTTP ${lastDel.status_code ?? 200}`
          : t(`失败 ${lastDel.status_code ?? ''}`.trim(), `ERR ${lastDel.status_code ?? ''}`.trim());
        whTone = lastDel.ok ? 'ok' : 'bad';
        whSub = `${lastDel.event_kind} · ${formatClock(lastDel.sent_at)}`;
      } else {
        whVal = t('待命就绪', 'Armed');
        whTone = 'ok';
        whSub = t(`已订阅 ${wh.events?.length ?? 0} 类事件`, `${wh.events?.length ?? 0} events subscribed`);
      }
    }

    return h('div', { className: 'op-popover' },
      // Header
      h('div', { className: 'op-pop-head' },
        h('div', { className: 'op-pop-title' },
          h('b', null, t('外部接管', 'Operator bridge')),
          h(ui.Pill, { tone: pill.tone }, pill.label),
        ),
        h('div', { className: 'op-pop-actions' },
          h(ui.Button, {
            small: true,
            variant: 'quiet',
            icon: 'refresh',
            iconOnly: true,
            busy: loading,
            onClick: () => refreshStatus(false),
            title: t('刷新桥接状态', 'Refresh bridge status'),
          }, t('刷新', 'Refresh')),
          h(ui.Button, {
            small: true,
            variant: status?.enabled ? undefined : 'primary',
            icon: status?.enabled ? 'pause' : 'play',
            busy: toggling,
            disabled: !status,
            className: 'op-gate-btn',
            onClick: toggleEnabled,
          }, status?.enabled ? t('暂停接管', 'Pause') : t('恢复接管', 'Resume')),
        ),
      ),

      // Init Error or RPC Error Notice
      error || status?.init_error
        ? h('div', { style: { padding: '10px 14px 0' } },
            h(ui.Notice, {
              tone: 'bad',
              title: t('桥接服务告警', 'Bridge service alert'),
              detail: status?.init_error || error,
            }),
          )
        : null,

      // Top: Custom SVG Relay Gate Schematic
      h(RelaySchematic, { status, toggling, onToggle: toggleEnabled, framed: false }),

      // Middle: 3-Cell Tabular Readout Strip
      h('div', { className: 'op-metrics' },
        h('div', { className: 'op-metric' },
          h('span', { className: 'op-metric-label' }, t('本机端口 · 发现', 'Local port')),
          h('span', { className: 'op-metric-val', 'data-tone': portTone }, portVal),
          h('span', { className: 'op-metric-sub', title: status?.endpoint_file || undefined }, portSub),
        ),
        h('div', { className: 'op-metric' },
          h('span', { className: 'op-metric-label' }, t('活跃流 · 累计代写', 'Streams · Writes')),
          h('span', { className: 'op-metric-val' }, `${streams} / ${writes}`),
          h('span', { className: 'op-metric-sub' }, t(`累计 ${totalReq} 次调用`, `${totalReq} total calls`)),
        ),
        h('div', { className: 'op-metric' },
          h('span', { className: 'op-metric-label' }, t('Webhook 最近投递', 'Webhook push')),
          h('span', { className: 'op-metric-val', 'data-tone': whTone }, whVal),
          h('span', { className: 'op-metric-sub', title: lastDel?.error || wh?.url || undefined }, whSub),
        ),
      ),

      // One-Click Integration Capsule Bar
      h('div', { className: 'op-QuickBar' },
        h('div', { className: 'op-QuickBar-head' },
          h('span', null, t('一键接入剪贴板', 'Quick integration snippets')),
          h('span', { className: 'mono' }, status?.default_token?.prefix ? `${status.default_token.prefix}…` : '127.0.0.1'),
        ),
        h('div', { className: 'op-QuickBar-pills' },
          h(ui.Button, {
            small: true,
            icon: 'terminal',
            disabled: !status,
            title: t('复制免重启自愈的 Grok Bot stdio MCP 配置', 'Copy zero-config self-healing stdio MCP JSON'),
            onClick: () =>
              copyText(
                buildStdioMcpJson(status),
                t('已复制 Grok Bot MCP（stdio）配置', 'Copied Grok Bot MCP (stdio) config'),
              ),
          }, h('span', null, t('复制 Grok Bot MCP（stdio）', 'Copy Grok Bot MCP (stdio)'))),
          h(ui.Button, {
            small: true,
            icon: 'link',
            disabled: !status,
            title: t('读取本机默认令牌并复制 Streamable HTTP MCP 配置', 'Reveal local token and copy Streamable HTTP MCP JSON'),
            onClick: () => copyHttpMcpWithToken(status),
          }, h('span', null, t('复制 HTTP MCP', 'Copy HTTP MCP'))),
          h(ui.Button, {
            small: true,
            icon: 'code',
            disabled: !status,
            title: t('复制 cn.mjs 命令行巡检与操控示例', 'Copy cn.mjs CLI command examples'),
            onClick: () =>
              copyText(
                buildCliSnippet(status, false),
                t('已复制 cn CLI 示例命令', 'Copied cn CLI example commands'),
              ),
          }, h('span', null, t('复制 CLI 示例', 'Copy CLI example'))),
        ),
      ),

      // Bottom: Latest 4 Write Operations Micro Ledger
      h('div', { className: 'op-mini-ledger' },
        h('div', { className: 'op-mini-head' },
          h('span', null, t('最近代操作写账本', 'Recent write ledger')),
          stats.last_request_at
            ? h('span', null, formatRelative(stats.last_request_at))
            : null,
        ),
        recent.length
          ? h('ul', { className: 'op-mini-list' },
              recent.map((item) =>
                h('li', { key: item.id, className: 'op-mini-row' },
                  h('span', { className: 'op-mini-time', title: formatDateTime(item.timestamp) }, formatClock(item.timestamp)),
                  h('span', { className: 'op-chan-tag', 'data-chan': String(item.channel || 'RPC').toUpperCase() },
                    String(item.channel || 'RPC').toUpperCase(),
                  ),
                  h('span', { className: 'op-mini-summary', title: `${item.method}: ${item.summary || ''}` },
                    h('span', { className: 'op-mini-method' }, item.method),
                    item.summary || '',
                  ),
                  h('span', {
                    className: 'op-mini-dot',
                    'data-ok': String(Boolean(item.ok)),
                    title: item.ok ? t('执行成功', 'Succeeded') : item.error_code || t('执行失败', 'Failed'),
                  }),
                ),
              ),
            )
          : h('p', { className: 'op-mini-empty' },
              t('尚无外部代写记录（只读巡检不计入写流水）。', 'No external write activity yet (read-only queries are omitted).'),
            ),
      ),

      // Footer -> Open Full Console Page
      h('div', { className: 'op-pop-foot' },
        h('span', { className: 'op-pop-foot-hint' },
          t('令牌签发、Webhook 与完整流水', 'Tokens, Webhook & full ledger'),
        ),
        h(ui.Button, {
          small: true,
          icon: 'manage',
          onClick: () => {
            close?.();
            cn.openPage('console');
          },
        }, t('打开完整接管台', 'Open full console')),
      ),
    );
  }

  /* ---------- Console Section A: Master Relay & Local Endpoint Card ---------- */

  function MasterEndpointSection({ status, toggling }) {
    const [showPaths, setShowPaths] = useState(false);
    const circuit = deriveCircuitState(status);
    const stats = status?.stats ?? { total_requests: 0, total_writes: 0, last_request_at: null };

    const paths = status
      ? [
          { label: t('Streamable HTTP MCP', 'Streamable HTTP MCP'), val: status.mcp_http_url, icon: 'link' },
          { label: t('Owner RPC 网关', 'Owner RPC gateway'), val: status.rpc_url, icon: 'code' },
          { label: t('SSE 实时事件流', 'SSE event stream'), val: status.events_url, icon: 'bolt' },
          { label: t('插件发现文件', 'Plugin endpoint file'), val: status.endpoint_file, icon: 'file' },
          { label: t('工作台发现文件', 'State endpoint file'), val: status.state_endpoint_file, icon: 'file' },
          { label: t('受保护凭据文件', 'Protected credentials'), val: status.credentials_file, icon: 'lock' },
        ].filter((row) => row.val)
      : [];

    return h('section', { className: 'panel' },
      h('div', { className: 'op-card-head' },
        h('div', { className: 'op-card-titles' },
          h('h2', null, t('桥接总闸与本机环回端点', 'Master relay gate & loopback endpoint')),
          h('p', null, t(
            '严格绑定 127.0.0.1 本机环回网卡；抬起闸刀即可在不卸载插件的情况下瞬间阻断全部外部调用。',
            'Bound strictly to 127.0.0.1 loopback; lift the relay gate to block all external calls immediately without uninstalling.',
          )),
        ),
        h(ui.Button, {
          variant: status?.enabled ? undefined : 'primary',
          icon: status?.enabled ? 'pause' : 'play',
          busy: toggling,
          disabled: !status,
          className: 'op-gate-btn-lg',
          onClick: toggleEnabled,
        }, status?.enabled ? t('暂停外部接管', 'Pause bridge') : t('恢复外部接管', 'Resume bridge')),
      ),
      h('div', { className: 'op-card-body' },
        status?.init_error
          ? h(ui.Notice, {
              tone: 'bad',
              title: t('桥接服务启动或写盘异常', 'Bridge initialization or storage error'),
              detail: status.init_error,
            })
          : null,

        h(RelaySchematic, { status, toggling, onToggle: toggleEnabled, framed: true }),

        h('div', { className: 'op-metrics op-metrics-4' },
          h('div', { className: 'op-metric' },
            h('span', { className: 'op-metric-label' }, t('本机监听地址', 'Loopback endpoint')),
            h('span', {
              className: 'op-metric-val',
              'data-tone': circuit === 'live' ? 'ok' : circuit === 'paused' ? 'warn' : 'bad',
            }, status?.port ? `127.0.0.1:${status.port}` : t('未监听', 'Offline')),
            h('span', { className: 'op-metric-sub' },
              status?.listening ? t('Bearer SHA-256 鉴权生效', 'Bearer SHA-256 active') : t('端口未就绪', 'Port inactive'),
            ),
          ),
          h('div', { className: 'op-metric' },
            h('span', { className: 'op-metric-label' }, t('实时活跃事件流', 'Active streams')),
            h('span', { className: 'op-metric-val' }, String(status?.active_streams ?? 0)),
            h('span', { className: 'op-metric-sub' }, t('SSE / HTTP MCP 长连接', 'SSE & HTTP MCP streams')),
          ),
          h('div', { className: 'op-metric' },
            h('span', { className: 'op-metric-label' }, t('代写次数 / 总请求', 'Writes / Total calls')),
            h('span', { className: 'op-metric-val' }, `${stats.total_writes ?? 0} / ${stats.total_requests ?? 0}`),
            h('span', { className: 'op-metric-sub' },
              stats.last_request_at
                ? t(`最近活跃 ${formatRelative(stats.last_request_at)}`, `Last active ${formatRelative(stats.last_request_at)}`)
                : t('等待外部智能体连接', 'Awaiting external agent'),
            ),
          ),
          h('div', { className: 'op-metric' },
            h('span', { className: 'op-metric-label' }, t('默认本机发现令牌', 'Default local token')),
            h('span', { className: 'op-metric-val' },
              status?.default_token?.prefix ? `${status.default_token.prefix}…` : '--',
            ),
            h('span', { className: 'op-metric-sub' }, t('p0-host 隔离保护已启用', 'Shielded by p0-host policy')),
          ),
        ),

        paths.length
          ? h('div', { className: 'op-paths-fold' },
              h('button', {
                type: 'button',
                className: 'op-paths-toggle',
                'aria-expanded': showPaths,
                onClick: () => setShowPaths(!showPaths),
              },
                h(cn.Icon, { name: 'chev', size: 14 }),
                t('查看本机自动发现文件与 HTTP 端点路径', 'View auto-discovery files & HTTP endpoint URLs'),
              ),
              showPaths
                ? h('div', { className: 'op-path-list' },
                    paths.map((item) =>
                      h('div', { key: item.label, className: 'op-path-row' },
                        h('span', { className: 'op-path-label' },
                          h(cn.Icon, { name: item.icon, size: 14 }),
                          item.label,
                        ),
                        h('span', { className: 'op-path-val', title: item.val }, item.val),
                        h(ui.Button, {
                          small: true,
                          variant: 'quiet',
                          icon: 'copy',
                          iconOnly: true,
                          onClick: () => copyText(item.val, t(`已复制 ${item.label}`, `Copied ${item.label}`)),
                          title: t(`复制 ${item.label}`, `Copy ${item.label}`),
                        }, t('复制', 'Copy')),
                      ),
                    ),
                  )
                : null,
            )
          : null,
      ),
    );
  }

  /* ---------- Console Section B: One-Click Agent Integration Kit ---------- */

  function IntegrationKitSection({ status }) {
    const [mode, setMode] = useState('stdio');
    const [revealedHttpToken, setRevealedHttpToken] = useState(null);
    const [revealing, setRevealing] = useState(false);

    // Clear revealed token if default token prefix changes (e.g. after rotation)
    useEffect(() => {
      setRevealedHttpToken(null);
    }, [status?.default_token?.prefix, status?.default_token?.id]);

    const toggleRevealHttp = async () => {
      if (revealedHttpToken) {
        setRevealedHttpToken(null);
        return;
      }
      setRevealing(true);
      try {
        const res = await cn.host('reveal_local_token', {});
        if (res?.token) {
          setRevealedHttpToken(res.token);
        } else {
          cn.toast(t('本机默认令牌不可用，请先轮换生成', 'Default token unavailable; rotate first'), 'bad');
        }
      } catch (err) {
        cn.toast(err instanceof Error ? err.message : String(err), 'bad');
      } finally {
        setRevealing(false);
      }
    };

    const tabs = [
      { id: 'stdio', icon: 'terminal', label: t('stdio MCP（推荐 · 免重启自愈）', 'stdio MCP (Recommended)') },
      { id: 'http', icon: 'link', label: t('Streamable HTTP MCP', 'Streamable HTTP MCP') },
      { id: 'cli', icon: 'code', label: t('cn CLI 与 SKILL.md 手册', 'cn CLI & SKILL.md') },
    ];

    return h('section', { className: 'panel' },
      h('div', { className: 'op-card-head' },
        h('div', { className: 'op-card-titles' },
          h('h2', null, t('Grok Bot / 第三方智能体一键接入套件', 'Grok Bot & external agent integration kit')),
          h('p', null, t(
            '内含 11 项高层工作台驾驶工具（项目、对话、拍板、Swarm、验收、记忆）与全部 Owner RPC 逃生舱。',
            'Exposes 11 high-level workstation driving tools plus a 100% Owner RPC & Schema escape hatch.',
          )),
        ),
      ),
      h('div', { className: 'op-card-body' },
        h('div', {
          className: 'op-segmented',
          role: 'tablist',
          'aria-label': t('接入方式选择', 'Integration method'),
        },
          tabs.map((tab) =>
            h('button', {
              key: tab.id,
              type: 'button',
              role: 'tab',
              className: 'op-seg-btn',
              'aria-selected': mode === tab.id,
              onClick: () => setMode(tab.id),
            },
              h(cn.Icon, { name: tab.icon, size: 15 }),
              tab.label,
            ),
          ),
        ),

        mode === 'stdio'
          ? h(React.Fragment, null,
              h('p', { className: 'op-kit-note' },
                t(
                  '推荐给本机 Grok Bot、Claude Desktop 或 Cursor：预打包单文件无需 npm install，每次调用按发现文件惰性寻址——Crossnode 重启换端口或轮换本机令牌后均自动自愈重连。',
                  'Recommended for local Grok Bot, Claude Desktop, or Cursor: zero-install single-file bundle that lazily resolves operator-endpoint.json and self-heals across restarts or token rotations.',
                ),
              ),
              h('div', { className: 'op-code-box' },
                h('div', { className: 'op-code-toolbar' },
                  h('span', { className: 'mono' }, 'mcpServers · stdio'),
                  h('div', { className: 'op-code-toolbar-actions' },
                    h(ui.Button, {
                      small: true,
                      variant: 'primary',
                      icon: 'copy',
                      disabled: !status,
                      onClick: () =>
                        copyText(
                          buildStdioMcpJson(status),
                          t('已复制 stdio MCP 配置', 'Copied stdio MCP configuration'),
                        ),
                    }, t('复制 stdio MCP 配置', 'Copy stdio MCP JSON')),
                  ),
                ),
                h('pre', { className: 'op-code-pre' }, buildStdioMcpJson(status)),
              ),
            )
          : null,

        mode === 'http'
          ? h(React.Fragment, null,
              h('p', { className: 'op-kit-note' },
                t(
                  '适用于原生支持 Streamable HTTP 的 MCP 客户端。点击「复制 HTTP MCP 配置」将自动按需读取本机默认 Bearer 令牌并拼入剪贴板。',
                  'For MCP clients with native Streamable HTTP transport. Clicking Copy automatically splices your live local Bearer token into the JSON.',
                ),
              ),
              h('div', { className: 'op-code-box' },
                h('div', { className: 'op-code-toolbar' },
                  h('span', { className: 'mono' }, status?.mcp_http_url || 'http://127.0.0.1:<port>/mcp'),
                  h('div', { className: 'op-code-toolbar-actions' },
                    h(ui.Button, {
                      small: true,
                      variant: 'quiet',
                      icon: 'eye',
                      busy: revealing,
                      disabled: !status,
                      onClick: toggleRevealHttp,
                    }, revealedHttpToken ? t('隐藏明文', 'Mask token') : t('预览明文令牌', 'Preview token')),
                    h(ui.Button, {
                      small: true,
                      variant: 'primary',
                      icon: 'copy',
                      disabled: !status,
                      onClick: () => copyHttpMcpWithToken(status),
                    }, t('复制 HTTP MCP 配置', 'Copy HTTP MCP JSON')),
                  ),
                ),
                h('pre', { className: 'op-code-pre' }, buildHttpMcpJson(status, revealedHttpToken)),
              ),
            )
          : null,

        mode === 'cli'
          ? h(React.Fragment, null,
              h('p', { className: 'op-kit-note' },
                t(
                  '零依赖命令行 cn.mjs 与面向外部智能体的 SKILL.md 接管手册——即使不挂载 MCP，外部 Bot 仅凭 Bash 工具也能完整操控 Crossnode。',
                  'Zero-dependency cn.mjs CLI paired with SKILL.md instructions — external bots with shell execution can drive Crossnode even without MCP.',
                ),
              ),
              status?.skill_path
                ? h('div', { className: 'op-path-row' },
                    h('span', { className: 'op-path-label' },
                      h(cn.Icon, { name: 'file', size: 14 }),
                      t('Grok Bot 驾驶手册 (SKILL.md)', 'Operator SKILL.md'),
                    ),
                    h('span', { className: 'op-path-val', title: status.skill_path }, status.skill_path),
                    h('div', { className: 'op-code-toolbar-actions' },
                      h(ui.Button, {
                        small: true,
                        icon: 'copy',
                        onClick: () =>
                          copyText(status.skill_path, t('已复制 SKILL.md 路径', 'Copied SKILL.md path')),
                      }, t('复制路径', 'Copy path')),
                      h(ui.Button, {
                        small: true,
                        variant: 'primary',
                        icon: 'send',
                        onClick: () =>
                          copyText(
                            buildGrokPrompt(status),
                            t('已复制发给 Grok Bot 的接管引导词', 'Copied Grok Bot onboarding prompt'),
                          ),
                      }, t('复制接管引导词', 'Copy bot prompt')),
                    ),
                  )
                : null,
              h('div', { className: 'op-code-box' },
                h('div', { className: 'op-code-toolbar' },
                  h('span', { className: 'mono' }, status?.cli_script || 'cn.mjs'),
                  h('div', { className: 'op-code-toolbar-actions' },
                    h(ui.Button, {
                      small: true,
                      icon: 'copy',
                      disabled: !status,
                      onClick: () =>
                        copyText(
                          buildCliSnippet(status, false),
                          t('已复制 cn CLI 示例命令', 'Copied cn CLI commands'),
                        ),
                    }, t('复制 CLI 示例', 'Copy CLI examples')),
                  ),
                ),
                h('pre', { className: 'op-code-pre' }, buildCliSnippet(status, false)),
              ),
            )
          : null,
      ),
    );
  }

  /* ---------- Console Section C: Automation Webhook Reverse Wake-up ---------- */

  function WebhookSection({ status, draft, dirty, receipt }) {
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const wh = status?.webhook ?? {};
    const form = draft ?? buildWebhookDraft(wh);

    const patchDraft = (changes) => {
      update({
        webhookDraft: { ...form, ...changes },
        webhookDirty: true,
      });
    };

    const toggleEvent = (eventId) => {
      const set = new Set(form.events);
      if (set.has(eventId)) set.delete(eventId);
      else set.add(eventId);
      patchDraft({ events: ALL_EVENT_IDS.filter((id) => set.has(id)) });
    };

    const buildSavePayload = () => {
      const payload = {
        enabled: Boolean(form.enabled),
        url: form.url.trim(),
        auth_header_name: form.authHeaderName.trim(),
        events: form.events,
      };
      if (form.secretInput.trim()) {
        payload.secret = form.secretInput.trim();
      } else if (form.clearSecret) {
        payload.clear_secret = true;
      }
      if (form.authHeaderValueInput.trim()) {
        payload.auth_header_value = form.authHeaderValueInput.trim();
      } else if (form.clearAuthHeaderValue) {
        payload.clear_auth_header_value = true;
      }
      return payload;
    };

    const saveWebhook = async (event) => {
      event?.preventDefault?.();
      setSaving(true);
      try {
        const nextStatus = await cn.host('configure_webhook', buildSavePayload());
        applyStatus(nextStatus, true);
        cn.toast(t('Webhook 反向唤醒配置已保存', 'Webhook configuration saved'), 'ok');
      } catch (err) {
        cn.toast(err instanceof Error ? err.message : String(err), 'bad');
      } finally {
        setSaving(false);
      }
    };

    const testWebhook = async () => {
      setTesting(true);
      try {
        if (dirty && form.url.trim()) {
          const savedStatus = await cn.host('configure_webhook', buildSavePayload());
          applyStatus(savedStatus, true);
        }
        const res = await cn.host('test_webhook', {});
        if (res?.status) applyStatus(res.status, false);
        update({
          webhookReceipt: {
            ok: Boolean(res?.ok),
            status_code: res?.status_code ?? null,
            error: res?.error ?? null,
            tested_at: Date.now(),
          },
        });
        cn.toast(
          res?.ok
            ? t(`测试推送成功（HTTP ${res.status_code ?? 200}）`, `Test push succeeded (HTTP ${res.status_code ?? 200})`)
            : t(`测试推送失败：${res?.error || `HTTP ${res?.status_code ?? 'ERR'}`}`, `Test push failed: ${res?.error || `HTTP ${res?.status_code ?? 'ERR'}`}`),
          res?.ok ? 'ok' : 'bad',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        update({
          webhookReceipt: { ok: false, status_code: null, error: msg, tested_at: Date.now() },
        });
        cn.toast(msg, 'bad');
      } finally {
        setTesting(false);
      }
    };

    const resetDraft = () => {
      update({
        webhookDraft: buildWebhookDraft(status?.webhook),
        webhookDirty: false,
      });
    };

    const lastDel = wh.last_delivery;

    return h('section', { className: 'panel' },
      h('form', { onSubmit: saveWebhook },
        h('div', { className: 'op-card-head' },
          h('div', { className: 'op-card-titles' },
            h('h2', null, t('Automation Webhook 反向唤醒配置', 'Automation Webhook reverse wake-up')),
            h('p', null, t(
              '会话结束、待答提问或 Swarm 需拍板时主动 POST 推送给本机或远端 Bot 网关（5 秒去重 + HMAC-SHA256 签名）。',
              'Actively POST high-signal events to your bot gateway with 5s deduplication and HMAC-SHA256 signature verification.',
            )),
          ),
          h('div', { className: 'op-switch-row' },
            h('span', { className: 'op-switch-label' },
              form.enabled ? t('已启用推送', 'Webhook enabled') : t('未启用', 'Disabled'),
            ),
            h('button', {
              type: 'button',
              role: 'switch',
              className: 'op-switch',
              'aria-checked': Boolean(form.enabled),
              'aria-label': t('启用 Automation Webhook 推送', 'Enable Automation Webhook push'),
              disabled: !status,
              onClick: () => patchDraft({ enabled: !form.enabled }),
            }, h('span', { className: 'op-switch-thumb', 'aria-hidden': 'true' })),
          ),
        ),

        h('div', { className: 'op-card-body' },
          // Webhook URL
          h(ui.Field, {
            label: t('Webhook 接收地址 (URL)', 'Webhook receiver URL'),
            hint: t('例如本机 Grok Bot 监听端点 http://127.0.0.1:8788/hooks/crossnode', 'e.g. http://127.0.0.1:8788/hooks/crossnode'),
          },
            h('input', {
              className: 'input mono',
              type: 'url',
              value: form.url,
              disabled: !status,
              autoComplete: 'off',
              spellCheck: false,
              placeholder: 'http://127.0.0.1:8788/hooks/crossnode',
              onChange: (e) => patchDraft({ url: e.target.value }),
            }),
          ),

          // 6 Event Toggles
          h(ui.Field, {
            group: true,
            label: t('反向唤醒事件订阅（多选）', 'Subscribed wake-up events'),
            hint: t('悬停卡片可查看事件标识键名', 'Hover an event card to inspect its payload event_kind key'),
          },
            h('div', { className: 'op-events-grid' },
              WEBHOOK_EVENTS.map((ev) => {
                const checked = form.events.includes(ev.id);
                return h('button', {
                  key: ev.id,
                  type: 'button',
                  className: 'op-event-item',
                  'aria-pressed': checked,
                  title: ev.id,
                  disabled: !status,
                  onClick: () => toggleEvent(ev.id),
                },
                  h('span', { className: 'op-event-check', 'aria-hidden': 'true' },
                    h(cn.Icon, { name: 'check', size: 12 }),
                  ),
                  h('span', { className: 'op-event-text' },
                    h('b', null, t(ev.zh, ev.en)),
                    h('span', null, t(ev.descZh, ev.descEn)),
                  ),
                );
              }),
            ),
          ),

          // HMAC Secret & Custom Auth Header
          h('div', { className: 'op-form-two' },
            // HMAC Secret
            h('div', { className: 'field' },
              h('div', { className: 'op-field-head' },
                h('span', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--ink-2)' } },
                  t('HMAC 签名密钥', 'HMAC signing secret'),
                ),
                wh.has_secret
                  ? h('span', {
                      className: 'op-saved-tag',
                      'data-clearing': form.clearSecret ? 'true' : undefined,
                    },
                      form.clearSecret
                        ? t('保存后将清空', 'Will clear on save')
                        : t('已保存密钥', 'Secret saved'),
                    )
                  : null,
              ),
              h('div', { className: 'op-secret-row' },
                h('input', {
                  className: 'input',
                  type: 'password',
                  value: form.secretInput,
                  disabled: !status,
                  autoComplete: 'new-password',
                  placeholder:
                    wh.has_secret && !form.clearSecret
                      ? t('已保存密钥（留空保持不变）', 'Saved secret (leave blank to keep)')
                      : t('填写后自动附加 X-Crossnode-Signature', 'Adds X-Crossnode-Signature: sha256=<hmac>'),
                  onChange: (e) =>
                    patchDraft({
                      secretInput: e.target.value,
                      clearSecret: e.target.value ? false : form.clearSecret,
                    }),
                }),
                wh.has_secret
                  ? h(ui.Button, {
                      small: true,
                      variant: form.clearSecret ? undefined : 'danger',
                      icon: form.clearSecret ? 'undo' : 'trash',
                      onClick: () =>
                        patchDraft({
                          clearSecret: !form.clearSecret,
                          secretInput: '',
                        }),
                    }, form.clearSecret ? t('撤销清空', 'Keep') : t('清空密钥', 'Clear'))
                  : null,
              ),
              h('span', { className: 'hint' },
                t('请求头 X-Crossnode-Signature: sha256=<hmac>', 'Header X-Crossnode-Signature: sha256=<hmac>'),
              ),
            ),

            // Custom Auth Header Name + Value
            h('div', { className: 'field' },
              h('div', { className: 'op-field-head' },
                h('span', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--ink-2)' } },
                  t('自定义认证请求头', 'Custom auth header'),
                ),
                wh.has_auth_header_value
                  ? h('span', {
                      className: 'op-saved-tag',
                      'data-clearing': form.clearAuthHeaderValue ? 'true' : undefined,
                    },
                      form.clearAuthHeaderValue
                        ? t('保存后将清空', 'Will clear on save')
                        : t('已保存认证值', 'Header value saved'),
                    )
                  : null,
              ),
              h('div', { className: 'op-secret-row' },
                h('input', {
                  className: 'input mono',
                  style: { maxWidth: '150px' },
                  type: 'text',
                  value: form.authHeaderName,
                  disabled: !status,
                  autoComplete: 'off',
                  spellCheck: false,
                  placeholder: 'Authorization',
                  'aria-label': t('自定义认证头名称', 'Custom auth header name'),
                  onChange: (e) => patchDraft({ authHeaderName: e.target.value }),
                }),
                h('input', {
                  className: 'input',
                  type: 'password',
                  value: form.authHeaderValueInput,
                  disabled: !status,
                  autoComplete: 'new-password',
                  'aria-label': t('自定义认证头值', 'Custom auth header value'),
                  placeholder:
                    wh.has_auth_header_value && !form.clearAuthHeaderValue
                      ? t('已保存认证值（留空保持不变）', 'Saved value (leave blank to keep)')
                      : t('例如 Bearer <bot-token>', 'e.g. Bearer <bot-token>'),
                  onChange: (e) =>
                    patchDraft({
                      authHeaderValueInput: e.target.value,
                      clearAuthHeaderValue: e.target.value ? false : form.clearAuthHeaderValue,
                    }),
                }),
                wh.has_auth_header_value
                  ? h(ui.Button, {
                      small: true,
                      variant: form.clearAuthHeaderValue ? undefined : 'danger',
                      icon: form.clearAuthHeaderValue ? 'undo' : 'trash',
                      onClick: () =>
                        patchDraft({
                          clearAuthHeaderValue: !form.clearAuthHeaderValue,
                          authHeaderValueInput: '',
                        }),
                    }, form.clearAuthHeaderValue ? t('撤销', 'Keep') : t('清空', 'Clear'))
                  : null,
              ),
              h('span', { className: 'hint' },
                t('留空则不附带额外认证请求头', 'Leave blank if receiver needs no custom auth header'),
              ),
            ),
          ),

          // Live Delivery / Test Push Receipt Strip (prefer whichever delivery happened more recently)
          receipt || lastDel
            ? h('div', { className: 'op-delivery-strip' },
                receipt &&
                (!lastDel?.sent_at ||
                  !(Date.parse(lastDel.sent_at) > Number(receipt.tested_at ?? 0)))
                  ? h(React.Fragment, null,
                      h('div', { className: 'row', style: { flexWrap: 'wrap' } },
                        h(ui.Pill, { tone: receipt.ok ? 'accepted' : 'bad' },
                          receipt.ok
                            ? `HTTP ${receipt.status_code ?? 200}`
                            : receipt.status_code
                              ? `HTTP ${receipt.status_code}`
                              : t('投递失败', 'Push failed'),
                        ),
                        h('b', null, t('测试推送回执', 'Test push receipt')),
                        receipt.error ? h('span', { style: { color: 'var(--brick)' } }, receipt.error) : null,
                      ),
                      h('span', { className: 'muted mono' }, formatClock(receipt.tested_at)),
                    )
                  : h(React.Fragment, null,
                      h('div', { className: 'row', style: { flexWrap: 'wrap' } },
                        h(ui.Pill, { tone: lastDel.ok ? 'accepted' : 'bad' },
                          lastDel.ok
                            ? `HTTP ${lastDel.status_code ?? 200}`
                            : lastDel.status_code
                              ? `HTTP ${lastDel.status_code}`
                              : t('投递失败', 'Failed'),
                        ),
                        h('span', null, t('最近自动投递：', 'Last delivery: ')),
                        h('code', { className: 'mono' }, lastDel.event_kind),
                        lastDel.error ? h('span', { style: { color: 'var(--brick)' } }, lastDel.error) : null,
                      ),
                      h('span', { className: 'muted mono' }, formatDateTime(lastDel.sent_at)),
                    ),
              )
            : null,

          // Form Footer Bar
          h('div', { className: 'op-webhook-bar' },
            h('div', { className: 'op-webhook-bar-left' },
              h(ui.Button, {
                type: 'button',
                icon: 'send',
                busy: testing,
                disabled: !status || (!wh.url && !form.url.trim()),
                title: dirty
                  ? t('将先保存当前表单修改，再向目标 Webhook URL 发送测试事件', 'Saves current edits first, then sends a live test payload to the Webhook URL')
                  : t('立即向已保存的 Webhook URL 发送一条测试事件', 'Send a live test payload to the saved Webhook URL'),
                onClick: testWebhook,
              }, t('发送测试推送', 'Send test push')),
              dirty
                ? h('span', { className: 'muted', style: { fontSize: '12px' } },
                    t('有未保存修改（后台刷新不会覆盖当前表单）', 'Unsaved edits (protected from background refresh)'),
                  )
                : null,
            ),
            h('div', { className: 'op-webhook-bar-right' },
              dirty
                ? h(ui.Button, {
                    type: 'button',
                    variant: 'quiet',
                    onClick: resetDraft,
                  }, t('放弃修改', 'Discard'))
                : null,
              h(ui.Button, {
                type: 'submit',
                variant: 'primary',
                icon: 'check',
                busy: saving,
                disabled: !status || !dirty,
              }, t('保存 Webhook 配置', 'Save Webhook')),
            ),
          ),
        ),
      ),
    );
  }

  /* ---------- Console Section D: Bridge Token Management ---------- */

  function TokensSection({ status, rotatedToken, issuedToken }) {
    const [newName, setNewName] = useState('');
    const [rotating, setRotating] = useState(false);
    const [creating, setCreating] = useState(false);
    const [revokingId, setRevokingId] = useState(null);

    const rotateLocal = async () => {
      setRotating(true);
      try {
        const res = await cn.host('rotate_local_token', {});
        if (res?.status) applyStatus(res.status, false);
        update({ rotatedToken: res?.token ?? null });
        cn.toast(
          t('本机默认令牌已轮换，发现凭据文件已同步更新', 'Local default token rotated and credentials file updated'),
          'ok',
        );
      } catch (err) {
        cn.toast(err instanceof Error ? err.message : String(err), 'bad');
      } finally {
        setRotating(false);
      }
    };

    const createNamed = async (event) => {
      event.preventDefault();
      const trimmed = newName.trim();
      if (!trimmed) return;
      setCreating(true);
      try {
        const res = await cn.host('create_token', { name: trimmed });
        if (res?.status) applyStatus(res.status, false);
        update({
          issuedToken: res?.token
            ? { id: res.id, name: res.name || trimmed, prefix: res.prefix, token: res.token }
            : null,
        });
        setNewName('');
        cn.toast(t(`已签发命名令牌「${trimmed}」`, `Issued token "${trimmed}"`), 'ok');
      } catch (err) {
        cn.toast(err instanceof Error ? err.message : String(err), 'bad');
      } finally {
        setCreating(false);
      }
    };

    const revokeToken = async (token) => {
      setRevokingId(token.id);
      try {
        const nextStatus = await cn.host('revoke_token', { id: token.id });
        applyStatus(nextStatus, false);
        cn.toast(t(`已吊销令牌「${token.name}」`, `Revoked token "${token.name}"`), 'ok');
      } catch (err) {
        cn.toast(err instanceof Error ? err.message : String(err), 'bad');
      } finally {
        setRevokingId(null);
      }
    };

    const allTokens = status?.tokens ?? [];
    const activeTokens = allTokens.filter((tok) => !tok.revoked_at);
    const revokedTokens = allTokens.filter((tok) => tok.revoked_at);

    return h('section', { className: 'panel' },
      h('div', { className: 'op-card-head' },
        h('div', { className: 'op-card-titles' },
          h('h2', null, t('桥接令牌管理', 'Bridge token management')),
          h('p', null, t(
            '所有令牌仅以 SHA-256 哈希落盘并使用常数时间比对；可随时轮换本机发现令牌，或为外部进程签发可独立吊销的命名令牌。',
            'Tokens are stored hashed (SHA-256, timing-safe verified). Rotate the local auto-discovery token or issue revocable named tokens.',
          )),
        ),
        h(ui.Button, {
          icon: 'refresh',
          busy: rotating,
          disabled: !status,
          onClick: rotateLocal,
        }, t('轮换本机默认令牌', 'Rotate local token')),
      ),

      h('div', { className: 'op-card-body' },
        // One-time banner after rotating default local token
        rotatedToken
          ? h('div', { className: 'op-token-banner', role: 'status' },
              h('div', { className: 'op-token-banner-head' },
                h('span', null,
                  t(
                    '本机默认令牌已轮换（stdio MCP 与 cn CLI 会自动从凭据文件无感自愈，静态 HTTP 客户端请更新）：',
                    'New local default token (stdio MCP & cn CLI auto-heal; update any static HTTP Bearer headers):',
                  ),
                ),
                h(ui.Button, {
                  small: true,
                  variant: 'quiet',
                  icon: 'close',
                  iconOnly: true,
                  onClick: () => update({ rotatedToken: null }),
                }, t('关闭', 'Dismiss')),
              ),
              h('div', { className: 'op-token-secret-box' },
                h('code', null, rotatedToken),
                h(ui.Button, {
                  small: true,
                  variant: 'primary',
                  icon: 'copy',
                  onClick: () => copyText(rotatedToken, t('已复制新本机令牌', 'Copied rotated local token')),
                }, t('复制明文', 'Copy token')),
              ),
            )
          : null,

        // Issue named token form
        h('form', { className: 'op-issue-form', onSubmit: createNamed },
          h('input', {
            className: 'input',
            value: newName,
            disabled: !status || creating,
            autoComplete: 'off',
            placeholder: t('输入命名令牌用途，例如：Grok Bot 手机桥接守护进程', 'Token label, e.g. Grok Bot mobile bridge daemon'),
            'aria-label': t('新命名令牌名称', 'New token name'),
            onChange: (e) => setNewName(e.target.value),
          }),
          h(ui.Button, {
            type: 'submit',
            variant: 'primary',
            icon: 'key',
            busy: creating,
            disabled: !status || !newName.trim(),
          }, t('签发命名令牌', 'Issue token')),
        ),

        // One-time plaintext banner for newly issued named token
        issuedToken
          ? h('div', { className: 'op-token-banner', role: 'status' },
              h('div', { className: 'op-token-banner-head' },
                h('span', null,
                  t(
                    `令牌「${issuedToken.name}」已签发 — 明文仅本次显示，关闭后不可恢复：`,
                    `Token "${issuedToken.name}" issued — copy now; plaintext will not be shown again:`,
                  ),
                ),
                h(ui.Button, {
                  small: true,
                  variant: 'quiet',
                  icon: 'close',
                  iconOnly: true,
                  onClick: () => update({ issuedToken: null }),
                }, t('我已保存', 'Dismiss')),
              ),
              h('div', { className: 'op-token-secret-box' },
                h('code', null, issuedToken.token),
                h(ui.Button, {
                  small: true,
                  variant: 'primary',
                  icon: 'copy',
                  onClick: () => copyText(issuedToken.token, t('已复制命名令牌明文', 'Copied token plaintext')),
                }, t('复制令牌', 'Copy token')),
              ),
            )
          : null,

        // Token List
        activeTokens.length || revokedTokens.length
          ? h('ul', { className: 'op-token-list' },
              [...activeTokens, ...revokedTokens].map((tok) => {
                const revoked = Boolean(tok.revoked_at);
                return h('li', {
                  key: tok.id,
                  className: 'op-token-row',
                  'data-revoked': revoked ? 'true' : undefined,
                },
                  h('div', { className: 'op-token-main' },
                    h('div', { className: 'op-token-title' },
                      h('b', null, tok.name || (tok.is_default_local ? t('本机默认令牌', 'Default local token') : tok.id)),
                      h('span', { className: 'tag mono' }, `${tok.prefix}…`),
                      tok.is_default_local
                        ? h(ui.Pill, { tone: 'accepted' }, t('本机自动发现', 'Auto-discovery'))
                        : revoked
                          ? h(ui.Pill, { tone: 'muted' }, t('已吊销', 'Revoked'))
                          : h(ui.Pill, { tone: 'ended' }, t('有效', 'Active')),
                    ),
                    h('div', { className: 'op-token-meta' },
                      h('span', null, `${t('创建于', 'Created')} ${formatDateTime(tok.created_at)}`),
                      h('span', null,
                        tok.last_used_at
                          ? `${t('最近使用', 'Last used')} ${formatRelative(tok.last_used_at)}`
                          : t('尚未使用', 'Never used'),
                      ),
                      revoked ? h('span', null, `${t('吊销于', 'Revoked')} ${formatDateTime(tok.revoked_at)}`) : null,
                    ),
                  ),
                  !tok.is_default_local && !revoked
                    ? h(ui.Button, {
                        small: true,
                        variant: 'danger',
                        busy: revokingId === tok.id,
                        onClick: () => revokeToken(tok),
                      }, t('吊销', 'Revoke'))
                    : null,
                );
              }),
            )
          : h('div', { className: 'op-ledger-empty' }, t('正在读取令牌列表…', 'Loading tokens…')),
      ),
    );
  }

  /* ---------- Console Section E: Activity Ledger ---------- */

  function ActivityLedgerSection({ status, loading }) {
    const [clearing, setClearing] = useState(false);
    const entries = status?.recent_activity ?? [];
    const stats = status?.stats ?? { total_requests: 0, total_writes: 0 };

    const clearLedger = async () => {
      setClearing(true);
      try {
        const nextStatus = await cn.host('clear_activity', {});
        applyStatus(nextStatus, false);
        cn.toast(t('代操作写流水账本已清空', 'Activity ledger cleared'), 'ok');
      } catch (err) {
        cn.toast(err instanceof Error ? err.message : String(err), 'bad');
      } finally {
        setClearing(false);
      }
    };

    return h('section', { className: 'panel' },
      h('div', { className: 'op-card-head' },
        h('div', { className: 'op-card-titles' },
          h('h2', null, t('代操作写流水账本', 'Operator write activity ledger')),
          h('p', null, t(
            `记录最近 200 条通过外部令牌执行的变更与驾驶动作（累计代写 ${stats.total_writes ?? 0} 次，总请求 ${stats.total_requests ?? 0} 次）。`,
            `ring-buffered audit log of the latest 200 state-changing actions (${stats.total_writes ?? 0} writes, ${stats.total_requests ?? 0} total requests).`,
          )),
        ),
        h('div', { className: 'op-head-controls' },
          h(ui.Button, {
            small: true,
            variant: 'quiet',
            icon: 'refresh',
            busy: loading,
            onClick: () => refreshStatus(false),
          }, t('刷新', 'Refresh')),
          h(ui.Button, {
            small: true,
            variant: 'danger',
            icon: 'trash',
            busy: clearing,
            disabled: !entries.length,
            onClick: clearLedger,
          }, t('清空账本', 'Clear ledger')),
        ),
      ),

      h('div', { className: 'op-card-body' },
        entries.length
          ? h('ul', { className: 'op-ledger-list' },
              entries.map((entry) => {
                const chan = String(entry.channel || 'RPC').toUpperCase();
                return h('li', { key: entry.id, className: 'op-ledger-row' },
                  h('span', { className: 'op-ledger-time', title: formatDateTime(entry.timestamp) },
                    formatClock(entry.timestamp),
                  ),
                  h('span', { className: 'op-chan-tag', 'data-chan': chan }, chan),
                  h('span', { className: 'op-ledger-token', title: entry.token_name || entry.token_id || '' },
                    entry.token_name || t('默认令牌', 'Default'),
                  ),
                  h('div', { className: 'op-ledger-detail' },
                    h('span', { className: 'op-ledger-method' }, entry.method),
                    entry.summary ? h('span', { className: 'op-ledger-summary' }, entry.summary) : null,
                  ),
                  h(ui.Pill, { tone: entry.ok ? 'accepted' : 'bad' },
                    entry.ok ? t('成功', 'OK') : entry.error_code || t('拒绝', 'Error'),
                  ),
                );
              }),
            )
          : h('div', { className: 'op-ledger-empty' },
              t(
                '尚无外部代写操作流水。外部智能体的只读查询（如巡检总览、读取对话、查询额度）不会在此产生噪音。',
                'No external write operations recorded yet. Read-only inspections do not clutter the write ledger.',
              ),
            ),
      ),
    );
  }

  /* ---------- Full Sidebar Console Page ---------- */

  function ConsolePage() {
    const {
      status,
      loading,
      toggling,
      error,
      rotatedToken,
      issuedToken,
      webhookReceipt,
      webhookDraft,
      webhookDirty,
    } = useOperator();

    useEffect(() => {
      void refreshStatus(Boolean(status));
    }, []);

    const circuit = deriveCircuitState(status);
    const pill = statusPillProps(circuit);

    return h('div', { className: 'page op-console-page' },
      h('header', { className: 'page-head' },
        h('div', { className: 'titles' },
          h('h1', { className: 'h1' }, t('外部接管', 'Operator bridge')),
          h('p', { className: 'lede' },
            t(
              '向本机 127.0.0.1 开启受 Bearer 鉴权保护的全权驾驶桥接面，让 Grok Bot 等外部智能体通过 MCP、CLI 与反向 Webhook 替你操控 Crossnode。',
              'Expose a Bearer-authenticated 127.0.0.1 control bridge so Grok Bot and local automation agents can drive Crossnode via MCP, CLI, and reverse Webhooks.',
            ),
          ),
        ),
        h('div', { className: 'op-head-controls' },
          h(ui.Pill, { tone: pill.tone, large: true }, pill.label),
          h(ui.Button, {
            variant: 'quiet',
            icon: 'refresh',
            busy: loading,
            onClick: () => refreshStatus(false),
          }, t('刷新状态', 'Refresh')),
        ),
      ),

      h('div', { className: 'op-console-stack' },
        error && !status
          ? h(ui.Notice, {
              tone: 'bad',
              title: t('无法连接外部接管插件后台', 'Cannot reach operator plugin host'),
              detail: error,
              action: h(ui.Button, { small: true, onClick: () => refreshStatus(false) }, t('重试', 'Retry')),
            })
          : null,

        h(MasterEndpointSection, { status, toggling }),
        h(IntegrationKitSection, { status }),
        h(WebhookSection, {
          status,
          draft: webhookDraft,
          dirty: webhookDirty,
          receipt: webhookReceipt,
        }),
        h(TokensSection, { status, rotatedToken, issuedToken }),
        h(ActivityLedgerSection, { status, loading }),
      ),
    );
  }

  /* ---------- Register Titlebar Popover & Sidebar Page ---------- */

  cn.addTitlebarItem({
    id: 'main',
    title: t('外部接管', 'Operator bridge'),
    icon: 'share',
    width: 468,
    render: Popover,
  });

  cn.addPage({
    id: 'console',
    title: t('外部接管', 'Operator bridge'),
    icon: 'share',
    render: ConsolePage,
  });
}
