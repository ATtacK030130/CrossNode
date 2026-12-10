import * as fs from 'node:fs';
import {spawn} from 'node:child_process';
import path from 'node:path';

const cgroupRoot = '/sys/fs/cgroup';
const bootIdFile = '/proc/sys/kernel/random/boot_id';
const cgroupNamespace = '/proc/self/ns/cgroup';
const cgroup2Magic = 0x63677270;
const scopeReady = 'crossnode-scope-ready\n';
// Keep arguments opaque to systemd versions that expand environment references.
const scopeGate = String.raw`
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const [expectedPaths, executable, ...args] = JSON.parse(Buffer.from(process.argv[1], 'base64').toString());
try {
  const entries = fs.readFileSync('/proc/self/cgroup', 'utf8').split('\n').filter(line => line.startsWith('0::'));
  if (entries.length !== 1) process.exit(1);
  const actual = entries[0].slice(3);
  if (!Array.isArray(expectedPaths) || !expectedPaths.includes(actual)) process.exit(1);
  const events = fs.readFileSync('/sys/fs/cgroup' + actual + '/cgroup.events', 'utf8').split('\n');
  if (!events.includes('populated 1')) process.exit(1);
} catch { process.exit(1); }
process.stdout.write('crossnode-scope-ready\n');
process.stdin.setEncoding('utf8');
let permit = '';
process.stdin.on('data', data => {
  permit += data;
  if (permit.length > 3) process.exit(1);
});
process.stdin.once('end', () => {
  if (permit !== 'go\n') return;
  const worker = spawn(executable, args, {cwd:process.cwd(), detached:true, stdio:'ignore', env:process.env});
  worker.once('error', () => {process.exitCode = 1;});
  worker.unref();
});
`;

export type RuntimeCgroupIo = Pick<typeof fs, 'readFileSync' | 'readlinkSync' | 'statfsSync' | 'statSync' | 'lstatSync'>;

export interface RuntimeCgroupBinding {
  path: string;
  mount_identity: string;
  namespace: string;
}

function scopeUnit(lease: unknown): string | undefined {
  if (typeof lease === 'string' && /^[a-f0-9]{64}$/.test(lease)) return 'crossnode-runtime-' + lease + '.scope';
}

function expectedScopePaths(unit: string, uid: number): readonly [string, string] {
  return [
    '/user.slice/user-' + uid + '.slice/user@' + uid + '.service/app.slice/' + unit,
    '/app.slice/' + unit,
  ];
}

function currentCgroupMount(io: RuntimeCgroupIo): string | undefined {
  if (io.statfsSync(cgroupRoot).type !== cgroup2Magic) return;
  const root = io.statSync(cgroupRoot, {bigint:true});
  return String(root.dev) + ':' + String(root.ino);
}

function population(contents: string): boolean | undefined {
  const fields = contents.split('\n').filter(line => /^populated(?:\s|$)/.test(line));
  if (fields.length === 1 && /^populated [01]$/.test(fields[0]!)) return fields[0] === 'populated 1';
}

/** The worker checks its own unified membership before publishing its owner.
 * Children inherit that cgroup across fork/exec, including after setsid(). */
export function verifiedRuntimeCgroup(lease: string, uid: number, io: RuntimeCgroupIo = fs): RuntimeCgroupBinding | undefined {
  const unit = scopeUnit(lease);
  if (!unit) return;
  try {
    const allowed = expectedScopePaths(unit, uid);
    const entries = io.readFileSync('/proc/self/cgroup', 'utf8').split('\n').filter(line => line.startsWith('0::'));
    if (entries.length !== 1) return;
    const actual = entries[0]!.slice(3);
    if (!allowed.includes(actual)) return;
    const mount_identity = currentCgroupMount(io);
    const namespace = io.readlinkSync(cgroupNamespace);
    if (!mount_identity || !/^cgroup:\[\d+\]$/.test(namespace)) return;
    if (population(io.readFileSync(cgroupRoot + actual + '/cgroup.events', 'utf8')) === true)
      return {path:actual, mount_identity, namespace};
  } catch { /* The V1 scan remains available on unprivileged hosts. */ }
}

