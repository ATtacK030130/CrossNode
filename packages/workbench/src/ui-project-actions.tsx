import { useEffect, useRef, useState } from 'react';
import { mutate, toApiError, type ApiError } from './lib-api.ts';
import { t, useLocale } from './lib-i18n.ts';
import type { Project, ProjectSandboxMode } from './lib-types.ts';
import { ContextMenu, type ContextMenuItem, type ContextMenuSpec } from './ui-context-menu.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, Dialog, ErrorNote, Field, Select, useAction } from './ui-kit.tsx';
import { menuIcon } from './ui-menu-items.tsx';
import './styles-projects.css';

export type ProjectAction = 'open' | 'settings' | 'remove';

type SandboxModeOption = '' | ProjectSandboxMode;

function normalizeSandboxMode(mode: Project['sandbox_mode']): SandboxModeOption {
  return mode === 'host_contained' || mode === 'workspace_sandbox' || mode === 'strict_offline' ? mode : '';
}

export interface ProjectMenuOptions {
  onAction?: (project: Project, action: ProjectAction) => void;
  /** A project action is running: its items stay visible but cannot be picked. */
  busy?: boolean;
  /** The region's own first items. They replace the open item: a sidebar folder opens its project by itself. */
  first?: ContextMenuItem[];
  /** Items that move the project in its list. */
  arrange?: ContextMenuItem[];
}

/** The one menu of a project, for its “⋯” button and for a right-click on its row or card. */
export function projectMenu(project: Project, { onAction, busy, first, arrange = [] }: ProjectMenuOptions): ContextMenuSpec {
  const lead: ContextMenuItem[] = first ?? (onAction && !project.open
    ? [{ id: 'open', label: t('打开项目', 'Open project'), icon: menuIcon('play'), disabled: busy, onSelect: () => onAction(project, 'open') }]
    : []);
  const settings: ContextMenuItem[] = onAction
    ? [{ id: 'settings', label: t('项目设置…', 'Project settings…'), icon: menuIcon('system'), disabled: busy, onSelect: () => onAction(project, 'settings') }]
    : [];
  return {
    label: t('项目操作：', 'Project actions: ') + project.name,
    header: { title: t('项目', 'Project'), preview: project.name },
    groups: [
      ...(arrange.length ? [lead, [...arrange, ...settings]] : [[...lead, ...settings]]),
      onAction ? [{ id: 'remove', label: t('移除项目…', 'Remove project…'), icon: menuIcon('trash'), danger: true, disabled: busy, onSelect: () => onAction(project, 'remove') }] : [],
    ],
  };
}

export function ProjectRowMenu({ project, menu: options, disabled, onOpenChange, onBack }: {
  project: Project;
  menu: ProjectMenuOptions;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  onBack?: () => void;
}) {
  useLocale();
  const [menu, setMenu] = useState<{ anchor: { x: number; y: number }; origin: HTMLButtonElement } | null>(null);
  const notify = useRef(onOpenChange);
  notify.current = onOpenChange;
  useEffect(() => () => notify.current?.(false), []);
  const close = () => { setMenu(null); notify.current?.(false); };
  const open = (origin: HTMLButtonElement) => {
    const rect = origin.getBoundingClientRect();
    notify.current?.(true);
    setMenu({ anchor: { x: rect.right, y: rect.bottom + 4 }, origin });
  };
  return <>
    <button type="button" className="project-more" disabled={disabled}
      aria-label={t('项目操作：', 'Project actions: ') + project.name} title={t('项目操作', 'Project actions')}
      aria-haspopup="menu" aria-expanded={!!menu}
      onClick={event => { event.stopPropagation(); if (menu) close(); else open(event.currentTarget); }}
      onKeyDown={event => {
        if (['Enter', ' '].includes(event.key)) event.stopPropagation();
        if (['ArrowDown', 'ArrowUp', 'ContextMenu'].includes(event.key) || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault(); event.stopPropagation(); open(event.currentTarget);
        } else if (event.key === 'ArrowLeft' && onBack) {
          event.preventDefault(); event.stopPropagation(); onBack();
        }
      }}>
      <Icon name="more" size={16} />
    </button>
    {menu && <ContextMenu {...projectMenu(project, options)} anchor={menu.anchor} returnFocus={menu.origin} onClose={close} />}
  </>;
}

export function ProjectActionDialog({ project, onClose, onStart, onSuccess, onFailure }: {
  project: Project;
  onClose: () => void;
  onStart?: (project: Project) => void;
  onSuccess: (project: Project) => void;
  onFailure?: (project: Project, error: ApiError) => void;
}) {
  useLocale();
  const action = useAction();
  const submit = async () => {
    if (action.busy || action.error?.uncertain) return;
    let failure: ApiError | undefined;
    onStart?.(project);
    const result = await action.run('remove', async () => {
      try {
        return await mutate('projects.remove', { project_id: project.id }, t('移除项目 ', 'Remove project ') + project.name);
      } catch (caught) { failure = toApiError(caught, null, true); throw failure; }
    }, t('项目已移除', 'Project removed'));
    if (result) onSuccess(project);
    else if (failure) onFailure?.(project, failure);
  };
  return <Dialog open title={t('移除项目？', 'Remove project?')}
    onClose={() => { if (!action.busy) onClose(); }} onSubmit={() => void submit()}
    footer={<>
      <Button variant="quiet" disabled={!!action.busy} onClick={onClose}>{t('取消', 'Cancel')}</Button>
      <Button type="submit" variant="danger" busy={!!action.busy} disabled={!!action.busy || !!action.error?.uncertain}>
        {t('移除项目', 'Remove project')}
      </Button>
    </>}>
    <div className="project-action-target"><strong>{project.name}</strong><span className="mono">{project.root}</span></div>
    <p>{t('仅从项目列表中移除，文件和历史记录都会保留。再次打开此文件夹即可恢复。', 'Remove this project from the list. Files and history are preserved. Open this folder again to restore it.')}</p>
    <ErrorNote error={action.error} title={action.error?.code === 'BUSY'
      ? t('请先结束此项目运行中的会话、命令或服务', 'Finish this project’s running chats, commands, or services first')
      : undefined}/>
  </Dialog>;
}

