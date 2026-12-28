import { t as agentT, useLocale } from './lib-i18n.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { forgetIntent, newId, toApiError, type ApiError } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { ago } from './lib-format.ts';
import {
  POLL_MS,
  TERMINAL,
  activeOnboarding,
  configDiff,
  realApi,
  recoverySearchDirectories,
  sameServer,
  stateLabel,
  type DiffRow,
  type HostIdentity,
  type OnboardingApi,
  type OnboardingMeta,
  type OnboardingRecord,
  type StartParams,
} from './lib-onboarding.ts';
import { toast } from './lib-store.ts';
import { examplePaths, useLocalPlatform } from './lib-platform-paths.ts';
import type { NodeRecord, PresenceState } from './lib-types.ts';
import { SCENARIOS, createSimulator, type Scenario } from './onboarding-sim.ts';
import { Pebble } from './ui-avatar.tsx';
import { Segmented, Steps } from './ui-forms.tsx';
import { Button, Dialog, Field, Notice, Pill } from './ui-kit.tsx';
import {
  DetectingStage,
  DiffStage,
  DoneStage,
  EndStage,
  ExecutionUserStage,
  FinishingStage,
  IdentityStage,
  NodePicker,
  OnbError,
  PlanStage,
  PreparingStage,
  Trail,
  type NodeInfo,
} from './view-onboarding-stages.tsx';

/* ---------- form ---------- */

interface Form {
  remotePlatform: 'linux' | 'windows';
  name: string;
  host: string;
  port: string;
  username: string;
  method: 'password' | 'key';
  password: string;
  keyFile: string;
  passphrase: string;
  remember: boolean;
  executionUser: string;
  searchDirs: string;
}

const HOST = /^[a-zA-Z0-9][a-zA-Z0-9.:-]{0,252}$/;
const USER = /^[a-zA-Z_][a-zA-Z0-9_-]{0,50}$/;
const REMOTE = /^\/[a-zA-Z0-9_./-]+$/;

function initialForm(resume: OnboardingMeta | null | undefined, preview: boolean, remember: boolean): Form {
  return {
    remotePlatform: 'linux',
    name: resume?.name ?? '',
    host: resume?.host ?? (preview ? 'demo.example' : ''),
    port: String(resume?.port ?? 22),
    username: resume?.username ?? (preview ? 'dev' : ''),
    method: 'password',
    password: '',
    keyFile: '',
    passphrase: '',
    remember,
    executionUser: '',
    searchDirs: '',
  };
}

const dirLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

function formProblems(form: Form, secretOptional: boolean) {
  const out: string[] = [];
  if (form.name.length > 100) out.push(agentT("名称最多 100 字", "Name may contain up to 100 characters"));
  if (!HOST.test(form.host.trim())) out.push(agentT("请填写服务器的 IP 或域名", "Enter the server IP address or hostname"));
  const port = Number(form.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) out.push(agentT("端口是 1–65535 的整数，通常是 22", "Port must be an integer from 1–65535, usually 22"));
  if (!(form.remotePlatform === 'windows' ? /^[^/\x00-\x1f]{1,256}$/ : USER).test(form.username.trim())) out.push(agentT("请填写 SSH 用户名", "Enter the SSH username"));
  if (form.method === 'password' && !form.password && !secretOptional) out.push(agentT("请输入登录密码", "Enter the login password"));
  if (form.method === 'key' && !form.keyFile.trim()) out.push(agentT("请填写私钥文件在这台电脑上的路径", "Enter the private key path on this computer"));
  if (form.executionUser.trim() && !USER.test(form.executionUser.trim())) out.push(agentT("执行用户格式不对", "Invalid execution username"));
  const dirs = dirLines(form.searchDirs);
  if (dirs.length > 8) out.push(agentT("额外检测目录最多 8 个", "At most 8 additional directories"));
  if (dirs.some((d) => form.remotePlatform === 'windows'
    ? !/^[A-Za-z]:\/(?:[^<>:"\\|?*\x00-\x1f/]+\/)*[^<>:"\\|?*\x00-\x1f/]+$/.test(d.replaceAll('\\', '/')) || d.split(/[\\/]/).some(part => part === '.' || part === '..' || /[ .]$/.test(part)) || d.length > 1024
    : !REMOTE.test(d) || d.split('/').includes('..') || d.endsWith('/'))) out.push(agentT("额外检测目录须是服务器上的绝对路径", "Additional directories must be absolute server paths"));
  return out;
}

/* ---------- small hooks ---------- */

type Attempt<T> = { ok: true; value: T } | { ok: false; error: ApiError };

function useStep() {
  useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useCallback(async <T,>(key: string, work: () => Promise<T>): Promise<Attempt<T>> => {
    setBusy(key);
    setError(null);
    try {
      return { ok: true, value: await work() };
    } catch (caught) {
      const failure = toApiError(caught, null, true);
      setError(failure);
      return { ok: false, error: failure };
    } finally {
      setBusy(null);
    }
  }, []);
  const clear = useCallback(() => setError(null), []);
  return { busy, error, run, clear };
}

type Phase = 'form' | 'probing' | 'identity' | 'starting' | 'session' | 'lost';
type Fin =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'select'; nodes: NodeRecord[] }
  | { kind: 'diff'; node: NodeRecord; rows: DiffRow[] }
  | { kind: 'unsure' }
  | { kind: 'conflict' };

const PEBBLE: Record<string, PresenceState> = {
  form: 'standby',
  probing: 'starting',
  identity: 'waiting_approval',
  starting: 'working',
  connecting: 'working',
  choosing_user:'waiting_approval',
  detecting: 'working',
  needs_setup: 'waiting_approval',
  preparing: 'working',
  ready: 'working',
  registered: 'completed',
  failed: 'failed',
  unknown: 'unknown',
  cancelled: 'cancelled',
  lost: 'unknown',
};

/* ---------- wizard ---------- */

export interface WizardProps {
  api: OnboardingApi;
  resume?: OnboardingMeta | null;
  /** features.node_auto_environment_setup: true / false / null (old backend never declared it) */
  setupAvailable: boolean | null;
  savedSupported: boolean;
  previewBar?: ReactNode;
  onClose: () => void;
  onChanged: () => void;
  onOpenAgents: () => void;
  onAdvanced: () => void;
}

