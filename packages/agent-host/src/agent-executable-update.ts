import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export interface ManagedAgentInstallation {
  installationRoot: string;
  stableExecutable: string;
  version?: string;
}
const version = /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?(?:\.exe)?$/;

/** Recognize installer-owned paths, without resolving links or inspecting another node's disk. */
export function managedClaudeInstallation(executable: string, platform: NodeJS.Platform = process.platform): ManagedAgentInstallation | undefined {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  if (!paths.isAbsolute(executable) || /[\0\r\n]/.test(executable)) return;
  if (windows && !/^[a-z]:[\\/]/i.test(executable)) return;
  const normalized = paths.normalize(executable).replaceAll('\\', '/');
  // A path containing traversal is not an installation reference to reinterpret.
  if (executable.replaceAll('\\', '/').split('/').some(part => part === '..' || part === '.')) return;
  const compared = windows ? normalized.toLowerCase() : normalized;
  const marker = '/.local/share/claude/versions/';
  const offset = compared.lastIndexOf(marker);
  let home: string;
  let selectedVersion: string | undefined;
  if (offset > 0) {
    selectedVersion = normalized.slice(offset + marker.length);
    if (!version.test(selectedVersion)) return;
    home = normalized.slice(0, offset);
  } else {
    const suffix = windows ? '/.local/bin/claude.exe' : '/.local/bin/claude';
    if (!compared.endsWith(suffix)) return;
    home = normalized.slice(0, -suffix.length);
    if (!home) return;
  }
  const installationRoot = paths.join(home, '.local', 'share', 'claude');
  const stableExecutable = paths.join(home, '.local', 'bin', windows ? 'claude.exe' : 'claude');
  return { installationRoot: windows ? installationRoot.toLowerCase() : installationRoot,
    stableExecutable, ...(selectedVersion ? { version: selectedVersion } : {}) };
}

/** Path semantics belong to the runtime node, not the coordinator's OS. */
export function managedAgentInstallation(provider: string, executable: string): ManagedAgentInstallation | undefined {
  return provider === 'claude' ? managedClaudeInstallation(executable, /^[a-z]:[\\/]/i.test(executable) ? 'win32' : 'linux') : undefined;
}

export interface AgentExecutableUpdate {
  executable: string;
  changed: boolean;
  reason?: 'managed_installation_entry';
  installation?: ManagedAgentInstallation;
}
type FileStat = { isFile(): boolean; size: number; dev?: number; ino?: number; mtimeMs?: number };
type FileSystem = {
  stat(filename: string): Promise<FileStat>;
  realpath(filename: string): Promise<string>;
  access(filename: string, mode: number): Promise<void>;
  readdir?(directory: string): Promise<string[]>;
  fingerprint?(filename: string, expected: FileStat, deadline: number): Promise<string>;
};

const sameFile = (a: FileStat,b: FileStat) => a.size === b.size && a.dev === b.dev && a.ino === b.ino && a.mtimeMs === b.mtimeMs;
const verifiedCopies = new WeakMap<FileSystem, Map<string,{stable:FileStat;candidate:string;stat:FileStat}>>();
async function fingerprint(filename: string, expected: FileStat, deadline: number): Promise<string> {
  const handle = await fs.open(filename,'r');
  try {
    if (!sameFile(await handle.stat(),expected)) throw Error('Executable changed');
    const digest = createHash('sha256'), buffer = Buffer.alloc(256*1024);
    let offset=0;
    while(offset<expected.size) {
      if(performance.now()>deadline)throw Error('Executable verification deadline');
      const read=await handle.read(buffer,0,Math.min(buffer.length,expected.size-offset),offset);
      if(!read.bytesRead)throw Error('Executable truncated');
      digest.update(buffer.subarray(0,read.bytesRead));offset+=read.bytesRead;
    }
    if (!sameFile(await handle.stat(),expected) || !sameFile(await fs.stat(filename),expected)) throw Error('Executable changed');
    return digest.digest('hex');
  } finally { await handle.close(); }
}

