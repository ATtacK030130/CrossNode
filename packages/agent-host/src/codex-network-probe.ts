import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { nativeAgentEnvironment, nativeCodexArguments } from './native-config.ts';
import { runtimeSettings } from './runtime-settings.ts';
import type { AgentProfile } from './profile.ts';
import { parseWindowsProxyServer, readWindowsSystemProxy } from './antigravity-proxy.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';

type Probe = { http: boolean; websocket: boolean; ms: number | null };
/** Doctor can report "ok" when WS is disabled. Require a real upgrade without immediate close.
 * Discard all raw details, paths, diagnostics, headers and subprocess output. */
export function readCodexProbe(stdout: string): Probe | null {
  try {
    const checks = JSON.parse(stdout)?.checks;
    const http = checks?.['network.provider_reachability'];
    const ws = checks?.['network.websocket_reachability'];
    if (!http || !ws || !['ok','warning','error'].includes(ws.status)) return null;
    const handshake = ws.details?.['handshake result'];
    const upgraded = ws.status === 'ok' && typeof handshake === 'string' && /^HTTP 101\b/.test(handshake);
    if (!upgraded && (ws.status === 'ok' || !ws.details)) return null;
    return { http: http.status === 'ok', websocket: upgraded,
      ms: Number.isSafeInteger(ws.durationMs) && ws.durationMs >= 0 ? ws.durationMs : null };
  } catch { return null; }
}

const run = promisify(execFile);
export async function probeCodexNetwork(profile: AgentProfile, executable: string, system: boolean, signal: AbortSignal) {
  const env = await nativeAgentEnvironment('codex', runtimeSettings(profile));
  signal.throwIfAborted();
  const args = [...profile.executable_args, ...nativeCodexArguments(profile.native_config),
    ...(system ? ['-c','features.respect_system_proxy=true'] : []), 'doctor','--network-only','--json'];
  const options = { cwd: os.homedir(), env, windowsHide:true, timeout:22_000, maxBuffer:256*1024, signal };
  try {
    return readCodexProbe((await run(executable, args, options)).stdout);
  } catch (error) {
    const stdout = (error as {stdout?:unknown}).stdout;
    return typeof stdout === 'string' && !signal.aborted ? readCodexProbe(stdout) : null;
  }
}


export async function codexSystemScope(executable:string) {
  if (process.platform!=='win32' || path.basename(executable).toLowerCase()!=='codex.exe') return;
  const setting=await readWindowsSystemProxy();
  if (!setting.enabled || !parseWindowsProxyServer(setting.server)) return;
  const info=await stat(executable);
  return hash(canonical([setting,executable,info.size,info.mtimeMs]));
}

/** Only the execution node reads its native networking configuration.
 * Never transport raw doctor output, proxy settings or environment values. */
export async function compareNodeCodex(profile:AgentProfile, manual:boolean) {
  const executable=profile.executable;
  const windows=process.platform==='win32';
  if (profile.provider!=='codex' || !executable || !path.isAbsolute(executable) || profile.executable_args.length ||
      path.basename(executable).toLowerCase()!==(windows?'codex.exe':'codex')) throw Error('Unsupported Codex launch.');
  const explicit=profile.environment_keys.some(key=>/^(?:HTTPS?|ALL|NO)_PROXY$/i.test(key)) ||
    Object.entries(process.env).some(([key,value])=>!!value && /^(?:HTTPS?|ALL)_PROXY$/i.test(key));
  const scope=explicit ? undefined : await codexSystemScope(executable);
  const signal=AbortSignal.timeout(47000);
  const standard=manual || scope ? await probeCodexNetwork(profile,executable,false,signal) : null;
  const system=windows && (manual || (scope && standard && !standard.websocket))
    ? await probeCodexNetwork(profile,executable,true,signal) : null;
  const eligible=!!scope && scope===await codexSystemScope(executable);
  return {standard,system,scope:eligible?scope:null};
}
