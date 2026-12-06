import { canonical } from '../../p0-host/src/hash.ts';
import { fail } from '../../contracts/src/index.ts';
import { agentProfileSchema } from '../../agent-host/src/profile.ts';
import type { AgentProfile, AgentProfileRecord } from '../../agent-host/src/profile.ts';
import type { AgentLoadResult } from '../../agent-host/src/agent-loader.ts';
import { withoutDshConfigurationPins } from './agent-profiles.ts';
import type { AgentProfiles } from './agent-profiles.ts';

type MetadataLoader = (profile: AgentProfile) => Promise<Pick<AgentLoadResult, 'profile' | 'configuration_ready' | 'issues'>>;

/**
 * Explicit Owner submissions may refresh data-only native DSH pins. Keep the selected
 * executable, node, configuration/controlled homes, routes and credential references;
 * neither historical snapshots nor running sessions are modified. Resume still checks
 * saved/current endpoint, account-reference and selected-model evidence before launch.
 */
export async function refreshDshAgentConfiguration(
  profiles: AgentProfiles,
  profileId: string,
  load: MetadataLoader,
): Promise<AgentProfileRecord> {
  const original = profiles.get(profileId);
  if (original.archived_at || original.provider !== 'dsh' || original.native_config?.kind !== 'dsh')
    return original;
  const { revision, created_at: _created, updated_at: _updated, archived_at: _archived, ...before } = original;
  const loaded = await load(before);
  if (!loaded.configuration_ready)
    fail('NATIVE_CONFIG_UNAVAILABLE', 'The current DSH configuration could not be loaded.');
  const next = agentProfileSchema.parse({ ...loaded.profile, id: original.id, name: original.name });
  if (canonical(withoutDshConfigurationPins(next)) !== canonical(withoutDshConfigurationPins(before)))
    fail('NATIVE_CONFIG_CHANGED', 'The DSH connection binding changed. Review and reload the Agent configuration.');
  const current = profiles.get(profileId);
  const { revision: currentRevision, created_at: _currentCreated, updated_at: _currentUpdated,
    archived_at: _currentArchived, ...currentConfig } = current;
  if (current.archived_at || (currentRevision !== revision && canonical(currentConfig) !== canonical(next)))
    fail('VERSION_CONFLICT', 'The Agent profile changed while reading native configuration.');
  if (canonical(currentConfig) === canonical(next)) return current;
  return profiles.update(profileId, revision, next);
}
