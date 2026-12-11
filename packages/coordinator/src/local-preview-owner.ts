import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Host } from '../../p0-host/src/host.ts';
import { CrossnodeError } from '../../contracts/src/index.ts';
import {
  hasWindowsSysHelper,
  sysHelperPreviewListeners,
} from '../../platform/src/windows-syshelper.ts';

interface ProcessRecord { pid: number; parent_pid: number; created_at: string; uid?: number; process_group?: number }
interface ListenerRecord { pid: number; address: string; uid?: number }
export interface LocalPreviewObservation { processes: ProcessRecord[]; listeners: ListenerRecord[]; execution_uid?: number }
export interface OwnedLocalPreview {
  operation_id: string;
  profile_id?: string;
  done: Promise<void>;
  isCurrent(): boolean;
  assertOwned(): Promise<void>;
}
interface PreviewDependencies {
  platform?: string;
  inspect?: (port: number) => Promise<LocalPreviewObservation>;
}
const execute = promisify(execFile);

/** Port and process identities only: command lines and environment contents
 * never leave the OS query. No process is stopped or adopted by saved PID. */
async function observeWindowsListener(port: number): Promise<LocalPreviewObservation> {
  let value: LocalPreviewObservation;
  if (hasWindowsSysHelper()) {
    value = await sysHelperPreviewListeners(port);
  } else {
    const { stdout } = await execute('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding; $ErrorActionPreference='Stop'; $port=[int]$env:CROSSNODE_PREVIEW_PORT_QUERY; $listeners=@(Get-NetTCPConnection -State Listen -ErrorAction Stop|Where-Object {$_.LocalPort -eq $port}|ForEach-Object {@{pid=[int]$_.OwningProcess;address=$_.LocalAddress}}); $processes=@(Get-CimInstance Win32_Process -ErrorAction Stop|ForEach-Object {if($_.CreationDate -and $_.ProcessId -gt 0){@{pid=[int]$_.ProcessId;parent_pid=[int]$_.ParentProcessId;created_at=$_.CreationDate.ToUniversalTime().ToString('o',[Globalization.CultureInfo]::InvariantCulture)}}}); @{listeners=$listeners;processes=$processes}|ConvertTo-Json -Depth 4 -Compress",
    ], { windowsHide: true, timeout: 7000, maxBuffer: 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, CROSSNODE_PREVIEW_PORT_QUERY: String(port) } });
    value = JSON.parse(stdout.trim());
  }
  if (!Array.isArray(value.processes) || !Array.isArray(value.listeners) ||
      value.processes.length > 20000 || value.listeners.length > 1000 ||
      !value.processes.every((p: ProcessRecord) => Number.isInteger(p.pid) && p.pid > 0 &&
        Number.isInteger(p.parent_pid) && p.parent_pid >= 0 && Number.isFinite(Date.parse(p.created_at))) ||
      !value.listeners.every((p: ListenerRecord) => Number.isInteger(p.pid) && p.pid > 0 && typeof p.address === 'string'))
    throw new Error('Local listener identity could not be verified.');
  return value;
}

/** Parse only ps identities and lsof's numeric socket fields. Foreign-user
 * listeners remain in the result so they cannot hide behind an owned listener. */
export function parseMacPreviewObservation(port: number, uid: number, processes: string, sockets: string): LocalPreviewObservation {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(uid) || uid < 0)
    throw new Error('Invalid macOS listener query.');
  const observed: LocalPreviewObservation = {processes: [], listeners: [], execution_uid: uid};
  for (const line of processes.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/);
    if (!row) throw new Error('Local process identity could not be verified.');
    if (Number(row[3]) !== uid) continue;
    if (!/^[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}$/.test(row[5]))
      throw new Error('Local process creation time could not be verified.');
    const started = Date.parse(row[5] + ' UTC');
    if (!Number.isFinite(started)) throw new Error('Local process creation time is invalid.');
    observed.processes.push({pid: Number(row[1]), parent_pid: Number(row[2]), uid,
      process_group: Number(row[4]), created_at: new Date(started).toISOString()});
  }
  let pid: number | undefined, owner: number | undefined, type = '';
  for (const line of sockets.split(/\r?\n/)) {
    if (!line) continue;
    const field = line[0], value = line.slice(1);
    if (field === 'p') {
      if (!/^\d+$/.test(value) || Number(value) <= 0) throw new Error('Invalid listener process identity.');
      pid = Number(value); owner = undefined; type = '';
    } else if (field === 'u') {
      if (!/^\d+$/.test(value)) throw new Error('Invalid listener user identity.');
      owner = Number(value);
    } else if (field === 'f') type = '';
    else if (field === 't') type = value;
    else if (field === 'n') {
      if (!pid || owner === undefined || !['IPv4', 'IPv6'].includes(type))
        throw new Error('Incomplete listener identity.');
      const address = /^(.*):(\d+)$/.exec(value);
      if (!address || Number(address[2]) !== port) throw new Error('Unexpected listener port.');
      const host = address[1].replace(/^\[|\]$/g, '');
      observed.listeners.push({pid, uid: owner,
        address: host === '*' ? (type === 'IPv6' ? '::' : '0.0.0.0') : host});
    }
  }
  if (observed.processes.length > 20000 || observed.listeners.length > 1000)
    throw new Error('Local listener observation is too large.');
  return observed;
}

