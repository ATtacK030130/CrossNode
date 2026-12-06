import os from 'node:os';
import { z } from 'zod';
import { agentProfileSchema } from '../../agent-host/src/profile.ts';
import type { AgentProfileRecord } from '../../agent-host/src/profile.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import { previewAgentProfile } from './agent-runtime.ts';
import type { Nodes } from './nodes.ts';

/** Keep the actual profile's cross-field checks while allowing an unsaved form. */
export const draftAgentProfileSchema = z
  .object({
    ...agentProfileSchema.shape,
    id: agentProfileSchema.shape.id.optional(),
    name: agentProfileSchema.shape.name.optional(),
  })
  .strict()
  .superRefine((profile, context) => {
    const parsed = agentProfileSchema.safeParse({
      ...profile,
      id: profile.id ?? 'draft-agent-test',
      name: profile.name ?? 'Unsaved Agent test',
    });
    if (!parsed.success)
      for (const issue of parsed.error.issues)
        context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  });
export type DraftAgentProfileInput = z.input<typeof draftAgentProfileSchema>;

export function normalizeDraftAgentProfile(input: unknown) {
  const draft = draftAgentProfileSchema.parse(input);
  return agentProfileSchema.parse({
    ...draft,
    id: draft.id ?? 'draft-agent-test',
    name: draft.name ?? 'Unsaved Agent test',
  });
}

/** Resolves the same executable as a real session, without registering anything. */
export function prepareDraftAgentProfile(input: unknown, nodes: Nodes) {
  const profile = normalizeDraftAgentProfile(input);
  const record: AgentProfileRecord = {
    ...profile,
    revision: 0,
    created_at: '1970-01-01T00:00:00.000Z',
    updated_at: '1970-01-01T00:00:00.000Z',
    archived_at: null,
  };
  const preview = previewAgentProfile(record, nodes);
  const node = profile.node_id === 'local' ? null : nodes.config(profile.node_id);
  const nodeRevision = node ? nodes.get(node.id).revision : null;
  return {
    profile,
    record,
    preview,
    // Include every draft field and node revision/configuration. In particular, a
    // changed inherited executable or authentication reference invalidates a test.
    draft_hash: hash(canonical({ profile, node, node_revision: nodeRevision })),
    resolved_executable: preview.executable,
    executable_source: profile.executable === undefined ? ('node' as const) : ('profile' as const),
    node_id: profile.node_id,
    node_revision: nodeRevision,
    node_runtime_hash: preview.node_runtime_hash,
    execution_user: node ? (node.execution_user ?? node.username) : os.userInfo().username,
    node_connected: node ? nodes.live.has(node.id) : null,
    draft: true as const,
    registered: false as const,
    execution_performed: false as const,
    model_called: false as const,
    authentication_checked: false as const,
  };
}

export const prepareDraft = prepareDraftAgentProfile;
export type PreparedAgentDraft = ReturnType<typeof prepareDraftAgentProfile>;
