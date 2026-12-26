import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dshSubagentControlsSource } from './dsh-subagent-controls.ts';
import { dshNativeStateSource } from './dsh-native-state-source.ts';
import { resolveDshDesktopLauncher } from './dsh-desktop.ts';
import { SWARM_UNATTENDED_DENY_MESSAGE } from './swarm-controls.ts';

export const dshNativePlanInstructions = 'Plan the work before implementation. While native plan mode is active, investigate with non-mutating operations and present the completed plan using exit_plan_mode for user review. Native plan mode and permission controls are independent; preserve the selected permissions.';

export interface DshControlModules {
  server: string;
  protocol: string;
  cordis?: string;
  deepseekAuth?: string;
  tokenMeter: string;
  compaction: string;
  llm?: string;
  nativeToolExecutor?: string;
  toolRegistryNative?: string;
  toolTodo?: string;
  sessionStore?: string;
  sessionDataPersisted?: string;
  nativeState?: {plan:string;permission:string;goal:string;goalDriver:string;goalCommand:string;goalTool:string};
  nativeStateVerified?: true;
  queryCommands?: { registry: string; compact: string };
  userQuestions?: { service: string; tool: string };
  subagents?: Array<{id:string;name:string;config?:Record<string,unknown>}>;
  nativePermissions?: { sandboxPolicy:string; approval:string; plugins:Array<{id:string;name:string}> };
}

function resolveNativePermissionModules(resolve: (id:string)=>string): DshControlModules['nativePermissions'] {
  try {
    const names = ['sandbox-policy','user-approval','fs-sandbox','tool-fs','sandbox-local','subprocess-local','shell-env',
      process.platform === 'win32' ? 'pwsh-sandbox' : 'bash-sandbox', process.platform === 'win32' ? 'tool-pwsh' : 'tool-bash'];
    const plugins = names.map(id => ({id:'native-'+id,name:pathToFileURL(resolve('@deepseek-ai/dsh-'+id)).href}));
    return {sandboxPolicy:resolve('@deepseek-ai/dsh-sandbox-policy'),approval:resolve('@deepseek-ai/dsh-user-approval'),plugins};
  } catch { return undefined; }
}