export async function observeMacPreviewListener(port: number): Promise<LocalPreviewObservation> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local listener port.');
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('The execution user could not be verified.');
  const options = {timeout: 7000, maxBuffer: 1024 * 1024, encoding: 'utf8' as const,
    env: {...process.env, LC_ALL: 'C', TZ: 'UTC'}};
  const [processes, sockets] = await Promise.all([
    execute('/bin/ps', ['-axo', 'pid=,ppid=,uid=,pgid=,lstart='], options).then(result => result.stdout),
    execute('/usr/sbin/lsof', ['-nP', '-a', '-iTCP:' + port, '-sTCP:LISTEN', '-Fputn'], options)
      .then(result => result.stdout, error => {
        // lsof uses 1 when no selected files exist. Other errors are not absence.
        if (error.code === 1 && !error.stdout?.trim() && !error.stderr?.trim()) return '';
        throw error;
      }),
  ]);
  return parseMacPreviewObservation(port, uid, processes, sockets);
}

function targetAddress(value: string): { url: URL; port: number; addresses: Set<string> } | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return { url, port, addresses: new Set(url.hostname === '127.0.0.1' ? ['127.0.0.1', '0.0.0.0', '::'] :
      url.hostname === '[::1]' ? ['::1', '::'] : ['127.0.0.1', '0.0.0.0', '::1', '::']) };
  } catch { return null; }
}

/** Recognize only servers inside a currently owned command tree for this Host.
 * Registered services and Owner terminal previews retain their separate paths.
 * Unsupported platforms return no proof rather than allowing every loopback. */
export async function findOwnedLocalPreview(host: Host, value: string, deps: PreviewDependencies = {}): Promise<OwnedLocalPreview | null> {
  const target = targetAddress(value);
  const platform = deps.platform ?? process.platform;
  if (!target || !['win32', 'darwin'].includes(platform)) return null;
  const roots = [...host.commands.running].filter(([, state]) =>
    !!state.child.pid && state.child.exitCode === null && state.child.signalCode === null &&
    !state.cancelled && !state.timedOut);
  if (!roots.length) return null;
  const current = (operation: string, state: typeof roots[number][1]) =>
    host.commands.running.get(operation) === state && state.child.exitCode === null &&
    state.child.signalCode === null && !state.cancelled && !state.timedOut;
  const inspect = deps.inspect ?? (platform === 'darwin' ? observeMacPreviewListener : observeWindowsListener);
  type Ownership = { operation: string; state: typeof roots[number][1]; root: ProcessRecord };
  const locate = (observed: LocalPreviewObservation) => {
    if (platform === 'darwin' && (!Number.isInteger(observed.execution_uid) || observed.execution_uid! < 0)) return null;
    const processes = new Map(observed.processes.map(p => [p.pid, p]));
    const candidates = observed.listeners.filter(listener => target.addresses.has(listener.address));
    if (!candidates.length) return null;
    let selected: Ownership | null = null;
    for (const listener of candidates) {
      if (platform === 'darwin' && listener.uid !== observed.execution_uid) return null;
      let node = processes.get(listener.pid), found: Ownership | null = null;
      const group = node?.process_group;
      const visited = new Set<number>();
      while (node && !visited.has(node.pid) && visited.size < 256) {
        visited.add(node.pid);
        if (platform === 'darwin' && (node.uid !== observed.execution_uid || node.process_group !== group)) break;
        const owner = roots.find(([id, state]) => state.child.pid === node!.pid && current(id, state));
        if (owner) {
          // Commands starts POSIX roots with detached:true. A daemon that has
          // left that process group is not adopted merely through a saved PPID.
          if (platform !== 'darwin' || group === node.pid)
            found = {operation:owner[0], state:owner[1], root:node};
          break;
        }
        const parent = processes.get(node.parent_pid);
        // A newer process cannot be this process's original parent: its PID
        // was reused. Never bridge that stale parent ID into an owned Job.
        if (!parent || Date.parse(parent.created_at) > Date.parse(node.created_at)) break;
        node = parent;
      }
      if (!found || (selected && selected.operation !== found.operation)) return null;
      selected = found;
    }
    return selected;
  };
  let found: ReturnType<typeof locate>;
  try { found = locate(await inspect(target.port)); } catch { return null; }
  if (!found || !current(found.operation, found.state)) return null;
  const owned = found;
  const rootCreatedAt = owned.root.created_at;
  let profile: string | undefined;
  try {
    const result = host.store.localGet(owned.operation).result as {profile_id?:unknown} | null;
    if (typeof result?.profile_id === 'string') profile = result.profile_id;
  } catch { /* Optional UI label; the live process handle is the authority. */ }
  return {
    operation_id: owned.operation,
    ...(profile ? {profile_id:profile} : {}),
    done: owned.state.done,
    isCurrent: () => current(owned.operation, owned.state),
    assertOwned: async () => {
      const denied = () => { throw new CrossnodeError('SCOPE_DENIED', '该本地端口已不属于当前项目运行中的命令，请重新启动项目服务。'); };
      if (!current(owned.operation, owned.state)) return denied();
      let latest: ReturnType<typeof locate>;
      try { latest = locate(await inspect(target.port)); } catch { return denied(); }
      if (!latest || latest.operation !== owned.operation || latest.state !== owned.state ||
          latest.root.created_at !== rootCreatedAt || !current(owned.operation, owned.state)) return denied();
    },
  };
}
