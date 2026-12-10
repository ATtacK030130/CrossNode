const stages = ['runtime_binding', 'runtime_lease', 'proc_scan', 'proc_list', 'proc_stat',
  'proc_cmdline', 'proc_cwd', 'windows_processes', 'cgroup_events'] as const;
const errnos = ['EACCES', 'EPERM', 'ENOENT', 'ESRCH', 'EIO', 'ENOTDIR', 'ELOOP', 'EMFILE', 'ENFILE'] as const;

export interface RuntimeStopDiagnostic {
  stage: typeof stages[number];
  errno?: typeof errnos[number];
  uid_match?: boolean;
  gid_match?: boolean;
  cgroup_isolated?: boolean;
  cgroup_checked?: boolean;
}

/** Only fixed enum values and booleans can cross the process boundary. */
export function readRuntimeStopDiagnostic(value: unknown): RuntimeStopDiagnostic | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const row = value as Record<string, unknown>;
  const stage = stages.find(stage => stage === row.stage);
  if (!stage) return;
  const diagnostic: RuntimeStopDiagnostic = {stage};
  const errno = errnos.find(errno => errno === row.errno);
  if (errno) diagnostic.errno = errno;
  for (const key of ['uid_match', 'gid_match', 'cgroup_isolated', 'cgroup_checked'] as const) {
    const field = row[key];
    if (typeof field === 'boolean') diagnostic[key] = field;
  }
  return diagnostic;
}

export interface RuntimeStopResult {
  stopped: boolean;
  reason?: string;
  lease_released?: boolean;
  diagnostic?: RuntimeStopDiagnostic;
}
