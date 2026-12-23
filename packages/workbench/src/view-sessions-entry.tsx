import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { mutate } from './lib-api.ts';
import type { Project } from './lib-types.ts';
import { lazyView } from './ui-lazy-view.tsx';
import { useApp } from './view-shell.tsx';
import { useAgentProfiles } from './lib-catalog-resources.ts';
import { isScratchProject } from './lib-scratch.ts';
import { NewConversationDialog } from './ui-conversation.tsx';
import { PENDING_NEW, chatFocus } from './sessions/session-helpers.tsx';
import { ConversationsView } from './sessions/ConversationSidebar.tsx';

const ExecutionSessionsView = lazyView(async () => ({
  default: (await import('./sessions/ExecutionSessionsPanel.tsx')).ExecutionSessionsView,
}));

export function SessionsView({
  project,
  focus,
  executions = false,
}: {
  project: Project;
  focus: string | null;
  executions?: boolean;
}) {
  useChatLocale();
  const { go, openScratch } = useApp();
  // Route changes must choose the view in this render. Mirroring them through
  // an effect leaves the chat mounted long enough to redirect back to its selection.
  const records = executions || (!!focus && !chatFocus(focus));
  const [creatingProject, setCreatingProject] = useState<Project | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;
  useEffect(() => {
    try {
      if (sessionStorage.getItem(PENDING_NEW) === project.id) {
        sessionStorage.removeItem(PENDING_NEW);
        setCreatingProject(projectRef.current);
        return;
      }
    } catch {
      /* storage unavailable: the folder button simply switches project */
    }
    setCreatingProject(null);
  }, [project.id]);
  const profiles = useAgentProfiles(true);
  const [tick, setTick] = useState(0);
  return (
    <>
      <section
        className="sessions-workspace"
        data-records={records ? '1' : '0'}
        aria-label={tr('会话工作区', 'Conversation workspace')}
      >
        <div className="sessions-body">
          {records ? (
            <ExecutionSessionsView
              key={project.id}
              project={project}
              focus={chatFocus(focus) ? null : focus}
              onNew={() => setCreatingProject(project)}
            />
          ) : (
            <ConversationsView
              project={project}
              focus={chatFocus(focus) ? focus : null}
              profiles={profiles.data}
              tick={tick}
              creating={Boolean(creatingProject)}
              onNew={() => setCreatingProject(project)}
              onNewInProject={(target) => setCreatingProject(target)}
            />
          )}
        </div>
      </section>
      {creatingProject ? (
        <NewConversationDialog
          executionNode={creatingProject.node_id}
          projectId={creatingProject.id}
          allowScratch={!!openScratch && !isScratchProject(creatingProject)}
          profiles={profiles.data}
          profilesError={profiles.error}
          onRetry={profiles.reload}
          onClose={() => setCreatingProject(null)}
          onCreate={async (choice, options) => {
            // "No folder" puts the conversation in the shared scratch workspace instead.
            const projectId = options?.scratch && openScratch ? await openScratch() : creatingProject.id;
            const conversation = await mutate(
              'conversations.create',
              { project_id: projectId, ...choice },
              tr('创建会话', 'Create conversation'),
              { project_id: projectId },
            );
            setCreatingProject(null);
            setTick((value) => value + 1);
            go({ project: projectId, view: 'sessions', item: conversation.id });
          }}
        />
      ) : null}
    </>
  );
}
