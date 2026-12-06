import { requestNewConversation } from './lib-scratch.ts';
import { useAction } from './ui-kit.tsx';
import { useApp } from './view-shell.tsx';

/** "Start a chat" without a folder: open the scratch workspace with the new-conversation dialog. */
export function useScratchChat() {
  const { go, openScratch } = useApp();
  const action = useAction();
  const start = () => {
    if (action.busy || !openScratch) return;
    void action.run('scratch', openScratch).then((id) => {
      if (!id) return;
      requestNewConversation(id);
      go({ project: id, view: 'sessions', item: null });
    });
  };
  return { start, available: !!openScratch, busy: action.busy === 'scratch', error: action.error };
}
