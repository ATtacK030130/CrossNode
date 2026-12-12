import {probeCodexNetwork} from '../../agent-host/src/codex-network-probe.ts';
export {probeCodexNetwork,readCodexProbe} from '../../agent-host/src/codex-network-probe.ts';
import { RemoteCodexNetwork, type RemoteProbe } from './remote-codex-network.ts';
import type { Nodes } from './nodes.ts';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fail } from '../../contracts/src/index.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import { resolveAgentExecutable } from '../../agent-host/src/quota-executable.ts';
import { parseWindowsProxyServer, readWindowsSystemProxy } from '../../agent-host/src/antigravity-proxy.ts';
import type { AgentProfiles, AgentProfileRecord } from './agent-profiles.ts';
import type { AgentRuntimeSnapshot } from './agent-runtime.ts';

type Mode = 'auto' | 'default' | 'system';
type Probe = { http: boolean; websocket: boolean; ms: number | null };
type Comparison = { standard: Probe | null; system: Probe | null; checked_at: number };
type State = {
  profile: AgentProfileRecord; executable: string; mode: Mode; revision: number;
  scope?: string; result?: Comparison; pending?: Promise<void>; controller: AbortController;
  manual?: boolean; lastFallback?: number; lastRetry?: number;
};
type Options = {
  nodes?: Nodes;
  remoteProbe?: RemoteProbe;
  platform?: NodeJS.Platform;
  proxy?: typeof readWindowsSystemProxy;
  probe?: typeof probeCodexNetwork;
};

const localCodex = (p: AgentProfileRecord) => p.node_id === 'local' && p.provider === 'codex' && !p.archived_at;

/** Network preferences are process policy, independent of the immutable native history binding. */
export class CodexNetwork {
  onRouteChange?: (profileId: string) => void;
  private readonly profiles: AgentProfiles;
  private readonly options: Options;
  private readonly states = new Map<string,State>();
  private timer?: ReturnType<typeof setInterval>;
  private proxyKey?: string;
  private systemRoute = 'system';
  private localProxy = false;
  private refreshTask?: Promise<void>;
  private closed = false;
  private readonly supported: boolean;
  readonly remote?: RemoteCodexNetwork;

  constructor(profiles: AgentProfiles, options: Options = {}) {
    this.profiles = profiles;
    this.options = options;
    if (options.nodes) this.remote = new RemoteCodexNetwork(profiles,options.nodes,id=>this.onRouteChange?.(id),options.remoteProbe);
    this.supported = (options.platform ?? process.platform) === 'win32';
    profiles.db.exec(`CREATE TABLE IF NOT EXISTS agent_profile_codex_network (
      profile_id TEXT PRIMARY KEY, mode TEXT NOT NULL, revision INTEGER NOT NULL, scope TEXT, result_json TEXT
    )`);
  }

  start() {
    if (!this.supported || this.closed || this.timer) return;
    for (const p of this.profiles.list()) if (localCodex(p)) this.attach(p);
    void this.refresh();
    // Local setting check only. No network probe on an unchanged route.
    this.timer = setInterval(() => { void this.refresh(); }, 60_000);
    this.timer.unref();
  }

  close() {
    this.closed = true;
    this.remote?.close();
    clearInterval(this.timer);
    for (const s of this.states.values()) s.controller.abort();
    this.states.clear();
  }

  private attach(profile: AgentProfileRecord) {
    const old = this.states.get(profile.id);
    if (old?.profile.revision === profile.revision) return old;
    if (old && old.executable === profile.executable &&
        canonical(old.profile.native_config) === canonical(profile.native_config) &&
        canonical(old.profile.executable_args) === canonical(profile.executable_args) &&
        canonical(old.profile.environment_keys) === canonical(profile.environment_keys)) {
      old.profile = profile;
      return old;
    }
    old?.controller.abort();
    const row = this.profiles.db.prepare('SELECT mode,revision FROM agent_profile_codex_network WHERE profile_id=?').get(profile.id);
    const state: State = { profile, executable: resolveAgentExecutable(profile) ?? '',
      revision: Number(row?.revision ?? 0), mode: row?.mode === 'system' || row?.mode === 'default' ? row.mode : 'auto',
      controller: new AbortController() };
    this.states.set(profile.id, state);
    return state;
  }

