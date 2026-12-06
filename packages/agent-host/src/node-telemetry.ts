import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { execFile } from 'node:child_process';
import {
  hasWindowsSysHelper,
  sysHelperFixedDrives,
} from '../../platform/src/windows-syshelper.ts';
import path from 'node:path';

const percent = (used: number, total: number) =>
  total > 0 ? Math.round(Math.max(0, Math.min(100, (used / total) * 100)) * 100) / 100 : null;
const text = async (filename: string) => fs.readFile(filename, 'utf8').catch(() => '');
export function linuxMemory(source: string) {
  const values = Object.fromEntries(
    [...source.matchAll(/^([A-Za-z_()]+):\s+(\d+)\s+kB$/gm)].map((m) => [
      m[1],
      Number(m[2]) * 1024,
    ]),
  );
  const total = values.MemTotal;
  if (!total) return null;
  // Older kernels lack MemAvailable; keep the fallback explicitly identified.
  const estimated = values.MemAvailable === undefined;
  const available = Math.min(
    total,
    estimated
      ? (values.MemFree ?? 0) +
          (values.Buffers ?? 0) +
          (values.Cached ?? 0) +
          (values.SReclaimable ?? 0) -
          (values.Shmem ?? 0)
      : values.MemAvailable,
  );
  const availableBytes = Math.max(0, available);
  const swapTotal = values.SwapTotal ?? 0;
  const swapFree = Math.min(swapTotal, values.SwapFree ?? 0);
  return {
    total_bytes: total,
    available_bytes: availableBytes,
    used_bytes: total - availableBytes,
    used_percent: percent(total - availableBytes, total),
    available_estimated: estimated,
    source: 'proc_meminfo' as const,
    swap: {
      total_bytes: swapTotal,
      used_bytes: swapTotal - swapFree,
      used_percent: percent(swapTotal - swapFree, swapTotal),
    },
  };
}
export function linuxMounts(source: string) {
  const ignored = new Set([
    'proc',
    'sysfs',
    'tmpfs',
    'devtmpfs',
    'devpts',
    'cgroup',
    'cgroup2',
    'squashfs',
    'securityfs',
    'debugfs',
    'tracefs',
    'pstore',
    'mqueue',
    'hugetlbfs',
    'fusectl',
    'autofs',
    'binfmt_misc',
    'rpc_pipefs',
    'nsfs',
    'bpf',
    'configfs',
    'efivarfs',
    'selinuxfs',
  ]);
  const decode = (s: string) =>
    s.replace(/\\([0-7]{3})/g, (_, n: string) => String.fromCharCode(parseInt(n, 8)));
  const seen = new Set<string>();
  const mounts: { mount: string; filesystem: string; device: string }[] = [];
  for (const line of source.split('\n')) {
    const [left, right] = line.split(' - ');
    if (!right) continue;
    const fields = left.split(' '),
      detail = right.split(' ');
    if (fields.length < 6 || detail.length < 2 || ignored.has(detail[0])) continue;
    const mount = decode(fields[4]);
    // Bind mounts of single files are not separate disk capacity.
    if (fields[3] !== '/' && mount !== '/') continue;
    const key = fields[2] + ':' + fields[3];
    if (seen.has(key)) continue;
    seen.add(key);
    mounts.push({ mount, filesystem: detail[0], device: decode(detail[1]) });
  }
  return mounts.sort((a, b) =>
    a.mount === '/' ? -1 : b.mount === '/' ? 1 : a.mount.localeCompare(b.mount),
  );
}
export function cpuDelta(before: ReturnType<typeof os.cpus>, after: ReturnType<typeof os.cpus>) {
  if (!before.length || before.length !== after.length) return null;
  let total = 0,
    idle = 0;
  for (let i = 0; i < before.length; i++) {
    const a = before[i].times,
      b = after[i].times;
    const delta = (Object.keys(a) as (keyof typeof a)[]).map((key) => b[key] - a[key]);
    if (delta.some((n) => n < 0)) return null;
    total += delta.reduce((sum, n) => sum + n, 0);
    idle += b.idle - a.idle;
  }
  return percent(total - idle, total);
}
export function osMemory(total: number, free: number) {
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(free) || free < 0) return null;
  const available = Math.min(total, free);
  return { total_bytes: total, available_bytes: available, used_bytes: total - available,
    used_percent: percent(total - available, total), available_estimated: false,
    source: 'os_memory' as const, swap: null };
}

