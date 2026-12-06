import { useEffect, useRef, useState } from 'react';
import { t as tr, useLocale } from '../lib-i18n.ts';
import { read, type Data } from '../lib-api.ts';
import { Icon } from '../ui-icons.tsx';

export type GitSummaryData = Data<'git.summary'>;
export type WorkspaceSummary = Data<'workspaces.list'>[number];

export interface PendingWorktreeOptions {
  branchName: string;
  baseRef: string;
}

/** Format a worktree branch ref into a short human label for compact chips. */
export function shortWorktreeBranch(
  branchRef: string | null | undefined,
  workspaceId: string,
): string {
  if (!branchRef) return workspaceId;
  const name = branchRef.replace(/^refs\/heads\//, '');
  return name.startsWith('crossnode/') ? name.slice('crossnode/'.length) : name;
}

/**
 * Determine whether a project can currently create a Git worktree based on its
 * cached `git.summary`, returning a localized disabled reason when it cannot.
 */
export function worktreeAvailability(summary: GitSummaryData | undefined): {
  available: boolean;
  reason: string | null;
} {
  if (!summary) return { available: true, reason: null };
  if (!summary.is_git_repo || summary.state === 'not_git') {
    return {
      available: false,
      reason: tr(
        '当前项目不在 Git 仓库中，无法使用工作树',
        'Project is not inside a Git repository',
      ),
    };
  }
  if (summary.branch?.unborn || summary.state === 'unborn') {
    return {
      available: false,
      reason: tr(
        '当前 Git 仓库还没有首次提交，请先提交一次再启用工作树',
        'Repository has no commits yet; make an initial commit first',
      ),
    };
  }
  return { available: true, reason: null };
}

/**
 * Compact CCD-inspired bottom-bar Worktree control.
 * - For a fresh conversation before its first message: renders a clean
 *   checkbox pill (`Worktree`) that lazily binds a worktree on first send,
 *   plus a discreet expandable popover when checked for optional branch/base config.
 * - For a conversation already bound to a worktree: renders a subtle clickable
 *   branch trigger (with live changed-file count badge or removed indicator).
 */
export function WorktreeComposerToggle({
  projectId,
  boundCheckoutId,
  workspace,
  removed,
  changeCount,
  canToggle,
  checked,
  disabled,
  unavailableReason,
  options,
  onChangeOptions,
  onToggle,
  onOpenDialog,
}: {
  projectId: string;
  boundCheckoutId: string | null;
  workspace: WorkspaceSummary | null;
  removed?: boolean;
  changeCount?: number;
  canToggle: boolean;
  checked: boolean;
  disabled?: boolean;
  unavailableReason?: string | null;
  options?: PendingWorktreeOptions;
  onChangeOptions?: (next: PendingWorktreeOptions) => void;
  onToggle: () => void;
  onOpenDialog: () => void;
}) {
  useLocale();
  const [popOpen, setPopOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchesLoaded, setBranchesLoaded] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!checked || boundCheckoutId || !canToggle) setPopOpen(false);
  }, [checked, boundCheckoutId, canToggle]);

  useEffect(() => {
    if (!popOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setPopOpen(false);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && wrapRef.current?.contains(target)) return;
      setPopOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [popOpen]);

  useEffect(() => {
    if (!popOpen || branchesLoaded) return;
    const controller = new AbortController();
    void read('git.branches', { project_id: projectId, limit: 50 }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setBranches(res.branches.map((b) => b.name));
        setBranchesLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBranchesLoaded(true);
      });
    return () => controller.abort();
  }, [popOpen, branchesLoaded, projectId]);

  if (boundCheckoutId) {
    if (removed) {
      return (
        <button
          type="button"
          className="worktree-toggle"
          data-bound="1"
          data-removed="1"
          title={tr('该会话绑定的工作树已被移除', 'The worktree bound to this conversation has been removed')}
          onClick={onOpenDialog}
        >
          <Icon name="branch" size={14} />
          <span className="worktree-toggle-label">{tr('工作树已移除', 'Worktree removed')}</span>
        </button>
      );
    }
    const label = shortWorktreeBranch(workspace?.branch_ref, boundCheckoutId);
    const fullTitle = workspace
      ? `${workspace.branch_ref ? workspace.branch_ref.replace(/^refs\/heads\//, '') + ' · ' : ''}${workspace.code_root}`
      : boundCheckoutId;
    return (
      <button
        type="button"
        className="worktree-toggle"
        data-bound="1"
        title={tr(`工作树：${fullTitle}（点击管理改动或清理）`, `Worktree: ${fullTitle} (click to manage changes or remove)`)}
        onClick={onOpenDialog}
      >
        <Icon name="branch" size={14} />
        <span className="worktree-toggle-label">{label}</span>
        {typeof changeCount === 'number' && changeCount > 0 ? (
          <span className="worktree-chip-count">{changeCount}</span>
        ) : null}
      </button>
    );
  }
  if (!canToggle) return null;
  const isDisabled = !!disabled || !!unavailableReason;
  const activeChecked = checked && !isDisabled;
  const hasCustomOptions = !!(options?.branchName.trim() || options?.baseRef.trim());
  const title = unavailableReason
    ? unavailableReason
    : checked
      ? tr(
          '首条消息将自动创建独立 Git 工作树与分支并在其中运行（再次点击取消）',
          'First message will create an isolated Git worktree and branch (click to cancel)',
        )
      : tr(
          '勾选后，发送首条消息时自动创建独立 Git 工作树，与主目录互不干扰',
          'Check to isolate this conversation in a new Git worktree on your first message',
        );
  return (
    <div ref={wrapRef} className="worktree-control-wrap">
      <button
        type="button"
        role="checkbox"
        aria-checked={activeChecked}
        className="worktree-toggle"
        data-checked={activeChecked ? '1' : '0'}
        disabled={isDisabled}
        title={title}
        onClick={onToggle}
      >
        <span className="worktree-checkbox" aria-hidden="true">
          {activeChecked ? <Icon name="check" size={10} strokeWidth={2.4} /> : null}
        </span>
        <span className="worktree-toggle-label">
          {activeChecked && options?.branchName.trim()
            ? options.branchName.trim()
            : tr('工作树', 'Worktree')}
        </span>
      </button>
      {activeChecked && onChangeOptions ? (
        <button
          type="button"
          className="worktree-options-btn"
          data-active={popOpen || hasCustomOptions ? '1' : '0'}
          aria-expanded={popOpen}
          title={tr('自定义工作树分支名或基准分支', 'Customize worktree branch name or base ref')}
          onClick={() => setPopOpen((open) => !open)}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path
              d="M2.25 3.75 5 6.5l2.75-2.75"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ) : null}
      {popOpen && activeChecked && options && onChangeOptions ? (
        <div className="worktree-options-pop stack tight" role="dialog" aria-label={tr('工作树分支设置', 'Worktree branch options')}>
          <div className="row wrap-row" style={{ justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 12.5 }}>{tr('工作树设置（可选）', 'Worktree options (optional)')}</strong>
            {hasCustomOptions ? (
              <button
                type="button"
                className="btn quiet sm"
                onClick={() => onChangeOptions({ branchName: '', baseRef: '' })}
              >
                {tr('恢复默认', 'Reset')}
              </button>
            ) : null}
          </div>
          <label className="stack tight" style={{ gap: 4 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>{tr('新分支名（留空自动生成）', 'New branch name (auto if empty)')}</span>
            <input
              className="input mono"
              style={{ fontSize: 12 }}
              value={options.branchName}
              placeholder={tr('例如 feat/auth 或 crossnode/wt-...', 'e.g. feat/auth')}
              onChange={(event) => onChangeOptions({ ...options, branchName: event.target.value })}
            />
          </label>
          <label className="stack tight" style={{ gap: 4 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>{tr('基准分支 / 提交', 'Base branch / ref')}</span>
            {branches.length > 0 ? (
              <select
                className="input mono"
                style={{ fontSize: 12 }}
                value={options.baseRef}
                onChange={(event) => onChangeOptions({ ...options, baseRef: event.target.value })}
              >
                <option value="">{tr('当前 HEAD（默认）', 'Current HEAD (default)')}</option>
                {branches.map((branch) => (
                  <option key={branch} value={branch}>
                    {branch}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="input mono"
                style={{ fontSize: 12 }}
                value={options.baseRef}
                placeholder={tr('当前 HEAD（默认）', 'Current HEAD (default)')}
                onChange={(event) => onChangeOptions({ ...options, baseRef: event.target.value })}
              />
            )}
          </label>
        </div>
      ) : null}
    </div>
  );
}

/** Interactive header chip shown next to the conversation title when bound to a worktree. */
export function WorktreeHeaderChip({
  checkoutId,
  workspace,
  removed,
  changeCount,
  onClick,
}: {
  checkoutId: string;
  workspace: WorkspaceSummary | null;
  removed?: boolean;
  changeCount?: number;
  onClick: () => void;
}) {
  useLocale();
  if (removed) {
    return (
      <button
        type="button"
        className="worktree-header-chip"
        data-removed="1"
        title={tr('该对话绑定的工作树已被移除，仅保留历史记录', 'The worktree bound to this conversation has been removed')}
        onClick={onClick}
      >
        <Icon name="branch" size={13} />
        <span className="worktree-header-chip-label">{tr('工作树已移除', 'Worktree removed')}</span>
      </button>
    );
  }
  const label = shortWorktreeBranch(workspace?.branch_ref, checkoutId);
  const fullBranch = workspace?.branch_ref?.replace(/^refs\/heads\//, '');
  const title = workspace
    ? tr(
        `工作树 ${fullBranch || checkoutId} · ${workspace.code_root}（点击查看改动、提交合并、带回主目录或删除）`,
        `Worktree ${fullBranch || checkoutId} · ${workspace.code_root} (click to inspect, commit/merge, integrate, or remove)`,
      )
    : tr('点击管理工作树', 'Click to manage worktree');
  return (
    <button
      type="button"
      className="worktree-header-chip"
      data-degraded={workspace?.status === 'ready_degraded' ? '1' : '0'}
      title={title}
      onClick={onClick}
    >
      <Icon name="branch" size={13} />
      <span className="worktree-header-chip-label">{label}</span>
      {typeof changeCount === 'number' && changeCount > 0 ? (
        <span className="worktree-chip-count">{changeCount}</span>
      ) : null}
    </button>
  );
}
