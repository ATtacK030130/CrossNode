import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { hash, canonical } from '../../p0-host/src/hash.ts';
import { fail, id } from '../../contracts/src/index.ts';
import { connectionSchema } from './contracts.ts';
import type { RuntimeStatus } from './contracts.ts';
import { eventEpoch } from '../../p0-host/src/event-cursor.ts';

export class ConnectionCatalogue {
  db: DatabaseSync;
  // The supervisor is the sole status writer. All IPC clients read its latest
  // probe via get/list, while only observation times may lag in SQLite.
  private readonly probes = new Map<string, {
    savedAt: number;
    pending?: { heartbeat_at: string; last_healthy_at: string; updatedAt: string };
  }>();
  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,profile_json TEXT NOT NULL,binding_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,desired TEXT NOT NULL DEFAULT 'stopped',status_json TEXT,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connection_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,connection_id TEXT,kind TEXT NOT NULL,details_json TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_bindings(connection_id TEXT PRIMARY KEY,port INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS renewal_requests(request_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL,result_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lifetime_requests(request_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL,result_json TEXT NOT NULL);`);
    if (
      !this.db
        .prepare('PRAGMA table_info(connections)')
        .all()
        .some((r) => r.name === 'archived_at')
    )
      this.db.exec('ALTER TABLE connections ADD COLUMN archived_at TEXT');
  }
  register(input: unknown, bindingHash: string, expiresAt: string) {
    const profile = connectionSchema.parse(input);
    profile.lifetime ??= 'application';
    if (this.db.prepare('SELECT 1 FROM connections WHERE id=?').get(profile.id))
      fail('VERSION_CONFLICT', 'Connection ID already exists.');
    this.db
      .prepare(
        'INSERT INTO connections(id,profile_json,binding_hash,expires_at,updated_at) VALUES(?,?,?,?,?)',
      )
      .run(profile.id, JSON.stringify(profile), bindingHash, expiresAt, new Date().toISOString());
    this.event(profile.id, 'registered', {});
    return this.get(profile.id);
  }
  get(connectionId: string) {
    const row = this.db.prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
    if (!row) fail('NOT_FOUND', 'Connection not found.');
    const status = row.status_json ? (JSON.parse(String(row.status_json)) as RuntimeStatus) : null;
    const pending = this.probes.get(connectionId)?.pending;
    const updatedAt = String(row.updated_at);
    if (status && pending) {
      status.heartbeat_at = pending.heartbeat_at;
      status.last_healthy_at = pending.last_healthy_at;
    }
    return {
      id: String(row.id),
      // Old registrations retain the timed policy the user originally selected.
      profile: connectionSchema.parse({
        lifetime: 'timed',
        ...JSON.parse(String(row.profile_json)),
      }),
      binding_hash: String(row.binding_hash),
      expires_at: String(row.expires_at),
      revision: Number(row.revision),
      desired: String(row.desired),
      status,
      updated_at: pending && pending.updatedAt > updatedAt ? pending.updatedAt : updatedAt,
      archived_at: row.archived_at ? String(row.archived_at) : null,
    };
  }
  list() {
    return this.db
      .prepare('SELECT id FROM connections WHERE archived_at IS NULL ORDER BY id')
      .all()
      .map((r) => this.get(String(r.id)));
  }
  desired(connectionId: string, state: 'running' | 'stopped') {
    this.get(connectionId);
    this.db
      .prepare('UPDATE connections SET desired=?,updated_at=? WHERE id=?')
      .run(state, new Date().toISOString(), connectionId);
    this.event(connectionId, 'desired.' + state, {});
  }
  edit(connectionId: string, revision: number, profile?: unknown, resetBinding = false) {
    const record = this.get(connectionId);
    if (record.revision !== revision) fail('VERSION_CONFLICT', 'Connection revision changed.');
    if (record.archived_at) fail('INVALID_REQUEST', 'Connection is archived.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (profile)
        this.db
          .prepare(
            'UPDATE connections SET profile_json=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?',
          )
          .run(
            JSON.stringify(connectionSchema.parse(profile)),
            new Date().toISOString(),
            connectionId,
            revision,
          );
      else
        this.db
          .prepare(
            'UPDATE connections SET archived_at=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?',
          )
          .run(new Date().toISOString(), new Date().toISOString(), connectionId, revision);
      this.event(connectionId, profile ? 'profile.updated' : 'profile.archived', {
        previous_revision: revision,
        revision: revision + 1,
      });
      if (profile && resetBinding) {
        this.db.prepare('DELETE FROM remote_bindings WHERE connection_id=?').run(connectionId);
        this.event(connectionId, 'binding.reset_by_owner', { revision: revision + 1 });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.get(connectionId);
  }
  private writeStatus(connectionId: string, value: RuntimeStatus, updatedAt: string) {
    this.db
      .prepare('UPDATE connections SET status_json=?,updated_at=? WHERE id=?')
      .run(JSON.stringify(value), updatedAt, connectionId);
  }
  status(connectionId: string, value: RuntimeStatus) {
    const previous = this.get(connectionId).status;
    const now = performance.now();
    const updatedAt = new Date().toISOString();
    const probe = this.probes.get(connectionId);
    const { heartbeat_at, last_healthy_at } = value;
    // Keep every change to health, grant, retry or operation state durable.
    // Use elapsed time so a wall clock adjustment cannot stall checkpoints.
    if (
      probe && previous && last_healthy_at !== null && now - probe.savedAt < 60_000 &&
      isDeepStrictEqual({ ...previous, heartbeat_at, last_healthy_at }, value)
    ) {
      probe.pending = { heartbeat_at, last_healthy_at, updatedAt };
      return;
    }
    this.writeStatus(connectionId, value, updatedAt);
    if ((value.state === 'ready' || value.state === 'degraded') && last_healthy_at !== null)
      this.probes.set(connectionId, { savedAt: now });
    else this.probes.delete(connectionId);
    if (previous?.state !== value.state || previous.reason !== value.reason)
      this.event(connectionId, 'state.' + value.state, {
        reason: value.reason,
        attempt: value.attempt,
      });
    if (value.expiry_warning && !previous?.expiry_warning)
      this.event(connectionId, 'grant.expiring', { expires_at: value.expires_at });
  }
  bindPort(connectionId: string, port: number) {
    const row = this.db
      .prepare('SELECT port FROM remote_bindings WHERE connection_id=?')
      .get(connectionId);
    if (row && Number(row.port) !== port)
      fail(
        'REMOTE_BINDING_CHANGED',
        'Remote bridge port changed; re-register after inspecting the session.',
      );
    this.db.prepare('INSERT OR IGNORE INTO remote_bindings VALUES(?,?)').run(connectionId, port);
  }
  renew(connectionId: string, revision: number, expiresAt: string, requestId: string) {
    id.parse(requestId);
    const requestHash = hash(canonical({ connectionId, revision, expiresAt }));
    const previous = this.db
      .prepare('SELECT * FROM renewal_requests WHERE request_id=?')
      .get(requestId);
    if (previous) {
      if (previous.request_hash !== requestHash)
        fail('IDEMPOTENCY_CONFLICT', 'Renewal request already has a different intent.');
      return JSON.parse(String(previous.result_json)) as { revision: number; expires_at: string };
    }
    const record = this.get(connectionId);
    if (revision !== record.revision) fail('VERSION_CONFLICT', 'Connection revision changed.');
    const duration = Date.parse(expiresAt) - Date.now();
    if (
      !Number.isFinite(duration) ||
      duration < 60000 ||
      duration > 86400000 ||
      Date.parse(expiresAt) <= Date.parse(record.expires_at)
    )
      fail(
        'INVALID_REQUEST',
        'Renewal must extend expiry, be at least one minute and at most 24 hours from now.',
      );
    const result = { revision: revision + 1, expires_at: new Date(expiresAt).toISOString() };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          'UPDATE connections SET revision=?,expires_at=?,updated_at=? WHERE id=? AND revision=?',
        )
        .run(result.revision, result.expires_at, new Date().toISOString(), connectionId, revision);
      this.db
        .prepare('INSERT INTO renewal_requests VALUES(?,?,?)')
        .run(requestId, requestHash, JSON.stringify(result));
      this.event(connectionId, 'grant.renewed', result);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return result;
  }
  setLifetime(
    connectionId: string,
    revision: number,
    mode: 'application' | 'timed',
    expiresAt: string | undefined,
    requestId: string,
  ) {
    id.parse(requestId);
    const requestHash = hash(
      canonical({ connectionId, revision, mode, expiresAt: expiresAt ?? null }),
    );
    const old = this.db
      .prepare('SELECT * FROM lifetime_requests WHERE request_id=?')
      .get(requestId);
    if (old) {
      if (old.request_hash !== requestHash)
        fail('IDEMPOTENCY_CONFLICT', 'Lifetime request has different intent.');
      return JSON.parse(String(old.result_json)) as {
        revision: number;
        expires_at: string;
        mode: 'application' | 'timed';
      };
    }
    const record = this.get(connectionId);
    if (record.revision !== revision) fail('VERSION_CONFLICT', 'Connection revision changed.');
    if (record.archived_at) fail('INVALID_REQUEST', 'Connection is archived.');
    if (mode === 'application' && expiresAt !== undefined)
      fail('INVALID_REQUEST', 'Application lifetime does not take an expiry.');
    const until = mode === 'application' ? new Date(Date.now() + 3600000).toISOString() : expiresAt;
    const duration = Date.parse(until ?? '') - Date.now();
    if (!Number.isFinite(duration) || duration < 60000 || duration > 86400000)
      fail('INVALID_REQUEST', 'Timed lifetime requires an expiry between one minute and 24 hours.');
    const result = { revision: revision + 1, expires_at: until!, mode };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          'UPDATE connections SET profile_json=?,revision=?,expires_at=?,updated_at=? WHERE id=? AND revision=?',
        )
        .run(
          JSON.stringify({ ...record.profile, lifetime: mode }),
          result.revision,
          result.expires_at,
          new Date().toISOString(),
          connectionId,
          revision,
        );
      this.db
        .prepare('INSERT INTO lifetime_requests VALUES(?,?,?)')
        .run(requestId, requestHash, JSON.stringify(result));
      this.event(connectionId, 'lifetime.updated', {
        mode,
        revision: result.revision,
        ...(mode === 'timed' ? { expires_at: until } : {}),
      });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return result;
  }
  event(connectionId: string | null, kind: string, details: Record<string, unknown>) {
    this.db
      .prepare(
        'INSERT INTO connection_events(connection_id,kind,details_json,created_at) VALUES(?,?,?,?)',
      )
      .run(connectionId, kind, JSON.stringify(details), new Date().toISOString());
    this.db
      .prepare(
        'DELETE FROM connection_events WHERE seq <= (SELECT COALESCE(MAX(seq),0)-10000 FROM connection_events)',
      )
      .run();
  }
  events(after = 0, limit = 100, latest = false, connectionId?: string) {
    const first = Number(
      this.db.prepare('SELECT MIN(seq) AS n FROM connection_events').get()?.n ?? 0,
    );
    return {
      epoch: eventEpoch(this.db),
      last_sequence: Number(
        this.db.prepare('SELECT MAX(seq) AS n FROM connection_events').get()?.n ?? 0,
      ),
      first_available: first,
      history_truncated: after > 0 && after < first - 1,
      events: (latest
        ? this.db
            .prepare(
              'SELECT * FROM connection_events WHERE seq>? AND (? IS NULL OR connection_id=?) ORDER BY seq DESC LIMIT ?',
            )
            .all(after, connectionId ?? null, connectionId ?? null, Math.min(200, limit))
            .reverse()
        : this.db
            .prepare(
              'SELECT * FROM connection_events WHERE seq>? AND (? IS NULL OR connection_id=?) ORDER BY seq LIMIT ?',
            )
            .all(after, connectionId ?? null, connectionId ?? null, Math.min(200, limit))
      ).map((r) => ({
        sequence: Number(r.seq),
        connection_id: r.connection_id,
        kind: String(r.kind),
        details: JSON.parse(String(r.details_json)),
        created_at: String(r.created_at),
      })),
    };
  }
  close() {
    try {
      for (const [id, probe] of this.probes) {
        if (!probe.pending) continue;
        const record = this.get(id);
        if (record.status) this.writeStatus(id, record.status, record.updated_at);
      }
    } finally {
      this.db.close();
    }
  }
}
export function hostBinding(config: unknown) {
  // Includes all scopes and command definitions. Only lease expiry may change through renewal.
  const value = structuredClone(config) as {
    grants: Array<{ expires_at?: string; visual_origins?: string[] }>;
  };
  for (const grant of value.grants) {
    delete grant.expires_at;
    // Pre-visual connections had no field. The schema's empty default must not
    // silently change their durable identity when the service restarts.
    if (!grant.visual_origins?.length) delete grant.visual_origins;
  }
  return hash(canonical(value));
}
