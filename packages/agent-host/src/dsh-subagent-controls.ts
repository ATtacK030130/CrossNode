/** Injected into the selected DSH SDK runtime; uses its published subagent seam. */
export function dshSubagentControlsSource() {
  return `
  let rootSessionId, scopeActive = false;
  const children = new Map();
  const childRuns = new Map();
  const childWaits = new Map();
  const publicText = content => Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\\n') : '';
  const service = () => ctx.get('subagents');
  const supportedSubagents = () => (typeof service()?.waitForTreeWork === 'function' || typeof service()?.waitForChildren === 'function') && typeof service()?.interrupt === 'function';
  const ownedSession = id => typeof id === 'string' && (id === rootSessionId || children.has(id));
  const sourceOf = id => { const child = children.get(id); return child ? {native_id:id,parent_native_id:child.parent_native_id,title:child.title} : undefined; };
  const runStateOf = id => {
    let state = childRuns.get(id);
    if(!state) { state = {activeRunId:undefined,attemptSeq:1,endedRuns:new Set()}; childRuns.set(id,state); }
    return state;
  };
  const publishChild = (child, patch = {}) => {
    Object.assign(child, patch);
    const state = runStateOf(child.native_id);
    const payload = {...child, attempt_seq:state.attemptSeq, ...(state.activeRunId || child.attempt_id ? {attempt_id:state.activeRunId ?? child.attempt_id} : {}), root_native_id:rootSessionId, provider:'dsh'};
    transport.notify('crossnode/subagent', payload);
  };
  const registerChild = (id, parentId, data = {}) => {
    if(!scopeActive || !id || id === rootSessionId || !ownedSession(parentId)) return;
    const prior = children.get(id);
    if(prior && prior.parent_native_id !== parentId) return;
    const child = prior ?? {native_id:id,parent_native_id:parentId,title:'',task:'',status:'running',started_at:new Date().toISOString()};
    children.set(id,child);
    runStateOf(id);
    publishChild(child,{...data,can_stop:supportedSubagents(),observation_state:'live',observation_reason:null});
    return child;
  };
  const childSession = session => {
    const id = String(session.id), header = session.header;
    if(id === rootSessionId) return;
    if(children.has(id)) return children.get(id);
    if(header?.origin !== 'subagent' || typeof header.parentSession !== 'string') return;
    return registerChild(id,header.parentSession);
  };
  ctx.on('session/event', (session,event) => {
    if(!scopeActive) return;
    const id = String(session.id);
    const child = childSession(session);
    if(!ownedSession(id)) return;
    if(event.type === 'subagent/catalog' && typeof event.data?.childId === 'string') {
      registerChild(event.data.childId,id,{...(typeof event.data.label === 'string' ? {title:event.data.label} : {})});
    }
    if(!child) return;
    if(event.type === 'subagent/descriptor') publishChild(child,{
      ...(typeof event.data?.label === 'string' ? {title:event.data.label} : {}),
      ...(typeof event.data?.agentModel === 'string' ? {model:event.data.agentModel} : {}),
    });
    if(event.type === 'turn/start') {
      const state = runStateOf(id);
      if(['completed','failed','cancelled','unknown'].includes(child.status)) state.attemptSeq++;
      publishChild(child,{status:'running',ended_at:null,can_stop:supportedSubagents(),observation_state:'live',observation_reason:null});
    }
    if(event.type === 'user/message' && !child.task) { const text=publicText(event.data?.message?.content ?? event.data?.content); if(text) publishChild(child,{task:text}); }
    if(event.type === 'assistant/message') { const text=publicText(event.data?.message?.content ?? event.data?.content); if(text) publishChild(child,{output:text,activity:''}); }
    if(event.type === 'tool/call') publishChild(child,{activity:String(event.data?.name ?? ''),status:'running'});
    transport.notify('crossnode/subagentEvent',{sessionId:rootSessionId,native_id:id,event});
  });
  ctx.on('subagent/start', info => {
    if(!scopeActive || !info?.local) return;
    const agent=ctx.agents.get(info.id);
    if(!agent) return;
    const id=String(agent.session.id);
    const runId=typeof info.runId==='string' && info.runId ? info.runId : undefined;
    const state=runStateOf(id);
    if(runId && state.endedRuns.has(runId)) return;
    const existed=children.has(id);
    const child=childSession(agent.session);
    if(!child) return;
    const isNewRun = existed && ((runId && state.activeRunId && runId !== state.activeRunId) || ['completed','failed','cancelled','unknown'].includes(child.status));
    if(isNewRun) state.attemptSeq++;
    if(runId) { state.activeRunId=runId; child.attempt_id=runId; }
    publishChild(child,{status:'running',ended_at:null,can_stop:supportedSubagents(),observation_state:'live',observation_reason:null,...(isNewRun?{output:'',activity:''}:{}),...(typeof agent.options?.model==='string'?{model:agent.options.model}:{})});
  });
  ctx.on('subagent/end', info => {
    const id=String(info?.id);
    const child=children.get(id);
    if(!scopeActive || !child) return;
    const runId=typeof info?.runId==='string' && info.runId ? info.runId : undefined;
    const state=runStateOf(id);
    if(runId) {
      state.endedRuns.add(runId);
      if(state.endedRuns.size > 256) state.endedRuns.delete(state.endedRuns.values().next().value);
      // Never allow a late end from a previous runId to settle a newer active run on the same child session.
      if(state.activeRunId && state.activeRunId !== runId) return;
      state.activeRunId=undefined;
      child.attempt_id=runId;
    }
    publishChild(child,{status:info.stopReason==='completed'?'completed':info.stopReason==='aborted'?'cancelled':'failed',
      ended_at:new Date().toISOString(),can_stop:false,activity:'',observation_state:'ended',observation_reason:null,...(Array.isArray(info.lastAssistantMessage)?{output:publicText(info.lastAssistantMessage)}:{})});
  });
  const childWaiting = (id,kind,delta) => {
    const child=children.get(id);
    if(!child || !scopeActive || ['completed','failed','cancelled','unknown'].includes(child.status)) return;
    const waits=childWaits.get(id)??{waiting_input:0,waiting_approval:0};
    waits[kind]=Math.max(0,waits[kind]+delta);childWaits.set(id,waits);
    publishChild(child,{status:waits.waiting_input?'waiting_input':waits.waiting_approval?'waiting_approval':'running'});
  };
  const waitForSubagents = async () => {
    const root=ctx.agents.get(rootSessionId);
    if(!root || !supportedSubagents()) {
      if([...children.values()].some(child=>!['completed','failed','cancelled','unknown'].includes(child.status))) throw new Error('DSH_SUBAGENT_JOIN_UNAVAILABLE');
      return;
    }
    // A child's completion can wake its parent with a summary. Join both until
    // no owned descendant work remains, retaining the current Crossnode grant.
    do { await server.handleRequest('session/wait',{sessionId:rootSessionId}); }
    while(await (service().waitForTreeWork ? service().waitForTreeWork(root) : service().waitForChildren(root)));
  };
`;
}