export function OnboardingWizard(props: WizardProps) {
  useLocale();
  const { api, setupAvailable, savedSupported } = props;
  const preview = api.simulated;
  const [form, setForm] = useState<Form>(() => initialForm(props.resume, preview, savedSupported));
  const [phase, setPhase] = useState<Phase>(props.resume ? 'session' : 'form');
  const [probe, setProbe] = useState<HostIdentity | null>(null);
  const [ack, setAck] = useState(false);
  const [rec, setRec] = useState<OnboardingRecord | null>(null);
  const [fin, setFin] = useState<Fin>({ kind: 'idle' });
  const [pick, setPick] = useState<string | null>(null);
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  const [pollFails, setPollFails] = useState(0);
  const [tick, setTick] = useState(0);
  const [startUncertain, setStartUncertain] = useState<{ requestId: string | null } | null>(null);
  const [useSaved, setUseSaved] = useState(true);
  const [credTick, setCredTick] = useState(0);
  const [executionChoice,setExecutionChoice]=useState('');
  const [changingUser,setChangingUser]=useState(false);
  const choiceFor=useRef<string|null>(null);
  const readGeneration=useRef(0);
  const idRef = useRef(props.resume?.id ?? newId('onb'));
  const authRef = useRef({ remember: false, usedSaved: false });
  const confirmsRef = useRef({ identity: false, change: false });
  const finishedFor = useRef<string | null>(null);
  const step = useStep();

  /** The unfinished-onboarding reminder is for the real backend only; a simulation never writes it. */
  const setReminder = (value: OnboardingMeta | null) => {
    if (!preview) activeOnboarding.set(value);
  };

  const nodes = useResource('onb-nodes:' + (preview ? 'sim' : 'real') + ':' + credTick, (signal) => api.nodes(signal));
  const typedHost = form.host.trim().toLowerCase();
  const matched = useMemo(() => {
    const list = nodes.data ?? [];
    return list.filter((n) => n.host.toLowerCase() === typedHost && n.port === Number(form.port) && n.username === form.username.trim());
  }, [nodes.data, typedHost, form.port, form.username]);
  const sole = matched.length === 1 ? matched[0] : null;
  const soleKey = sole && (sole.authentication === 'private_key_reference') === (form.method === 'key') ? sole : null;
  const cred = useResource(soleKey && savedSupported ? 'onb-cred:' + soleKey.id + ':' + soleKey.revision + ':' + credTick : null, (signal) => api.credentialStatus(soleKey!.id, signal));
  const savedUsable = Boolean(soleKey && savedSupported && cred.data?.available && cred.data.saved);
  const usingSaved = savedUsable && useSaved;
  const problems = formProblems(form, usingSaved);

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const state = rec?.state;
  const choosingUser=phase==='session'&&!!rec&&(state==='choosing_user'||changingUser);

  useEffect(()=>{
    if(rec?.state!=='choosing_user'||choiceFor.current===rec.id)return;
    choiceFor.current=rec.id;
    const preferred=rec.recommended_execution_user;
    const available=rec.execution_users??[];
    const canCreate=rec.can_create_execution_user&&!available.some(user=>user.username==='crossnode');
    setExecutionChoice(preferred&&available.some(user=>user.username===preferred&&user.selectable)?preferred:
      preferred==='crossnode'&&canCreate?'create:crossnode':
      available.find(user=>user.selectable&&user.kind==='regular')?.username??
      (canCreate?'create:crossnode':available.find(user=>user.selectable)?.username??''));
  },[rec]);

  const accept = (r: OnboardingRecord) => {
    setRec(r);
    if (r.state === 'registered' || r.state === 'failed' || r.state === 'cancelled') setReminder(null);
    else setReminder({ id: r.id, host: r.host, port: r.port, username: r.username, name: r.name, at: r.created_at });
    if (r.state === 'registered') props.onChanged();
  };

  /* ----- polling: always the original record by ID, never a second start ----- */
  useEffect(() => {
    if (phase !== 'session') return;
    if (rec && TERMINAL.has(rec.state)) return;
    const ms = rec ? (POLL_MS[rec.state] ?? 3000) : 0;
    const controller = new AbortController();
    const generation=readGeneration.current;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const next = await api.get(idRef.current, controller.signal);
        if (cancelled||generation!==readGeneration.current) return;
        setPollFails(0);
        setRec((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        if (TERMINAL.has(next.state)) accept(next);
      } catch (caught) {
        if (cancelled||generation!==readGeneration.current) return;
        if (toApiError(caught).code === 'NOT_FOUND') {
          setPhase('lost');
          return;
        }
        setPollFails((n) => n + 1);
      }
      if (!cancelled) setTick((n) => n + 1);
    }, ms);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, rec?.state, tick, api]);

  const reread = async (): Promise<OnboardingRecord | null> => {
    try {
      const next = await api.get(idRef.current);
      accept(next);
      return next;
    } catch (caught) {
      if (toApiError(caught).code === 'NOT_FOUND') setPhase('lost');
      return null;
    }
  };

  /* ----- 1. read the server identity, 2. start ----- */
  const begin = async (p: HostIdentity, confirms: { identity: boolean; change: boolean }) => {
    confirmsRef.current = confirms;
    const hasSecret = form.method === 'password' ? Boolean(form.password) : Boolean(form.passphrase);
    const executionUser = form.executionUser.trim();
    const params: StartParams = {
      id: idRef.current,
      host_probe_id: p.id,
      confirmed_fingerprint: p.fingerprint,
      confirm_host_identity: confirms.identity,
      confirm_host_key_change: confirms.change,
      ...(form.remotePlatform === 'windows' ? { remote_platform: 'windows' as const } : {}),
      ...(form.name.trim() ? { name: form.name.trim() } : {}),
      username: form.username.trim(),
      ...(form.remotePlatform==='linux'&&api.selectUser?{choose_execution_user:true}:{}),
      ...(executionUser ? { execution_user: executionUser } : {}),
      ...(form.method === 'key' ? { private_key_file: form.keyFile.trim() } : {}),
      credentials: form.method === 'password' ? (form.password ? { password: form.password } : {}) : form.passphrase ? { passphrase: form.passphrase } : {},
      remember_credentials: savedSupported && form.remember && hasSecret,
      // Typed secrets always win on the backend; this only matters when nothing was typed.
      use_saved_credentials: !hasSecret && useSaved,
      search_directories: dirLines(form.searchDirs).map(d => form.remotePlatform === 'windows' ? d.replaceAll('\\', '/') : d),
    };
    authRef.current = { remember: params.remember_credentials === true, usedSaved: usingSaved && !hasSecret };
    setPhase('starting');
    const result = await step.run('start', () => api.start(params, agentT("接入服务器 ", "Add server") + p.host));
    if (result.ok) {
      setStartUncertain(null);
      set({ password: '', passphrase: '' });
      accept(result.value);
      setPhase('session');
      return;
    }
    if (result.error.uncertain) {
      // The start may have been accepted. Ask the original record; never begin a second one.
      setStartUncertain({ requestId: result.error.requestId });
      return;
    }
    // Definitively rejected: nothing exists under this ID, and a fresh ID avoids stale conflicts.
    idRef.current = newId('onb');
    setPhase(p.trust === 'known' && !p.revoked ? 'form' : 'identity');
  };

  const reconcileStart = async () => {
    const outcome = await step.run('reconcile', () => api.get(idRef.current));
    if (outcome.ok) {
      if (startUncertain?.requestId) forgetIntent(startUncertain.requestId);
      setStartUncertain(null);
      set({ password: '', passphrase: '' });
      accept(outcome.value);
      setPhase('session');
      return;
    }
    if (outcome.error.code === 'NOT_FOUND') {
      // The backend never saw it. The same ID is still the right one to submit again.
      if (startUncertain?.requestId) forgetIntent(startUncertain.requestId);
      setStartUncertain({ requestId: null });
      step.clear();
    }
  };

  const submitForm = async () => {
    if (problems.length || step.busy) return;
    setAck(false);
    setPlanNotice(null);
    setPhase('probing');
    const res = await step.run('probe', () => api.hostKey(form.host.trim(), Number(form.port)));
    if (!res.ok) {
      setPhase('form');
      return;
    }
    setProbe(res.value);
    if (res.value.revoked || res.value.trust !== 'known') {
      setPhase('identity');
      return;
    }
    await begin(res.value, { identity: false, change: false });
  };

  /* ----- prepare ----- */
  const selectUser=async()=>{
    if(!rec||!api.selectUser||!executionChoice||step.busy)return;
    readGeneration.current++;
    const name=executionChoice==='create:crossnode'?'crossnode':executionChoice;
    const outcome=await step.run('select-user',()=>api.selectUser!({id:rec.id,username:name,...(executionChoice==='create:crossnode'?{create:true}:{})},agentT('选择执行用户 ','Choose execution user ')+name));
    if(outcome.ok){
      setChangingUser(false);set({executionUser:name});finishedFor.current=null;
      setFin({kind:'idle'});accept(outcome.value);
    }else if(outcome.error.uncertain){
      const fresh=await reread();
      if(fresh&&fresh.state!=='choosing_user'&&fresh.execution_user===name&&!!fresh.execution_user_setup===(executionChoice==='create:crossnode')){
        setChangingUser(false);finishedFor.current=null;step.clear();
        if(outcome.error.requestId)forgetIntent(outcome.error.requestId);
      }
    }
    setTick(n=>n+1);
  };
  const changeExecutionUser=()=>{
    if(!rec||step.busy||rec.remote_changes_started||!api.selectUser)return;
    setExecutionChoice(rec.execution_user_setup?'create:crossnode':rec.execution_user);
    setChangingUser(true);step.clear();
  };
  const runPrepare = async () => {
    const r = rec;
    if (!r?.plan || !r.plan_hash) return;
    setPlanNotice(null);
    const outcome = await step.run('prepare', () =>
      api.prepare(
        { id: r.id, expected_plan_hash: r.plan_hash!, confirm_remote_changes: true, install_node: r.plan!.requires_node },
        (r.plan!.action === 'update_runtime' ? agentT('检查并更新 CNS 组件 ', 'Check and update CNS components ') : agentT("初始化服务器 ", "Initialize server")) + r.name,
      ),
    );
    if (outcome.ok) {
      accept(outcome.value);
      return;
    }
    const failure = outcome.error;
    if (failure.uncertain && failure.requestId) forgetIntent(failure.requestId);
    // A changed plan, a lost response or an expired session all mean: read the original record first.
    const fresh = await reread();
    if (failure.code === 'VERSION_CONFLICT' && fresh) {
      step.clear();
      setPlanNotice(agentT("安装计划在你确认之后发生了变化。下面是最新的计划（摘要 ", "The installation plan changed after confirmation. The latest plan (digest") + (fresh.plan_hash ?? '').slice(7, 15) + agentT("），请重新确认。之前的确认没有生效。", ") requires confirmation again. Previous confirmation was not applied."));
    } else if (failure.uncertain && fresh?.state === 'preparing') step.clear();
  };

  /* ----- finish: reuse or register, with a difference check for known nodes ----- */
  const runFinish = async (r: OnboardingRecord, choice: { existing?: string; update?: boolean; expectedRevision?: number } = {}) => {
    if (!r.plan_hash || !r.configuration) return;
    setFin({ kind: 'working' });
    step.clear();
    let list: NodeRecord[];
    try {
      list = await api.nodes();
    } catch {
      // Without the current node list we cannot show a difference; do not guess.
      setFin({ kind: 'unsure' });
      return;
    }
    const cfg = r.configuration;
    const matches = list.filter((n) => sameServer(n, cfg));
    if (matches.length > 1 && !choice.existing) {
      setPick(null);
      setFin({ kind: 'select', nodes: matches });
      return;
    }
    const target = choice.existing ? matches.find((n) => n.id === choice.existing) : matches[0];
    if (choice.existing && !target) {
      setFin({ kind: 'conflict' });
      return;
    }
    // A click confirms the revision that was shown, not an unseen revision fetched afterward.
    if (target && choice.update && target.revision !== choice.expectedRevision) {
      setFin({ kind: 'diff', node: target, rows: configDiff(cfg, target) });
      return;
    }
    if (target && !choice.update) {
      const rows = configDiff(cfg, target);
      if (rows.length) {
        setFin({ kind: 'diff', node: target, rows });
        return;
      }
    }
    const outcome = await step.run('finish', () =>
      api.finish(
        {
          id: r.id,
          expected_plan_hash: r.plan_hash!,
          ...(target ? { existing_node_id: target.id } : {}),
          ...(target && choice.update ? { expected_revision: target.revision, update_existing: true } : {}),
        },
        agentT("登记节点 ", "Register node") + r.name,
      ),
    );
    if (outcome.ok) {
      setFin({ kind: 'idle' });
      accept(outcome.value);
      return;
    }
    const failure = outcome.error;
    if (failure.code === 'NODE_UPDATE_CONFIRMATION_REQUIRED' && target) {
      step.clear();
      setFin({ kind: 'diff', node: target, rows: configDiff(cfg, target) });
      return;
    }
    if (failure.code === 'NODE_SELECTION_REQUIRED') {
      step.clear();
      setPick(null);
      setFin({ kind: 'select', nodes: matches });
      return;
    }
    if (failure.uncertain && failure.requestId) forgetIntent(failure.requestId);
    const fresh = await reread();
    if (fresh?.state === 'registered') {
      step.clear();
      setFin({ kind: 'idle' });
      return;
    }
    if (failure.code === 'VERSION_CONFLICT') {
      setFin({ kind: 'conflict' });
      return;
    }
    setFin({ kind: 'unsure' });
  };

  // Registration conflicts do not invalidate a verified runtime or require a second installation.
  const continueFinish = async () => {
    if (step.busy) return;
    setFin({ kind: 'working' });
    const fresh = await reread();
    if (fresh?.state === 'ready') await runFinish(fresh);
    else if (!fresh) setFin({ kind: 'unsure' });
  };

  // ready → register and connect without another click (compatible installs and fresh setups alike)
  useEffect(() => {
    if (changingUser||phase !== 'session' || rec?.state !== 'ready' || !rec.plan_hash || fin.kind !== 'idle') return;
    const key = rec.id + ':' + rec.plan_hash;
    if (finishedFor.current === key) return;
    finishedFor.current = key;
    void runFinish(rec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, rec?.state, rec?.plan_hash, fin.kind,changingUser]);

  const runCancel = async () => {
    const outcome = await step.run('cancel', () => api.cancel(idRef.current, agentT("取消接入 ", "Cancel setup") + (rec?.name ?? '')));
    if (outcome.ok) accept(outcome.value);
    else {
      if (outcome.error.uncertain && outcome.error.requestId) forgetIntent(outcome.error.requestId);
      await reread();
    }
  };

  /** Back to the form with a fresh ID. Non-secret fields stay; secrets were already cleared. */
  const restart = () => {
    setForm(previous => ({ ...previous, remotePlatform: rec?.remote_platform ?? previous.remotePlatform,
      searchDirs: recoverySearchDirectories(rec, previous.searchDirs) }));
    idRef.current = newId('onb');
    finishedFor.current = null;
    choiceFor.current=null;readGeneration.current++;setChangingUser(false);setExecutionChoice('');
    setRec(null);
    setProbe(null);
    setAck(false);
    setFin({ kind: 'idle' });
    setStartUncertain(null);
    setPlanNotice(null);
    setPollFails(0);
    step.clear();
    setReminder(null);
    setPhase('form');
  };

  const close = () => {
    if (rec && (rec.state === 'registered' || rec.state === 'failed' || rec.state === 'cancelled')) setReminder(null);
    else if (rec && !TERMINAL.has(rec.state) && !preview) toast(agentT("接入仍在进行，可在「节点」页继续查看", "Setup continues. Follow its progress in Nodes."), 'info');
    props.onClose();
  };

  /* ----- what to show ----- */
  const live = choosingUser?'choosing_user':phase === 'session' && rec ? rec.state : phase;
  const stepIndex =
    phase === 'form' ? 0 : phase === 'probing' || phase === 'identity' || phase==='starting'||state==='connecting' ? 1 : choosingUser?2:state==='detecting'?3:state==='registered'?5:state==='needs_setup'||state==='preparing'||state==='ready'?4:3;
  const reuse = rec?.plan?.action === 'reuse';
  const updateRuntime = rec?.plan?.action === 'update_runtime';
  const nodeBlocked = Boolean(rec?.plan?.requires_node && !rec.plan.can_install_node);
  const existingNames = (nodes.data ?? []).filter((n) => probe?.existing_node_ids.includes(n.id)).map((n) => n.name);
  const submitIdentity = () => {
    if (!probe || !ack || probe.revoked) return;
    void begin(probe, { identity: true, change: probe.trust === 'changed' });
  };

  const subtitle: Record<string, string> = {
    form: agentT("只需填写你已经知道的信息。软件会自己识别服务器身份、检查是否已经装好 Crossnode，需要初始化时再征求你同意。", "Enter the details you know. Crossnode checks identity and existing installations, then asks before initialization."),
    probing: agentT("正在读取服务器身份… 此时不会发送密码。", "Reading server identity… No password is sent yet."),
    identity: agentT("先确认连接的是不是你的服务器，再使用登录信息。", "Verify the server identity before using login credentials."),
    starting: agentT("正在提交并登录…", "Submitting and signing in…"),
    connecting: agentT("正在登录服务器…", "Signing in to server…"),
    choosing_user:agentT('登录成功。选择后续运行 CNS 和 Agent 的用户。','Signed in. Choose the user that will run CNS and Agents.'),
    detecting: agentT("正在检查服务器上已有的环境…", "Checking the existing server environment…"),
    needs_setup: updateRuntime ? agentT('已找到现有 CNS。确认后检查并更新组件，保留现有目录。', 'Existing CNS found. Confirm to check and update components, retaining existing directories.') : agentT("检查完成。请看一眼软件打算做什么，再决定是否初始化。", "Check complete. Review the plan before initializing."),
    preparing: updateRuntime ? agentT('正在检查并更新 CNS 组件。', 'Checking and updating CNS components.') : agentT("软件正在替你初始化服务器。", "Initializing the server for you."),
    ready: agentT("环境已经就绪，正在登记并连接。", "Environment ready. Registering and connecting."),
    registered: agentT("节点已登记。下面是四项各自独立的结果。", "Node registered. Four independent results are shown below."),
    failed: agentT("这次没有完成。", "Setup did not complete."),
    unknown: agentT("结果未确认，请先重新检查。", "Outcome unconfirmed. Check again first."),
    cancelled: agentT("这次接入已取消。", "Setup cancelled."),
    lost: agentT("后端找不到这次接入的记录。", "The backend cannot find this setup record."),
  };
  // While registration waits for you, the subtitle must not claim it is already happening.
  const waiting =
    rec?.state === 'ready'
      ? fin.kind === 'diff'
        ? agentT("本机已经登记过这台服务器。请确认是否更新原节点。", "This server is registered. Confirm updating the existing node.")
        : fin.kind === 'select'
          ? agentT("本机有多个相同的节点，请选择复用哪一个。", "Multiple matching nodes exist. Choose one to reuse.")
          : fin.kind === 'unsure'
            ? agentT("登记的结果还没有确认。", "Registration outcome is unconfirmed.")
            : fin.kind === 'conflict'
              ? agentT("环境已就绪，登记信息需要更新。", "Environment ready. Refresh the registration details.")
              : null
      : null;

  const body = (() => {
    if (phase === 'form')
      return (
        <FormStage
          form={form}
          set={set}
          error={step.error}
          nodes={matched}
          savedCard={
            soleKey && savedUsable ? (
              <SavedCard
                api={api}
                node={soleKey}
                active={useSaved}
                updated={cred.data?.updated_at ?? null}
                onToggle={setUseSaved}
                onForgotten={() => setCredTick((n) => n + 1)}
                usesKey={form.method === 'key'}
              />
            ) : null
          }
          savedSupported={savedSupported}
          credLoading={Boolean(soleKey && savedSupported && cred.loading && !cred.data)}
          secretOptional={usingSaved}
        />
      );
    if (phase === 'probing') return <ProbeStage />;
    if (phase === 'identity' && probe)
      return (
        <div className="ob-stack">
          <OnbError error={step.error} />
          <IdentityStage probe={probe} ack={ack} onAck={setAck} existingNames={existingNames} />
        </div>
      );
    if (phase === 'starting')
      return (
        <div className="ob-stack">
          {startUncertain ? (
            <>
              <Notice tone="unknown" title={agentT("没有收到确认，接入可能已经被受理", "No acknowledgement; setup may have been accepted")}>{agentT("软件不会另起一次接入。它会先按原编号", "No new setup is started. The original request ID")}<span className="mono">{idRef.current.slice(0, 12)}</span>{agentT("查询原来的记录。", " is used to query its record.")}</Notice>
              <OnbError error={step.error} />
              {startUncertain.requestId === null ? (
                <Notice tone="muted" title={agentT("后端没有这个编号的记录", "No backend record for this request ID")}>{agentT("原请求没有到达后端，可以用同一个编号安全地再提交一次。", "The request did not reach the backend. Resubmit safely with the same ID.")}</Notice>
              ) : null}
            </>
          ) : (
            <Trail
              label={agentT("提交进度", "Submission progress")}
              items={[
                { label: agentT("提交接入请求", "Submit setup request"), state: 'now', note: form.username + '@' + form.host + ':' + form.port },
                { label: agentT("核对服务器身份并登录", "Verify server identity and sign in"), state: 'next' },
                { label: agentT("检查系统和已有安装", "Check system and existing installations"), state: 'next' },
              ]}
            />
          )}
        </div>
      );
    if (phase === 'lost')
      return (
        <div className="ob-stack">
          <Notice tone="muted" title={agentT("没有找到这次接入的记录", "Setup record not found")}>{agentT("可能是后端被重装或记录已被清理。如果上次已经初始化过，重新检查会把已有的安装识别出来，不会重复安装。", "The backend may have been reinstalled or records removed. Checking again recognizes prior installations without duplicating them.")}</Notice>
        </div>
      );
    if (!rec)
      return (
        <div className="ob-stack" aria-busy="true">
          <Trail label={agentT("读取", "Read")} items={[{ label: agentT("按原编号读取这次接入的记录", "Read setup using the original ID"), state: 'now', note: idRef.current }]} />
        </div>
      );
    if(choosingUser)return <div className="ob-stack"><OnbError error={step.error}/><ExecutionUserStage rec={rec} value={executionChoice} onChange={setExecutionChoice} disabled={!!step.busy}/></div>;
    const note =
      pollFails >= 2 ? (
        <Notice tone="unknown" title={agentT("暂时读不到进度", "Progress temporarily unavailable")}>{agentT("连续", "Consecutive")}{pollFails}{agentT("次读取失败。初始化可能仍在进行；软件会继续按原编号查询，不会另起安装。", " failed reads. Initialization may continue; the original ID is queried without starting another installation.")}</Notice>
      ) : null;
    switch (rec.state) {
      case 'connecting':
      case 'detecting':
        return (
          <div className="ob-stack">
            {note}
            <DetectingStage rec={rec} />
          </div>
        );
      case 'needs_setup':
        return (
          <div className="ob-stack">
            {planNotice ? (
              <Notice tone="wait" title={agentT("计划已变化", "Plan changed")}>
                {planNotice}
              </Notice>
            ) : null}
            <OnbError error={step.error} />
            <PlanStage rec={rec} setupAvailable={setupAvailable} />
          </div>
        );
      case 'preparing':
        return (
          <div className="ob-stack">
            {note}
            <OnbError error={step.error} />
            <PreparingStage rec={rec} since={Date.parse(rec.created_at)} />
          </div>
        );
      case 'ready':
        return (
          <div className="ob-stack">
            <OnbError error={step.error} />
            {fin.kind === 'select' ? (
              <NodePicker nodes={fin.nodes} value={pick} onChange={setPick} />
            ) : fin.kind === 'diff' ? (
              <DiffStage node={fin.node} rows={fin.rows} busyConnected={fin.node.connected && fin.rows.some((r) => r.connection)} />
            ) : fin.kind === 'unsure' ? (
              <Notice tone="unknown" title={agentT("登记的结果还没有确认", "Registration outcome unconfirmed")}>{agentT("环境已就绪。继续时会先核对这次接入的原记录，再完成登记，不会重新安装。", "The environment is ready. Continue to check the original setup record and complete registration without reinstalling.")}</Notice>
            ) : fin.kind === 'conflict' ? (
              <Notice tone="wait" title={agentT("登记信息已变化", "Registration details changed")}>{agentT("已安装的环境会保留。继续时重新读取节点信息；如有配置差异，再确认更新即可。", "The installed environment is retained. Continue to refresh node details and review any configuration changes.")}</Notice>
            ) : (
              <FinishingStage reuse={reuse} updateRuntime={updateRuntime} />
            )}
          </div>
        );
      case 'registered':
        return <DoneBlock api={api} rec={rec} remembered={authRef.current.remember} usedSaved={authRef.current.usedSaved} onForgotten={() => setCredTick((n) => n + 1)} />;
      default:
        return <EndStage rec={rec} />;
    }
  })();

  /* ----- footer ----- */
  const busy = step.busy;
  const footer = (() => {
    const hint = (text: ReactNode) => <span className="grow ob-foot-hint">{text}</span>;
    const closeBtn = (label = agentT("关闭", "Close")) => (
      <Button variant="quiet" onClick={close}>
        {label}
      </Button>
    );
    if (phase === 'form')
      return (
        <>
          {hint(problems[0] ?? '')}
          <Button variant="quiet" onClick={props.onAdvanced} title={agentT("手动填写指纹和全部路径", "Enter fingerprint and all paths manually")}>{agentT("高级登记", "Advanced registration")}</Button>
          {closeBtn(agentT("取消", "Cancel"))}
          <Button type="submit" variant="primary" icon="search" disabled={problems.length > 0} busy={busy === 'probe'}>{agentT("检测服务器", "Detect server")}</Button>
        </>
      );
    if (phase === 'probing') return closeBtn(agentT("取消", "Cancel"));
    if (phase === 'identity')
      return (
        <>
          <span className="grow" />
          <Button variant="quiet" onClick={() => setPhase('form')}>{agentT("返回修改", "Back to edit")}</Button>
          {probe?.revoked ? null : (
            <Button type="submit" variant={probe?.trust === 'changed' ? 'danger' : 'primary'} disabled={!ack} busy={busy === 'start'}>
              {probe?.trust === 'changed' ? agentT("确认身份已变化，继续", "Confirm changed identity and continue") : agentT("是我的服务器，继续", "This is my server; continue")}
            </Button>
          )}
        </>
      );
    if (phase === 'starting')
      return startUncertain ? (
        <>
          <span className="grow" />
          {startUncertain.requestId === null ? (
            <Button variant="primary" busy={busy === 'start'} onClick={() => probe && void begin(probe, confirmsRef.current)}>{agentT("用同一编号再提交一次", "Resubmit with the same ID")}</Button>
          ) : (
            <Button variant="primary" icon="refresh" busy={busy === 'reconcile'} onClick={() => void reconcileStart()}>{agentT("按原编号查询", "Query original request")}</Button>
          )}
        </>
      ) : (
        closeBtn(agentT("收起", "Collapse"))
      );
    if (phase === 'lost')
      return (
        <>
          <span className="grow" />
          {closeBtn()}
          <Button variant="primary" onClick={restart}>{agentT("重新检查", "Check again")}</Button>
        </>
      );
    if (!rec) return closeBtn();
    if(choosingUser)return <><span className="grow"/>{changingUser?<Button variant="quiet" disabled={!!busy} onClick={()=>setChangingUser(false)}>{agentT('返回检查结果','Back to check results')}</Button>:closeBtn(agentT('收起','Collapse'))}<Button type="submit" variant="primary" disabled={!executionChoice||!api.selectUser} busy={busy==='select-user'}>{agentT('使用所选用户并继续','Continue with selected user')}</Button></>;
    switch (rec.state) {
      case 'connecting':
      case 'detecting':
        return (
          <>
            <span className="grow" />
            <Button variant="quiet" busy={busy === 'cancel'} onClick={() => void runCancel()}>{agentT("取消接入", "Cancel setup")}</Button>
            {closeBtn(agentT("收起", "Collapse"))}
          </>
        );
      case 'needs_setup': {
        const label = updateRuntime ? agentT('确认，检查并更新 CNS', 'Confirm, check and update CNS') : rec.reason === 'NODE_DOWNLOAD_FAILED' ? agentT("重试下载并初始化", "Retry download and initialize") : agentT("确认，开始初始化", "Confirm and initialize");
        return (
          <>
            {hint(nodeBlocked ? agentT("这台服务器暂时不能自动初始化", "Automatic setup is unavailable for this server") : setupAvailable !== true ? agentT("当前后端不支持自动初始化", "This backend does not support automatic setup") : '')}
            {rec.execution_users?.length&&!rec.remote_changes_started&&api.selectUser?<Button variant="quiet" disabled={!!busy} onClick={changeExecutionUser}>{agentT('更换执行用户','Change execution user')}</Button>:null}
            <Button variant="quiet" busy={busy === 'cancel'} onClick={() => void runCancel()}>{agentT("取消接入", "Cancel setup")}</Button>
            {nodeBlocked ? (
              <Button variant="primary" icon="refresh" onClick={restart}>{agentT("重新检测", "Detect again")}</Button>
            ) : (
              <Button type="submit" variant="primary" icon="play" disabled={setupAvailable !== true} busy={busy === 'prepare'}>
                {label}
              </Button>
            )}
          </>
        );
      }
      case 'preparing':
        return (
          <>
            <span className="grow" />
            <Button variant="quiet" busy={busy === 'cancel'} onClick={() => void runCancel()}>{updateRuntime ? agentT('取消更新', 'Cancel update') : agentT("取消初始化", "Cancel initialization")}</Button>
            {closeBtn(agentT("收起窗口", "Hide window"))}
          </>
        );
      case 'ready':
        return (
          <>
            <span className="grow" />
            {fin.kind === 'select' ? (
              <Button type="submit" variant="primary" disabled={!pick}>{agentT("复用所选节点", "Reuse selected node")}</Button>
            ) : fin.kind === 'diff' ? (
              <>
                <Button variant="quiet" onClick={close}>{agentT("暂不更新", "Do not update yet")}</Button>
                <Button type="submit" variant="primary" disabled={fin.node.connected && fin.rows.some((r) => r.connection)} busy={busy === 'finish'}>{agentT("确认更新节点 r", "Confirm update of node r")}{fin.node.revision}
                </Button>
              </>
            ) : fin.kind === 'unsure' ? (
              <Button type="submit" variant="primary" icon="refresh" busy={busy === 'finish'}>{agentT("继续登记", "Continue registration")}</Button>
            ) : fin.kind === 'conflict' ? (
              <Button type="submit" variant="primary" icon="refresh" busy={busy === 'finish'}>{agentT("更新登记信息", "Refresh registration details")}</Button>
            ) : (
              closeBtn(agentT("收起", "Collapse"))
            )}
          </>
        );
      case 'registered':
        return (
          <>
            <span className="grow" />
            <Button variant="quiet" onClick={() => (close(), props.onOpenAgents())}>{agentT("去成员档案测试 Agent", "Test Agent in Agent profiles")}</Button>
            <Button variant="primary" icon="check" onClick={close}>{agentT("完成", "Done")}</Button>
          </>
        );
      case 'failed':
        return (
          <>
            <span className="grow" />
            {closeBtn()}
            <Button variant="primary" icon="refresh" onClick={restart}>{agentT("返回修改并重试", "Back to edit and retry")}</Button>
          </>
        );
      case 'unknown':
        return (
          <>
            <span className="grow" />
            {closeBtn()}
            <Button variant="primary" icon="search" onClick={restart}>{agentT("重新检查这台服务器", "Check this server again")}</Button>
          </>
        );
      default:
        return (
          <>
            <span className="grow" />
            {closeBtn()}
            <Button variant="primary" onClick={restart}>{agentT("重新开始", "Start again")}</Button>
          </>
        );
    }
  })();

  const submit = () => {
    if (phase === 'form') void submitForm();
    else if (phase === 'identity') submitIdentity();
    else if (phase === 'session' && rec) {
      if(choosingUser)void selectUser();
      else if (rec.state === 'needs_setup' && !nodeBlocked && setupAvailable === true) void runPrepare();
      else if (rec.state === 'ready') {
        if (fin.kind === 'select' && pick) void runFinish(rec, { existing: pick });
        else if (fin.kind === 'diff') void runFinish(rec, { existing: fin.node.id, update: true, expectedRevision: fin.node.revision });
        else if (fin.kind === 'unsure' || fin.kind === 'conflict') void continueFinish();
      }
    }
  };

  const stateName = rec ? stateLabel[choosingUser?'choosing_user':rec.state] : null;
  const stateText = !choosingUser && updateRuntime && state === 'needs_setup' ? agentT('等你确认检查并更新 CNS', 'Awaiting confirmation to check and update CNS')
    : !choosingUser && updateRuntime && state === 'preparing' ? agentT('正在检查并更新 CNS', 'Checking and updating CNS') : stateName?.[0];
  return (
    <Dialog open wide layout="fixed" height="lg" className="onboarding-dialog" onClose={close} title={agentT("接入服务器", "Add server")} description={waiting ?? subtitle[live] ?? ''} onSubmit={submit} footer={footer}>
      {props.previewBar}
      <div className="ob-hero">
        <span className="ob-pebble" data-state={PEBBLE[live] ?? 'standby'}>
          <Pebble seedId="crossnode-onboarding" state={PEBBLE[live] ?? 'standby'} size={46} />
        </span>
        <div className="ob-hero-t">
          <Steps items={[agentT("服务器", "Server"), agentT("身份", "Identity"),agentT('执行用户','Execution user'), agentT("检查", "Check"), updateRuntime ? agentT('准备 CNS', 'Prepare CNS') : agentT("初始化", "Initialize"), agentT("完成", "Done")]} current={stepIndex} />
          {stateName ? <Pill tone={stateName[1]}>{stateText}</Pill> : null}
        </div>
      </div>
      {body}
    </Dialog>
  );
}

