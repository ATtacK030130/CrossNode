import { t, liveMessages } from './lib-i18n.ts';
import { ApiError } from './lib-api.ts';
import type { CredentialStatus, HostIdentity, OnboardingApi, OnboardingConfig, OnboardingRecord, StartParams } from './lib-onboarding.ts';
import type { NodeRecord } from './lib-types.ts';

/**
 * A scripted stand-in for the six onboarding calls, reachable only through the hidden
 * route #/p/-/nodes/onboarding-preview. It exists so the wizard's own logic (identity
 * confirmation, polling, plan hashes, unknown-result handling) can be exercised in the
 * isolated acceptance browser, which refuses the real calls. It never touches a server,
 * and every screen it feeds is labelled as a simulation. It proves nothing about the
 * real backend.
 */
export type Scenario =
  | 'fresh'
  | 'compatible'
  | 'update'
  | 'changed'
  | 'revoked'
  | 'unsupported'
  | 'download'
  | 'plan'
  | 'unknown'
  | 'auth';

export const SCENARIOS: Array<[Scenario, string]> = liveMessages(() => [
  ['fresh', t("全新服务器", "New server")],
  ['compatible', t("已装兼容组件", "Compatible installation")],
  ['update', t("同一服务器·配置有变", "Same server · configuration changed")],
  ['changed', t("身份变化·旧版安装", "Identity changed · older installation")],
  ['revoked', t("密钥已撤销", "Host key revoked")],
  ['unsupported', t("无法自动装 Node", "Automatic Node installation unavailable")],
  ['download', t("下载失败后重试", "Retry after download failure")],
  ['plan', t("计划中途变化", "Plan changes during setup")],
  ['unknown', t("初始化结果未知", "Setup outcome unknown")],
  ['auth', t("登录被拒绝", "Authentication rejected")],
]);

const FP_NEW = 'SHA256:Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWo';
const FP_OLD = 'SHA256:' + 'b2xkZmluZ2VycHJpbnQ'.padEnd(43, '0');
const hashOf = (seed: string) => 'sha256:' + seed.repeat(64).slice(0, 64);
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const wait = (ms = 260) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const gone = () => new ApiError('NOT_FOUND', 'Node onboarding was not found.', null, false);

/** Servers that have no usable Node: the plan must install the private one (or explain why it cannot). */
const NO_NODE: Scenario[] = ['fresh', 'unsupported', 'download', 'unknown'];

interface Run {
  scenario: Scenario;
  rec: OnboardingRecord;
  params: StartParams;
  polls: number;
  prep: number | null;
  downloadFailed: boolean;
  planChanged: boolean;
}

