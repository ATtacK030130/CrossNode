import type { Backend } from './backend.ts';
import type { BrowserTaskTarget } from './task-browser-contracts.ts';

/** Owner terminal routing is local-first; model API hosts never participate. */
export function resolveTerminalTargets(backend: Backend, projectId: string, target: BrowserTaskTarget) {
  const host = backend.requireOpen(projectId);
  backend.taskBrowsers.assertTarget(host,target);
  const nodes = new Set<string>();
  const addProfile = (id: string) => {
    try { const profile=backend.agentProfiles.get(id); if(profile.node_id !== 'local')nodes.add(profile.node_id); } catch { /* historical profile may be removed */ }
  };
  const conversation = backend.conversations.get(target.id);
  const checkoutId = conversation.checkout_id || 'primary';
  addProfile(conversation.agent_profile_id);
  const sessionId = conversation.active_session_id ?? conversation.last_session_id;
  if (sessionId) {
    const session = backend.sessions.get(sessionId);
    if (session.node_id !== 'local') nodes.add(session.node_id);
  }
  const targets=[...nodes].flatMap(nodeId=>{
    try {const node=backend.nodes.config(nodeId);return [{node_id:nodeId,name:node.name,username:node.execution_user ?? node.username,connected:backend.nodes.live.has(nodeId)}];}
    catch{return [];}
  });
  const localRoot =
    checkoutId !== 'primary'
      ? (host.checkouts.getOptional(checkoutId)?.code_root ?? host.files.root)
      : host.files.root;
  return {local_root:localRoot,checkout_id:checkoutId,targets};
}