export function ProjectSettingsDialog({ project, onClose, onSaved }: {
  project: Project;
  onClose: () => void;
  onSaved: (project: Project) => void;
}) {
  useLocale();
  const action = useAction();
  const [sandboxMode, setSandboxMode] = useState<SandboxModeOption>(() => normalizeSandboxMode(project.sandbox_mode));
  const [allowEnv, setAllowEnv] = useState<boolean>(() => Boolean(project.allow_project_env_files));
  const submit = async () => {
    if (action.busy) return;
    const nextSandboxMode: ProjectSandboxMode | null = sandboxMode || null;
    let saved: Project | undefined;
    await action.run('settings', async () => {
      const updated: unknown = await mutate(
        'projects.update_settings',
        {
          project_id: project.id,
          sandbox_mode: nextSandboxMode,
          allow_project_env_files: allowEnv,
        },
        t('更新项目设置 ', 'Update project settings ') + project.name,
      );
      const fallback: Project = {
        ...project,
        sandbox_mode: nextSandboxMode,
        allow_project_env_files: allowEnv,
      };
      saved = updated && typeof updated === 'object'
        ? { ...fallback, ...(updated as Partial<Project>) }
        : fallback;
      return saved;
    }, t('项目设置已保存', 'Project settings saved'));
    if (saved) {
      onSaved(saved);
      onClose();
    }
  };
  return <Dialog open title={t('项目设置', 'Project settings')}
    description={t('配置当前项目的命令沙箱与敏感文件访问策略。', 'Configure command sandbox and sensitive file access for this project.')}
    onClose={() => { if (!action.busy) onClose(); }} onSubmit={() => void submit()}
    footer={<>
      <Button variant="quiet" disabled={!!action.busy} onClick={onClose}>{t('取消', 'Cancel')}</Button>
      <Button type="submit" variant="primary" busy={!!action.busy} disabled={!!action.busy}>
        {t('保存设置', 'Save settings')}
      </Button>
    </>}>
    <div className="project-action-target"><strong>{project.name}</strong><span className="mono">{project.root}</span></div>
    <Field
      label={t('命令执行沙箱', 'Command execution sandbox')}
      hint={t(
        '项目显式设置优先于权限模式默认行为（含 Swarm 成员）。不使用系统沙箱 (host_contained) 仅管理进程树并去掉多余系统特权，不隔离文件与网络，命令可写入当前账户有权限的任意路径；文件工具在项目访问/自动模式下修改工作区外文件仍需确认。',
        'An explicit project setting overrides permission-mode defaults (including Swarm workers). No OS sandbox (host_contained) only manages the process tree and drops excess OS privileges without file or network isolation; commands can write anywhere your account can. File tools still ask before editing outside the workspace in ask/auto modes.',
      )}
    >
      <Select
        className="select"
        value={sandboxMode}
        disabled={!!action.busy}
        onChange={event => setSandboxMode(event.target.value as SandboxModeOption)}
      >
        <option value="">{t('自动（默认：Windows 或完全访问不用系统沙箱，Linux/macOS 其余模式用工作区沙箱）', 'Auto (default: host_contained on Windows or full access; workspace_sandbox otherwise on Linux/macOS)')}</option>
        <option value="host_contained">{t('不使用系统沙箱 (host_contained)', 'No OS sandbox (host_contained)')}</option>
        <option value="workspace_sandbox">{t('工作区沙箱 (workspace_sandbox)', 'Workspace sandbox (workspace_sandbox)')}</option>
        <option value="strict_offline">{t('严格离线沙箱 (strict_offline)', 'Strict offline (strict_offline)')}</option>
      </Select>
    </Field>
    <Field
      label={t('允许访问项目内 .env 文件', 'Allow project .env files')}
      group
      hint={t(
        '默认屏蔽 .env*（仅放行 .env.example 等模板）；开启后仅限当前项目内直接访问，仍不出现在批量搜索中，项目外凭据与私钥始终屏蔽。',
        'Blocked by default (templates like .env.example remain allowed). When enabled, applies only to direct access inside this project; bulk search, external credentials, and private keys stay protected.',
      )}
    >
      <label className="check project-settings-check">
        <input
          type="checkbox"
          checked={allowEnv}
          disabled={!!action.busy}
          onChange={event => setAllowEnv(event.target.checked)}
        />
        <span>{t('允许 Agent 读写当前项目内的 .env* 文件', 'Allow agents to read and edit project .env* files')}</span>
      </label>
    </Field>
    <ErrorNote error={action.error} onDismiss={action.clear} />
  </Dialog>;
}