async function copiedWindowsLauncher(managed: ManagedAgentInstallation, filesystem: FileSystem): Promise<boolean> {
  if(!filesystem.readdir || !filesystem.fingerprint)return false;
  const directory=path.win32.join(managed.installationRoot,'versions');
  const equal=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
  if(!equal(await filesystem.realpath(directory),directory))return false;
  const names=(await filesystem.readdir(directory)).filter(name=>version.test(name));
  if(names.length>64)return false;
  const stable=await filesystem.stat(managed.stableExecutable);
  if(!stable.isFile()||stable.size<1024||stable.size>512*1024*1024)return false;
  const cache=verifiedCopies.get(filesystem)??new Map<string,{stable:FileStat;candidate:string;stat:FileStat}>();
  verifiedCopies.set(filesystem,cache);
  const saved=cache.get(managed.stableExecutable);
  try {
    if(saved && sameFile(stable,saved.stable) && equal(await filesystem.realpath(saved.candidate),saved.candidate) &&
      sameFile(await filesystem.stat(saved.candidate),saved.stat))return true;
  } catch { /* An updater may remove a cached version while keeping the launcher. */ }
  cache.delete(managed.stableExecutable);
  const deadline=performance.now()+10000;
  let remaining=2*1024*1024*1024, stableHash:string|undefined;
  // Newest names are checked first only to reduce I/O. Selection still requires identical bytes.
  for(const name of names.sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))) {
    if(performance.now()>deadline)return false;
    const candidate=path.win32.join(directory,name);
    if(!equal(await filesystem.realpath(candidate),candidate))continue;
    const stat=await filesystem.stat(candidate);
    if(!stat.isFile()||stat.size!==stable.size)continue;
    const hardlink=stable.dev!==undefined && stable.ino!==undefined && stable.ino!==0 && stable.dev===stat.dev && stable.ino===stat.ino;
    let matches=hardlink;
    if(!matches) {
      const bytes=stat.size+(stableHash?0:stable.size);
      if(bytes>remaining)return false;
      remaining-=bytes;
      stableHash??=await filesystem.fingerprint(managed.stableExecutable,stable,deadline);
      matches=stableHash===await filesystem.fingerprint(candidate,stat,deadline);
    }
    if(matches && sameFile(stable,await filesystem.stat(managed.stableExecutable)) &&
      sameFile(stat,await filesystem.stat(candidate)) && equal(await filesystem.realpath(candidate),candidate) &&
      equal(await filesystem.realpath(managed.stableExecutable),managed.stableExecutable)) {
      if(cache.size>=64)cache.delete(cache.keys().next().value!);
      cache.set(managed.stableExecutable,{stable,candidate,stat});
      return true;
    }
  }
  return false;
}
const defaultFilesystem: FileSystem = { ...fs, readdir: directory=>fs.readdir(directory), fingerprint };

/** Run on the Agent node. Never scan PATH or switch an explicit custom installation. */
export async function resolveAgentExecutableUpdate(
  input: { provider: string; executable: string; executable_args?: readonly string[] },
  options: { platform?: NodeJS.Platform; filesystem?: FileSystem } = {},
): Promise<AgentExecutableUpdate> {
  const unchanged = { executable: input.executable, changed: false };
  if (input.provider !== 'claude' || input.executable_args?.length) return unchanged;
  const platform = options.platform ?? process.platform;
  const managed = managedClaudeInstallation(input.executable, platform);
  if (!managed?.version) return unchanged;
  const filesystem: FileSystem = options.filesystem ?? defaultFilesystem;
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const equal = (a: string,b: string) => platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  try {
    const target = await filesystem.realpath(managed.stableExecutable);
    const destination = managedClaudeInstallation(target, platform);
    const linked = destination?.version && equal(destination.installationRoot,managed.installationRoot);
    const copied = !linked && platform==='win32' && equal(target,managed.stableExecutable)
      && await copiedWindowsLauncher(managed,filesystem);
    if (!linked && !copied) return unchanged;
    const stat = await filesystem.stat(target);
    if (!stat.isFile() || stat.size < 1024) return unchanged;
    await filesystem.access(managed.stableExecutable, constants.X_OK);
    const root = await filesystem.realpath(managed.installationRoot);
    if (!equal(paths.normalize(root), paths.normalize(managed.installationRoot))) return unchanged;
    return { executable: managed.stableExecutable, changed: true, reason: 'managed_installation_entry', installation: managed };
  } catch {
    // Preserve the registered path on missing/denied/ambiguous replacements;
    // the normal launcher will report the original failure accurately.
    return unchanged;
  }
}