/** Only locally attached fixed volumes. Avoid probing every drive letter or network share. */
export function windowsMounts(source: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { return []; }
  const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  const seen = new Set<string>();
  return rows.flatMap((row: any) => {
    if (typeof row?.DeviceID !== 'string' || !/^[A-Za-z]:$/.test(row.DeviceID)) return [];
    const device = row.DeviceID.toUpperCase();
    if (seen.has(device)) return [];
    seen.add(device);
    const total = Number(row.Size), free = Number(row.FreeSpace);
    const capacity = row.Size != null && row.FreeSpace != null && Number.isSafeInteger(total) && total > 0 && Number.isSafeInteger(free) && free >= 0 && free <= total
      ? { total, free } : undefined;
    return [{ mount: device + '/', device, filesystem: typeof row.FileSystem === 'string' ? row.FileSystem.slice(0, 100) : 'Unknown', ...(capacity ? { capacity } : {}) }];
  }).sort((a, b) => a.mount.localeCompare(b.mount));
}
async function windowsFixedMounts() {
  if (hasWindowsSysHelper()) {
    try {
      const drives = await sysHelperFixedDrives();
      return windowsMounts(JSON.stringify(drives));
    } catch {
      /* Fall back to PowerShell if helper fails unexpectedly. */
    }
  }
  const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Query .NET IO.DriveInfo directly instead of Get-CimInstance so telemetry
  // skips loading CimCmdlets and waking WmiPrvSE.exe on every poll.
  const script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [IO.DriveType]::Fixed -and $_.IsReady } | ForEach-Object { try { [pscustomobject]@{DeviceID=$_.Name.Substring(0,2);FileSystem=$_.DriveFormat;Size=$_.TotalSize;FreeSpace=$_.TotalFreeSpace} } catch {} }) | ConvertTo-Json -Compress";
  return new Promise<ReturnType<typeof windowsMounts>>((resolve) => {
    execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 4000, maxBuffer: 65536, encoding: 'utf8' },
      (error, stdout) => resolve(error ? [] : windowsMounts(stdout)));
  });
}
export async function collectNodeTelemetry(sampleMs = 500) {
  if (!Number.isInteger(sampleMs) || sampleMs < 100 || sampleMs > 2000)
    throw new Error('Invalid sample interval');
  const start = performance.now(),
    before = os.cpus();
  await new Promise((resolve) => setTimeout(resolve, sampleMs));
  const after = os.cpus(),
    interval = performance.now() - start;
  const frequencies = after.map((cpu) => cpu.speed).filter((speed) => speed > 0);
  const platform = os.platform();
  const memory = platform === 'linux' ? linuxMemory(await text('/proc/meminfo')) :
    platform === 'win32' ? osMemory(os.totalmem(), os.freemem()) : null;
  const mounts = platform === 'linux' ? linuxMounts(await text('/proc/self/mountinfo')) :
    platform === 'win32' ? await windowsFixedMounts() : [];
  const selected = mounts.slice(0, 32);
  const disks = await Promise.all(
    selected.map(async (mount) => {
      const { mount: mountPath, device, filesystem } = mount;
      try {
        const capacity = 'capacity' in mount ? mount.capacity : undefined;
        // Node before 18.15 has no statfs. CIM supplies true volume capacity
        // and free bytes, but not the current user's quota-limited availability.
        const s = typeof fs.statfs === 'function' ? await fs.statfs(mountPath).catch(() => null) : null;
        if (!s && !capacity) throw new Error('Disk capacity unavailable');
        const total = s ? s.blocks * s.bsize : capacity!.total,
          free = s ? s.bfree * s.bsize : capacity!.free,
          available = s ? s.bavail * s.bsize : null;
        return {
          mount: mountPath, device, filesystem,
          total_bytes: total,
          free_bytes: free,
          available_bytes: available,
          used_bytes: Math.max(0, total - free),
          reserved_bytes: available === null ? null : Math.max(0, free - available),
          used_percent: percent(Math.max(0, total - free), total),
          status: 'available' as const,
        };
      } catch {
        return {
          mount: mountPath, device, filesystem,
          total_bytes: null,
          free_bytes: null,
          available_bytes: null,
          used_bytes: null,
          reserved_bytes: null,
          used_percent: null,
          status: 'unavailable' as const,
        };
      }
    }),
  );
  const warnings: string[] = [];
  if (platform !== 'linux' && platform !== 'win32') warnings.push('LINUX_MEMORY_AND_DISKS_ONLY');
  else {
    if (!memory) warnings.push('MEMORY_UNAVAILABLE');
    if (!mounts.length) warnings.push('DISKS_UNAVAILABLE');
    if (mounts.length > 32) warnings.push('DISK_LIST_TRUNCATED');
    if (disks.some((d) => d.status !== 'available')) warnings.push('DISK_STAT_UNAVAILABLE');
    if (platform === 'win32') warnings.push('SWAP_UNAVAILABLE');
  }
  return {
    protocol: 1 as const,
    sampled_at: new Date().toISOString(),
    sample_interval_ms: Math.round(interval),
    system: {
      platform: os.platform(),
      architecture: os.arch(),
      kernel_release: os.release(),
      uptime_seconds: Math.floor(os.uptime()),
      scope: 'os_visible' as const,
    },
    cpu: {
      model: (after[0]?.model ?? 'Unknown').slice(0, 200),
      logical_processors: after.length,
      frequency_mhz: frequencies.length
        ? Math.round(frequencies.reduce((sum, speed) => sum + speed, 0) / frequencies.length)
        : null,
      used_percent: cpuDelta(before, after),
      load_average: os.platform() === 'win32' ? null : os.loadavg(),
    },
    memory,
    disks,
    warnings,
  };
}
