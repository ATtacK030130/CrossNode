import { useCallback, useEffect, useMemo, useState } from 'react';
import { mutate, read, toApiError, type Data, type Params } from './lib-api.ts';
import { useAgentProfiles } from './lib-catalog-resources.ts';
import { ago, clock } from './lib-format.ts';
import { useResource } from './lib-hooks.ts';
import { useOnChange } from './lib-hooks2.ts';
import { t, useLocale } from './lib-i18n.ts';
import { localizeBackendErrorMessage, type Tone } from './lib-labels.ts';
import { bumpMemorySignal, toast, useMemoryTick } from './lib-store.ts';
import type { Project } from './lib-types.ts';
import { Icon } from './ui-icons.tsx';
import { Button, Empty, ErrorNote, Field, Loading, Notice, Pill, Select, useAction } from './ui-kit.tsx';
import { Markdown } from './ui-markdown.tsx';
import { useApp } from './view-shell.tsx';

type MemoryEntry = Data<'memory.list'>[number];
type MemoryRevision = Data<'memory.revisions'>[number];
type MemoryScopeKind = MemoryEntry['scope_kind'];
type MemorySourceKind = MemoryEntry['source_kind'];
type MemoryRevisionAction = MemoryRevision['action'];
type ScopeFilter = 'all' | 'project' | 'global' | 'profile';

const MEMORY_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MEMORY_MAX_TITLE_CHARS = 160;
const MEMORY_MAX_SUMMARY_CHARS = 300;
const MEMORY_MAX_CONTENT_CHARS = 16_000;
const MEMORY_MAX_REASON_CHARS = 400;

function errText(error: unknown): string {
  const failure = toApiError(error);
  return localizeBackendErrorMessage(failure.code, failure.message);
}

function suggestSlug(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .replace(/[-_]+$/, '')
    .slice(0, 64);
}

function parseTagsInput(raw: string): { tags: string[]; error: string | null } {
  const parts = raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    if (part.length > 48) {
      return {
        tags: [],
        error: t('单个标签不能超过 48 个字符：{tag}', 'Each tag must be at most 48 characters: {tag}', {
          tag: part.slice(0, 20) + '…',
        }),
      };
    }
    if (!seen.has(part)) {
      seen.add(part);
      tags.push(part);
    }
  }
  if (tags.length > 16) {
    return {
      tags: [],
      error: t('最多支持 16 个标签', 'At most 16 tags are allowed'),
    };
  }
  return { tags, error: null };
}

function scopeLabel(kind: MemoryScopeKind): string {
  switch (kind) {
    case 'project':
      return t('项目', 'Project');
    case 'global':
      return t('全局', 'Global');
    case 'profile':
      return t('角色', 'Profile');
  }
}

function scopeTagClass(kind: MemoryScopeKind): string {
  switch (kind) {
    case 'project':
      return 'tag write';
    case 'global':
      return 'tag plum';
    case 'profile':
      return 'tag';
  }
}

function sourceBadge(kind: MemorySourceKind): [string, Tone] {
  switch (kind) {
    case 'agent_auto':
      return [t('Agent 自动', 'Agent auto'), 'active'];
    case 'swarm_decision':
      return [t('编队决策', 'Swarm decision'), 'plum'];
    default:
      return [t('手动', 'Manual'), 'muted'];
  }
}

function revisionActionBadge(action: MemoryRevisionAction): [string, Tone] {
  switch (action) {
    case 'created':
      return [t('创建', 'Created'), 'accepted'];
    case 'updated':
      return [t('更新', 'Updated'), 'active'];
    case 'archived':
      return [t('归档', 'Archived'), 'muted'];
    case 'restored':
      return [t('恢复', 'Restored'), 'ended'];
    case 'reverted':
      return [t('回退', 'Reverted'), 'wait'];
    case 'reverted_create':
      return [t('撤销创建', 'Undid create'), 'wait'];
  }
}

interface CreateDraft {
  scopeKind: MemoryScopeKind;
  targetProfileId: string;
  slug: string;
  slugTouched: boolean;
  title: string;
  summary: string;
  tagsText: string;
  content: string;
  reason: string;
}

interface EditDraft {
  title: string;
  summary: string;
  tagsText: string;
  content: string;
  reason: string;
  baseRev: number;
}

interface MemoryManagerProps {
  mode: 'project' | 'profile';
  projectId: string | null;
  projectName?: string | null;
  profileId?: string;
  initialSelectedId?: string | null;
}

export function MemoriesView({ project: projectProp }: { project?: Project | null } = {}) {
  useLocale();
  const app = useApp();
  const activeProject = projectProp ?? app.project;
  const projectId = activeProject?.id ?? app.route.project ?? null;
  const toggleAction = useAction();
  const preferences = useResource('memories-preferences', (signal) =>
    read('system.preferences.get', {}, signal),
  );
  const reloadPreferences = preferences.reload;
  useEffect(() => {
    const sync = () => reloadPreferences();
    window.addEventListener('crossnode:preferences-changed', sync);
    return () => window.removeEventListener('crossnode:preferences-changed', sync);
  }, [reloadPreferences]);
  const memoryEnabled = preferences.data?.memory_enabled !== false;
  const handleToggleMemory = async () => {
    if (toggleAction.busy || preferences.loading) return;
    const next = !memoryEnabled;
    const saved = await toggleAction.run('toggle-memory', () =>
      mutate(
        'system.preferences.set',
        { memory_enabled: next },
        next ? t('开启长期记忆', 'Enable persistent memory') : t('关闭长期记忆', 'Disable persistent memory'),
      ),
    );
    if (saved) {
      preferences.reload();
      window.dispatchEvent(new Event('crossnode:preferences-changed'));
      toast(
        saved.memory_enabled
          ? t('已开启长期记忆', 'Persistent memory enabled')
          : t('已关闭长期记忆（已有记忆已保留）', 'Persistent memory disabled (saved entries preserved)'),
        'ok',
      );
    }
  };

  return (
    <div className="page memory-page master-detail-page">
      <header className="page-head">
        <div className="titles">
          <h1 className="h1">{t('持久化记忆', 'Persistent Memory')}</h1>
          <p className="lede">
            {activeProject
              ? t(
                  '管理项目「{name}」、全局与角色维度的长期记忆；支持版本历史追溯与一键撤销。',
                  'Manage long-term memory for project "{name}", global defaults, and agent profiles with revision history and one-click undo.',
                  { name: activeProject.name },
                )
              : t(
                  '管理跨会话持久化长期记忆；支持版本历史追溯与一键撤销。',
                  'Manage persistent cross-session memory with revision history and one-click undo.',
                )}
          </p>
        </div>
        <div className="memory-switch-wrap">
          <span className="memory-switch-label">
            {memoryEnabled ? t('长期记忆已开启', 'Memory On') : t('长期记忆已关闭', 'Memory Off')}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={memoryEnabled}
            aria-label={t('启用长期记忆', 'Enable persistent memory')}
            className="memory-switch"
            disabled={!!toggleAction.busy || preferences.loading}
            onClick={() => void handleToggleMemory()}
          >
            <span className="memory-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </header>
      <ErrorNote error={toggleAction.error} />
      {!memoryEnabled ? (
        <Notice tone="wait">
          {t(
            '长期记忆已关闭：新会话不会自动注入记忆，Agent 侧也会隐藏 memory_* 工具。已有记忆安全保留，可随时重新开启或在此手动维护。',
            'Persistent memory is off: new sessions will not inject memory context and memory_* tools are hidden from Agents. Existing entries are preserved and can still be managed here.',
          )}
        </Notice>
      ) : null}
      <MemoryManager
        mode="project"
        projectId={projectId}
        projectName={activeProject?.name ?? null}
        initialSelectedId={app.route.item}
      />
    </div>
  );
}

