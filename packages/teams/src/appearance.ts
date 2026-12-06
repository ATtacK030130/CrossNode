import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { canonical } from '../../p0-host/src/hash.ts';
import { presenceStates } from './presence.ts';
import type { PresenceState } from './presence.ts';

export const presentationResourceIdSchema = id;
export const presenceStateSchema = z.enum(presenceStates);
const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\x00-\x1f\x7f]+$/);
export const flavorLineSchema = z
  .object({
    id,
    source: z.literal('flavor').default('flavor'),
    text: z
      .string()
      .trim()
      .min(1)
      .max(280)
      .regex(/^[^\x00-\x1f\x7f]+$/),
    states: z
      .array(presenceStateSchema)
      .min(1)
      .max(presenceStates.length)
      .refine(
        (values) => new Set(values).size === values.length,
        'Flavor state filters must be unique.',
      )
      .optional(),
  })
  .strict();
export const appearanceDefinitionSchema = z
  .object({
    // Opaque import/registry IDs only. There is no URL, path, asset read or executable setting.
    character_ref: presentationResourceIdSchema.optional(),
    label: label.optional(),
    actions: z.partialRecord(presenceStateSchema, presentationResourceIdSchema).optional(),
    flavor: z
      .object({
        enabled: z.boolean(),
        lines: z
          .array(flavorLineSchema)
          .max(64)
          .refine(
            (lines) => new Set(lines.map((line) => line.id)).size === lines.length,
            'Flavor IDs must be unique.',
          ),
      })
      .strict()
      .optional(),
  })
  .strict();
export type AppearanceDefinition = z.infer<typeof appearanceDefinitionSchema>;
export type FlavorLine = z.infer<typeof flavorLineSchema>;

const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const appearanceSetSchema = z
  .object({
    agent_profile_id: id,
    expected_revision: revision,
    appearance: appearanceDefinitionSchema,
  })
  .strict();
export type AppearanceSetInput = z.input<typeof appearanceSetSchema>;
export interface AgentAppearanceRecord {
  agent_profile_id: string;
  appearance: AppearanceDefinition;
  revision: number;
  created_at: string;
  updated_at: string;
  source: 'presentation';
  affects_runtime: false;
}
export const appearanceProcedures = {
  'appearances.get': z.object({ agent_profile_id: id }).strict(),
  'appearances.list': z.object({}).strict(),
  'appearances.set': appearanceSetSchema,
  'appearances.history': z
    .object({ agent_profile_id: id, limit: z.number().int().min(1).max(1000).default(20) })
    .strict(),
} as const;

/** No Agent profile, credentials, runtime hash or native setting is written by this store. */
export class AppearanceStore {
  readonly db: DatabaseSync;
  private readonly assertAgentProfile: (profileId: string) => void;
  private readonly now: () => string;

  constructor(
    db: DatabaseSync,
    options: {
      assertAgentProfile: (profileId: string) => void;
      now?: () => string;
    },
  ) {
    this.db = db;
    this.assertAgentProfile = options.assertAgentProfile;
    this.now = options.now ?? (() => new Date().toISOString());
    db.exec(`CREATE TABLE IF NOT EXISTS agent_appearance_bindings(
      agent_profile_id TEXT PRIMARY KEY,
      appearance_json TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_appearance_revisions(
      agent_profile_id TEXT NOT NULL,
      appearance_json TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(agent_profile_id,revision)
    );`);
  }

  get(agentProfileId: string): AgentAppearanceRecord | null {
    id.parse(agentProfileId);
    const row = this.db
      .prepare('SELECT * FROM agent_appearance_bindings WHERE agent_profile_id=?')
      .get(agentProfileId);
    return row ? this.readRow(row) : null;
  }

  list(): AgentAppearanceRecord[] {
    return this.db
      .prepare('SELECT * FROM agent_appearance_bindings ORDER BY created_at,agent_profile_id')
      .all()
      .map((row) => this.readRow(row));
  }

  /** Full replacement. expected_revision=0 creates; {} clears cosmetics without deleting history. */
  set(input: unknown): AgentAppearanceRecord {
    const parsed = appearanceSetSchema.parse(input);
    // Public JSON cannot carry undefined; normalize direct callers to the same semantics.
    const appearance = appearanceDefinitionSchema.parse(
      JSON.parse(JSON.stringify(parsed.appearance)),
    );
    const { agent_profile_id: profileId, expected_revision: expectedRevision } = parsed;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.assertAgentProfile(profileId);
      const current = this.get(profileId);
      if ((current?.revision ?? 0) !== expectedRevision)
        fail(
          'VERSION_CONFLICT',
          'Appearance changed. Reload its presentation revision before saving.',
        );
      if (current && canonical(current.appearance) === canonical(appearance)) {
        this.db.exec('COMMIT');
        return current;
      }
      const now = z.iso.datetime().parse(this.now());
      if (!current) {
        this.db
          .prepare(
            'INSERT INTO agent_appearance_bindings(agent_profile_id,appearance_json,revision,created_at,updated_at) VALUES(?,?,1,?,?)',
          )
          .run(profileId, JSON.stringify(appearance), now, now);
      } else {
        const changed = this.db
          .prepare(
            'UPDATE agent_appearance_bindings SET appearance_json=?,revision=revision+1,updated_at=? WHERE agent_profile_id=? AND revision=?',
          )
          .run(JSON.stringify(appearance), now, profileId, expectedRevision);
        if (changed.changes !== 1)
          fail(
            'VERSION_CONFLICT',
            'Appearance changed. Reload its presentation revision before saving.',
          );
      }
      this.db
        .prepare(
          `INSERT INTO agent_appearance_revisions(agent_profile_id,appearance_json,revision,created_at,updated_at)
        SELECT agent_profile_id,appearance_json,revision,created_at,updated_at FROM agent_appearance_bindings WHERE agent_profile_id=?`,
        )
        .run(profileId);
      const result = this.get(profileId)!;
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  history(agentProfileId: string, limit = 20): AgentAppearanceRecord[] {
    id.parse(agentProfileId);
    z.number().int().min(1).max(1000).parse(limit);
    return this.db
      .prepare(
        'SELECT * FROM agent_appearance_revisions WHERE agent_profile_id=? ORDER BY revision DESC LIMIT ?',
      )
      .all(agentProfileId, limit)
      .map((row) => this.readRow(row));
  }

  private readRow(row: Record<string, unknown>): AgentAppearanceRecord {
    return {
      agent_profile_id: String(row.agent_profile_id),
      appearance: appearanceDefinitionSchema.parse(JSON.parse(String(row.appearance_json))),
      revision: Number(row.revision),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      source: 'presentation',
      affects_runtime: false,
    };
  }
}

/** Selection is deterministic and decorative; no text is promoted into execution evidence. */
export function flavorLinesForState(
  appearance: AppearanceDefinition,
  state: PresenceState,
): FlavorLine[] {
  presenceStateSchema.parse(state);
  const parsed = appearanceDefinitionSchema.parse(appearance);
  return parsed.flavor?.enabled
    ? parsed.flavor.lines.filter((line) => !line.states || line.states.includes(state))
    : [];
}
