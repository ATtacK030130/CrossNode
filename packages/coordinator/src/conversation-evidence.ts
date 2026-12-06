import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { Grant } from '../../contracts/src/index.ts';
import type { Host } from '../../p0-host/src/host.ts';

type Row = Record<string, SQLOutputValue>;
const readableRevocations = new Set(['session_finished', 'session_lost', 'host_closed']);

function profileIdentity(value: SQLOutputValue | undefined) {
  if (typeof value !== 'string') return null;
  const snapshot: unknown = JSON.parse(value);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const profile = snapshot as Record<string, unknown>;
  return typeof profile.profile_id === 'string' &&
    profile.profile_id.length > 0 &&
    Number.isSafeInteger(profile.profile_revision) &&
    Number(profile.profile_revision) > 0
    ? { id: profile.profile_id, revision: profile.profile_revision }
    : null;
}

/**
 * Read-only access to an earlier turn's receipts. Identity comes entirely from
 * coordinator records; native provider IDs and caller-supplied chat IDs never
 * participate. The Host must still authenticate the current grant and use this
 * policy only for reading operations, command output/status and change previews.
 */
export class ConversationEvidence {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  canRead(host: Host, currentGrant: Grant, operationId: string): boolean {
    try {
      const operation = host.store.localGet(operationId);
      return this.canReadGrant(host, currentGrant, operation.grant_id);
    } catch {
      return false;
    }
  }

  canReadGrant(host: Host, currentGrant: Grant, sourceGrantId: string): boolean {
    try {
      // This is an additional historical read policy, never a grant validator.
      if (
        currentGrant.id === sourceGrantId ||
        currentGrant.workspace_id !== host.config.workspace.id ||
        host.store.revoked(currentGrant.id)
      )
        return false;
      const reason = host.store.revocationReason(sourceGrantId);
      if (reason !== null && !readableRevocations.has(reason)) return false;

      const current = this.db
        .prepare(
          `SELECT t.id,t.conversation_id,t.grant_id,
        c.project_id,c.deleted_at,c.agent_profile_id,
        s.project_id AS session_project_id,s.grant_id AS session_grant_id,
        s.provider,s.node_id,s.agent_profile_json
        FROM conversation_turns t JOIN conversations c ON c.id=t.conversation_id
        JOIN agent_sessions s ON s.id=t.id WHERE t.id=?`,
        )
        .get(currentGrant.session_id);
      if (
        !current ||
        current.deleted_at !== null ||
        current.project_id !== host.config.workspace.id ||
        current.session_project_id !== host.config.workspace.id ||
        current.grant_id !== currentGrant.id ||
        current.session_grant_id !== currentGrant.id
      )
        return false;

      const sources = this.db
        .prepare(
          `SELECT t.id,t.conversation_id,t.grant_id,
        s.project_id AS session_project_id,s.grant_id AS session_grant_id,
        s.provider,s.node_id,s.agent_profile_json
        FROM conversation_turns t JOIN agent_sessions s ON s.id=t.id
        WHERE t.grant_id=? AND s.grant_id=?`,
        )
        .all(sourceGrantId, sourceGrantId);
      // A historical grant must identify one trusted turn, not an ambiguous import.
      if (sources.length !== 1) return false;
      const source = sources[0];
      if (
        source.conversation_id !== current.conversation_id ||
        source.session_project_id !== host.config.workspace.id ||
        source.provider !== current.provider ||
        source.node_id !== current.node_id
      )
        return false;
      const currentProfile = profileIdentity(current.agent_profile_json);
      const sourceProfile = profileIdentity(source.agent_profile_json);
      if (
        !currentProfile ||
        !sourceProfile ||
        currentProfile.id !== current.agent_profile_id ||
        sourceProfile.id !== currentProfile.id
      )
        return false;
      // Configuration revisions and model choices do not change chat identity.
      // No execution permission or approval is inherited from that old snapshot.

      const turns = this.db
        .prepare(
          `SELECT id,context_reset FROM conversation_turns
        WHERE conversation_id=? ORDER BY sequence`,
        )
        .all(current.conversation_id);
      const head = this.db
        .prepare(
          `SELECT branch_id FROM conversation_branch_heads
        WHERE conversation_id=?`,
        )
        .get(current.conversation_id);
      let path: string[];
      if (head) {
        const branch = this.db
          .prepare(
            `SELECT path_json FROM conversation_branches
          WHERE id=? AND conversation_id=?`,
          )
          .get(head.branch_id, current.conversation_id);
        if (!branch) return false;
        const ids: unknown = JSON.parse(String(branch.path_json));
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) return false;
        path = ids;
      } else {
        // Legacy conversations have one ordered history until their first fork.
        path = turns.map((turn) => String(turn.id));
      }
      const byId = new Map<string, Row>(turns.map((turn) => [String(turn.id), turn]));
      if (new Set(path).size !== path.length || path.some((id) => !byId.has(id))) return false;
      const currentIndex = path.indexOf(String(current.id));
      const sourceIndex = path.indexOf(String(source.id));
      if (sourceIndex < 0 || currentIndex < 0 || sourceIndex >= currentIndex) return false;
      // Include the current turn: starting fresh must fence all prior receipts.
      return !path
        .slice(sourceIndex + 1, currentIndex + 1)
        .some((id) => Boolean(byId.get(id)!.context_reset));
    } catch {
      // Missing legacy tables/snapshots and corrupt branch records fail closed.
      return false;
    }
  }
}
