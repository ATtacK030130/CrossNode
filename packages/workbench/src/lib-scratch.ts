/**
 * Conversations always belong to a project. Starting one without choosing a folder puts it in
 * the "No folder" project, whose folder is ~/Crossnode/No folder (backend:
 * `projects.ensure_scratch`, `no-folder-project.ts`). The backend marks it with `no_folder`;
 * otherwise it is an ordinary project.
 */
export const isScratchProject = (project: { no_folder?: boolean } | null | undefined) => !!project?.no_folder;

/** Set to a project id before navigating there: its conversations view then opens "New conversation". */
export const PENDING_NEW = 'crossnode.pendingNewConversation';

export function requestNewConversation(projectId: string) {
  try {
    sessionStorage.setItem(PENDING_NEW, projectId);
  } catch {
    /* storage unavailable: navigation still lands in the project */
  }
}