export function ProfileMemoriesTab({ profileId }: { profileId: string }) {
  useLocale();
  const app = useApp();
  const projectId = app.project?.id ?? app.route.project ?? null;

  return (
    <div className="memory-embedded">
      <span className="muted" style={{ fontSize: 12.5 }}>
        {t(
          '角色记忆归属于当前成员档案，跨项目生效；Agent 的自动写入与你的手动调整都会生成可撤销修订。',
          'Role memories belong to this agent profile across projects. Both agent auto-writes and manual edits create undoable revisions.',
        )}
      </span>
      <MemoryManager
        mode="profile"
        projectId={projectId}
        projectName={app.project?.name ?? null}
        profileId={profileId}
      />
    </div>
  );
}

function MemoryManager({
  mode,
  projectId,
  projectName,
  profileId,
  initialSelectedId,
}: MemoryManagerProps) {
  useLocale();
  const { go } = useApp();
  const memoryTick = useMemoryTick();
  const profilesResource = useAgentProfiles(true);
  const allProfiles = useMemo(() => profilesResource.data ?? [], [profilesResource.data]);
  const activeProfiles = useMemo(
    () => allProfiles.filter((profile) => !profile.archived_at),
    [allProfiles],
  );
  const profileNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const profile of allProfiles) map.set(profile.id, profile.name);
    return map;
  }, [allProfiles]);

  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [creating, setCreating] = useState(false);
  const [createDraft, setCreateDraft] = useState<CreateDraft>(() => ({
    scopeKind: mode === 'profile' ? 'profile' : projectId ? 'project' : 'global',
    targetProfileId: profileId ?? '',
    slug: '',
    slugTouched: false,
    title: '',
    summary: '',
    tagsText: '',
    content: '',
    reason: '',
  }));
  const [createValidationError, setCreateValidationError] = useState<string | null>(null);

  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [editValidationError, setEditValidationError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expandedRev, setExpandedRev] = useState<number | null>(null);

  const { busy: actionBusy, error: actionError, run: runAction, clear: clearAction } = useAction();

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = setTimeout(() => setDebouncedQuery(trimmed), 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (initialSelectedId) setSelectedId(initialSelectedId);
  }, [initialSelectedId]);

  // Reset transient editor/delete states when the root scope context changes.
  useEffect(() => {
    setCreating(false);
    setEditingEntryId(null);
    setEditDraft(null);
    setEditValidationError(null);
    setCreateValidationError(null);
    setConfirmDeleteId(null);
    setExpandedRev(null);
    clearAction();
  }, [mode, projectId, profileId, clearAction]);

  // Ensure a default target profile is ready when creating a profile memory from MemoriesView.
  useEffect(() => {
    if (mode !== 'project') return;
    if (createDraft.scopeKind !== 'profile' || createDraft.targetProfileId) return;
    const first = activeProfiles[0];
    if (first) {
      setCreateDraft((prev) => (prev.targetProfileId ? prev : { ...prev, targetProfileId: first.id }));
    }
  }, [mode, createDraft.scopeKind, createDraft.targetProfileId, activeProfiles]);

  const listParams = useMemo<Params<'memory.list'>>(() => {
    const base: Params<'memory.list'> = {
      include_archived: includeArchived,
      limit: 150,
      ...(debouncedQuery ? { query: debouncedQuery } : {}),
    };
    if (mode === 'profile') {
      return {
        ...base,
        scope_kind: 'profile',
        ...(profileId ? { scope_id: profileId } : {}),
      };
    }
    if (scopeFilter === 'project') {
      return {
        ...base,
        scope_kind: 'project',
        ...(projectId ? { scope_id: projectId } : {}),
      };
    }
    if (scopeFilter === 'global') {
      return {
        ...base,
        scope_kind: 'global',
      };
    }
    if (scopeFilter === 'profile') {
      return {
        ...base,
        scope_kind: 'profile',
      };
    }
    return {
      ...base,
      ...(projectId ? { project_id: projectId } : {}),
    };
  }, [debouncedQuery, includeArchived, mode, profileId, projectId, scopeFilter]);

  const listKey =
    mode === 'profile' && !profileId ? null : 'memory-list:' + JSON.stringify(listParams);
  const entriesResource = useResource(listKey, (signal) => read('memory.list', listParams, signal));
  useOnChange(() => {
    entriesResource.reload();
  }, [memoryTick]);

  const entries = useMemo(() => entriesResource.data ?? [], [entriesResource.data]);

  const selected = useMemo(() => {
    if (!entries.length) return null;
    if (selectedId) {
      const match = entries.find((entry) => entry.id === selectedId || entry.slug === selectedId);
      if (match) return match;
    }
    return entries[0] ?? null;
  }, [entries, selectedId]);

  const selectedEntryId = selected?.id ?? null;
  const selectedCurrentRev = selected?.current_rev ?? 0;

  const revisionsKey = selectedEntryId
    ? `memory-revisions:${selectedEntryId}:${selectedCurrentRev}`
    : null;
  const revisionsResource = useResource(revisionsKey, (signal) =>
    read('memory.revisions', { entry_id: selectedEntryId!, limit: 30 }, signal),
  );
  useOnChange(() => {
    if (selectedEntryId) revisionsResource.reload();
  }, [memoryTick]);

  const revisions = useMemo(() => revisionsResource.data ?? [], [revisionsResource.data]);

  const isEditingSelected = Boolean(selected && editingEntryId === selected.id && editDraft);

  const openCreateMode = useCallback(() => {
    const defaultScopeKind: MemoryScopeKind =
      mode === 'profile'
        ? 'profile'
        : scopeFilter === 'global'
          ? 'global'
          : scopeFilter === 'profile'
            ? 'profile'
            : projectId
              ? 'project'
              : 'global';
    setCreateDraft({
      scopeKind: defaultScopeKind,
      targetProfileId: mode === 'profile' ? (profileId ?? '') : (activeProfiles[0]?.id ?? ''),
      slug: '',
      slugTouched: false,
      title: '',
      summary: '',
      tagsText: '',
      content: '',
      reason: '',
    });
    setCreateValidationError(null);
    setEditingEntryId(null);
    setEditDraft(null);
    setEditValidationError(null);
    setConfirmDeleteId(null);
    setExpandedRev(null);
    clearAction();
    setCreating(true);
  }, [mode, scopeFilter, projectId, profileId, activeProfiles, clearAction]);

  const selectEntry = useCallback(
    (entry: MemoryEntry) => {
      setSelectedId(entry.id);
      setCreating(false);
      setCreateValidationError(null);
      if (editingEntryId !== entry.id) {
        setEditingEntryId(null);
        setEditDraft(null);
        setEditValidationError(null);
      }
      setConfirmDeleteId(null);
      setExpandedRev(null);
      clearAction();
    },
    [editingEntryId, clearAction],
  );

  const startEdit = useCallback(
    (entry: MemoryEntry) => {
      setCreating(false);
      setConfirmDeleteId(null);
      setEditValidationError(null);
      clearAction();
      setEditingEntryId(entry.id);
      setEditDraft({
        title: entry.title,
        summary: entry.summary,
        tagsText: entry.tags.join(', '),
        content: entry.content,
        reason: '',
        baseRev: entry.current_rev,
      });
    },
    [clearAction],
  );

  const cancelEdit = useCallback(() => {
    setEditingEntryId(null);
    setEditDraft(null);
    setEditValidationError(null);
    clearAction();
  }, [clearAction]);

  const runMutation = useCallback(
    async <T,>(key: string, work: () => Promise<T>): Promise<T | undefined> => {
      return runAction(key, async () => {
        try {
          return await work();
        } catch (caught) {
          const failure = toApiError(caught);
          if (!failure.uncertain) {
            if (failure.code === 'VERSION_CONFLICT') {
              bumpMemorySignal();
            }
            toast(errText(failure), 'bad');
          }
          throw caught;
        }
      });
    },
    [runAction],
  );

  const handleCreateSubmit = async () => {
    const scopeKind: MemoryScopeKind = mode === 'profile' ? 'profile' : createDraft.scopeKind;
    const resolvedScopeId =
      scopeKind === 'global'
        ? undefined
        : scopeKind === 'project'
          ? (projectId ?? undefined)
          : mode === 'profile'
            ? profileId
            : createDraft.targetProfileId.trim() || undefined;

    const slug = createDraft.slug.trim();
    const title = createDraft.title.trim();
    const summary = createDraft.summary.trim();
    const content = createDraft.content.trim();
    const reason = createDraft.reason.trim();
    const parsedTags = parseTagsInput(createDraft.tagsText);

    if (scopeKind === 'project' && !resolvedScopeId) {
      setCreateValidationError(t('当前没有可用项目上下文，请改选全局或角色范围。', 'No active project context; select Global or Profile scope.'));
      return;
    }
    if (scopeKind === 'profile' && !resolvedScopeId) {
      setCreateValidationError(t('请选择目标成员档案。', 'Select a target agent profile.'));
      return;
    }
    if (!MEMORY_SLUG_RE.test(slug)) {
      setCreateValidationError(
        t(
          '标识（slug）须以小写字母或数字开头，仅含小写字母、数字、连字符或下划线（1–64 字符）。',
          'Slug must start with a lowercase letter or digit and contain only lowercase letters, digits, hyphens, or underscores (1–64 chars).',
        ),
      );
      return;
    }
    if (!title || title.length > MEMORY_MAX_TITLE_CHARS) {
      setCreateValidationError(
        t('标题不能为空，且不超过 {max} 字符。', 'Title is required and must be at most {max} characters.', {
          max: MEMORY_MAX_TITLE_CHARS,
        }),
      );
      return;
    }
    if (!summary || summary.length > MEMORY_MAX_SUMMARY_CHARS) {
      setCreateValidationError(
        t('摘要不能为空，且不超过 {max} 字符。', 'Summary is required and must be at most {max} characters.', {
          max: MEMORY_MAX_SUMMARY_CHARS,
        }),
      );
      return;
    }
    if (!content || content.length > MEMORY_MAX_CONTENT_CHARS) {
      setCreateValidationError(
        t('内容不能为空，且不超过 {max} 字符。', 'Content is required and must be at most {max} characters.', {
          max: MEMORY_MAX_CONTENT_CHARS,
        }),
      );
      return;
    }
    if (reason.length > MEMORY_MAX_REASON_CHARS) {
      setCreateValidationError(
        t('变更原因不能超过 {max} 字符。', 'Reason must be at most {max} characters.', {
          max: MEMORY_MAX_REASON_CHARS,
        }),
      );
      return;
    }
    if (parsedTags.error) {
      setCreateValidationError(parsedTags.error);
      return;
    }
    setCreateValidationError(null);

    const result = await runMutation('create', async () => {
      try {
        return await mutate(
          'memory.upsert',
          {
            scope_kind: scopeKind,
            ...(resolvedScopeId ? { scope_id: resolvedScopeId } : {}),
            slug,
            title,
            summary,
            content,
            tags: parsedTags.tags,
            ...(reason ? { reason } : {}),
            expected_rev: 0,
            source_kind: 'manual',
            idempotency_key: crypto.randomUUID(),
          },
          t('新建记忆 ', 'Create memory ') + slug,
          scopeKind === 'project' && resolvedScopeId ? { project_id: resolvedScopeId } : undefined,
        );
      } catch (caught) {
        const failure = toApiError(caught);
        if (failure.code === 'VERSION_CONFLICT' && !failure.uncertain) {
          const message = t(
            '该标识已存在（可能已归档），请换一个标识，或打开原条目编辑',
            'This slug already exists (it may be archived). Choose another slug or open the existing entry to edit it.',
          );
          setCreateValidationError(message);
          toast(message, 'bad');
          return null;
        }
        throw caught;
      }
    });
    if (!result) return;

    bumpMemorySignal();
    setCreating(false);
    setSelectedId(result.entry.id);
    if (mode === 'project') {
      if (scopeKind === 'profile' && scopeFilter !== 'profile') {
        setScopeFilter('profile');
      } else if (scopeKind === 'global' && scopeFilter === 'project') {
        setScopeFilter('all');
      } else if (scopeKind === 'project' && (scopeFilter === 'global' || scopeFilter === 'profile')) {
        setScopeFilter('all');
      }
    }
    toast(
      t('已创建记忆「{title}」', 'Created memory "{title}"', { title: result.entry.title }),
      'ok',
    );
  };

  const handleEditSave = async (entry: MemoryEntry) => {
    if (!editDraft) return;
    const title = editDraft.title.trim();
    const summary = editDraft.summary.trim();
    const content = editDraft.content.trim();
    const reason = editDraft.reason.trim();
    const parsedTags = parseTagsInput(editDraft.tagsText);

    if (!title || title.length > MEMORY_MAX_TITLE_CHARS) {
      setEditValidationError(
        t('标题不能为空，且不超过 {max} 字符。', 'Title is required and must be at most {max} characters.', {
          max: MEMORY_MAX_TITLE_CHARS,
        }),
      );
      return;
    }
    if (!summary || summary.length > MEMORY_MAX_SUMMARY_CHARS) {
      setEditValidationError(
        t('摘要不能为空，且不超过 {max} 字符。', 'Summary is required and must be at most {max} characters.', {
          max: MEMORY_MAX_SUMMARY_CHARS,
        }),
      );
      return;
    }
    if (!content || content.length > MEMORY_MAX_CONTENT_CHARS) {
      setEditValidationError(
        t('内容不能为空，且不超过 {max} 字符。', 'Content is required and must be at most {max} characters.', {
          max: MEMORY_MAX_CONTENT_CHARS,
        }),
      );
      return;
    }
    if (reason.length > MEMORY_MAX_REASON_CHARS) {
      setEditValidationError(
        t('变更原因不能超过 {max} 字符。', 'Reason must be at most {max} characters.', {
          max: MEMORY_MAX_REASON_CHARS,
        }),
      );
      return;
    }
    if (parsedTags.error) {
      setEditValidationError(parsedTags.error);
      return;
    }
    setEditValidationError(null);

    const result = await runMutation('save', () =>
      mutate(
        'memory.upsert',
        {
          scope_kind: entry.scope_kind,
          ...(entry.scope_kind === 'global' ? {} : { scope_id: entry.scope_id }),
          slug: entry.slug,
          title,
          summary,
          content,
          tags: parsedTags.tags,
          ...(reason ? { reason } : {}),
          expected_rev: editDraft.baseRev,
          source_kind: 'manual',
          idempotency_key: crypto.randomUUID(),
        },
        t('更新记忆 ', 'Update memory ') + entry.slug,
        entry.scope_kind === 'project' ? { project_id: entry.scope_id } : undefined,
      ),
    );
    if (!result) return;

    bumpMemorySignal();
    setEditingEntryId(null);
    setEditDraft(null);
    toast(
      t('已保存变更（v{rev}）', 'Saved changes (v{rev})', { rev: result.entry.current_rev }),
      'ok',
    );
  };

  const handleUndo = async (entry: MemoryEntry) => {
    const result = await runMutation('undo', () =>
      mutate(
        'memory.revert',
        {
          entry_id: entry.id,
          expected_rev: entry.current_rev,
          idempotency_key: crypto.randomUUID(),
        },
        t('撤销记忆上次变更 ', 'Undo last memory change ') + entry.slug,
        entry.scope_kind === 'project' ? { project_id: entry.scope_id } : undefined,
      ),
    );
    if (!result) return;

    bumpMemorySignal();
    setEditingEntryId(null);
    setEditDraft(null);
    setConfirmDeleteId(null);
    if (result.archived_by_undo) {
      toast(
        t(
          '已撤销初次创建并将该记忆归档（开启「包含已归档」仍可恢复）',
          'Undid initial creation and archived this memory (toggle Include archived to restore)',
        ),
        'ok',
      );
    } else {
      toast(
        t('已撤销上次变更，恢复至 v{target} 内容（当前 v{cur}）', 'Undid last change — restored v{target} content (now v{cur})', {
          target: result.reverted_to_rev,
          cur: result.entry.current_rev,
        }),
        'ok',
      );
    }
  };

  const handleRevertTo = async (entry: MemoryEntry, targetRev: number) => {
    const result = await runMutation('revert:' + targetRev, () =>
      mutate(
        'memory.revert',
        {
          entry_id: entry.id,
          target_rev: targetRev,
          expected_rev: entry.current_rev,
          idempotency_key: crypto.randomUUID(),
        },
        t('恢复记忆到 v{rev} ', 'Restore memory to v{rev} ', { rev: targetRev }) + entry.slug,
        entry.scope_kind === 'project' ? { project_id: entry.scope_id } : undefined,
      ),
    );
    if (!result) return;

    bumpMemorySignal();
    setEditingEntryId(null);
    setEditDraft(null);
    setConfirmDeleteId(null);
    toast(
      t('已恢复到 v{target} 内容（当前 v{cur}）', 'Restored v{target} content (now v{cur})', {
        target: targetRev,
        cur: result.entry.current_rev,
      }),
      'ok',
    );
  };

  const handleArchiveToggle = async (entry: MemoryEntry) => {
    const archiving = entry.status === 'active';
    const result = await runMutation(archiving ? 'archive' : 'restore', () =>
      archiving
        ? mutate(
            'memory.archive',
            {
              entry_id: entry.id,
              expected_rev: entry.current_rev,
              idempotency_key: crypto.randomUUID(),
            },
            t('归档记忆 ', 'Archive memory ') + entry.slug,
            entry.scope_kind === 'project' ? { project_id: entry.scope_id } : undefined,
          )
        : mutate(
            'memory.restore',
            {
              entry_id: entry.id,
              idempotency_key: crypto.randomUUID(),
            },
            t('恢复记忆 ', 'Restore memory ') + entry.slug,
            entry.scope_kind === 'project' ? { project_id: entry.scope_id } : undefined,
          ),
    );
    if (!result) return;

    bumpMemorySignal();
    setConfirmDeleteId(null);
    toast(
      archiving
        ? t('已归档记忆「{title}」', 'Archived memory "{title}"', { title: entry.title })
        : t('已恢复记忆「{title}」', 'Restored memory "{title}"', { title: entry.title }),
      'ok',
    );
  };

  const handleDelete = async (entry: MemoryEntry) => {
    const result = await runMutation('delete', () =>
      mutate(
        'memory.delete',
        {
          entry_id: entry.id,
          idempotency_key: crypto.randomUUID(),
        },
        t('删除记忆 ', 'Delete memory ') + entry.slug,
        entry.scope_kind === 'project' ? { project_id: entry.scope_id } : undefined,
      ),
    );
    if (!result) return;

    bumpMemorySignal();
    setConfirmDeleteId(null);
    setEditingEntryId(null);
    setEditDraft(null);
    setSelectedId(null);
    toast(t('已永久删除记忆「{title}」', 'Deleted memory "{title}"', { title: entry.title }), 'ok');
  };

  const describeScopeTarget = (entry: MemoryEntry): string => {
    if (entry.scope_kind === 'global') return t('全局', 'Global');
    if (entry.scope_kind === 'project') {
      return entry.scope_id === projectId && projectName ? projectName : entry.scope_id;
    }
    return profileNameById.get(entry.scope_id) ?? entry.scope_id;
  };

  const scopeChips: Array<{ id: ScopeFilter; label: string }> = [
    { id: 'all', label: t('全部', 'All') },
    { id: 'project', label: t('项目记忆', 'Project') },
    { id: 'global', label: t('全局记忆', 'Global') },
    { id: 'profile', label: t('角色记忆', 'Profiles') },
  ];

  const suggestedCreateSlug = useMemo(() => suggestSlug(createDraft.title), [createDraft.title]);
  const createSlugInvalid =
    createDraft.slug.trim().length > 0 && !MEMORY_SLUG_RE.test(createDraft.slug.trim());

  const provenanceProjectId = selected
    ? selected.scope_kind === 'project'
      ? selected.scope_id
      : projectId
    : null;

  return (
    <div className="memory-manager">
      <div className="memory-toolbar">
        <div className="history-search-filters">
          {mode === 'project'
            ? scopeChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  className="history-filter-chip"
                  data-active={scopeFilter === chip.id ? 'true' : 'false'}
                  onClick={() => setScopeFilter(chip.id)}
                >
                  {chip.label}
                </button>
              ))
            : null}
          <input
            type="search"
            className="history-search-input"
            style={{ minWidth: 200 }}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder={t('搜索标题、标识、摘要、标签或正文…', 'Search title, slug, summary, tags, or content…')}
            aria-label={t('搜索记忆', 'Search memories')}
          />
          <label
            className="row"
            style={{ gap: 6, fontSize: 12.5, color: 'var(--ink-2)', cursor: 'pointer', userSelect: 'none' }}
          >
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(event) => setIncludeArchived(event.target.checked)}
            />
            <span>{t('包含已归档', 'Include archived')}</span>
          </label>
        </div>
        <div className="row wrap-row">
          <Button
            small
            variant="quiet"
            icon="refresh"
            onClick={() => {
              entriesResource.reload();
              if (selectedEntryId) revisionsResource.reload();
            }}
            title={t('刷新记忆列表', 'Refresh memories')}
          >
            {t('刷新', 'Refresh')}
          </Button>
          <Button small variant="primary" icon="plus" onClick={openCreateMode}>
            {t('新建记忆', 'New Memory')}
          </Button>
        </div>
      </div>

      {entriesResource.error ? (
        <ErrorNote error={entriesResource.error} onRetry={entriesResource.reload} />
      ) : null}

      <div className="memory-layout">
        <div className="memory-list" role="listbox" aria-label={t('记忆列表', 'Memory list')}>
          {!entriesResource.data && entriesResource.loading ? (
            <Loading label={t('加载记忆', 'Loading memories')} />
          ) : entries.length === 0 ? (
            <div className="memory-detail-card">
              <Empty
                title={
                  debouncedQuery
                    ? t('没有匹配的记忆', 'No matching memories')
                    : t('还没有持久化记忆', 'No persistent memories yet')
                }
                action={
                  <Button small variant="primary" icon="plus" onClick={openCreateMode}>
                    {t('新建记忆', 'New Memory')}
                  </Button>
                }
              >
                {debouncedQuery
                  ? t('尝试调整搜索关键词、切换范围，或开启「包含已归档」。', 'Try adjusting your search query, changing scope, or enabling Include archived.')
                  : mode === 'profile'
                    ? t('为该成员档案添加角色偏好、职责规范或常用工作习惯。', 'Add role preferences, conventions, or working habits for this agent profile.')
                    : t('记录项目约定、架构决策或偏好；Agent 也会在对话中自动维护可撤销的记忆条目。', 'Capture project conventions, architecture decisions, or preferences. Agents can also maintain undoable memories automatically.')}
              </Empty>
            </div>
          ) : (
            entries.map((entry) => {
              const isSelected = !creating && selected?.id === entry.id;
              const [srcLabel, srcTone] = sourceBadge(entry.source_kind);
              const showScopeTarget =
                entry.scope_kind === 'profile' && mode === 'project';
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className="memory-row"
                  data-selected={isSelected ? 'true' : 'false'}
                  data-archived={entry.status === 'archived' ? 'true' : 'false'}
                  onClick={() => selectEntry(entry)}
                >
                  <div className="memory-row-top">
                    <span className={scopeTagClass(entry.scope_kind)}>
                      {scopeLabel(entry.scope_kind)}
                      {showScopeTarget ? ` · ${describeScopeTarget(entry)}` : ''}
                    </span>
                    <span className="memory-row-slug">{entry.slug}</span>
                    <span className="memory-row-rev">v{entry.current_rev}</span>
                  </div>
                  <div className="memory-row-title">{entry.title}</div>
                  <div className="memory-row-summary clamp2">{entry.summary}</div>
                  <div className="row wrap-row" style={{ gap: 6, marginTop: 2 }}>
                    <Pill tone={srcTone}>{srcLabel}</Pill>
                    {entry.status === 'archived' ? (
                      <Pill tone="muted">{t('已归档', 'Archived')}</Pill>
                    ) : null}
                    <span className="muted" style={{ fontSize: 11.5, marginLeft: 'auto' }} title={entry.updated_at}>
                      {ago(entry.updated_at)}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="memory-detail-card">
          {creating ? (
            <div className="stack">
              <div className="memory-detail-header">
                <div className="row" style={{ gap: 8 }}>
                  <Icon name="memory" size={18} />
                  <h2 style={{ margin: 0, fontSize: 16 }}>{t('新建记忆', 'New Memory')}</h2>
                </div>
                <div className="memory-detail-actions">
                  <Button
                    small
                    variant="quiet"
                    disabled={!!actionBusy}
                    onClick={() => {
                      setCreating(false);
                      setCreateValidationError(null);
                      clearAction();
                    }}
                  >
                    {t('取消', 'Cancel')}
                  </Button>
                  <Button
                    small
                    variant="primary"
                    icon="check"
                    busy={actionBusy === 'create'}
                    disabled={
                      !!actionBusy ||
                      (mode === 'project' &&
                        createDraft.scopeKind === 'profile' &&
                        activeProfiles.length === 0)
                    }
                    onClick={() => void handleCreateSubmit()}
                  >
                    {t('保存记忆', 'Save Memory')}
                  </Button>
                </div>
              </div>

              {actionError ? <ErrorNote error={actionError} onDismiss={clearAction} /> : null}
              {createValidationError ? (
                <Notice tone="bad" title={t('请检查表单内容', 'Check form fields')}>
                  {createValidationError}
                </Notice>
              ) : null}

              {mode === 'project' ? (
                <Field
                  label={t('作用域', 'Scope')}
                  group
                  hint={
                    createDraft.scopeKind === 'project'
                      ? t('仅对当前项目生效（{name}）', 'Applies to this project ({name})', {
                          name: projectName ?? projectId ?? '—',
                        })
                      : createDraft.scopeKind === 'global'
                        ? t('对所有项目与成员档案生效', 'Applies across all projects and profiles')
                        : t('归属于指定成员档案，跨项目生效', 'Belongs to a specific agent profile across projects')
                  }
                >
                  <div className="history-search-filters">
                    {(
                      [
                        { id: 'project', label: t('项目记忆', 'Project'), disabled: !projectId },
                        { id: 'global', label: t('全局记忆', 'Global'), disabled: false },
                        { id: 'profile', label: t('角色记忆', 'Profile'), disabled: false },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        disabled={option.disabled}
                        className="history-filter-chip"
                        data-active={createDraft.scopeKind === option.id ? 'true' : 'false'}
                        onClick={() =>
                          setCreateDraft((prev) => ({
                            ...prev,
                            scopeKind: option.id,
                            targetProfileId:
                              option.id === 'profile'
                                ? prev.targetProfileId || activeProfiles[0]?.id || ''
                                : prev.targetProfileId,
                          }))
                        }
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </Field>
              ) : (
                <div className="memory-detail-meta">
                  <span className="tag">
                    {t('角色记忆', 'Profile memory')} · {profileId ? (profileNameById.get(profileId) ?? profileId) : '—'}
                  </span>
                </div>
              )}

              {mode === 'project' && createDraft.scopeKind === 'profile' ? (
                activeProfiles.length > 0 ? (
                  <Field label={t('目标成员档案', 'Target agent profile')}>
                    <Select
                      value={createDraft.targetProfileId}
                      onChange={(event) =>
                        setCreateDraft((prev) => ({ ...prev, targetProfileId: event.target.value }))
                      }
                    >
                      {activeProfiles.map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.name} ({profile.id})
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : (
                  <Notice tone="wait" title={t('暂无可用成员档案', 'No active agent profiles')}>
                    {t('请先在「成员档案」页面创建一个成员档案，再添加角色记忆。', 'Create an agent profile in the Agents view before adding profile memory.')}
                  </Notice>
                )
              ) : null}

              <Field
                label={t('标题', 'Title')}
                hint={`${createDraft.title.trim().length} / ${MEMORY_MAX_TITLE_CHARS}`}
              >
                <input
                  type="text"
                  className="input"
                  maxLength={MEMORY_MAX_TITLE_CHARS}
                  value={createDraft.title}
                  onChange={(event) => {
                    const nextTitle = event.target.value;
                    setCreateDraft((prev) => ({
                      ...prev,
                      title: nextTitle,
                      slug: prev.slugTouched ? prev.slug : suggestSlug(nextTitle),
                    }));
                  }}
                  placeholder={t('例如：构建与发版规范', 'e.g. Build and release conventions')}
                />
              </Field>

              <Field
                label={t('标识（Slug）', 'Slug')}
                error={
                  createSlugInvalid
                    ? t(
                        '需匹配 ^[a-z0-9][a-z0-9_-]{0,63}$（小写字母、数字、连字符、下划线）',
                        'Must match ^[a-z0-9][a-z0-9_-]{0,63}$ (lowercase, digits, hyphens, underscores)',
                      )
                    : undefined
                }
                hint={
                  createDraft.slugTouched &&
                  suggestedCreateSlug &&
                  suggestedCreateSlug !== createDraft.slug.trim() ? (
                    <button
                      type="button"
                      className="btn quiet sm"
                      style={{ padding: '0 6px', height: 22, fontSize: 11.5 }}
                      onClick={() =>
                        setCreateDraft((prev) => ({
                          ...prev,
                          slug: suggestedCreateSlug,
                          slugTouched: false,
                        }))
                      }
                    >
                      {t('使用建议标识：{slug}', 'Use suggested slug: {slug}', {
                        slug: suggestedCreateSlug,
                      })}
                    </button>
                  ) : (
                    t('同一作用域内唯一，用于检索与 Agent 精确读写，例如 build-release-rules', 'Unique within scope for retrieval and agent read/write, e.g. build-release-rules')
                  )
                }
              >
                <input
                  type="text"
                  className="input mono"
                  maxLength={64}
                  value={createDraft.slug}
                  onChange={(event) =>
                    setCreateDraft((prev) => ({
                      ...prev,
                      slug: event.target.value.toLowerCase(),
                      slugTouched: true,
                    }))
                  }
                  placeholder="build-release-rules"
                />
              </Field>

              <Field
                label={t('摘要', 'Summary')}
                hint={t(
                  '简洁概括要点，会展示在索引与提示词目录中（{count} / {max}）',
                  'Concise one-line overview shown in memory index & prompt catalog ({count} / {max})',
                  { count: createDraft.summary.trim().length, max: MEMORY_MAX_SUMMARY_CHARS },
                )}
              >
                <input
                  type="text"
                  className="input"
                  maxLength={MEMORY_MAX_SUMMARY_CHARS}
                  value={createDraft.summary}
                  onChange={(event) =>
                    setCreateDraft((prev) => ({ ...prev, summary: event.target.value }))
                  }
                  placeholder={t('例如：推送前必须在本地通过 check 与 build:workbench', 'e.g. Run local check and build:workbench before pushing')}
                />
              </Field>

              <Field
                label={t('标签（可选，逗号分隔）', 'Tags (optional, comma-separated)')}
                hint={t('最多 16 个标签，例如 release, testing, architecture', 'Up to 16 tags, e.g. release, testing, architecture')}
              >
                <input
                  type="text"
                  className="input"
                  value={createDraft.tagsText}
                  onChange={(event) =>
                    setCreateDraft((prev) => ({ ...prev, tagsText: event.target.value }))
                  }
                  placeholder="release, architecture, workflow"
                />
              </Field>

              <Field
                label={t('正文（Markdown）', 'Content (Markdown)')}
                hint={`${createDraft.content.trim().length} / ${MEMORY_MAX_CONTENT_CHARS}`}
              >
                <textarea
                  className="memory-editor-textarea"
                  maxLength={MEMORY_MAX_CONTENT_CHARS}
                  value={createDraft.content}
                  onChange={(event) =>
                    setCreateDraft((prev) => ({ ...prev, content: event.target.value }))
                  }
                  placeholder={t('支持 Markdown 标题、列表与代码块…', 'Markdown headings, lists, and code blocks supported…')}
                />
              </Field>

              <Field label={t('创建说明（可选）', 'Reason (optional)')}>
                <input
                  type="text"
                  className="input"
                  maxLength={MEMORY_MAX_REASON_CHARS}
                  value={createDraft.reason}
                  onChange={(event) =>
                    setCreateDraft((prev) => ({ ...prev, reason: event.target.value }))
                  }
                  placeholder={t('记录为何添加这条记忆，便于后续审计', 'Why this memory is being created')}
                />
              </Field>
            </div>
          ) : !selected ? (
            <Empty
              title={t('选择一条记忆查看详情', 'Select a memory to inspect')}
              action={
                <Button small variant="primary" icon="plus" onClick={openCreateMode}>
                  {t('新建记忆', 'New Memory')}
                </Button>
              }
            >
              {t('从左侧列表选择已有条目，或点击「新建记忆」手动记录新的长期上下文。', 'Pick an entry from the list or create a new memory entry.')}
            </Empty>
          ) : (
            <>
              <div className="memory-detail-header">
                <div className="stack tight" style={{ flex: '1 1 240px' }}>
                  <div className="row wrap-row" style={{ gap: 8 }}>
                    <h2 style={{ margin: 0, fontSize: 16 }}>{selected.title}</h2>
                    <Pill tone={selected.status === 'active' ? 'accepted' : 'muted'}>
                      {selected.status === 'active' ? t('生效中', 'Active') : t('已归档', 'Archived')}
                    </Pill>
                  </div>
                  <div className="memory-detail-meta">
                    <span className={scopeTagClass(selected.scope_kind)}>
                      {scopeLabel(selected.scope_kind)}
                      {selected.scope_kind !== 'global' ? `: ${describeScopeTarget(selected)}` : ''}
                    </span>
                    <span>{selected.slug}</span>
                    <span>v{selected.current_rev}</span>
                    <Pill tone={sourceBadge(selected.source_kind)[1]}>
                      {sourceBadge(selected.source_kind)[0]}
                    </Pill>
                    {selected.updated_by ? (
                      <span>
                        {t('更新者：', 'by ')}
                        {selected.updated_by}
                      </span>
                    ) : null}
                    <span title={selected.updated_at}>{clock(selected.updated_at)}</span>
                    {selected.source_swarm_id ? (
                      <span title={selected.source_swarm_id}>
                        {t('编队：', 'swarm: ')}
                        {selected.source_swarm_id}
                      </span>
                    ) : null}
                    {selected.source_conversation_id ? (
                      provenanceProjectId ? (
                        <Button
                          small
                          variant="quiet"
                          icon="external"
                          title={selected.source_conversation_id}
                          onClick={() =>
                            go({
                              project: provenanceProjectId,
                              view: 'sessions',
                              item: selected.source_conversation_id,
                            })
                          }
                        >
                          {t('查看来源会话', 'Source chat')}
                        </Button>
                      ) : (
                        <span title={selected.source_conversation_id}>
                          {t('来源会话：', 'chat: ')}
                          {selected.source_conversation_id}
                        </span>
                      )
                    ) : null}
                  </div>
                </div>

                <div className="memory-detail-actions">
                  {isEditingSelected ? (
                    <>
                      <Button small variant="quiet" disabled={!!actionBusy} onClick={cancelEdit}>
                        {t('取消', 'Cancel')}
                      </Button>
                      <Button
                        small
                        variant="primary"
                        icon="check"
                        busy={actionBusy === 'save'}
                        disabled={!!actionBusy}
                        onClick={() => void handleEditSave(selected)}
                      >
                        {t('保存', 'Save')}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        small
                        variant="quiet"
                        icon="rename"
                        disabled={!!actionBusy}
                        onClick={() => startEdit(selected)}
                      >
                        {t('编辑', 'Edit')}
                      </Button>
                      <Button
                        small
                        variant="quiet"
                        icon="undo"
                        busy={actionBusy === 'undo'}
                        disabled={!!actionBusy}
                        title={
                          selected.current_rev === 1
                            ? t(
                                '当前为初始版本 v1，撤销将把这条记忆归档',
                                'At initial v1 — undoing archives this memory',
                              )
                            : t('回退至上一版本 v{rev} 的内容', 'Revert to previous revision v{rev}', {
                                rev: selected.current_rev - 1,
                              })
                        }
                        onClick={() => void handleUndo(selected)}
                      >
                        {t('撤销上次变更', 'Undo last change')}
                      </Button>
                      <Button
                        small
                        variant="quiet"
                        icon={selected.status === 'active' ? 'archive' : 'refresh'}
                        busy={actionBusy === 'archive' || actionBusy === 'restore'}
                        disabled={!!actionBusy}
                        onClick={() => void handleArchiveToggle(selected)}
                      >
                        {selected.status === 'active' ? t('归档', 'Archive') : t('恢复', 'Restore')}
                      </Button>
                      <Button
                        small
                        variant="danger"
                        icon="trash"
                        disabled={!!actionBusy}
                        onClick={() =>
                          setConfirmDeleteId((current) => (current === selected.id ? null : selected.id))
                        }
                      >
                        {t('删除', 'Delete')}
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {actionError ? <ErrorNote error={actionError} onDismiss={clearAction} /> : null}

              {confirmDeleteId === selected.id && !isEditingSelected ? (
                <Notice
                  tone="bad"
                  title={t('确认永久删除这条记忆？', 'Permanently delete this memory?')}
                  detail={t(
                    '将永久移除「{title}」及其全部版本记录且无法恢复。若只希望停用，建议改为「归档」。',
                    'This permanently removes "{title}" and all of its revisions. Use Archive instead if you might restore it later.',
                    { title: selected.title },
                  )}
                  action={
                    <div className="row wrap-row">
                      <Button
                        small
                        variant="danger"
                        icon="trash"
                        busy={actionBusy === 'delete'}
                        disabled={!!actionBusy}
                        onClick={() => void handleDelete(selected)}
                      >
                        {t('确认删除', 'Confirm delete')}
                      </Button>
                      <Button
                        small
                        variant="quiet"
                        disabled={!!actionBusy}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        {t('取消', 'Cancel')}
                      </Button>
                    </div>
                  }
                />
              ) : null}

              {isEditingSelected && editDraft ? (
                <div className="stack">
                  {editDraft.baseRev !== selected.current_rev ? (
                    <Notice
                      tone="wait"
                      title={t(
                        '编辑期间该记忆已更新至 v{rev}',
                        'This memory was updated to v{rev} while editing',
                        { rev: selected.current_rev },
                      )}
                      action={
                        <div className="row wrap-row">
                          <Button small variant="quiet" icon="refresh" onClick={() => startEdit(selected)}>
                            {t('载入最新内容', 'Load latest')}
                          </Button>
                          <Button
                            small
                            variant="quiet"
                            onClick={() => {
                              clearAction();
                              setEditDraft((prev) =>
                                prev ? { ...prev, baseRev: selected.current_rev } : prev,
                              );
                            }}
                          >
                            {t('保留我的内容', 'Keep my draft')}
                          </Button>
                        </div>
                      }
                    >
                      {t(
                        '直接保存会被拒绝以防覆盖最新版本。你可以载入最新内容再修改，或选择保留当前草稿并基于 v{rev} 保存覆盖（旧版本仍保留在修订历史中）。',
                        'Saving now will be rejected to avoid overwriting the latest version. Load the latest content to merge, or keep your draft to save over v{rev} (the previous version remains in revision history).',
                        { rev: selected.current_rev },
                      )}
                    </Notice>
                  ) : null}
                  {editValidationError ? (
                    <Notice tone="bad" title={t('请检查表单内容', 'Check form fields')}>
                      {editValidationError}
                    </Notice>
                  ) : null}

                  <Field
                    label={t('标题', 'Title')}
                    hint={`${editDraft.title.trim().length} / ${MEMORY_MAX_TITLE_CHARS}`}
                  >
                    <input
                      type="text"
                      className="input"
                      maxLength={MEMORY_MAX_TITLE_CHARS}
                      value={editDraft.title}
                      onChange={(event) =>
                        setEditDraft((prev) => (prev ? { ...prev, title: event.target.value } : prev))
                      }
                    />
                  </Field>

                  <Field
                    label={t('摘要', 'Summary')}
                    hint={`${editDraft.summary.trim().length} / ${MEMORY_MAX_SUMMARY_CHARS}`}
                  >
                    <input
                      type="text"
                      className="input"
                      maxLength={MEMORY_MAX_SUMMARY_CHARS}
                      value={editDraft.summary}
                      onChange={(event) =>
                        setEditDraft((prev) => (prev ? { ...prev, summary: event.target.value } : prev))
                      }
                    />
                  </Field>

                  <Field label={t('标签（逗号分隔）', 'Tags (comma-separated)')}>
                    <input
                      type="text"
                      className="input"
                      value={editDraft.tagsText}
                      onChange={(event) =>
                        setEditDraft((prev) => (prev ? { ...prev, tagsText: event.target.value } : prev))
                      }
                    />
                  </Field>

                  <Field
                    label={t('正文（Markdown）', 'Content (Markdown)')}
                    hint={`${editDraft.content.trim().length} / ${MEMORY_MAX_CONTENT_CHARS}`}
                  >
                    <textarea
                      className="memory-editor-textarea"
                      maxLength={MEMORY_MAX_CONTENT_CHARS}
                      value={editDraft.content}
                      onChange={(event) =>
                        setEditDraft((prev) => (prev ? { ...prev, content: event.target.value } : prev))
                      }
                    />
                  </Field>

                  <Field label={t('变更原因（可选）', 'Change reason (optional)')}>
                    <input
                      type="text"
                      className="input"
                      maxLength={MEMORY_MAX_REASON_CHARS}
                      value={editDraft.reason}
                      onChange={(event) =>
                        setEditDraft((prev) => (prev ? { ...prev, reason: event.target.value } : prev))
                      }
                      placeholder={t('例如：补充新环境变量约定', 'e.g. Updated env var convention')}
                    />
                  </Field>
                </div>
              ) : (
                <div className="stack">
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--r-s, 8px)',
                      background: 'var(--paper-2)',
                      border: '1px solid var(--line)',
                      fontSize: 13,
                      color: 'var(--ink-2)',
                    }}
                  >
                    {selected.summary}
                  </div>

                  {selected.tags.length > 0 ? (
                    <div className="row wrap-row" style={{ gap: 6 }}>
                      {selected.tags.map((tag) => (
                        <span key={tag} className="tag">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <div
                    style={{
                      padding: '12px 14px',
                      borderRadius: 'var(--r-m, 10px)',
                      border: '1px solid var(--line)',
                      background: 'var(--paper-2)',
                    }}
                  >
                    <Markdown text={selected.content} />
                  </div>
                </div>
              )}

              <section className="memory-revisions" aria-label={t('版本历史', 'Revision history')}>
                <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <Icon name="history" size={15} />
                    <strong style={{ fontSize: 13 }}>{t('版本历史', 'Revision history')}</strong>
                    <span className="muted" style={{ fontSize: 12 }}>
                      ({revisions.length})
                    </span>
                  </div>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t('恢复任意历史版本都会生成新的修订号', 'Restoring any version creates a new revision')}
                  </span>
                </div>

                {revisionsResource.error ? (
                  <ErrorNote error={revisionsResource.error} onRetry={revisionsResource.reload} />
                ) : !revisionsResource.data && revisionsResource.loading ? (
                  <Loading label={t('读取修订历史', 'Loading revisions')} />
                ) : revisions.length === 0 ? (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {t('暂无修订记录。', 'No revisions recorded yet.')}
                  </span>
                ) : (
                  revisions.map((rev) => {
                    const [actLabel, actTone] = revisionActionBadge(rev.action);
                    const isCurrent = rev.rev === selected.current_rev;
                    const isExpanded = expandedRev === rev.rev;
                    return (
                      <div key={rev.rev} className="memory-revision-row">
                        <span className="mono" style={{ fontWeight: 600 }}>
                          v{rev.rev}
                        </span>
                        <Pill tone={actTone}>{actLabel}</Pill>
                        {isCurrent ? (
                          <span className="tag write">{t('当前', 'Current')}</span>
                        ) : null}
                        {rev.actor ? <span className="mono muted">{rev.actor}</span> : null}
                        {rev.reason ? <span className="ink2 wrap">{rev.reason}</span> : null}
                        <span className="muted" title={rev.created_at}>
                          {clock(rev.created_at)}
                        </span>
                        <div className="row" style={{ gap: 6, marginLeft: 'auto' }}>
                          <Button
                            small
                            variant="quiet"
                            onClick={() =>
                              setExpandedRev((current) => (current === rev.rev ? null : rev.rev))
                            }
                          >
                            {isExpanded ? t('收起快照', 'Hide snapshot') : t('查看快照', 'Snapshot')}
                          </Button>
                          {rev.rev < selected.current_rev ? (
                            <Button
                              small
                              variant="quiet"
                              icon="rewind"
                              busy={actionBusy === 'revert:' + rev.rev}
                              disabled={!!actionBusy}
                              onClick={() => void handleRevertTo(selected, rev.rev)}
                            >
                              {t('恢复到此版本', 'Restore v{rev}', { rev: rev.rev })}
                            </Button>
                          ) : null}
                        </div>
                        {isExpanded ? (
                          <div
                            className="stack tight"
                            style={{
                              width: '100%',
                              marginTop: 6,
                              paddingTop: 8,
                              borderTop: '1px solid var(--line)',
                            }}
                          >
                            <div className="row wrap-row" style={{ gap: 8 }}>
                              <strong>{rev.title}</strong>
                              <span className="muted">{rev.summary}</span>
                            </div>
                            {rev.tags.length > 0 ? (
                              <div className="row wrap-row" style={{ gap: 4 }}>
                                {rev.tags.map((tag) => (
                                  <span key={tag} className="tag">
                                    #{tag}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                            <pre className="pre">{rev.content}</pre>
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