/* ---------- reminder on the nodes page ---------- */

/**
 * An onboarding that was left open (closed window, reload, restart). It asks the backend
 * about the original record by ID; it never starts anything and never treats a failed
 * read as "the onboarding is gone".
 */
export function OnboardingResume({ meta, onOpen, onDismiss }: { meta: OnboardingMeta; onOpen: () => void; onDismiss: () => void }) {
  useLocale();
  const res = useResource('onb-resume:' + meta.id, (signal) => realApi.get(meta.id, signal));
  const rec = res.data;
  const updateRuntime = rec?.plan?.action === 'update_runtime';
  const label = meta.name || meta.host;
  const gone = res.error?.code === 'NOT_FOUND';
  const terminal = rec ? TERMINAL.has(rec.state) : gone;
  const pebble: PresenceState = !rec ? 'standby' : rec.state === 'registered' ? 'completed' : rec.state === 'failed' ? 'failed' : rec.state === 'unknown' ? 'unknown' : rec.state === 'cancelled' ? 'cancelled' : rec.state === 'needs_setup'||rec.state==='choosing_user' ? 'waiting_approval' : 'working';
  const line = rec
    ? rec.state==='choosing_user'?agentT('已登录，等你选择执行用户。','Signed in; choose the execution user.') : rec.state === 'needs_setup'
      ? updateRuntime ? agentT('已找到现有 CNS，等你确认检查并更新组件。', 'Existing CNS found; awaiting confirmation to check and update components.') : agentT("检查完成，等你确认要不要初始化。", "Check complete; awaiting initialization confirmation.")
      : rec.state === 'preparing'
        ? updateRuntime ? agentT('正在检查并更新 CNS 组件，窗口收起后仍会继续。', 'CNS component checks and updates continue when this window is hidden.') : agentT("软件正在初始化服务器，窗口收起后它仍在继续。", "Server initialization continues when this window is hidden.")
        : rec.state === 'ready'
          ? agentT("环境已就绪，还差登记这一步。", "Environment ready; registration remains.")
          : rec.state === 'registered'
            ? agentT("已经接入完成。", "Setup complete.")
            : rec.state === 'unknown'
              ? agentT("结果未确认：服务器可能已经被改动，请重新检查。", "Outcome unconfirmed: the server may have changed. Check again.")
              : rec.state === 'failed'
                ? agentT("这次没有完成。", "Setup did not complete.")
                : rec.state === 'cancelled'
                  ? agentT("这次接入已取消。", "Setup cancelled.")
                  : agentT("正在检查服务器。", "Checking server.")
    : gone
      ? agentT("后端找不到这个编号的记录（可能后端重装或记录被清理）。", "No record for this ID; the backend may have been reinstalled or records cleared.")
      : res.error
        ? agentT("暂时读不到它的状态（", "Status temporarily unavailable (") + res.error.code + agentT("）。这不表示接入已经消失。", "). This does not mean setup was lost.")
        : agentT("正在按原编号读取…", "Reading original request…");
  return (
    <div className="ob-resume" data-tone={!rec || rec.state === 'unknown' ? 'unknown' : 'live'} role="status">
      <Pebble seedId="crossnode-onboarding" state={pebble} size={40} />
      <div className="ob-resume-t">
        <b>
          {rec && !TERMINAL.has(rec.state) ? agentT("尚未完成的接入 ", "Unfinished setup") : agentT("上次接入 ", "Last setup")}
          {label}
        </b>
        <small>
          {meta.username}@{meta.host}:{meta.port} · {line}
        </small>
      </div>
      {res.error && !gone ? (
        <Button small icon="refresh" onClick={res.reload}>{agentT("重新读取", "Reload")}</Button>
      ) : null}
      <Button small variant="primary" onClick={onOpen}>
        {rec?.state === 'unknown' || gone ? agentT("查看并重新检查", "View and check again") : rec?.state === 'registered' ? agentT("查看结果", "View result") : agentT("继续", "Continue")}
      </Button>
      {terminal || res.error ? (
        <Button small variant="quiet" onClick={onDismiss}>{agentT("忽略", "Dismiss")}</Button>
      ) : null}
    </div>
  );
}

