import { pathToFileURL } from 'node:url';
import type { AgentProfile } from '../../agent-host/src/profile.ts';
import { resolveDshRuntimeControlModules } from '../../agent-host/src/dsh-session-controls.ts';

/** Read public capabilities from the selected installation without booting an Agent. */
export async function localDshCommandSupport(profile: Pick<AgentProfile,'provider'|'node_id'|'executable'|'executable_args'>) {
  const absent = {plan:false,permission:false,goal:false};
  if (profile.provider !== 'dsh' || profile.node_id !== 'local' || !profile.executable) return absent;
  try {
    const modules = await resolveDshRuntimeControlModules(profile.executable,profile.executable_args);
    if (!modules?.nativeState || !modules.queryCommands) return absent;
    if (!modules.nativeStateVerified) {
      const sdk = await import(pathToFileURL(modules.server).href);
      if (typeof sdk.HarnessSdkJsonRpcServer?.prototype.query !== 'function') return absent;
    }
    return {plan:true,permission:!!modules.nativePermissions,goal:true};
  } catch { return absent; }
}