  changed(profile: AgentProfileRecord) {
    this.remote?.forget(profile.id);
    if (!this.supported || this.closed) return;
    if (!localCodex(profile)) { this.forget(profile.id); return; }
    const s = this.attach(profile);
    if (!this.proxyKey) void this.refresh();
    else if (!s.result) this.schedule(s);
  }

  forget(id: string) {
    this.remote?.forget(id);
    this.states.get(id)?.controller.abort();
    this.states.delete(id);
  }

  refresh(): Promise<void> {
    if (!this.states.size || this.closed) return Promise.resolve();
    return this.refreshTask ??= this.refreshProxy().catch(()=>{}).finally(()=>{ this.refreshTask = undefined; });
  }

  private autoEligible(s: State) {
    // Preserve explicit proxy references and never start arbitrary wrappers in the background.
    return this.localProxy && !s.profile.executable_args.length &&
      path.basename(s.executable).toLowerCase() === 'codex.exe' &&
      !s.profile.environment_keys.some(key => /^(?:HTTPS?|ALL|NO)_PROXY$/i.test(key));
  }

  private selected(s: State) {
    const r = s.result;
    return s.mode === 'system' || (s.mode === 'auto' && this.autoEligible(s) && !!r?.standard &&
      !r.standard.websocket && !!r.system?.http && r.system.websocket);
  }

  private async refreshProxy() {
    const proxy = await (this.options.proxy ?? readWindowsSystemProxy)();
    if (this.closed) return;
    const key = hash(canonical(proxy));
    const previous = this.proxyKey;
    // The first observation describes the current launch, not a change. A manual
    // system selection may have already parked a Worker before the registry read.
    if (previous && previous !== key) this.systemRoute = key;
    this.proxyKey = key;
    this.localProxy = proxy.enabled && !!parseWindowsProxyServer(proxy.server);
    for (const [id, old] of this.states) {
      const executable = resolveAgentExecutable(old.profile) ?? '';
      if (previous === key && old.executable === executable) {
        // Recheck local file identity and cache age, never re-probe a fresh matching cache.
        if (old.mode === 'auto' && this.autoEligible(old)) this.schedule(old);
        continue;
      }
      old.controller.abort();
      const s = { ...old, executable, scope:undefined, result:undefined, pending:undefined, manual:false,
        controller:new AbortController() };
      this.states.set(id, s);
      if (previous && (old.mode === 'system' || old.result?.system?.websocket)) this.onRouteChange?.(id);
      this.schedule(s);
    }
  }

  // Lookups on the launch path are entirely synchronous and never wait for doctor.
  route(profile: AgentRuntimeSnapshot): string | undefined {
    if (profile.provider !== 'codex') return;
    if (profile.node_id !== 'local') return this.remote?.route(profile);
    const s = this.states.get(profile.profile_id);
    if (!s || (s.mode === 'auto' && profile.executable !== s.executable) || !this.selected(s)) return;
    return this.systemRoute;
  }

  fallback(id: string) {
    const s = this.states.get(id);
    if (!s || s.mode !== 'auto') return;
    const now = Date.now();
    const repeated = s.lastFallback && now - s.lastFallback < 10*60_000;
    s.lastFallback = now;
    if (repeated && !s.pending && (!s.lastRetry || now - s.lastRetry >= 5*60_000)) {
      s.lastRetry = now;
      this.schedule(s, true);
    }
  }

  private schedule(s: State, force = false, manual = false) {
    if (s.controller.signal.aborted) return;
    if (manual) s.manual = true;
    if (s.pending) return s.pending;
    if (!manual && (s.mode !== 'auto' || !this.autoEligible(s))) return;
    const previous = this.selected(s);
    s.pending = this.compare(s, force).catch(()=>{
      if (!s.controller.signal.aborted) s.result = {standard:null, system:null, checked_at:Date.now()};
    }).finally(()=>{
      s.pending = undefined;
      s.manual = false;
      if (!s.controller.signal.aborted && this.selected(s) !== previous) this.onRouteChange?.(s.profile.id);
    });
    return s.pending;
  }