export function createSimulator(scenario: () => Scenario): OnboardingApi {
  const runs = new Map<string, Run>();
  const registered: NodeRecord[] = [];
  let target = { host: 'demo.example', port: 22, username: 'dev' };

  const existing = (): NodeRecord | null => {
    const s = scenario();
    if (s !== 'compatible' && s !== 'update') return null;
    return {
      id: 'node-sim-1',
      name: t('开发机（示例）', 'Dev box (demo)'),
      host: target.host,
      port: target.port,
      username: target.username,
      execution_user: undefined,
      host_key_sha256: FP_NEW,
      private_key_file: null,
      remote_root: s === 'compatible' ? '/home/dev/.local/share/crossnode' : '/opt/crossnode',
      remote_node: '/usr/bin/node',
      remote_claude: s === 'compatible' ? '/home/dev/.local/bin/claude' : '/usr/bin/claude',
      revision: 3,
      authentication: 'ephemeral_password',
      connected: false,
    } as unknown as NodeRecord;
  };

  function detect(run: Run) {
    const rec = run.rec;
    const s = run.scenario;
    if (s === 'auth') {
      rec.state = 'failed';
      rec.reason = 'SSH_AUTH_FAILED';
      return;
    }
    const home = '/home/' + rec.execution_user;
    const hasNode = !NO_NODE.includes(s);
    const executables: Record<string, string> = hasNode ? { node: '/usr/bin/node' } : {};
    if (s !== 'changed') executables.claude = home + '/.local/bin/claude';
    if (s === 'compatible') executables.codex = '/usr/local/bin/codex';
    rec.inspection = {
      platform: 'Linux',
      architecture: s === 'unsupported' ? 'armv7l' : 'x86_64',
      execution_user: rec.execution_user,
      home,
      libc: s === 'unsupported' ? 'glibc 2.17' : 'glibc 2.35',
      executables,
    };
    rec.node_version = hasNode ? 'v22.11.0' : null;
    rec.searched_directories = [home + '/.local/share/crossnode', home + '/.crossnode', '/opt/crossnode'];
    const reuseDir = s === 'compatible' ? home + '/.local/share/crossnode' : s === 'update' ? '/opt/crossnode' : null;
    rec.installations =
      s === 'changed'
        ? [
            { directory: home + '/.local/share/crossnode', status: 'different_version', installation_id: '5b1c7a3e-0000-4000-8000-000000000001' },
            { directory: '/opt/crossnode', status: 'legacy', installation_id: null },
          ]
        : reuseDir
          ? [{ directory: reuseDir, status: 'compatible', installation_id: '5b1c7a3e-0000-4000-8000-000000000002' }]
          : [];
    const directory = reuseDir ?? home + '/.local/share/crossnode' + (s === 'changed' ? '-' + rec.id.slice(0, 8) : '');
    const canInstallNode = !hasNode && s !== 'unsupported';
    rec.plan = {
      action: reuseDir ? 'reuse' : s === 'changed' ? 'repair_side_by_side' : 'install',
      directory,
      requires_node: !hasNode,
      can_install_node: canInstallNode,
      node_install_reason: !hasNode && !canInstallNode ? 'UNSUPPORTED_LIBC' : null,
      bundle_hash: hashOf('b'),
      remote_changes: reuseDir
        ? []
        : [...(rec.execution_user_setup?['create_private_execution_user']:[]),...(hasNode ? [] : ['install_private_node24']), 'create_isolated_runtime_directory', 'upload_verified_crossnode_components', 'verify_runtime'],
    };
    rec.plan_hash = hashOf('a');
    const prior = existing();
    rec.configuration = {
      id: 'node-sim-new',
      name: rec.name,
      host: rec.host,
      port: rec.port,
      username: rec.username,
      execution_user:rec.execution_user,
      host_key_sha256: rec.host_key_sha256,
      remote_root: directory,
      remote_node: hasNode ? '/usr/bin/node' : directory + '/node/bin/node',
      ...(executables.claude ? { remote_claude: executables.claude } : prior?.remote_claude ? { remote_claude: prior.remote_claude } : {}),
      ...(executables.codex ? { remote_codex: executables.codex } : {}),
    } as OnboardingConfig;
    rec.state = rec.plan.action === 'reuse' ? 'ready' : 'needs_setup';
  }

  function advance(run: Run) {
    const rec = run.rec;
    run.polls += 1;
    if (rec.state === 'connecting' && run.polls >= 1) {
      if(run.params.choose_execution_user&&run.params.remote_platform!=='windows'&&run.scenario!=='auth'){
        rec.execution_users=[{username:'root',uid:0,home:'/root',shell:'/bin/bash',kind:'root',selectable:rec.username==='root'},
          {username:rec.username==='root'?'dev':rec.username,uid:1000,home:'/home/'+(rec.username==='root'?'dev':rec.username),shell:'/bin/bash',kind:'regular',selectable:true},
          {username:'daemon',uid:1,home:'/usr/sbin',shell:'/usr/sbin/nologin',kind:'system',selectable:rec.username==='root',...(rec.username==='root'?{}:{reason:'SSH_USER_SWITCH_UNAVAILABLE'})}];
        rec.can_create_execution_user=rec.username==='root';rec.recommended_execution_user=rec.username==='root'?'dev':rec.username;rec.state='choosing_user';
      }else rec.state='detecting';
    }
    else if (rec.state === 'detecting' && run.polls >= 3) detect(run);
    else if (rec.state === 'preparing' && run.prep !== null) {
      run.prep += 1;
      if (run.downloadFailed && run.prep >= 1) {
        run.downloadFailed = false;
        rec.state = 'needs_setup';
        rec.reason = 'NODE_DOWNLOAD_FAILED';
        run.prep = null;
      } else if (run.prep === 1 && rec.plan?.requires_node)
        rec.node_package = { version: 'v24.9.0', sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', source: 'https://nodejs.org/dist/v24.9.0/' };
      else if (run.prep === 2) {
        rec.remote_changes_started = true;
        rec.created_directory = rec.plan?.directory;
      } else if (run.prep >= 5) {
        if (run.scenario === 'unknown') {
          rec.state = 'unknown';
          rec.reason = 'COORDINATOR_RESTARTED';
        } else {
          rec.state = 'ready';
          rec.reason = null;
        }
      }
    }
    rec.updated_at = iso();
  }

  const api: OnboardingApi = {
    simulated: true,
    async hostKey(host, port) {
      await wait(500);
      target = { ...target, host, port };
      const s = scenario();
      const trust = s === 'changed' ? 'changed' : s === 'compatible' || s === 'update' ? 'known' : 'new';
      return {
        id: 'probe-sim-' + Math.random().toString(16).slice(2, 10),
        host,
        port,
        fingerprint: FP_NEW,
        algorithm: 'ssh-ed25519',
        trust,
        known_fingerprints: trust === 'new' ? [] : [trust === 'known' ? FP_NEW : FP_OLD],
        existing_node_ids: existing() ? ['node-sim-1'] : [],
        expires_at: iso(600000),
        authentication_attempted: false,
        revoked: s === 'revoked',
      } as HostIdentity;
    },
    async start(params) {
      await wait();
      const old = runs.get(params.id);
      if (old) return structuredClone(old.rec);
      target = { ...target, username: params.username };
      const prior = existing();
      const rec = {
        id: params.id,
        state: 'connecting',
        created_at: iso(),
        updated_at: iso(),
        expires_at: iso(15 * 60000),
        host: target.host,
        port: target.port,
        username: params.username,
        execution_user: params.execution_user ?? params.username,
        host_key_sha256: params.confirmed_fingerprint,
        trust: scenario() === 'changed' ? 'changed' : prior ? 'known' : 'new',
        name: params.name ?? prior?.name ?? target.host,
        existing_node_ids: prior ? [prior.id] : [],
        reason: null,
        remote_changes_started: false,
        model_called: false,
        agent_authentication_checked: false,
      } as OnboardingRecord;
      runs.set(params.id, { scenario: scenario(), rec, params, polls: 0, prep: null, downloadFailed: false, planChanged: false });
      return structuredClone(rec);
    },
    async get(id) {
      await wait(160);
      const run = runs.get(id);
      if (!run) throw gone();
      advance(run);
      return structuredClone(run.rec);
    },
    async selectUser(params){
      await wait();const run=runs.get(params.id);if(!run)throw gone();
      run.rec.execution_user=params.username;run.rec.execution_user_setup=params.create===true;
      run.rec.state='detecting';run.polls=1;run.rec.plan=undefined;run.rec.plan_hash=undefined;run.rec.configuration=undefined;
      return structuredClone(run.rec);
    },
    async prepare(params) {
      await wait();
      const run = runs.get(params.id);
      if (!run) throw gone();
      const rec = run.rec;
      if (run.scenario === 'plan' && !run.planChanged) {
        run.planChanged = true;
        rec.plan_hash = hashOf('c');
        if (rec.plan) rec.plan.directory = rec.plan.directory + '-2';
        throw new ApiError('VERSION_CONFLICT', 'Inspect the changed installation plan before continuing.', null, false);
      }
      if (rec.plan_hash !== params.expected_plan_hash) throw new ApiError('VERSION_CONFLICT', 'Inspect the changed installation plan before continuing.', null, false);
      if (['preparing', 'ready', 'registered', 'unknown'].includes(rec.state)) return structuredClone(rec);
      if (rec.state !== 'needs_setup') throw new ApiError('INVALID_STATE', 'Inspect this server before preparing it.', null, false);
      if (rec.plan?.requires_node && !params.install_node) throw new ApiError('NODE_RUNTIME_REQUIRED', 'Choose private Node.js installation.', null, false);
      if (rec.plan?.requires_node && !rec.plan.can_install_node) throw new ApiError('UNSUPPORTED_NODE_INSTALLATION', 'Automatic private Node.js installation is unavailable on this server.', null, false);
      run.downloadFailed = run.scenario === 'download' && !rec.reason;
      rec.state = 'preparing';
      rec.reason = null;
      run.prep = 0;
      return structuredClone(rec);
    },
    async finish(params) {
      await wait(500);
      const run = runs.get(params.id);
      if (!run) throw gone();
      const rec = run.rec;
      if (rec.plan_hash !== params.expected_plan_hash) throw new ApiError('VERSION_CONFLICT', 'Confirm the current node setup plan.', null, false);
      if (rec.state === 'registered') return structuredClone(rec);
      if (rec.state !== 'ready') throw new ApiError('INVALID_STATE', 'Complete the remote environment check first.', null, false);
      const prior = existing();
      const config = rec.configuration!;
      if (prior && !params.update_existing && configDiffers(prior, config))
        throw new ApiError('NODE_UPDATE_CONFIRMATION_REQUIRED', 'Confirm updating the existing node configuration.', null, false);
      rec.node_id = prior ? prior.id : 'node-sim-new';
      rec.already_registered = Boolean(prior);
      rec.state = 'registered';
      rec.credential_save = run.params.remember_credentials ? { saved: true } : undefined;
      registered.push({ ...(prior ?? ({} as NodeRecord)), ...(config as unknown as NodeRecord), id: rec.node_id, revision: (prior?.revision ?? 0) + 1, connected: true, authentication: 'ephemeral_password' } as NodeRecord);
      return structuredClone(rec);
    },
    async cancel(id) {
      await wait();
      const run = runs.get(id);
      if (!run) throw gone();
      run.rec.state = run.rec.remote_changes_started ? 'unknown' : 'cancelled';
      run.rec.reason = 'CANCELLED_BY_OWNER';
      return structuredClone(run.rec);
    },
    async nodes() {
      await wait(120);
      const prior = existing();
      return [...(prior && !registered.some((n) => n.id === prior.id) ? [prior] : []), ...registered];
    },
    async credentialStatus() {
      await wait(120);
      return (existing()
        ? { available: true, saved: true, protection: 'windows-dpapi-current-user', updated_at: iso(-3600000), fields: ['password'] }
        : { available: true, saved: false, protection: 'windows-dpapi-current-user', reason: 'NOT_SAVED' }) as CredentialStatus;
    },
    async forgetCredentials() {
      await wait();
      return { forgotten: true };
    },
  };
  return api;
}

function configDiffers(node: NodeRecord, config: OnboardingConfig) {
  const a = node as unknown as Record<string, unknown>;
  const b = config as unknown as Record<string, unknown>;
  return ['remote_root', 'remote_node', 'remote_claude', 'remote_codex', 'host_key_sha256'].some((key) => String(a[key] ?? '') !== String(b[key] ?? ''));
}