/* ---------- stage pieces that need hooks ---------- */

function ProbeStage() {
  useLocale();
  return (
    <div className="ob-stack" aria-live="polite">
      <Trail label={agentT("读取身份", "Read identity")} items={[{ label: agentT("联系服务器并读取它的身份", "Contact server and read its identity"), state: 'now', note: agentT("不会发送密码", "No password sent") }]} />
    </div>
  );
}

function DoneBlock({
  api,
  rec,
  remembered,
  usedSaved,
  onForgotten,
}: {
  api: OnboardingApi;
  rec: OnboardingRecord;
  remembered: boolean;
  usedSaved: boolean;
  onForgotten: () => void;
}) {
  useLocale();
  const list = useResource('onb-done:' + rec.id, (signal) => api.nodes(signal));
  const node = list.data?.find((n) => n.id === rec.node_id);
  const info: NodeInfo = list.error ? { state: 'error', error: list.error } : list.data ? { state: 'ready', node } : { state: 'loading' };
  const [busy, setBusy] = useState(false);
  const [forgotten, setForgotten] = useState(false);
  const canForget = !forgotten && Boolean(rec.node_id) && (rec.credential_save?.saved === true || usedSaved);
  return (
    <div className="ob-stack">
      <DoneStage rec={rec} info={info} remembered={remembered} usedSaved={usedSaved && !forgotten} />
      {canForget ? (
        <div>
          <Button
            small
            variant="quiet"
            icon="key"
            busy={busy}
            onClick={() => {
              if (!confirm(agentT("只删除这台电脑上为此节点保存的加密认证，不会断开已建立的连接；下次连接需要重新输入。继续？", "Delete this node's saved credentials? Existing connections remain; enter credentials next time."))) return;
              setBusy(true);
              api
                .forgetCredentials(rec.node_id!)
                .then((r) => {
                  toast(r.forgotten ? agentT("已忘记保存的认证", "Saved credentials removed") : agentT("没有找到已保存的认证", "No saved credentials found"), 'ok');
                  setForgotten(true);
                  onForgotten();
                })
                .catch((e) => toast(agentT("忘记认证失败：", "Failed to forget credentials: ") + toApiError(e).code, 'bad'))
                .finally(() => setBusy(false));
            }}
          >{agentT("忘记已保存的认证", "Forget saved credentials")}</Button>
        </div>
      ) : null}
    </div>
  );
}

