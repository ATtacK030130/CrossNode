import { t as tr } from '../lib-i18n.ts';
import { mutate, toApiError, type Data } from '../lib-api.ts';
import { toast } from '../lib-store.ts';

/**
 * Deletes a worktree, asking first when that discards uncommitted files. Returns null when the owner
 * keeps it. The Host keeps a branch whose commits exist nowhere else, and this says so.
 */
export async function deleteWorktree(
  target: { project_id: string; workspace_id: string; delete_branch: boolean },
  label: string,
): Promise<Data<'workspaces.remove'> | null> {
  const attempt = (force: boolean) =>
    mutate('workspaces.remove', { ...target, force }, label, { project_id: target.project_id });
  let removed: Data<'workspaces.remove'>;
  try {
    removed = await attempt(false);
  } catch (error) {
    const failure = toApiError(error);
    if (failure.code !== 'VERSION_CONFLICT' || !/uncommitted changes/i.test(failure.message)) throw error;
    if (
      !confirm(
        tr(
          '该工作树中仍有未提交的改动，确认强制删除并丢弃未提交内容吗？',
          'This worktree still has uncommitted changes. Force remove and discard them?',
        ),
      )
    )
      return null;
    removed = await attempt(true);
  }
  if (target.delete_branch && removed.branch_ref && !removed.branch_deleted) {
    const branch = removed.branch_ref.replace(/^refs\/heads\//, '');
    toast(
      tr(
        `分支「${branch}」还有未合入的提交，已保留`,
        `Branch "${branch}" still has unmerged commits, so it was kept`,
      ),
    );
  }
  return removed;
}
