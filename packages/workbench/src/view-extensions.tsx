import { t as agentT, useLocale } from "./lib-i18n.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { mutate, read, type Data } from "./lib-api.ts";
import { useAgentProfiles } from "./lib-catalog-resources.ts";
import { useResource, useRoute } from "./lib-hooks.ts";
import { ago, clock, field, pretty, shortHash } from "./lib-format.ts";
import { providerLabel } from "./lib-labels.ts";
import {
  Button,
  Empty,
  ErrorNote,
  Loading,
  Notice,
  Pill,
  Tabs,
  useAction,
} from "./ui-kit.tsx";
import { Icon } from "./ui-icons.tsx";
import { ProviderMark } from "./ui-provider-mark.tsx";
import { BindingEditor, ExtensionEditor } from "./form-extension.tsx";
import { SkillInstallDialog } from "./form-skill-install.tsx";
import {
  AGENT_PROVIDERS,
  LocalExtensionImportDialog,
  effectiveProvidersForExtension,
  type AgentProviderId,
} from "./form-extension-import.tsx";
import "./styles-extensions.css";

type ExtensionRecord = Data<"extensions.list">[number];
type BindingRecord = Data<"extension_bindings.list">[number];
type ProbeReport = Data<"extensions.probe">;
type ProbeCacheMap = Data<"extensions.probe_cache">;
type DiscoveryData = Data<"extensions.discover_local">;
type KindFilter = "all" | "skill" | "mcp";
type AgentScope = "all" | "configured";

const AGENT_SCOPE_STORAGE_KEY = "crossnode.ext.agentScope";
const AGENT_PROVIDER_SET = new Set<string>(AGENT_PROVIDERS);

function readStoredAgentScope(): AgentScope | null {
  try {
    const raw = window.localStorage.getItem(AGENT_SCOPE_STORAGE_KEY);
    return raw === "all" || raw === "configured" ? raw : null;
  } catch {
    return null;
  }
}