function SavedCard({
  api,
  node,
  active,
  updated,
  usesKey,
  onToggle,
  onForgotten,
}: {
  api: OnboardingApi;
  node: NodeRecord;
  active: boolean;
  updated: string | null;
  usesKey: boolean;
  onToggle: (value: boolean) => void;
  onForgotten: () => void;
}) {
  useLocale();
  const [busy, setBusy] = useState(false);
  return (
    <div className="cred-card" data-off={active ? '0' : '1'}>
      <span className="cred-card-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9h-13z M12 15v2" />
        </svg>
      </span>
      <span className="stack tight" style={{ gap: 2 }}>
        <b>{active ? agentT("使用这台电脑上已保存的认证", "Use credentials saved on this computer") : agentT("这次改为手动输入", "Enter manually this time")}</b>
        <span className="muted cred-card-meta">{node.name} · {usesKey ? agentT("私钥口令", "Key passphrase") : agentT("密码", "Password")} · {ago(updated)}</span>
        <span className="row wrap-row" style={{ gap: 12 }}>
          <button type="button" className="linkish" onClick={() => onToggle(!active)}>
            {active ? agentT("改为输入新的", "Enter a new") + (usesKey ? agentT("口令", "Passphrase") : agentT("密码", "Password")) : agentT("改回使用已保存的认证", "Use saved credentials instead")}
          </button>
          <button
            type="button"
            className="linkish"
            disabled={busy}
            onClick={() => {
              if (!confirm(agentT("只删除这台电脑上保存的加密认证，不会断开已建立的连接；下次需要重新输入。继续？", "Delete saved credentials on this computer? Existing connections remain; enter credentials next time."))) return;
              setBusy(true);
              api
                .forgetCredentials(node.id)
                .then((r) => {
                  toast(r.forgotten ? agentT("已忘记保存的认证", "Saved credentials removed") : agentT("没有找到已保存的认证", "No saved credentials found"), 'ok');
                  onForgotten();
                })
                .catch((e) => toast(agentT("忘记认证失败：", "Failed to forget credentials: ") + toApiError(e).code, 'bad'))
                .finally(() => setBusy(false));
            }}
          >{agentT("忘记已保存的认证", "Forget saved credentials")}</button>
        </span>
      </span>
    </div>
  );
}