/** Resolve only from the selected installed CLI, never from the user's plugin profile. */
export function resolveDshControlModules(executable: string, args: string[] = []): DshControlModules | undefined {
  const anchors = [...args.filter(arg => path.isAbsolute(arg) && /\.[cm]?js$/i.test(arg)), executable];
  for (const anchor of anchors) {
    if (!path.isAbsolute(anchor)) continue;
    try {
      const require = createRequire(anchor);
      const sdk = (() => { try { return createRequire(require.resolve('@deepseek-ai/dsh-sdk-minimal')); } catch { return require; } })();
      const server = sdk.resolve('@deepseek-ai/dsh-sdk-jsonrpc-server');
      const serverRequire = createRequire(server);
      const resolve = (id: string) => { try { return require.resolve(id); } catch { return sdk.resolve(id); } };
      let cordis: string | undefined;
      try { cordis = serverRequire.resolve('@deepseek-ai/cordis'); }
      catch { try { cordis = resolve('@deepseek-ai/cordis'); } catch { /* Older SDKs fall back to ctx.root. */ } }
      let deepseekAuth: string | undefined;
      try { deepseekAuth = resolve('@deepseek-ai/dsh-deepseek-auth'); }
      catch { try { deepseekAuth = serverRequire.resolve('@deepseek-ai/dsh-deepseek-auth'); } catch { /* Older DSH versions omit dsh-deepseek-auth. */ } }
      let userQuestions: DshControlModules['userQuestions'];
      try {
        const tool = resolve('@deepseek-ai/dsh-tool-ask-user');
        userQuestions = { service: createRequire(tool).resolve('@deepseek-ai/dsh-user-questions'), tool };
      } catch { /* Older SDKs may omit the native question tool. */ }
      let subagents: DshControlModules['subagents'];
      let nativeToolExecutor: string | undefined;
      let nativeState: DshControlModules['nativeState'];
      try { nativeState = {plan:resolve('@deepseek-ai/dsh-plan-mode'),permission:resolve('@deepseek-ai/dsh-permission-presets'),
        goal:resolve('@deepseek-ai/dsh-goal'),goalDriver:resolve('@deepseek-ai/dsh-goal-round-driver'),
        goalCommand:resolve('@deepseek-ai/dsh-command-goal'),goalTool:resolve('@deepseek-ai/dsh-tool-goal')}; }
      catch { /* Old SDKs retain their existing mode and permission path. */ }
      let queryCommands: DshControlModules['queryCommands'];
      try { queryCommands = {registry:resolve('@deepseek-ai/dsh-commands'),compact:resolve('@deepseek-ai/dsh-command-compact')}; }
      catch { /* Older SDK installations retain direct manual-compaction controls. */ }
      try { nativeToolExecutor = resolve('@deepseek-ai/dsh-tool-executor-native'); }
      catch { /* Older SDKs select native execution through the tools mode. */ }
      let toolRegistryNative: string | undefined;
      try { toolRegistryNative = resolve('@deepseek-ai/dsh-tool-registry-native'); }
      catch { /* DSH <0.2.3-alpha.4 uses dsh-tool-executor-native or tools mode. */ }
      let toolTodo: string | undefined;
      try { toolTodo = resolve('@deepseek-ai/dsh-tool-todo'); }
      catch { /* Older DSH installations may omit the native todo tool plugin. */ }
      let sessionStore: string | undefined;
      try { sessionStore = resolve('@deepseek-ai/dsh-session-store'); }
      catch { /* DSH <0.2.3-alpha.4 provides ctx.sessions from dsh-session. */ }
      let sessionDataPersisted: string | undefined;
      try { sessionDataPersisted = resolve('@deepseek-ai/dsh-session-data-persisted'); }
      catch { /* DSH <0.2.3-alpha.4 does not split out session-data-persisted. */ }
      try {
        const plugin = (id:string, config?:Record<string,unknown>, entry=id) => ({id:'native-'+id,
          name:pathToFileURL(resolve('@deepseek-ai/dsh-'+entry)).href,...(config?{config}:{})});
        subagents = [plugin('session-query'),plugin('subagent'),plugin('subagent-spawn-in-process',{providerName:'spawn'}),
          plugin('subagent-fork-in-process',{providerName:'fork'}),plugin('tool-subagent-control'),
          plugin('tool-subagent',{provider:'spawn',toolName:'subagent'}),
          plugin('tool-subagent-fork',{provider:'fork',toolName:'subagent_fork'},'tool-subagent')];
      } catch { /* A partial plugin set cannot execute native delegation. */ }
      return {
        server,
        protocol: serverRequire.resolve('@deepseek-ai/dsh-sdk-protocol'),
        cordis,
        deepseekAuth,
        tokenMeter: require.resolve('@deepseek-ai/dsh-token-meter'),
        compaction: require.resolve('@deepseek-ai/dsh-compaction-basic'),
        llm: serverRequire.resolve('@deepseek-ai/dsh-llm'),
        userQuestions,
        nativeToolExecutor,
        toolRegistryNative,
        toolTodo,
        sessionStore,
        sessionDataPersisted,
        nativeState,
        queryCommands,
        subagents,
        nativePermissions: resolveNativePermissionModules(id => {try {return require.resolve(id);} catch {return sdk.resolve(id);}}),
      };
    } catch { /* An older/standalone CLI can still chat, without unsupported controls. */ }
  }
  return undefined;
}

export async function resolveDshRuntimeControlModules(
  executable: string,
  args: string[] = [],
  options?: { signal?: AbortSignal },
) {
  const desktop = await resolveDshDesktopLauncher(executable);
  if (!desktop) return resolveDshControlModules(executable, args);
  const { readDshDesktop } = await import('./dsh-desktop-reader.ts');
  return (await readDshDesktop(desktop, { kind: 'controls' }, options)) ?? undefined;
}

export const dshPlanInstructions = 'Planning mode is active for this turn. Investigate using read-only Crossnode tools, identify requirements, dependencies and risks, and return a concrete plan with validation steps. Do not modify files, run mutating commands, implement the plan, or treat conversational agreement as permission to execute. Remain in planning mode until the user changes the session mode in Crossnode. The Crossnode grant remains authoritative.';

/** Native manual compaction only. Loading this feature must not add automatic model calls. */
export function dshManualCompactionSource(module: string): string {
  return `import { BasicCompactionEngine } from ${JSON.stringify(pathToFileURL(module).href)};
export default class CrossnodeManualCompaction extends BasicCompactionEngine {
  async compactIfNeeded() { return null; }
}
`;
}

/**
 * A narrow SDK extension over the installed public server/transport classes.
 * Ordinary SDK requests retain the native implementation; no slash text or user plugins.
 */
