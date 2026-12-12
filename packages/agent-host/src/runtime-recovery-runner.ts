import os from 'node:os';
import { matchesExecutionUser, probeRemoteRuntimeStopped } from './runtime-recovery-probe.ts';

const globalInput = globalThis as typeof globalThis & {__crossnodeRuntimeRecoveryInput?: unknown};
const input = globalInput.__crossnodeRuntimeRecoveryInput as Record<string, unknown> | undefined;
delete globalInput.__crossnodeRuntimeRecoveryInput;
const user = os.userInfo().username;
if (!input || !matchesExecutionUser(input.execution_user, user) || typeof input.provider !== 'string' ||
    typeof input.runtime_directory !== 'string' ||
    (input.dsh_home !== undefined && typeof input.dsh_home !== 'string')) {
  process.stdout.write(JSON.stringify({stopped:false,reason:'EXECUTION_USER_MISMATCH',execution_user:user})+'\n');
  process.exitCode=1;
} else {
  const result=await probeRemoteRuntimeStopped({provider:input.provider,runtime_directory:input.runtime_directory,
    ...(typeof input.expected_lease_sha256==='string'?{expected_lease_sha256:input.expected_lease_sha256}:{}),
    ...(typeof input.dsh_home==='string'?{dsh_home:input.dsh_home}:{})});
  process.stdout.write(JSON.stringify({...result,execution_user:user,...(result.stopped && typeof input.expected_lease_sha256==='string'?{verified_lease:input.expected_lease_sha256}:{})})+'\n');
}
