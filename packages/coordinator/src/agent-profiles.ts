import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { canonical } from '../../p0-host/src/hash.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import {
  agentProfileSchema,
  agentProfileUpdateSchema,
  agentProfileArchiveSchema,
} from '../../agent-host/src/profile.ts';
import type { AgentProfile, AgentProfileRecord } from '../../agent-host/src/profile.ts';
import { agentConnectionIdentity } from './agent-identity.ts';
import type { AgentIdentityContext } from './agent-identity.ts';

export type { AgentProfileRecord, AgentProfileRow } from '../../agent-host/src/profile.ts';

/** Native DSH pins bind source data; launch/resume separately verifies its semantic evidence. */
export function withoutDshConfigurationPins<T extends Pick<AgentProfile, 'provider' | 'native_config'>>(profile: T): T {
  if (profile.provider !== 'dsh' || profile.native_config?.kind !== 'dsh') return profile;
  const { provider_sha256: _providerPin, catalog_sha256: _catalogPin, ...native } = profile.native_config;
  return { ...profile, native_config: native };
}

/** Display names, DSH source pins, and per-turn preferences do not change the native session store or account identity. */
export function withoutSessionPreferenceFields<
  T extends Pick<
    AgentProfile,
    'provider' | 'native_config' | 'model' | 'reasoning_effort' | 'subagent_policy' | 'web_search' | 'max_turns'
  >,
>(profile: T): Omit<T, 'model' | 'reasoning_effort' | 'subagent_policy' | 'web_search' | 'max_turns'> {
  const {
    model: _model,
    reasoning_effort: _effort,
    subagent_policy: _subagentPolicy,
    web_search: _webSearch,
    max_turns: _maxTurns,
    ...rest
  } = withoutDshConfigurationPins(profile);
  return rest;
}

export class AgentProfiles {
  readonly db: DatabaseSync;
  private readonly identityContext: AgentIdentityContext;

  constructor(db: DatabaseSync, identityContext: AgentIdentityContext = {}) {
    this.db = db;
    this.identityContext = identityContext;
    db.exec(`CREATE TABLE IF NOT EXISTS agent_profiles(
      id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_profile_revisions(
      profile_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      config_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      PRIMARY KEY(profile_id, revision)
    );
    CREATE TABLE IF NOT EXISTS agent_profile_permission_defaults(
      profile_id TEXT PRIMARY KEY,
      permission_id TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`);
    const columns = new Set(db.prepare('PRAGMA table_info(agent_profiles)').all().map((row) => row.name));
    if (!columns.has('deleted_at')) db.exec('ALTER TABLE agent_profiles ADD COLUMN deleted_at TEXT');
  }

  /** New-conversation permission preset. Kept outside the execution binding so
   * changing it never alters runtime hashes or resume compatibility. */
  defaultPermission(profileId: string): string | null {
    id.parse(profileId);
    const row = this.db
      .prepare('SELECT permission_id FROM agent_profile_permission_defaults WHERE profile_id=?')
      .get(profileId);
    return row ? String(row.permission_id) : null;
  }

  /** The caller validates the option against the provider's permission catalog. */
  setDefaultPermission(profileId: string, permissionId: string | null): string | null {
    if (permissionId !== null)
      z.string().regex(/^(?:[A-Za-z][A-Za-z0-9_-]{0,79}|codex-profile:[^\x00-\x1f\x7f]{1,120})$/).parse(permissionId);
    return this.transaction(() => {
      const current = this.get(profileId);
      if (current.archived_at)
        fail('AGENT_PROFILE_ARCHIVED', 'Archived Agent profiles cannot be edited or reused.');
      if (permissionId === null)
        this.db.prepare('DELETE FROM agent_profile_permission_defaults WHERE profile_id=?').run(profileId);
      else
        this.db
          .prepare(
            `INSERT INTO agent_profile_permission_defaults(profile_id,permission_id,updated_at) VALUES(?,?,?)
             ON CONFLICT(profile_id) DO UPDATE SET permission_id=excluded.permission_id,updated_at=excluded.updated_at`,
          )
          .run(profileId, permissionId, new Date().toISOString());
      return permissionId;
    });
  }