export function ExtensionsView() {
  useLocale();
  const [route] = useRoute();
  const [tab, setTab] = useState<"extensions" | "bindings">("extensions");
  const [filter, setFilter] = useState<KindFilter>("all");
  const [installing, setInstalling] = useState(false);
  const [importing, setImporting] = useState<"skill" | "mcp" | "json" | null>(null);
  const [registerMenuOpen, setRegisterMenuOpen] = useState(false);
  const registerMenuRef = useRef<HTMLDivElement | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [discovery, setDiscovery] = useState<DiscoveryData | null>(null);
  const [probeCache, setProbeCache] = useState<ProbeCacheMap>({});
  const [probes, setProbes] = useState<
    Record<string, { at: string; report: ProbeReport }>
  >({});
  const [editingExt, setEditingExt] = useState<{
    kind: "skill" | "mcp";
    record: ExtensionRecord | null;
  } | null>(null);
  const [editingBinding, setEditingBinding] = useState<
    BindingRecord | "new" | null
  >(null);
  const headerAction = useAction();
  const profiles = useAgentProfiles(false);

  const configuredProviders = useMemo(() => {
    const set = new Set<AgentProviderId>();
    for (const profile of profiles.data ?? []) {
      if (!profile.archived_at && AGENT_PROVIDER_SET.has(profile.provider)) {
        set.add(profile.provider as AgentProviderId);
      }
    }
    return set;
  }, [profiles.data]);

  useEffect(() => {
    if (!registerMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        registerMenuRef.current &&
        !registerMenuRef.current.contains(e.target as Node)
      ) {
        setRegisterMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRegisterMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [registerMenuOpen]);

  const extensions = useResource(
    tab === "extensions" ? "extensions" : null,
    (signal) => read("extensions.list", { include_archived: false }, signal),
  );
  const bindings = useResource("bindings", (signal) =>
    read("extension_bindings.list", { include_archived: false }, signal),
  );

  const loadAuxData = useCallback(async (signal?: AbortSignal) => {
    const [disc, cache] = await Promise.allSettled([
      read(
        "extensions.discover_local",
        route.project ? { project_id: route.project } : {},
        signal,
      ),
      read("extensions.probe_cache", {}, signal),
    ]);
    if (signal?.aborted) return;
    if (disc.status === "fulfilled" && disc.value && Array.isArray(disc.value.skills)) {
      setDiscovery(disc.value);
    }
    if (cache.status === "fulfilled" && cache.value && typeof cache.value === "object") {
      setProbeCache(cache.value);
    }
  }, [route.project]);

  const reloadAll = () => {
    extensions.reload();
    bindings.reload();
    void loadAuxData();
  };

  useEffect(() => {
    const controller = new AbortController();
    void loadAuxData(controller.signal);
    return () => controller.abort();
  }, [loadAuxData]);

  const availableLocalSkills = (discovery?.skills ?? []).filter(
    (s) => s.status === "available",
  ).length;
  const availableLocalMcps = (discovery?.mcps ?? []).filter(
    (m) => m.status === "available",
  ).length;
  const hasMcps = (extensions.data ?? []).some(
    (x) => x.definition.kind === "mcp" && x.definition.enabled,
  );

  const probeAllMcps = () => {
    void headerAction.run(
      "probe-all",
      async () => {
        const res = await read("extensions.probe_all", {});
        const now = new Date().toISOString();
        setProbes((prev) => {
          const next = { ...prev };
          for (const item of res.results) {
            if (item.ok) next[item.extension_id] = { at: now, report: item.report };
          }
          return next;
        });
        setProbeCache((prev) => {
          const next = { ...prev };
          for (const item of res.results) {
            if (item.ok) {
              next[item.extension_id] = {
                ready: item.report.ready,
                connected: item.report.connected,
                checked_at: item.report.checked_at,
                tool_count: item.report.tools.length,
              };
            } else {
              next[item.extension_id] = {
                ready: false,
                connected: false,
                checked_at: now,
                tool_count: 0,
              };
            }
          }
          return next;
        });
        return res;
      },
      agentT("连通性检查完成", "Connectivity check finished"),
    );
  };

  return (
    <div className="page extensions-page">
      <header className="page-head ext-page-head">
        <div className="titles">
          <h1 className="h1">{agentT("扩展", "Extensions")}</h1>
          <p className="lede">
            {agentT(
              "集中导入本机 Skill 与 MCP 服务，一键勾选在哪些 Agent 中启用；仅在 Crossnode 内生效，不修改外部原生配置。",
              "Import local Skills and MCP servers once and toggle per Agent inside Crossnode without altering external CLI configs.",
            )}
          </p>
        </div>
        <div className="ext-head-actions">
          {tab === "extensions" ? (
            <>
              {hasMcps && (
                <Button
                  variant="quiet"
                  icon="link"
                  busy={headerAction.busy === "probe-all"}
                  onClick={probeAllMcps}
                >
                  {agentT("检查连通性", "Check connectivity")}
                </Button>
              )}
              <Button
                variant="quiet"
                icon="download"
                onClick={() => setImporting(filter === "mcp" ? "mcp" : "skill")}
              >
                {agentT("从本机导入", "Import local")}
              </Button>
              <div className="ext-head-menu-wrap" ref={registerMenuRef}>
                <Button
                  variant="quiet"
                  icon="plus"
                  aria-haspopup="menu"
                  aria-expanded={registerMenuOpen}
                  onClick={() => setRegisterMenuOpen((v) => !v)}
                >
                  <span>{agentT("手动登记", "Register")}</span>
                  <Icon
                    name="chev"
                    size={12}
                    className="ext-head-menu-caret"
                    data-open={registerMenuOpen ? "1" : "0"}
                  />
                </Button>
                {registerMenuOpen && (
                  <div
                    className="ext-head-menu"
                    role="menu"
                    aria-label={agentT("手动登记扩展", "Register extension")}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="ext-head-menu-item"
                      onClick={() => {
                        setRegisterMenuOpen(false);
                        setEditingExt({ kind: "skill", record: null });
                      }}
                    >
                      <Icon name="file" size={14} />
                      <span className="ext-head-menu-item-body">
                        <b>{agentT("登记 Skill", "Register Skill")}</b>
                        <small>{agentT("手动编写或挂载技能文件", "Create or register a Skill")}</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="ext-head-menu-item"
                      onClick={() => {
                        setRegisterMenuOpen(false);
                        setEditingExt({ kind: "mcp", record: null });
                      }}
                    >
                      <Icon name="extensions" size={14} />
                      <span className="ext-head-menu-item-body">
                        <b>{agentT("登记 MCP", "Register MCP")}</b>
                        <small>{agentT("填写 stdio 命令或 HTTP 端点", "Add stdio command or HTTP endpoint")}</small>
                      </span>
                    </button>
                    <div className="ext-head-menu-sep" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      className="ext-head-menu-item"
                      onClick={() => {
                        setRegisterMenuOpen(false);
                        setImporting("json");
                      }}
                    >
                      <Icon name="code" size={14} />
                      <span className="ext-head-menu-item-body">
                        <b>{agentT("粘贴 MCP JSON", "Paste MCP JSON")}</b>
                        <small>{agentT("批量解析 Claude / Cursor 配置", "Import mcpServers JSON config")}</small>
                      </span>
                    </button>
                  </div>
                )}
              </div>
              <Button
                variant="primary"
                icon="link"
                onClick={() => setInstalling(true)}
              >
                {agentT("从链接安装", "Install from a link")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="quiet" icon="refresh" onClick={bindings.reload}>
                {agentT("刷新", "Refresh")}
              </Button>
              <Button
                variant="primary"
                icon="plus"
                onClick={() => setEditingBinding("new")}
              >
                {agentT("新建规则", "New rule")}
              </Button>
            </>
          )}
        </div>
      </header>
      <div className="panel" style={{ marginBottom: 16 }}>
        <Tabs
          label={agentT("扩展分类", "Extension categories")}
          value={tab}
          onChange={(id) => setTab(id as "extensions" | "bindings")}
          items={[
            { id: "extensions", label: agentT("Skill 与 MCP", "Skills & MCP") },
            { id: "bindings", label: agentT("分配规则", "Assignment rules") },
          ]}
        />
      </div>
      {tab === "extensions" &&
        !bannerDismissed &&
        (availableLocalSkills > 0 || availableLocalMcps > 0) && (
          <div className="ext-discover-banner" role="region" aria-label={agentT("本机扩展发现", "Local extension discovery")}>
            <div className="ext-discover-banner-main">
              <span className="ext-discover-banner-icon" aria-hidden="true">
                <Icon name="download" size={13} />
              </span>
              <span>
                {availableLocalSkills > 0 && availableLocalMcps > 0
                  ? agentT(
                      `本机发现 ${availableLocalSkills} 个可导入的 Skill、${availableLocalMcps} 个可导入的 MCP，导入后可一键勾选启用的 Agent。`,
                      `Found ${availableLocalSkills} local Skill(s) and ${availableLocalMcps} local MCP server(s) ready to import.`,
                    )
                  : availableLocalSkills > 0
                    ? agentT(
                        `本机有 ${availableLocalSkills} 个未导入的 Skill，导入会复制到 Crossnode 扩展库，原文件不动。`,
                        `Found ${availableLocalSkills} local Skill(s). Importing copies files to Crossnode without touching originals.`,
                      )
                    : agentT(
                        `本机应用配置中发现 ${availableLocalMcps} 个可导入的 MCP 服务。`,
                        `Found ${availableLocalMcps} MCP server(s) in local app configurations.`,
                      )}
              </span>
            </div>
            <div className="ext-discover-banner-actions">
              <Button
                small
                variant="primary"
                onClick={() =>
                  setImporting(availableLocalSkills > 0 ? "skill" : "mcp")
                }
              >
                {agentT("查看并导入", "Review & import")}
              </Button>
              <Button
                small
                variant="quiet"
                onClick={() => setBannerDismissed(true)}
              >
                {agentT("忽略", "Dismiss")}
              </Button>
            </div>
          </div>
        )}
      {headerAction.error && <ErrorNote error={headerAction.error} />}
      {tab === "extensions" ? (
        <ExtensionList
          list={extensions}
          bindings={bindings.data ?? []}
          configuredProviders={configuredProviders}
          filter={filter}
          onFilterChange={setFilter}
          probes={probes}
          probeCache={probeCache}
          onProbeResult={(id, report) => {
            const now = new Date().toISOString();
            setProbes((prev) => ({ ...prev, [id]: { at: now, report } }));
            setProbeCache((prev) => ({
              ...prev,
              [id]: {
                ready: Boolean(field<boolean>(report, "ready")),
                connected: true,
                checked_at: now,
                tool_count: (field<unknown[]>(report, "tools") ?? []).length,
              },
            }));
          }}
          onMutated={reloadAll}
          onEdit={(kind, record) => setEditingExt({ kind, record })}
          onOpenImport={(mode) => setImporting(mode)}
        />
      ) : (
        <BindingList
          list={bindings}
          onEdit={(record) => setEditingBinding(record)}
        />
      )}
      {installing && (
        <SkillInstallDialog
          onClose={() => setInstalling(false)}
          onInstalled={reloadAll}
        />
      )}
      {importing && (
        <LocalExtensionImportDialog
          initialMode={importing}
          projectId={route.project ?? undefined}
          initialDiscovery={discovery}
          onClose={() => setImporting(null)}
          onImported={reloadAll}
        />
      )}
      {editingExt && (
        <ExtensionEditor
          kind={editingExt.kind}
          record={editingExt.record}
          knownTools={editingExt.record ? probes[editingExt.record.definition.id]?.report.tools : undefined}
          onClose={() => setEditingExt(null)}
          onDone={() => {
            setEditingExt(null);
            reloadAll();
          }}
        />
      )}
      {editingBinding && (
        <BindingEditor
          record={editingBinding === "new" ? null : editingBinding}
          onClose={() => setEditingBinding(null)}
          onDone={() => {
            setEditingBinding(null);
            reloadAll();
          }}
        />
      )}
    </div>
  );
}

function ExtensionList({
  list,
  bindings,
  configuredProviders,
  filter,
  onFilterChange,
  probes,
  probeCache,
  onProbeResult,
  onMutated,
  onEdit,
  onOpenImport,
}: {
  list: ReturnType<typeof useResource<Data<"extensions.list">>>;
  bindings: readonly BindingRecord[];
  configuredProviders: ReadonlySet<AgentProviderId>;
  filter: KindFilter;
  onFilterChange: (next: KindFilter) => void;
  probes: Record<string, { at: string; report: ProbeReport }>;
  probeCache: ProbeCacheMap;
  onProbeResult: (id: string, report: ProbeReport) => void;
  onMutated: () => void;
  onEdit: (kind: "skill" | "mcp", record: ExtensionRecord | null) => void;
  onOpenImport: (mode: "skill" | "mcp" | "json") => void;
}) {
  useLocale();
  const action = useAction();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [hoveredProvider, setHoveredProvider] = useState<AgentProviderId | null>(null);
  const [storedScope, setStoredScope] = useState<AgentScope | null>(readStoredAgentScope);
  const [optimisticProviders, setOptimisticProviders] = useState<
    Record<string, AgentProviderId[]>
  >({});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollMeta, setScrollMeta] = useState({
    canLeft: false,
    canRight: false,
    viewportW: 0,
  });

  const items = useMemo(() => list.data ?? [], [list.data]);
  const skillCount = items.filter((r) => r.definition.kind === "skill").length;
  const mcpCount = items.filter((r) => r.definition.kind === "mcp").length;
  const q = query.trim().toLowerCase();
  const filtered = items.filter((record) => {
    const def = record.definition;
    if (filter !== "all" && def.kind !== filter) return false;
    if (!q) return true;
    const name = def.kind === "mcp" ? def.name : def.metadata.name;
    const desc =
      def.kind === "skill"
        ? def.metadata.description
        : def.transport.type === "http"
          ? def.transport.url
          : def.transport.command;
    return (
      name.toLowerCase().includes(q) ||
      def.id.toLowerCase().includes(q) ||
      desc.toLowerCase().includes(q)
    );
  });

  const providerMapByExt = useMemo(() => {
    const map = new Map<string, Set<AgentProviderId>>();
    for (const record of items) {
      const override = optimisticProviders[record.definition.id];
      map.set(
        record.definition.id,
        override
          ? new Set(override)
          : effectiveProvidersForExtension(record, bindings),
      );
    }
    return map;
  }, [items, bindings, optimisticProviders]);

  const providerCounts = useMemo(() => {
    const counts = Object.fromEntries(
      AGENT_PROVIDERS.map((p) => [p, 0]),
    ) as Record<AgentProviderId, number>;
    for (const record of filtered) {
      const set = providerMapByExt.get(record.definition.id);
      if (!set) continue;
      for (const p of AGENT_PROVIDERS) {
        if (set.has(p)) counts[p]++;
      }
    }
    return counts;
  }, [filtered, providerMapByExt]);

  const activeProviderSet = useMemo(() => {
    const set = new Set<AgentProviderId>(configuredProviders);
    for (const active of providerMapByExt.values()) {
      for (const p of active) set.add(p);
    }
    return set;
  }, [configuredProviders, providerMapByExt]);

  const hasConfiguredSubset =
    configuredProviders.size > 0 && activeProviderSet.size < AGENT_PROVIDERS.length;

  const effectiveScope: AgentScope =
    hasConfiguredSubset
      ? storedScope ?? (AGENT_PROVIDERS.length > 6 ? "configured" : "all")
      : "all";

  const visibleProviders = useMemo(
    () =>
      effectiveScope === "configured" && hasConfiguredSubset
        ? AGENT_PROVIDERS.filter((p) => activeProviderSet.has(p))
        : [...AGENT_PROVIDERS],
    [effectiveScope, hasConfiguredSubset, activeProviderSet],
  );

  const toggleAgentScope = () => {
    const next: AgentScope = effectiveScope === "configured" ? "all" : "configured";
    setStoredScope(next);
    try {
      window.localStorage.setItem(AGENT_SCOPE_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const sync = () => {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      setScrollMeta((prev) => {
        const next = {
          canLeft: el.scrollLeft > 2,
          canRight: maxScroll - el.scrollLeft > 2,
          viewportW: el.clientWidth,
        };
        if (
          prev.canLeft === next.canLeft &&
          prev.canRight === next.canRight &&
          prev.viewportW === next.viewportW
        ) {
          return prev;
        }
        return next;
      });
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(sync);
      observer.observe(el);
    }
    window.addEventListener("resize", sync);
    return () => {
      el.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  }, [visibleProviders.length, filtered.length]);

  if (!list.data) {
    return (
      <div className="stack">
        {list.error ? (
          <ErrorNote error={list.error} onRetry={list.reload} />
        ) : (
          <Loading label={agentT("读取扩展", "Load extensions")} />
        )}
      </div>
    );
  }

  const toggle = (record: ExtensionRecord) =>
    void action
      .run(
        "toggle:" + record.definition.id,
        () =>
          mutate(
            "extensions.update",
            {
              id: record.definition.id,
              expected_revision: record.revision,
              definition: {
                ...record.definition,
                enabled: !record.definition.enabled,
              } as never,
            },
            (record.definition.enabled
              ? agentT("停用扩展 ", "Disable extension ")
              : agentT("启用扩展 ", "Enable extension ")) +
              record.definition.id,
          ),
        record.definition.enabled
          ? agentT(
              "已停用；受影响的活动会话会被撤销",
              "Disabled; affected active sessions will be revoked",
            )
          : agentT(
              "已启用；旧会话不会因此增权",
              "Enabled; existing sessions gain no additional access",
            ),
      )
      .then(onMutated);

  const toggleProvider = (record: ExtensionRecord, provider: AgentProviderId) => {
    const extId = record.definition.id;
    const current = new Set(providerMapByExt.get(extId) ?? []);
    if (current.has(provider)) current.delete(provider);
    else current.add(provider);
    const nextList = AGENT_PROVIDERS.filter((p) => current.has(p));
    setOptimisticProviders((prev) => ({ ...prev, [extId]: nextList }));
    void action
      .run(
        `prov:${extId}:${provider}`,
        () =>
          mutate(
            "extensions.set_providers",
            { id: extId, providers: nextList },
            agentT("调整扩展启用 Agent：", "Update extension Agents: ") + extId,
          ),
      )
      .then((res) => {
        setOptimisticProviders((prev) => {
          const copy = { ...prev };
          delete copy[extId];
          return copy;
        });
        if (res) onMutated();
      });
  };

  if (!items.length) {
    return (
      <div className="stack">
        <ErrorNote error={action.error} onRetry={list.reload} />
        <div className="ext-empty-card">
          <Empty title={agentT("还没有登记扩展", "No extensions registered")}>
            <div className="stack tight" style={{ alignItems: "center" }}>
              <span>
                {agentT(
                  "可直接从本机扫描导入已有 Skill / MCP，或粘贴 JSON / 链接安装，并按 Agent 一键勾选启用。",
                  "Import local Skills and MCP servers in one click, paste JSON, or install from a link, then toggle per Agent.",
                )}
              </span>
              <div className="ext-empty-actions" style={{ marginTop: 8 }}>
                <Button
                  small
                  variant="primary"
                  icon="download"
                  onClick={() => onOpenImport("skill")}
                >
                  {agentT("导入本机 Skill", "Import local Skills")}
                </Button>
                <Button
                  small
                  variant="quiet"
                  icon="download"
                  onClick={() => onOpenImport("mcp")}
                >
                  {agentT("从应用导入 MCP", "Import app MCPs")}
                </Button>
                <Button
                  small
                  variant="quiet"
                  icon="code"
                  onClick={() => onOpenImport("json")}
                >
                  {agentT("粘贴 MCP JSON", "Paste MCP JSON")}
                </Button>
              </div>
            </div>
          </Empty>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <ErrorNote error={action.error} onRetry={list.reload} />
      <div className="ext-toolbar">
        <div
          className="ext-filter-group"
          role="group"
          aria-label={agentT("按类型筛选", "Filter by type")}
        >
          {(
            [
              ["all", agentT("全部", "All"), items.length],
              ["skill", "Skill", skillCount],
              ["mcp", "MCP", mcpCount],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className="ext-filter-btn"
              aria-pressed={filter === id}
              onClick={() => onFilterChange(id)}
            >
              <span>{label}</span>
              <small>{count}</small>
            </button>
          ))}
        </div>
        <div className="ext-toolbar-right">
          {hasConfiguredSubset && (
            <button
              type="button"
              className="ext-agent-scope-btn"
              aria-pressed={effectiveScope === "configured"}
              onClick={toggleAgentScope}
              title={
                effectiveScope === "configured"
                  ? agentT(
                      "当前仅展示已配置或已启用的 Agent，点击展开全部",
                      "Showing configured or enabled Agents only; click to show all",
                    )
                  : agentT(
                      "点击仅展示已配置或已启用的 Agent，减少列数",
                      "Show only configured or enabled Agents",
                    )
              }
            >
              <Icon name="agents" size={13} />
              <span>
                {effectiveScope === "configured"
                  ? agentT("仅已配置", "Configured only")
                  : agentT("全部 Agent", "All Agents")}
              </span>
              <small>
                {effectiveScope === "configured"
                  ? `${visibleProviders.length}/${AGENT_PROVIDERS.length}`
                  : AGENT_PROVIDERS.length}
              </small>
            </button>
          )}
          <div className="ext-search-box">
            <Icon name="search" size={14} />
            <input
              type="search"
              className="ext-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={agentT(
                "搜索名称、命令或说明…",
                "Search name, command, or description…",
              )}
              aria-label={agentT("筛选扩展", "Filter extensions")}
            />
            {query && (
              <button
                type="button"
                className="ext-search-clear"
                aria-label={agentT("清除筛选", "Clear filter")}
                onClick={() => setQuery("")}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        </div>
      </div>
      {!filtered.length ? (
        <div className="ext-no-match">
          <span>
            {agentT("没有匹配的扩展项。", "No matching extensions.")}
          </span>
          <Button
            small
            variant="quiet"
            onClick={() => {
              onFilterChange("all");
              setQuery("");
            }}
          >
            {agentT("重置筛选", "Reset filters")}
          </Button>
        </div>
      ) : (
        <div
          className="ext-matrix-shell"
          data-can-scroll-left={scrollMeta.canLeft ? "1" : "0"}
          data-can-scroll-right={scrollMeta.canRight ? "1" : "0"}
          style={
            {
              "--ext-agent-count": visibleProviders.length,
              ...(scrollMeta.viewportW > 0
                ? { "--ext-viewport-w": `${scrollMeta.viewportW}px` }
                : {}),
            } as CSSProperties
          }
        >
          <div className="ext-matrix-scroll" ref={scrollRef}>
            <div className="ext-matrix-inner">
              <div className="ext-matrix-head" aria-hidden="true">
                <span className="ext-matrix-head-name">
                  {agentT("名称", "Name")}
                </span>
                <div className="ext-matrix-head-agents">
                  {visibleProviders.map((p) => (
                    <div
                      key={p}
                      className="ext-matrix-agent-col"
                      data-hovered={hoveredProvider === p ? "1" : "0"}
                      title={providerLabel[p] ?? p}
                      onMouseEnter={() => setHoveredProvider(p)}
                      onMouseLeave={() =>
                        setHoveredProvider((cur) => (cur === p ? null : cur))
                      }
                    >
                      <ProviderMark provider={p} size={16} />
                      <span className="ext-matrix-agent-count">
                        {providerCounts[p]}
                      </span>
                    </div>
                  ))}
                </div>
                <span className="ext-matrix-head-actions">
                  {agentT("操作", "Actions")}
                </span>
              </div>
              <div
                className="ext-list"
                role="list"
                aria-label={agentT("已登记扩展", "Registered extensions")}
              >
            {filtered.map((record) => {
              const def = record.definition;
              const isMcp = def.kind === "mcp";
              const probe = probes[def.id];
              const cachedProbe = probeCache[def.id];
              const probeReady = probe
                ? Boolean(field<boolean>(probe.report, "ready"))
                : Boolean(cachedProbe?.ready);
              const probeStale = probe
                ? Boolean(field<boolean>(probe.report, "stale"))
                : false;
              const hasProbeInfo = Boolean(probe || cachedProbe);
              const name = def.kind === "mcp" ? def.name : def.metadata.name;
              const expanded = expandedId === def.id;
              const activeProviders =
                providerMapByExt.get(def.id) ?? new Set<AgentProviderId>();
              const endpoint =
                def.kind === "mcp"
                  ? def.transport.type === "http"
                    ? def.transport.url
                    : [def.transport.command, ...(def.transport.args ?? [])].join(" ")
                  : "";

              return (
                <article
                  key={def.id}
                  role="listitem"
                  className="ext-row"
                  data-enabled={def.enabled ? "1" : "0"}
                  data-expanded={expanded ? "1" : "0"}
                >
                  <div
                    className="ext-row-summary ext-row-summary--matrix"
                    onClick={(e) => {
                      if (
                        (e.target as HTMLElement).closest(
                          "button, a, input, label, summary, details",
                        )
                      )
                        return;
                      setExpandedId((cur) => (cur === def.id ? null : def.id));
                    }}
                  >
                    <div className="ext-row-main">
                      <div className="ext-title-line">
                        <span
                          className="node-status-dot"
                          data-state={
                            !def.enabled
                              ? "idle"
                              : isMcp && hasProbeInfo && !probeReady
                                ? "warn"
                                : "live"
                          }
                          aria-hidden="true"
                        />
                        <span className="ext-kind-badge" data-kind={def.kind}>
                          {isMcp ? "MCP" : "Skill"}
                        </span>
                        <b className="ext-row-name">{name}</b>
                        <span className="ext-row-id mono">{def.id}</span>
                        {!def.enabled && (
                          <Pill tone="muted">
                            {agentT("已停用", "Disabled")}
                          </Pill>
                        )}
                        {isMcp && hasProbeInfo && (
                          <Pill
                            tone={probeReady && !probeStale ? "ended" : "wait"}
                          >
                            {probeStale
                              ? agentT("结果已过时", "Outdated")
                              : probeReady
                                ? agentT("就绪", "Ready")
                                : agentT("未就绪", "Not ready")}
                          </Pill>
                        )}
                      </div>
                      <div className="ext-sub-line">
                        {def.kind === "skill" ? (
                          <span>
                            {def.metadata.description ||
                              agentT("暂无说明", "No description")}
                          </span>
                        ) : (
                          <span className="mono">{endpoint}</span>
                        )}
                      </div>
                    </div>

                    <div
                      className="ext-agent-matrix"
                      role="group"
                      aria-label={agentT(`${name} 启用的 Agent`, `Enabled Agents for ${name}`)}
                    >
                      {visibleProviders.map((provider) => {
                        const checked = activeProviders.has(provider);
                        const busyKey = `prov:${def.id}:${provider}`;
                        const isBusy = action.busy === busyKey;
                        const label = providerLabel[provider] ?? provider;
                        return (
                          <label
                            key={provider}
                            className="ext-agent-cell"
                            data-busy={isBusy ? "1" : "0"}
                            data-hovered={hoveredProvider === provider ? "1" : "0"}
                            onMouseEnter={() => setHoveredProvider(provider)}
                            onMouseLeave={() =>
                              setHoveredProvider((cur) =>
                                cur === provider ? null : cur,
                              )
                            }
                            title={
                              checked
                                ? agentT(`已在 ${label} 启用（点击取消）`, `Enabled for ${label} (click to disable)`)
                                : agentT(`在 ${label} 中启用`, `Enable for ${label}`)
                            }
                          >
                            <input
                              type="checkbox"
                              className="ext-agent-checkbox"
                              checked={checked}
                              disabled={isBusy}
                              aria-label={`${name} · ${label}`}
                              onChange={() => toggleProvider(record, provider)}
                            />
                            <span className="ext-agent-cell-label">
                              <ProviderMark provider={provider} size={13} />
                              <span>{label}</span>
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    <div className="ext-row-actions ext-row-actions--compact">
                      {isMcp && (
                        <Button
                          small
                          variant="quiet"
                          icon="link"
                          iconOnly
                          className="ext-icon-btn"
                          title={agentT("探测连接", "Probe connection")}
                          disabled={!def.enabled}
                          busy={action.busy === "probe:" + def.id}
                          onClick={() => {
                            setExpandedId(def.id);
                            void action.run("probe:" + def.id, async () => {
                              const report = await read("extensions.probe", {
                                id: def.id,
                              });
                              onProbeResult(def.id, report);
                            });
                          }}
                        >
                          {agentT("探测连接", "Probe connection")}
                        </Button>
                      )}
                      <Button
                        small
                        variant="quiet"
                        icon="rename"
                        iconOnly
                        className="ext-icon-btn"
                        title={agentT("编辑", "Edit")}
                        onClick={() => onEdit(def.kind, record)}
                      >
                        {agentT("编辑", "Edit")}
                      </Button>
                      <button
                        type="button"
                        className="node-expand-btn"
                        aria-expanded={expanded}
                        title={
                          expanded
                            ? agentT("收起详情", "Collapse details")
                            : agentT("展开详情", "Expand details")
                        }
                        aria-label={
                          expanded
                            ? agentT("收起详情", "Collapse details")
                            : agentT("展开详情", "Expand details")
                        }
                        onClick={() =>
                          setExpandedId((cur) =>
                            cur === def.id ? null : def.id,
                          )
                        }
                      >
                        <Icon name="chev" size={16} />
                      </button>
                    </div>
                  </div>

                {expanded && (
                  <div className="ext-row-drawer">
                    <div className="ext-drawer-col">
                      <div className="node-drawer-head">
                        <h4>
                          {def.kind === "skill"
                            ? agentT("技能规格与资源", "Skill specification & files")
                            : agentT("服务配置与探测", "Server configuration & probe")}
                        </h4>
                      </div>
                      {def.kind === "skill" ? (
                        <dl className="kv">
                          <dt>{agentT("说明", "Description")}</dt>
                          <dd>
                            {def.metadata.description ||
                              agentT("暂无说明", "No description")}
                          </dd>
                          <dt>{agentT("版本标签", "Version label")}</dt>
                          <dd className="mono">{def.metadata.version}</dd>
                          <dt>{agentT("适配", "Compatibility")}</dt>
                          <dd>
                            {(def.metadata.providers ?? [...AGENT_PROVIDERS])
                              .map((p) => providerLabel[p] ?? p)
                              .join(" · ")}
                          </dd>
                          <dt>{agentT("资源", "Resources")}</dt>
                          <dd>
                            <div className="ext-files-wrap">
                              <span>
                                {def.files.length}{" "}
                                {agentT(
                                  "个文件（脚本不会自动执行）",
                                  "files (scripts do not run automatically)",
                                )}
                              </span>
                              <div className="ext-chip-list">
                                {def.files.slice(0, 8).map((f) => (
                                  <span
                                    key={f.path}
                                    className="ext-mono-chip mono"
                                  >
                                    {f.path}
                                  </span>
                                ))}
                                {def.files.length > 8 && (
                                  <span className="ext-mono-chip">
                                    +{def.files.length - 8}
                                  </span>
                                )}
                              </div>
                            </div>
                          </dd>
                        </dl>
                      ) : (
                        <>
                          <dl className="kv">
                            <dt>{agentT("传输", "Transport")}</dt>
                            <dd className="mono">{endpoint}</dd>
                            <dt>{agentT("连接器节点", "Connector node")}</dt>
                            <dd className="mono">{def.node_id}</dd>
                            <dt>{agentT("允许工具", "Allowed tools")}</dt>
                            <dd>
                              <div className="ext-chip-list">
                                {def.allowed_tools.map((tool) => (
                                  <span
                                    key={tool}
                                    className="ext-mono-chip mono"
                                  >
                                    {tool}
                                  </span>
                                ))}
                              </div>
                            </dd>
                            <dt>{agentT("调用方式", "Execution")}</dt>
                            <dd>
                              {agentT(
                                "授权范围内直接执行（修改配置后需重新探测）",
                                "Runs within authorized scope (probe again after changes)",
                              )}
                            </dd>
                          </dl>
                          {probe ? (
                            <ProbeResult at={probe.at} report={probe.report} />
                          ) : (
                            <span className="ext-probe-hint">
                              {agentT(
                                "探测会真实连接该服务并发现工具，不会调用模型或业务工具。",
                                "Probing connects to the service to discover tools without calling models or business tools.",
                              )}
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <div className="ext-drawer-col ext-drawer-audit">
                      <div className="node-drawer-head">
                        <h4>{agentT("版本与治理", "Versioning & governance")}</h4>
                        <span className="node-drawer-stamp mono">
                          r{record.revision}
                        </span>
                      </div>
                      <dl className="kv">
                        <dt>{agentT("扩展 ID", "Extension ID")}</dt>
                        <dd className="mono">{def.id}</dd>
                        <dt>{agentT("定义摘要", "Definition hash")}</dt>
                        <dd className="mono">
                          {shortHash(record.definition_hash)}
                        </dd>
                        <dt>{agentT("撤销纪元", "Revocation epoch")}</dt>
                        <dd className="mono">{record.revocation_epoch}</dd>
                        <dt>{agentT("会话策略", "Session policy")}</dt>
                        <dd>
                          {agentT(
                            "会话启动时冻结有效版本；信任声明不是操作系统沙箱。",
                            "Sessions pin effective versions at start; trust declarations are not an OS sandbox.",
                          )}
                        </dd>
                      </dl>
                      <div className="node-drawer-foot">
                        <RevisionHistory
                          kind="extension"
                          id={def.id}
                          revision={record.revision}
                        />
                        <Button
                          small
                          variant="quiet"
                          busy={action.busy === "toggle:" + def.id}
                          onClick={() => toggle(record)}
                        >
                          {def.enabled
                            ? agentT("停用", "Disable")
                            : agentT("启用", "Enable")}
                        </Button>
                        <Button
                          small
                          variant="quiet"
                          className="node-remove-btn"
                          busy={action.busy === "archive:" + def.id}
                          onClick={() => {
                            if (
                              !confirm(
                                agentT(
                                  "归档后不可编辑、不可复用这个 ID，相关活动会话的授权会被撤销。继续？",
                                  "Archive this extension? Its ID cannot be reused or edited, and affected session grants are revoked.",
                                ),
                              )
                            )
                              return;
                            void action
                              .run(
                                "archive:" + def.id,
                                () =>
                                  mutate(
                                    "extensions.archive",
                                    {
                                      id: def.id,
                                      expected_revision: record.revision,
                                    },
                                    agentT("归档扩展 ", "Archive extension ") +
                                      def.id,
                                  ),
                                agentT("已归档", "Archived"),
                              )
                              .then(onMutated);
                          }}
                        >
                          {agentT("归档扩展", "Archive")}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function RevisionHistory({
  kind,
  id,
  revision,
}: {
  kind: "extension" | "binding";
  id: string;
  revision: number;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const history = useResource<unknown>(
    open ? kind + "-history:" + id + ":" + revision : null,
    (signal) =>
      kind === "extension"
        ? read("extensions.history", { id, limit: 20 }, signal)
        : read("extension_bindings.history", { id, limit: 20 }, signal),
  );
  const rows = (Array.isArray(history.data) ? history.data : []) as Array<
    Record<string, unknown>
  >;
  return (
    <details
      className="ext-history"
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>{agentT("修订历史", "Revision history")}</summary>
      <ErrorNote error={history.error} />
      <div className="stack tight" style={{ marginTop: 8 }}>
        {rows.map((row, i) => (
          <details key={String(row.revision ?? i)}>
            <summary style={{ cursor: "pointer", fontSize: 12 }}>
              <span className="mono">r{String(row.revision ?? "?")}</span> ·{" "}
              {clock(String(row.updated_at ?? row.created_at ?? ""))}
              {row.definition_hash
                ? " · " + shortHash(String(row.definition_hash))
                : ""}
            </summary>
            <pre className="pre" style={{ marginTop: 4 }}>
              {pretty(row, 8000)}
            </pre>
          </details>
        ))}
        {history.data !== undefined && !rows.length ? (
          <span className="muted" style={{ fontSize: 12 }}>
            {agentT("没有历史修订。", "No revision history.")}
          </span>
        ) : null}
      </div>
    </details>
  );
}

function ProbeResult({ at, report }: { at: string; report: ProbeReport }) {
  useLocale();
  const ready = field<boolean>(report, "ready");
  const stale = field<boolean>(report, "stale");
  const missing = field<string[]>(report, "missing_allowed_tools") ?? [];
  const tools = field<Array<{ name: string }>>(report, "tools") ?? [];
  return (
    <div className="ext-probe-box">
      <div className="row wrap-row">
        <Pill tone={ready && !stale ? "ended" : "wait"}>
          {stale
            ? agentT("结果已过时", "Outdated result")
            : ready
              ? agentT("探测就绪", "Ready")
              : agentT("未就绪", "Not ready")}
        </Pill>
        <span className="muted" style={{ fontSize: 12 }}>
          {ago(at)}
          {agentT(" · 发现 ", " · Found ")}
          {tools.length}
          {agentT(" 个工具", " tools")}
        </span>
      </div>
      {missing.length ? (
        <Notice tone="wait">
          {agentT("缺少允许的工具：", "Missing allowed tools: ")}
          {missing.join(", ")}
        </Notice>
      ) : null}
      <dl className="kv">
        <dt>{agentT("执行位置", "Execution location")}</dt>
        <dd>
          {field<string>(report, "execution_location") === "remote_http_service"
            ? agentT("远端 HTTP 服务：", "Remote HTTP service: ") +
              (field<string>(report, "service_origin") ?? "")
            : agentT("连接器节点上的进程", "Process on connector node")}
        </dd>
        <dt>{agentT("认证", "Authentication")}</dt>
        <dd>
          {agentT(
            "连接被接受，未独立验证",
            "Connection accepted; not independently verified",
          )}
        </dd>
        <dt>{agentT("沙箱", "Sandbox")}</dt>
        <dd>
          {field<boolean>(report, "os_sandbox")
            ? agentT("有", "Yes")
            : agentT("没有操作系统沙箱", "No OS sandbox")}
        </dd>
        <dt>{agentT("进程管控", "Process control")}</dt>
        <dd className="mono">{field<string>(report, "process_containment")}</dd>
      </dl>
      <details className="ext-history">
        <summary>{agentT("完整报告", "Full report")}</summary>
        <pre className="pre">{pretty(report)}</pre>
      </details>
    </div>
  );
}

function BindingList({
  list,
  onEdit,
}: {
  list: ReturnType<typeof useResource<Data<"extension_bindings.list">>>;
  onEdit: (record: BindingRecord | "new") => void;
}) {
  useLocale();
  const action = useAction();
  const scopeText: Record<string, string> = {
    global: agentT("全局", "Global"),
    provider: agentT("Agent 类型", "Agent type"),
    agent: agentT("Agent 档案", "Agent profile"),
    project: agentT("项目", "Project"),
    session: agentT("会话", "Session"),
  };

  if (!list.data) {
    return (
      <div className="stack">
        {list.error ? (
          <ErrorNote error={list.error} onRetry={list.reload} />
        ) : (
          <Loading label={agentT("读取规则", "Load rules")} />
        )}
      </div>
    );
  }

  const toggle = (record: BindingRecord) =>
    void action
      .run(
        record.definition.id,
        () =>
          mutate(
            "extension_bindings.update",
            {
              id: record.definition.id,
              expected_revision: record.revision,
              binding: {
                ...record.definition,
                enabled: !record.definition.enabled,
              },
            },
            (record.definition.enabled
              ? agentT("停用规则 ", "Disable rule ")
              : agentT("启用规则 ", "Enable rule ")) + record.definition.id,
          ),
        record.definition.enabled
          ? agentT("规则已停用", "Rule disabled")
          : agentT(
              "规则已启用；只影响之后启动的会话",
              "Rule enabled; applies to future sessions",
            ),
      )
      .then(list.reload);

  return (
    <div className="stack">
      <div className="ext-binding-note">
        {agentT(
          "适用规则中的「允许」项合并生效；任何匹配规则的「拒绝」项始终优先（非按层级覆盖）。",
          "Applicable allow rules combine; any matching deny rule always takes precedence rather than overriding by layer order.",
        )}
      </div>
      <ErrorNote error={action.error} onRetry={list.reload} />
      {!list.data.length ? (
        <div className="ext-empty-card">
          <Empty title={agentT("还没有分配规则", "No assignment rules yet")}>
            {agentT(
              "未配置分配规则时，会话默认不会挂载任何扩展。点击右上角「新建规则」开始分配。",
              "Sessions do not receive any extensions until assignment rules are configured.",
            )}
          </Empty>
        </div>
      ) : (
        <div
          className="ext-list"
          role="list"
          aria-label={agentT("分配规则列表", "Assignment rules")}
        >
          {list.data.map((record) => {
            const binding = record.definition;
            const scopeLabel =
              (scopeText[binding.scope.type] ?? binding.scope.type) +
              ("target_id" in binding.scope && binding.scope.target_id
                ? " · " + binding.scope.target_id
                : "");
            return (
              <article
                key={binding.id}
                role="listitem"
                className="ext-binding-card"
                data-enabled={binding.enabled ? "1" : "0"}
              >
                <div className="ext-binding-head">
                  <div className="ext-binding-title">
                    <span
                      className="node-status-dot"
                      data-state={binding.enabled ? "live" : "idle"}
                      aria-hidden="true"
                    />
                    <span className="ext-scope-badge">{scopeLabel}</span>
                    <b className="mono">{binding.id}</b>
                    <span className="ext-row-id mono">r{record.revision}</span>
                    {!binding.enabled && (
                      <Pill tone="muted">{agentT("已停用", "Disabled")}</Pill>
                    )}
                  </div>
                  <div className="ext-row-actions">
                    <Button
                      small
                      variant="quiet"
                      onClick={() => onEdit(record)}
                    >
                      {agentT("编辑", "Edit")}
                    </Button>
                    <Button
                      small
                      variant="quiet"
                      busy={action.busy === binding.id}
                      onClick={() => toggle(record)}
                    >
                      {binding.enabled
                        ? agentT("停用", "Disable")
                        : agentT("启用", "Enable")}
                    </Button>
                    <Button
                      small
                      variant="quiet"
                      className="node-remove-btn"
                      busy={action.busy === "archive:" + binding.id}
                      onClick={() => {
                        void action
                          .run(
                            "archive:" + binding.id,
                            () =>
                              mutate(
                                "extension_bindings.archive",
                                {
                                  id: binding.id,
                                  expected_revision: record.revision,
                                },
                                agentT(
                                  "归档分配规则 ",
                                  "Archive assignment rule ",
                                ) + binding.id,
                              ),
                            agentT("已归档", "Archived"),
                          )
                          .then(list.reload);
                      }}
                    >
                      {agentT("归档", "Archive")}
                    </Button>
                  </div>
                </div>
                <div className="ext-binding-body">
                  <div className="ext-rule-group">
                    <span className="ext-rule-label">
                      {agentT("允许", "Allow")}
                    </span>
                    <div className="ext-chip-list">
                      {binding.allow.length ? (
                        binding.allow.map((item) => (
                          <span
                            key={item}
                            className="ext-mono-chip mono"
                            data-rule="allow"
                          >
                            {item}
                          </span>
                        ))
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </div>
                  </div>
                  {binding.deny.length > 0 && (
                    <div className="ext-rule-group">
                      <span className="ext-rule-label">
                        {agentT("拒绝", "Deny")}
                      </span>
                      <div className="ext-chip-list">
                        {binding.deny.map((item) => (
                          <span
                            key={item}
                            className="ext-mono-chip mono"
                            data-rule="deny"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <div className="ext-binding-foot">
                  <RevisionHistory
                    kind="binding"
                    id={binding.id}
                    revision={record.revision}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