export function dshControlsPluginSource(
  modules: DshControlModules,
  nativePermissions = false,
  options: { disableSubagents?: boolean; unattended?: boolean; subagentPolicy?: 'off' | 'balanced' | 'aggressive' } = {},
): string {
  if (nativePermissions && !modules.nativePermissions) throw new Error('DSH native permission modules are unavailable.');
  return `import { HarnessSdkJsonRpcServer } from ${JSON.stringify(pathToFileURL(modules.server).href)};
import { JsonRpcLineTransport } from ${JSON.stringify(pathToFileURL(modules.protocol).href)};
${modules.cordis ? `import { Context as CordisContext } from ${JSON.stringify(pathToFileURL(modules.cordis).href)};` : 'const CordisContext = undefined;'}
${modules.llm ? `import { createUserMessage } from ${JSON.stringify(pathToFileURL(modules.llm).href)};` : 'const createUserMessage = undefined;'}
${nativePermissions ? `import {setSandboxMode} from ${JSON.stringify(pathToFileURL(modules.nativePermissions!.sandboxPolicy).href)};
import {setApprovalPolicy} from ${JSON.stringify(pathToFileURL(modules.nativePermissions!.approval).href)};` : ''}
export const name = 'crossnode-session-controls';
export const inject = ['agents', 'workingDirectory', 'systemPrompt', 'compaction'];
export function apply(ctx, config = {}) {
  const rootFiber = (CordisContext?.root ? ctx[CordisContext.root] : ctx.root)?.fiber;
  const transport = new JsonRpcLineTransport(config.input ?? process.stdin, config.output ?? process.stdout);
  const toolCalls = new Map();
  const serverTransport = {
    notify: (method,params) => transport.notify(method,params),
    request: async (method,params,signal) => {
      const id=String(params?.sessionId), phase=method==='approval/request'?'waiting_approval':method==='user-question/ask'?'waiting_input':null;
      if(phase) childWaiting(id,phase,1);
      try {
        // Preserve the operation detail already captured from native tool/call;
        // the official approval envelope itself contains only its call identity.
        const toolCall=method==='approval/request'?toolCalls.get(id+':'+String(params?.callId)):undefined;
        return await transport.request(method,toolCall?{...params,crossnodeToolCall:toolCall}:params,signal);
      } finally {if(phase)childWaiting(id,phase,-1);}
    },
  };
  // Construct the public SDK server before fallback answerers. Cordis waterfall
  // middleware lets its native question/approval bridge consume a request once;
  // old SDKs simply have no such bridge and reach our existing answerer below.
  const server = new HarnessSdkJsonRpcServer(ctx, serverTransport, {maxTokensAsSuccess:false});
  const exit = config.exit ?? (code => process.exit(code));
  const lifetime = new AbortController();
  let active, mode = 'default', closing;
  let subagentPolicy = ${JSON.stringify(options.disableSubagents ? 'off' : (options.subagentPolicy ?? 'balanced'))};
  let subagentsDegradedReason = null;
  const isSubagentTool = name => name === 'subagent' || name === 'subagent_fork' || (typeof name === 'string' && name.startsWith('subagent_'));
  ctx.provide?.('crossnodeSubagentPolicy', {
    isBlocked: name => (subagentPolicy === 'off' || subagentsDegradedReason !== null || !supportedSubagents()) && isSubagentTool(name),
    reason: () => subagentsDegradedReason
      ? 'Native subagents are disabled in this DSH runtime because lifecycle controls (wait/interrupt) are unavailable; complete the task directly.'
      : undefined,
  });
${dshSubagentControlsSource()}
${modules.nativeState ? dshNativeStateSource(nativePermissions) : 'const stateCommands=false; function publishState(){};'}
  ${nativePermissions ? `let permissions;
  const applied = new Set();
  const ranks={'read-only':0,'workspace-write':1,'danger-full-access':2};
  ctx.provide('crossnodeNativePolicy',{allows: exec => {
    const session=exec.agent?.session,id=String(session?.id);
    if(!scopeActive || !applied.has(id) || !ownedSession(id) || !permissions) return false;
    const actual=ctx.get('sandboxPolicy')?.resolve({session}).mode, ceiling=stateCommands?nativeCeiling?.sandbox_mode:mode==='plan'?'read-only':permissions.sandbox_mode;
    return actual in ranks && ranks[actual]<=ranks[ceiling];
  }});
  ctx.on('session/event', (session,event) => {
    const id=String(session.id);
    if(event.type === 'turn/end') {applied.delete(id);return;}
    if(event.type === 'tool/call' && ownedSession(id)) toolCalls.set(id+':'+String(event.data.callId),{name:event.data.name,arguments:event.data.arguments});
  });
  // Session notifications run inside append publication. Policy setters append
  // their own durable events, so run them at the awaited execution boundary.
  // A notification listener failure is contained by DSH and cannot gate tools.
  ctx.on('agent/pre-step', async ({agent},next) => {
    const session=agent.session,id=String(session.id);
    // Register subagent children lazily if pre-step runs before subagent/start or subagent/catalog.
    if(id !== rootSessionId) childSession(session);
    if(!permissions || !ownedSession(id)) throw new Error('NATIVE_PERMISSION_SESSION_MISMATCH');
    if(applied.has(id)) return next();
    if(id===permissions.sessionId) scopeActive=true;
    const baseSandbox = !stateCommands && mode === 'plan' ? 'read-only' : permissions.sandbox_mode;
    const ceilingSandbox = stateCommands && nativeCeiling?.sandbox_mode && (nativeCeiling.sandbox_mode in ranks)
      ? nativeCeiling.sandbox_mode
      : baseSandbox;
    const sandbox = (baseSandbox in ranks) && (ceilingSandbox in ranks) && ranks[ceilingSandbox] < ranks[baseSandbox]
      ? ceilingSandbox
      : baseSandbox;
    const approval = !stateCommands && mode === 'plan' ? 'never' : permissions.approval_policy;
    if(id===permissions.sessionId && !stateCommands) {setSandboxMode(session,sandbox);setApprovalPolicy(session,approval);}
    else {
      // Native children already carry delegated policy, often narrower (never
      // approve escalation). Only clamp a wider sandbox, never widen a child.
      const actual=ctx.get('sandboxPolicy')?.resolve({session}).mode;
      if(!(actual in ranks) || ranks[actual]>ranks[sandbox]) setSandboxMode(session,sandbox);
    }
    applied.add(id);
    if(id===permissions.sessionId) transport.notify('crossnode/nativePermissionsApplied',{sessionId:id,provider:'dsh',permission_mode:sandbox,sandbox_mode:sandbox,approval_policy:approval,mode});
    return next();
  });
  ctx.on('approval/request', async request => {
    ${options.unattended ? `return 'rejected';\r\n    ` : ''}const id=String(request.agent.session.id);
    if(!permissions || !scopeActive || !ownedSession(id) || !stateCommands && mode === 'plan') return 'rejected';
    if(id!==rootSessionId && ctx.get('approval')?.overrideOf(request.agent.session)==='never') return 'rejected';
    childWaiting(id,'waiting_approval',1);
    try {
      const result = await transport.request('crossnode/nativeApproval',{sessionId:id,tool_name:request.toolName,
        input:{call_id:request.callId,reason:request.reason,tool_call:toolCalls.get(id+':'+String(request.callId))}},request.signal ?? lifetime.signal);
      return result?.behavior === 'allow' ? 'allowed-once' : 'rejected';
    } catch { return 'unavailable'; } finally {childWaiting(id,'waiting_approval',-1);}
  });` : ''}
  const sessions = new Set();
  let questionSequence = 0;
  ctx.on('user-questions/request', async request => {
    ${options.unattended ? `throw new Error(${JSON.stringify(SWARM_UNATTENDED_DENY_MESSAGE)});\r\n    ` : ''}const sessionId = request.agent?.session?.id;
    if (!sessionId || closing) throw new Error('No active Crossnode session can answer this question.');
    const requestId = 'question-' + (++questionSequence);
    const signal = request.signal ? AbortSignal.any([request.signal, lifetime.signal]) : lifetime.signal;
    const cancel = () => transport.notify('crossnode/userInputCancelled', {requestId, sessionId:String(sessionId)});
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, {once:true});
    childWaiting(String(sessionId),'waiting_input',1);
    try {
      return await transport.request('crossnode/userInput', {requestId, sessionId:String(sessionId), questions:request.questions}, signal);
    } finally { signal.removeEventListener('abort', cancel); childWaiting(String(sessionId),'waiting_input',-1); }
  });
  const promptIds = new Map(), steering = new Map();
  ctx.on('session/event', (session, event) => { if(event.type === 'turn/end') promptIds.delete(String(session.id)); });
  ctx.systemPrompt.section({ name:'crossnode:planning', order:90, interpolate:false,
    text:() => [!stateCommands && mode === 'plan' ? ${JSON.stringify(dshPlanInstructions)} : '',
      subagentsDegradedReason ? 'Native subagent tools are disabled in this DSH runtime because lifecycle controls (wait/interrupt) are unavailable; complete tasks directly without calling subagent or subagent_fork.' : ''].filter(Boolean).join('\\n\\n') });
  const stop = () => closing ??= (async () => {
    lifetime.abort();
    await Promise.allSettled([transport.flush()]);
    await Promise.allSettled([Promise.resolve().then(() => rootFiber?.dispose())]);
    exit(0);
  })();
  transport.onRequest(async (method, params) => {
    if (method === 'initialize') {
      await ctx.get('loader')?.await();
      const result = await server.handleRequest(method, params);
      const query = typeof server.query === 'function' && !!ctx.get('commands');
      const subagentLifecycleSupported = supportedSubagents();
      const subagentsEnabled = !${!!options.disableSubagents} && subagentLifecycleSupported;
      if (${nativePermissions && !!modules.subagents && !options.disableSubagents} && !subagentLifecycleSupported) {
        subagentPolicy = 'off';
        subagentsDegradedReason = 'DSH_SUBAGENT_LIFECYCLE_UNSUPPORTED';
      } else if (!subagentsEnabled) {
        subagentPolicy = 'off';
      }
      return {...result, capabilities:{...result.capabilities,sessionSteer:typeof createUserMessage === 'function'}, crossnodeControls:{version:1, query, query_compact:query && ${!!modules.queryCommands}, state_commands:stateCommands,goal:stateCommands,compact:typeof ctx.compaction?.compactNow === 'function', plan:true,native_permissions:${nativePermissions},subagents:subagentsEnabled,...(subagentsDegradedReason?{subagents_degraded_reason:subagentsDegradedReason}:{})}};
    }
    ${modules.nativeState ? `if(method==='crossnode/syncControls') return syncNativeControls(params);` : ''}
    ${nativePermissions ? `if(method === 'crossnode/setPermissions') {
      if(closing || active || !params || typeof params.sessionId!=='string' || !params.sessionId ||
        !['read-only','workspace-write','danger-full-access'].includes(params.sandbox_mode) || !['ask','never'].includes(params.approval_policy)) throw new Error('NATIVE_PERMISSION_INVALID');
      const agent=ctx.agents.get(params.sessionId);
      if(agent?.status==='running') throw new Error('NATIVE_PERMISSION_BUSY');
      applied.clear();
      rootSessionId=params.sessionId;
      permissions={sessionId:params.sessionId,sandbox_mode:params.sandbox_mode,approval_policy:params.approval_policy};
      return {sandbox_mode:permissions.sandbox_mode,approval_policy:permissions.approval_policy};
    }` : ''}
    if(method==='crossnode/stopSubagent') {
      const root=ctx.agents.get(rootSessionId);
      if(!scopeActive || !root || !supportedSubagents() || params?.sessionId!==rootSessionId || !children.has(params?.native_id)) throw new Error('SUBAGENT_UNAVAILABLE');
      const runState=childRuns.get(params.native_id);
      if(typeof params?.attempt_id==='string' && params.attempt_id && runState?.activeRunId && runState.activeRunId!==params.attempt_id) throw new Error('ATTEMPT_MISMATCH');
      service().interrupt(params.native_id,{kind:'ancestor',agent:root});
      return {accepted:true};
    }
    if(method==='crossnode/waitChildren') {
      if(params?.sessionId!==rootSessionId) throw new Error('SUBAGENT_SESSION_MISMATCH');
      await waitForSubagents();
      scopeActive=false;
      ${nativePermissions ? 'applied.clear();toolCalls.clear();' : ''}
      return {completed:true};
    }
    if (method === 'session/steer') {
      const rejected = reason => ({status:'rejected',reason});
      if(!params || typeof params.id !== 'string' || !params.id || params.id.length>200 || typeof params.text !== 'string' || !params.text.trim() || params.text.length>100000 || typeof params.sessionId !== 'string' || typeof params.expectedMessageId !== 'string' || Object.keys(params).some(k=>!['id','text','sessionId','expectedMessageId'].includes(k))) return rejected('INVALID_INPUT');
      const prior=steering.get(params.id), identity=JSON.stringify(params);
      if(prior) return prior.identity===identity ? prior.result : rejected('IDEMPOTENCY_CONFLICT');
      if(closing || active || typeof createUserMessage !== 'function') return rejected('NATIVE_STEERING_UNSUPPORTED');
      if(!sessions.has(params.sessionId)) return rejected('NO_ACTIVE_TURN');
      if(promptIds.get(params.sessionId)!==params.expectedMessageId) return rejected('TURN_MISMATCH');
      const agent=ctx.agents.get(params.sessionId);
      if(!agent || agent.status!=='running' || typeof agent.steer!=='function') return rejected('NO_ACTIVE_TURN');
      if(steering.size>=256) return rejected('INTERJECTION_LIMIT');
      // No async boundary between identity/status checks and native next-step admission.
      const message=createUserMessage({content:[{type:'text',text:params.text}],source:{kind:'user'}});
      agent.steer(message);
      const result={status:'accepted',messageId:message.id};
      steering.set(params.id,{identity,result});
      return result;
    }
    if (method === 'crossnode/setSubagentPolicy') {
      if (closing || active) throw new Error('CROSSNODE_CONTROL_BUSY');
      if (!params || !['off', 'balanced', 'aggressive'].includes(params.policy)) throw new Error('CROSSNODE_CONTROL_INVALID');
      subagentPolicy = (${!!options.disableSubagents} || subagentsDegradedReason !== null || !supportedSubagents()) ? 'off' : params.policy;
      return { policy: subagentPolicy };
    }
    if (method === 'crossnode/setMode' || method === 'crossnode/compact') {
      if (closing || active) throw new Error('CROSSNODE_CONTROL_BUSY');
      if (!params || typeof params.sessionId !== 'string' || !params.sessionId) throw new Error('CROSSNODE_CONTROL_INVALID');
      if (method === 'crossnode/setMode') {
        if (Object.keys(params).some(key => key !== 'sessionId' && key !== 'mode') || !['default','plan'].includes(params.mode)) throw new Error('CROSSNODE_CONTROL_INVALID');
        // This controlled runtime owns only one serial session; mode is set before every prompt.
        mode = params.mode;
        rootSessionId=params.sessionId;
        ctx.emit('system-prompt/change');
        return {mode};
      }
      if (Object.keys(params).some(key => key !== 'sessionId') || !sessions.has(params.sessionId)) throw new Error('CROSSNODE_CONTROL_UNKNOWN_SESSION');
      const agent = ctx.agents.get(params.sessionId);
      if (!agent || typeof agent.runMaintenance !== 'function' || typeof ctx.compaction?.compactNow !== 'function') throw new Error('CROSSNODE_COMPACT_UNSUPPORTED');
      const operation = Promise.resolve().then(() => ctx.compaction.compactNow(agent, lifetime.signal));
      active = operation;
      try {
        const result = await operation;
        if (lifetime.signal.aborted) throw new Error('CROSSNODE_CONTROL_CANCELLED');
        return {status:'completed', sessionId:params.sessionId, compacted:result !== null,
          ...(result ? {summary_seq:result.summarySeq, shadowed_count:result.shadowedSeqs.length} : {})};
      } finally { active = undefined; }
    }
    if (active && ['session/prompt','session/query','session/resume','session/fork'].includes(method)) throw new Error('CROSSNODE_CONTROL_BUSY');
    if(method==='session/prompt'||method==='session/query') {rootSessionId=params.sessionId;scopeActive=true;children.clear();childWaits.clear();}
    if(method==='session/query' && params?.contentBlocks?.length===1 && params.contentBlocks[0]?.text==='/compact') {
      const agent=ctx.agents.get(params.sessionId);
      const definition=agent && ctx.get('commands')?.find(agent,'compact');
      if(!sessions.has(params.sessionId) || !definition || definition.definitionId!=='@deepseek-ai/dsh-command-compact') throw new Error('CROSSNODE_COMPACT_UNSUPPORTED');
    }
    const result = await server.handleRequest(method, params);
    if(method==='session/query' && result?.kind==='command') publishState('command',result.execution?.commandId);
    if ((method === 'session/prompt' || method === 'session/query' && result?.kind === 'prompt') && typeof result?.messageId === 'string') promptIds.set(params.sessionId,result.messageId);
    if (['session/prompt','session/query','session/resume'].includes(method) && typeof params.sessionId === 'string') sessions.add(params.sessionId);
    if (method === 'session/fork' && typeof result?.sessionId === 'string') sessions.add(result.sessionId);
    if (method === 'shutdown') setImmediate(() => { void stop(); });
    return result;
  });
  ctx.effect(() => {
    transport.start();
    return async () => {
      lifetime.abort();
      if (active) await Promise.allSettled([active]);
      await server.shutdown();
      transport.close();
    };
  }, 'crossnode.sdk.controls');
}
`;
}