  private async compare(s: State, force: boolean) {
    const p = s.profile;
    const signal = s.controller.signal;
    const info = await stat(s.executable);
    signal.throwIfAborted();
    const scope = hash(canonical({exe:s.executable, mtime:info.mtimeMs, size:info.size, args:p.executable_args,
      config:p.native_config, keys:p.environment_keys, proxy:this.proxyKey}));
    const cutoff = Date.now() - 24*3600_000;
    if (!s.manual && !force && s.scope === scope && s.result && s.result.checked_at > cutoff) return;
    s.scope = scope;
    if (!s.manual && !force) {
      const cached = this.profiles.db.prepare('SELECT result_json FROM agent_profile_codex_network WHERE profile_id=? AND scope=?').get(p.id,scope);
      if (typeof cached?.result_json === 'string') {
        const result: Comparison = JSON.parse(cached.result_json);
        if (result.checked_at > cutoff) { s.result = result; return; }
      }
    }
    const probe = this.options.probe ?? probeCodexNetwork;
    const standard = await probe(p,s.executable,false,signal).catch(()=>null);
    signal.throwIfAborted();
    const system = s.manual || (standard && !standard.websocket)
      ? await probe(p,s.executable,true,signal).catch(()=>null) : null;
    signal.throwIfAborted();
    s.result = {standard, system, checked_at:Date.now()};
    this.save(s);
  }

  private save(s: State) {
    this.profiles.db.prepare(`INSERT INTO agent_profile_codex_network(profile_id,mode,revision,scope,result_json)
      VALUES(?,?,?,?,?) ON CONFLICT(profile_id) DO UPDATE SET mode=excluded.mode,revision=excluded.revision,
      scope=excluded.scope,result_json=excluded.result_json`).run(s.profile.id, s.mode, s.revision,
        s.scope ?? null, s.result ? JSON.stringify(s.result) : null);
  }

  private state(id: string, revision?: number) {
    const p = this.profiles.get(id);
    if (!localCodex(p)) fail('INVALID_REQUEST','Select an active local Codex profile.');
    if (revision !== undefined && p.revision !== revision) fail('VERSION_CONFLICT','Reload the changed profile.');
    return this.attach(p);
  }

  get(id: string) {
    if (this.remote && this.profiles.get(id).node_id!=='local') return this.remote.get(id);
    const s = this.state(id);
    return {supported:this.supported, location:'local' as const, mode:s.mode, revision:s.revision, effective:this.selected(s)?'system' as const:'default' as const,
      checking:!!s.pending || (!this.proxyKey && !!this.refreshTask), result:s.result ?? null};
  }

  set(id: string, revision: number, expected: number, mode: Mode) {
    if (this.remote && this.profiles.get(id).node_id!=='local') return this.remote.set(id,revision,expected,mode);
    if (!this.supported) fail('INVALID_REQUEST','Windows system proxy is unavailable.');
    const s = this.state(id,revision);
    if (s.revision !== expected) fail('VERSION_CONFLICT','Reload the changed network preference.');
    const next = {...s, mode, revision:expected+1, pending:undefined, manual:false, controller:new AbortController()};
    this.save(next);
    s.controller.abort();
    this.states.set(id,next);
    if (this.selected(s) !== this.selected(next)) this.onRouteChange?.(id);
    if (mode === 'auto') this.schedule(next,true);
    return this.get(id);
  }

  async check(id: string, revision: number) {
    if (this.remote && this.profiles.get(id).node_id!=='local') return this.remote.check(id,revision);
    if (!this.supported) fail('INVALID_REQUEST','Windows system proxy is unavailable.');
    this.state(id,revision);
    await this.refresh();
    const s = this.state(id,revision);
    void this.schedule(s,true,true);
    return this.get(id);
  }
}