/** Undefined selects V1. A reaped scope is evidence only after its verified
 * owner recorded a clean closure, on the same boot and cgroup filesystem view. */
export function runtimeCgroupPopulated(owner: Record<string, unknown> | null, lease: unknown, uid: number,
    io: RuntimeCgroupIo = fs): boolean | undefined {
  const unit = scopeUnit(lease);
  if (!unit || owner?.version !== 1 || owner.lease_sha256 !== lease || !['running', 'closed'].includes(String(owner.state)) ||
      !Number.isSafeInteger(owner.pid) || Number(owner.pid) < 1 ||
      typeof owner.boot_id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner.boot_id)) return;
  const binding = owner.cgroup as Partial<RuntimeCgroupBinding> | undefined;
  const allowed = expectedScopePaths(unit, uid);
  if (typeof binding?.path !== 'string' || !allowed.includes(binding.path) || typeof binding.mount_identity !== 'string' ||
      typeof binding.namespace !== 'string' || !/^cgroup:\[\d+\]$/.test(binding.namespace)) return;
  const directory = cgroupRoot + binding.path;
  try {
    if (io.readFileSync(bootIdFile, 'utf8').trim() !== owner.boot_id ||
        io.readlinkSync(cgroupNamespace) !== binding.namespace ||
        currentCgroupMount(io) !== binding.mount_identity) return;
  } catch { return; }
  try {
    if (io.statfsSync(directory).type !== cgroup2Magic) return;
    return population(io.readFileSync(directory + '/cgroup.events', 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || owner.state !== 'closed') return;
  }
  try {
    io.lstatSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
  }
}

/** Keep a fallback launch safe even when systemd-run is slow or exits late:
 * until the gate receives permission on its private pipe, it cannot exec Node.
 * After granting it, the control service must never launch a second worker. */
export async function tryLaunchRuntimeScope(lease: string, cwd: string, executable: string, args: string[]): Promise<boolean> {
  const unit = scopeUnit(lease), uid = process.getuid?.();
  if (process.platform !== 'linux' || !unit || uid === undefined) return false;
  const userRuntime = process.env.XDG_RUNTIME_DIR && path.isAbsolute(process.env.XDG_RUNTIME_DIR)
    ? process.env.XDG_RUNTIME_DIR
    : '/run/user/' + uid;
  const systemdRun = ['/usr/bin/systemd-run', '/bin/systemd-run'].find(file => fs.existsSync(file));
  if (!systemdRun) return false;
  try {
    if (!currentCgroupMount(fs) || !fs.statSync(path.join(userRuntime,'bus')).isSocket()) return false;
  } catch { return false; }

  const launch = Buffer.from(JSON.stringify([expectedScopePaths(unit,uid), executable, ...args])).toString('base64');
  return new Promise(resolve => {
    const child = spawn(systemdRun,['--user','--scope','--quiet','--slice=app.slice','--unit='+unit,
      '--',process.execPath,'-e',scopeGate,launch], {
      cwd, detached:true, stdio:['pipe','pipe','ignore'],
      env:{...process.env,XDG_RUNTIME_DIR:userRuntime},
    });
    let settled = false;
    let greeting = '';
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ready) child.stdin.end('go\n');
      else child.stdin.destroy();
      child.stdout.destroy();
      child.unref();
      resolve(ready);
    };
    const timer = setTimeout(() => finish(false), 1500);
    child.on('error', () => finish(false));
    child.stdin.on('error', () => finish(false));
    child.stdout.on('error', () => finish(false));
    child.once('exit', () => finish(false));
    child.stdout.on('data', (chunk: Buffer) => {
      greeting += chunk.toString('utf8');
      if (greeting === scopeReady) finish(true);
      else if (!scopeReady.startsWith(greeting)) finish(false);
    });
  });
}