  create(input: unknown, initialize?: (profile: AgentProfileRecord) => void): AgentProfileRecord {
    const profile = agentProfileSchema.parse(input);
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM agent_profiles WHERE id=?').get(profile.id))
        fail('VERSION_CONFLICT', 'Agent profile ID already exists, including archived profiles.');
      const existing = this.findEquivalent(profile);
      if (existing) return existing;
      const now = new Date().toISOString();
      this.db
        .prepare(
          'INSERT INTO agent_profiles(id,config_json,revision,created_at,updated_at,archived_at) VALUES(?,?,?,?,?,NULL)',
        )
        .run(profile.id, JSON.stringify(profile), 1, now, now);
      this.recordRevision(profile.id);
      const created = this.get(profile.id);
      // Presentation binding may join this transaction; duplicate connections never
      // run initialization and cannot silently replace an existing Agent's character.
      initialize?.(created);
      return created;
    });
  }

  get(profileId: string): AgentProfileRecord {
    id.parse(profileId);
    const row = this.db.prepare('SELECT * FROM agent_profiles WHERE id=?').get(profileId);
    if (!row) fail('NOT_FOUND', 'Agent profile not found.');
    return this.readRow(row);
  }

  /** Read the immutable configuration selected by an existing execution binding. */
  getRevision(profileId: string, revision: number): AgentProfileRecord | null {
    const row = this.db.prepare(
      'SELECT * FROM agent_profile_revisions WHERE profile_id=? AND revision=?',
    ).get(profileId, revision);
    return row ? this.readRow(row) : null;
  }

  /** Display names and refreshed DSH source pins do not replace the selected execution binding. */
  matchesExecutionRevision(current: AgentProfileRecord, expectedRevision: number): boolean {
    if (current.archived_at) return false;
    if (current.revision === expectedRevision) return true;
    const row = this.db.prepare(
      'SELECT config_json,archived_at FROM agent_profile_revisions WHERE profile_id=? AND revision=?',
    ).get(current.id, expectedRevision);
    if (!row || row.archived_at !== null) return false;
    const { name: _previousName, ...previous } = agentProfileSchema.parse(JSON.parse(String(row.config_json)));
    const { name: _name, revision: _revision, created_at: _created, updated_at: _updated,
      archived_at: _archived, ...execution } = current;
    return canonical(withoutDshConfigurationPins(previous)) === canonical(withoutDshConfigurationPins(execution));
  }

  /** Preference-only profile edits (model, effort, subagent policy, web search, max turns) keep the same native session store. */
  matchesSessionIdentityRevision(current: AgentProfileRecord, expectedRevision: number): boolean {
    if (current.archived_at) return false;
    if (current.revision === expectedRevision) return true;
    const row = this.db.prepare(
      'SELECT config_json,archived_at FROM agent_profile_revisions WHERE profile_id=? AND revision=?',
    ).get(current.id, expectedRevision);
    if (!row || row.archived_at !== null) return false;
    const { name: _previousName, ...previous } = agentProfileSchema.parse(JSON.parse(String(row.config_json)));
    const { name: _name, revision: _revision, created_at: _created, updated_at: _updated,
      archived_at: _archived, ...identity } = current;
    return canonical(withoutSessionPreferenceFields(previous)) === canonical(withoutSessionPreferenceFields(identity));
  }

  /** Historical metadata revisions can reproduce an existing continuation binding verbatim. */
  executionCompatibleRevisions(current: AgentProfileRecord): number[] {
    if (current.archived_at) return [];
    const { name: _name, revision: _revision, created_at: _created, updated_at: _updated,
      archived_at: _archived, ...execution } = current;
    const expected = canonical(withoutDshConfigurationPins(execution));
    return this.db.prepare(
      'SELECT revision,config_json FROM agent_profile_revisions WHERE profile_id=? AND archived_at IS NULL ORDER BY revision DESC',
    ).all(current.id).filter(row => {
      const { name: _oldName, ...previous } = agentProfileSchema.parse(JSON.parse(String(row.config_json)));
      return canonical(withoutDshConfigurationPins(previous)) === expected;
    }).map(row => Number(row.revision));
  }

  list(includeArchived = false): AgentProfileRecord[] {
    z.boolean().parse(includeArchived);
    return this.db
      .prepare(
        includeArchived
          ? 'SELECT * FROM agent_profiles WHERE deleted_at IS NULL ORDER BY created_at,id'
          : 'SELECT * FROM agent_profiles WHERE archived_at IS NULL AND deleted_at IS NULL ORDER BY created_at,id',
      )
      .all()
      .map((row) => this.readRow(row));
  }

  /** Active connections only; archived identities and their evidence remain untouched. */
  findEquivalent(input: unknown, excludeId?: string): AgentProfileRecord | null {
    const profile = agentProfileSchema.parse(input);
    const identity = agentConnectionIdentity(profile, this.identityContext);
    if (!identity) return null;
    return this.list().find(candidate => candidate.id !== excludeId &&
      candidate.node_id === profile.node_id && candidate.provider === profile.provider &&
      agentConnectionIdentity(candidate, this.identityContext) === identity) ?? null;
  }

  update(profileId: string, expectedRevision: number, input: unknown): AgentProfileRecord {
    const { profile } = agentProfileUpdateSchema.parse({
      id: profileId,
      expected_revision: expectedRevision,
      profile: input,
    });
    return this.transaction(() => {
      const current = this.get(profileId);
      this.assertRevision(current, expectedRevision);
      if (current.archived_at)
        fail('AGENT_PROFILE_ARCHIVED', 'Archived Agent profiles cannot be edited or reused.');
      const { revision, created_at, updated_at, archived_at, ...previous } = current;
      if (canonical(previous) === canonical(profile)) return current;
      const existing = this.findEquivalent(profile, profileId);
      if (existing) fail('AGENT_ALREADY_REGISTERED', 'This Agent is already registered as ' + existing.id + '. Open that profile.');
      const changed = this.db
        .prepare(
          'UPDATE agent_profiles SET config_json=?,revision=revision+1,updated_at=? WHERE id=? AND revision=? AND archived_at IS NULL',
        )
        .run(JSON.stringify(profile), new Date().toISOString(), profileId, expectedRevision);
      if (changed.changes !== 1)
        fail('VERSION_CONFLICT', 'Agent profile changed. Reload it before saving.');
      this.recordRevision(profileId);
      return this.get(profileId);
    });
  }

  archive(profileId: string, expectedRevision: number): AgentProfileRecord {
    agentProfileArchiveSchema.parse({ id: profileId, expected_revision: expectedRevision });
    return this.transaction(() => {
      const current = this.get(profileId);
      this.assertRevision(current, expectedRevision);
      if (current.archived_at) return current;
      const now = new Date().toISOString();
      const changed = this.db
        .prepare(
          'UPDATE agent_profiles SET archived_at=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=? AND archived_at IS NULL',
        )
        .run(now, now, profileId, expectedRevision);
      if (changed.changes !== 1)
        fail('VERSION_CONFLICT', 'Agent profile changed. Reload it before archiving.');
      this.recordRevision(profileId);
      return this.get(profileId);
    });
  }

  /**
   * Permanently removes an archived profile from every listing. The row stays as a
   * tombstone so conversations, usage and sessions that ran under it still resolve
   * their frozen configuration; the profile can never be listed, edited or launched again.
   */
  delete(profileId: string, expectedRevision: number): { id: string; deleted: true } {
    agentProfileArchiveSchema.parse({ id: profileId, expected_revision: expectedRevision });
    return this.transaction(() => {
      const row = this.db.prepare('SELECT deleted_at FROM agent_profiles WHERE id=?').get(profileId);
      if (!row) fail('NOT_FOUND', 'Agent profile not found.');
      if (row.deleted_at !== null) return { id: profileId, deleted: true as const };
      const current = this.get(profileId);
      this.assertRevision(current, expectedRevision);
      if (!current.archived_at)
        fail('AGENT_PROFILE_NOT_ARCHIVED', 'Archive the Agent profile before deleting it permanently.');
      const changed = this.db
        .prepare('UPDATE agent_profiles SET deleted_at=? WHERE id=? AND revision=? AND deleted_at IS NULL')
        .run(new Date().toISOString(), profileId, expectedRevision);
      if (changed.changes !== 1)
        fail('VERSION_CONFLICT', 'Agent profile changed. Reload it before deleting.');
      this.db.prepare('DELETE FROM agent_profile_permission_defaults WHERE profile_id=?').run(profileId);
      return { id: profileId, deleted: true as const };
    });
  }

  /** Historical revisions are immutable, including the final archive revision. */
  history(profileId: string, limit = 20): AgentProfileRecord[] {
    this.get(profileId);
    z.number().int().min(1).max(1000).parse(limit);
    return this.db
      .prepare(
        'SELECT * FROM agent_profile_revisions WHERE profile_id=? ORDER BY revision DESC LIMIT ?',
      )
      .all(profileId, limit)
      .map((row) => this.readRow(row));
  }

  private assertRevision(current: AgentProfileRecord, expectedRevision: number) {
    if (current.revision !== expectedRevision)
      fail('VERSION_CONFLICT', 'Agent profile changed. Reload it before saving.');
  }

  private readRow(row: Record<string, unknown>): AgentProfileRecord {
    const profile: AgentProfile = agentProfileSchema.parse(JSON.parse(String(row.config_json)));
    return {
      ...profile,
      revision: Number(row.revision),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      archived_at: row.archived_at === null ? null : String(row.archived_at),
    };
  }

  private recordRevision(profileId: string) {
    this.db
      .prepare(
        `INSERT INTO agent_profile_revisions(profile_id,revision,config_json,created_at,updated_at,archived_at)
         SELECT id,revision,config_json,created_at,updated_at,archived_at FROM agent_profiles WHERE id=?`,
      )
      .run(profileId);
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      markRequestRejected(error);
      throw error;
    }
  }
}