function FormStage({
  form,
  set,
  error,
  nodes,
  savedCard,
  savedSupported,
  credLoading,
  secretOptional,
}: {
  form: Form;
  set: (patch: Partial<Form>) => void;
  error: ApiError | null;
  nodes: NodeRecord[];
  savedCard: ReactNode;
  savedSupported: boolean;
  credLoading: boolean;
  secretOptional: boolean;
}) {
  useLocale();
  const localPaths = examplePaths(useLocalPlatform());
  const onText = (key: keyof Form) => (e: { target: { value: string } }) => set({ [key]: e.target.value } as Partial<Form>);
  const hasSecret = form.method === 'password' ? Boolean(form.password) : Boolean(form.passphrase);
  return (
    <div className="ob-stack">
      <OnbError error={error} />
      <div className="ob-existing-slot" data-visible={nodes.length ? '1' : '0'} aria-live="polite">
        {nodes.length ? (
          <Notice tone="muted" title={agentT("已登记节点 · 将复用", "Registered node · will be reused")} icon="link">
            {nodes.map((n) => n.name).join('、')}{nodes.length > 1 ? agentT("（将让你选择）", " (you will choose one)") : ''}{agentT("；配置变化会在下一步确认。", "; configuration changes are confirmed in the next step.")}
          </Notice>
        ) : null}
      </div>
      <div className="ob-auth">
        <span className="ob-k">{agentT('远端主机系统', 'Remote operating system')}</span>
        <Segmented label={agentT('远端主机系统', 'Remote operating system')} value={form.remotePlatform}
          onChange={(remotePlatform) => set({ remotePlatform, executionUser: '', searchDirs: '' })}
          options={[[ 'linux', 'Linux' ], [ 'windows', 'Windows' ]]} />
        {form.remotePlatform === 'windows' ? <span className="muted">{agentT('使用 Windows OpenSSH Server；目标主机需已安装 Node.js 18 或更新版本。', 'Uses Windows OpenSSH Server; Node.js 18 or later must already be installed on the target.')}</span> : null}
      </div>
      <div className="form-grid">
        <Field label={agentT("IP 或域名", "IP address or hostname")}>
          <input className="input mono" value={form.host} onChange={onText('host')} placeholder={agentT("203.0.113.7 或 dev.example.com", "203.0.113.7 or dev.example.com")} autoFocus autoComplete="off" spellCheck={false} />
        </Field>
        <Field label={agentT("SSH 端口", "SSH port")}>
          <input className="input mono" inputMode="numeric" value={form.port} onChange={onText('port')} />
        </Field>
        <Field label={agentT("SSH 登录用户名", "SSH login username")} hint={agentT('填写与密码或密钥对应的账户。登录后再选择 Agent 的执行用户。','Use the account matching the password or key. Choose the Agent execution user after signing in.')}>
          <input className="input mono" value={form.username} onChange={onText('username')} placeholder={form.remotePlatform === 'windows' ? agentT('Windows 登录用户名', 'Windows login username') : agentT("root 或 ubuntu", "root or ubuntu")} autoComplete="off" spellCheck={false} />
        </Field>
        <Field label={agentT("服务器名称（可选）", "Server name (optional)")} hint={agentT("留空就用地址当名称", "Leave blank to use the address")}>
          <input className="input" value={form.name} maxLength={100} onChange={onText('name')} placeholder={agentT("例如：美国开发机", "For example: US development server")} />
        </Field>
      </div>
      <div className="ob-auth">
        <span className="ob-k">{agentT("登录方式", "Authentication method")}</span>
        <Segmented
          label={agentT("登录方式", "Authentication method")}
          value={form.method}
          onChange={(method) => set({ method })}
          options={[
            ['password', agentT("密码登录", "Password")],
            ['key', agentT("密钥登录", "Private key")],
          ]}
        />
        <div className="ob-credential-slot">
          {form.method === 'password' ? (
            savedCard ?? (
              <Field label={agentT("密码", "Password")} hint={credLoading ? agentT("正在查看本机是否已保存过这台服务器的认证…", "Checking for saved server credentials…") : agentT("只在内存里使用，登录成功后立即清除。", "Used in memory only and cleared after successful login.")}>
                <input className="input" type="password" autoComplete="new-password" value={form.password} onChange={onText('password')} />
              </Field>
            )
          ) : (
            <div className="ob-credential-grid">
              <Field label={agentT("私钥文件（这台电脑上的路径）", "Private key file (path on this computer)")} hint={agentT("只保存路径引用，不复制私钥内容。", "Only the path is stored; the key content is not copied.")}>
                <input className="input mono" value={form.keyFile} onChange={onText('keyFile')} placeholder={localPaths.sshPrivateKey} spellCheck={false} />
              </Field>
              {savedCard ?? (
                <Field label={agentT("私钥口令（没有可留空）", "Key passphrase (leave blank if none)")}>
                  <input className="input" type="password" autoComplete="new-password" value={form.passphrase} onChange={onText('passphrase')} />
                </Field>
              )}
            </div>
          )}
        </div>
        {savedSupported ? (
          secretOptional && !hasSecret ? null : (
            <label className="check cred-remember">
              <input type="checkbox" checked={form.remember} onChange={(e) => set({ remember: e.target.checked })} />
              <span>
                <b>{agentT("在此电脑加密保存认证", "Encrypt and save credentials on this computer")}</b>
                <span className="muted">
                  {form.remember
                    ? agentT("登记完成后，用 Windows DPAPI（仅当前 Windows 用户）加密保存在本机后端，下次连接无需输入。不写入浏览器，也无法从页面取回明文。", "After registration, credentials are encrypted locally with Windows DPAPI for the current user. They are not stored in or returned to the browser.")
                    : agentT("只用于这次接入：环境检查完成后就从内存释放。", "Used only for this setup and released after environment checks.")}
                  {form.method === 'key' && !form.passphrase ? agentT(" 没有口令时无需保存任何东西。", "Nothing needs saving when there is no passphrase.") : ''}
                </span>
              </span>
            </label>
          )
        ) : (
          <Notice tone="muted" icon="key">{agentT("运行中的后端不支持保存认证（需重启载入新版）。认证只用于这次接入，环境检查完成后即从内存释放，不进入「未确认的操作」列表。", "Restart to enable saved credentials. Credentials apply only to this setup, then are released from memory and excluded from unconfirmed operations.")}</Notice>
        )}
      </div>
      <details className="ob-tech">
        <summary>{agentT("更多选项（通常不用填）", "More options (usually unnecessary)")}</summary>
        <div className="ob-stack" style={{ marginTop: 10 }}>
          {form.remotePlatform==='linux'?<p className="ob-fine">{agentT('连接成功后会读取服务器账户，供你选择 CNS 和 Agent 的执行用户。','After signing in, Crossnode lists server accounts so you can choose the user for CNS and Agents.')}</p>:null}
          <Field label={agentT("额外检测的目录（每行一个）", "Additional search directories (one per line)")} hint={agentT("如果你记得自己在其他位置装过，可以列在这里；不记得也没关系，软件会检查标准位置。", "List other known installation locations. Standard locations are checked automatically.")}>
            <textarea className="input mono" rows={2} value={form.searchDirs} onChange={onText('searchDirs')} placeholder={examplePaths(form.remotePlatform).remoteSearchDir} spellCheck={false} />
          </Field>
        </div>
      </details>
    </div>
  );
}

