/** Public SDK state services; the Host retains the UI intent baseline separately. */
export function dshNativeStateSource(nativePermissions: boolean): string { return `
  let lastIntent;
  let nativeCeiling;
  let legacyPlanPermissions = false;
  const stateCommands = !!ctx.get('planMode') && !!ctx.get('goals') && typeof server.query === 'function';
  const nativeSnapshot = (id) => {
    const agent=ctx.agents.get(id); if(!agent || !stateCommands) return;
    const plan=ctx.get('planMode').get(agent), active=plan.pending ?? plan.active;
    const snapshot={provider:'dsh',native_session_id:id,mode:active?'plan':'default',goal:ctx.get('goals').get(agent) ?? null};
    ${nativePermissions ? `const sandbox=ctx.get('sandboxPolicy').resolve({session:agent.session}).mode;
    const approval=ctx.get('approval').overrideOf(agent.session) ?? 'never';
    snapshot.native_controls={provider:'dsh',permission_mode:sandbox,sandbox_mode:sandbox,approval_policy:approval};
    snapshot.legacy_plan_permissions=legacyPlanPermissions;` : ''}
    return snapshot;
  };
  function publishState(source='native',commandId) {
    if(!lastIntent || !rootSessionId) return;
    const snapshot=nativeSnapshot(rootSessionId); if(!snapshot) return;
    mode=snapshot.mode;
    ${nativePermissions ? `if(snapshot.native_controls) permissions={sessionId:rootSessionId,...snapshot.native_controls};` : ''}
    transport.notify('crossnode/nativeControlState',{...snapshot,intent:{...lastIntent,${nativePermissions ? 'legacy_plan_permissions:legacyPlanPermissions' : ''}},source,...(commandId?{command_id:commandId}:{})});
  }
  ctx.on('session/event',(session,event)=>{
    if(String(session.id)===rootSessionId && event.type==='permission/preset') legacyPlanPermissions=false;
    if(String(session.id)===rootSessionId && ['plan/mode','sandbox/mode','approval/policy','permission/preset','goal/change'].includes(event.type))
      queueMicrotask(()=>publishState());
  });
  ctx.on('goal/activation-changed',event=>{if(String(event.sessionId)===rootSessionId)queueMicrotask(()=>publishState());});
  const syncNativeControls = async params => {
    if(!stateCommands || !params || typeof params.sessionId!=='string' || !['default','plan'].includes(params.intent?.mode)) throw new Error('NATIVE_CONTROL_INVALID');
    rootSessionId=params.sessionId;
    await server.handleRequest('session/working-directory/get',{sessionId:rootSessionId});
    sessions.add(rootSessionId);
    const agent=ctx.agents.get(rootSessionId), desired=params.intent, previous=params.previous;
    if(!previous || previous.mode!==desired.mode) ctx.get('planMode').set(agent,desired.mode==='plan');
    ${nativePermissions ? `const policy=value=>value ? {sandbox_mode:value.sandbox_mode ?? value.permission_mode,approval_policy:value.approval_policy ?? ((value.sandbox_mode ?? value.permission_mode)==='danger-full-access'?'never':'ask')} : null;
    const selected=params.legacyMode && (desired.mode==='plan'||previous?.mode==='plan') ? policy(params.ceiling) : policy(desired.native_controls), prior=policy(previous?.native_controls);
    nativeCeiling=policy(params.ceiling);
    if(!nativeCeiling || !['read-only','workspace-write','danger-full-access'].includes(nativeCeiling.sandbox_mode)||!['ask','never'].includes(nativeCeiling.approval_policy))throw new Error('NATIVE_PERMISSION_INVALID');
    const actualBefore={sandbox_mode:ctx.get('sandboxPolicy').resolve({session:agent.session}).mode,approval_policy:ctx.get('approval').overrideOf(agent.session) ?? 'never'};
    legacyPlanPermissions=!!params.legacyMode && desired.mode==='plan' && JSON.stringify(selected)!==JSON.stringify(policy(desired.native_controls)) &&
      (legacyPlanPermissions || previous?.legacy_plan_permissions===true || JSON.stringify(selected)!==JSON.stringify(actualBefore));
    if(selected && (!previous || JSON.stringify(selected)!==JSON.stringify(prior) || params.legacyMode && previous?.mode!==desired.mode)) {
      if(!['read-only','workspace-write','danger-full-access'].includes(selected.sandbox_mode)||!['ask','never'].includes(selected.approval_policy))throw new Error('NATIVE_PERMISSION_INVALID');
      setSandboxMode(agent.session,selected.sandbox_mode);setApprovalPolicy(agent.session,selected.approval_policy);
    }
    applied.clear();` : ''}
    lastIntent=desired;
    publishState(params.source==='restore'?'restore':'native');
    return nativeSnapshot(rootSessionId);
  };
`; }