/* ---------- hidden preview route: scripted backend, clearly labelled ---------- */

export function PreviewWizard(props: Omit<WizardProps, 'api' | 'previewBar' | 'resume'>) {
  useLocale();
  const [scenario, setScenario] = useState<Scenario>('fresh');
  const scenarioRef = useRef<Scenario>(scenario);
  scenarioRef.current = scenario;
  const api = useMemo(() => createSimulator(() => scenarioRef.current), []);
  return (
    <OnboardingWizard
      // A new scenario starts a clean wizard so the node list and saved-auth hints are read again.
      key={scenario}
      {...props}
      api={api}
      previewBar={
        <div className="ob-preview">
          <b>{agentT("模拟演示 · 不连接任何服务器", "Simulation · No server connections")}</b>
          <span>{agentT("用脚本化的假后端检验界面流程，不代表真实服务器或真实后端的结果。切换场景会重新开始。", "A scripted mock backend tests the UI, not real servers. Switching scenarios restarts the simulation.")}</span>
          <div className="seg" role="group" aria-label={agentT("模拟场景", "Scenario")}>
            {SCENARIOS.map(([id, text]) => (
              <button key={id} type="button" aria-pressed={scenario === id} onClick={() => setScenario(id)}>
                {text}
              </button>
            ))}
          </div>
        </div>
      }
    />
  );
}
