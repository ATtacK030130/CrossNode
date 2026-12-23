import type { DatabaseSync } from 'node:sqlite';
import { CrossnodeError, fail, publicError } from '../../contracts/src/index.ts';
import { Commands } from '../../p0-host/src/commands.ts';
import type { Host } from '../../p0-host/src/host.ts';
import { PUBLIC_WEB_SERVICE_ID } from '../../contracts/src/browser-target.ts';
/** Stops a runaway launcher; ordinary projects never come near it. */
const MAX_RUNNING_SERVICES = 16;
export class Services {
  db: DatabaseSync;
  managers = new Map<string, Commands>();
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS services(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,profile_id TEXT NOT NULL,url TEXT NOT NULL,max_duration_ms INTEGER NOT NULL,operation_id TEXT,created_at TEXT NOT NULL)',
    );
    if (
      !db
        .prepare('PRAGMA table_info(services)')
        .all()
        .some((col) => col.name === 'checkout_id')
    ) {
      db.exec("ALTER TABLE services ADD COLUMN checkout_id TEXT NOT NULL DEFAULT 'primary'");
    }
  }
  register(
    host: Host,
    p: { id: string; profile_id: string; url: string; max_duration_ms: number; checkout_id?: string },
  ) {
    if(p.id===PUBLIC_WEB_SERVICE_ID)fail('INVALID_REQUEST','This identifier is reserved for the public website browser.');
    if (!host.config.command_profiles.some((x) => x.id === p.profile_id))
      fail('NOT_FOUND', 'Register a fixed command profile first.');
    if (this.db.prepare('SELECT 1 FROM services WHERE id=?').get(p.id))
      fail('VERSION_CONFLICT', 'Service ID already exists.');
    const checkoutId = p.checkout_id ?? 'primary';
    if (checkoutId !== 'primary') {
      const rec = host.checkouts.get(checkoutId);
      if (rec.status !== 'ready' && rec.status !== 'ready_degraded') {
        fail('CHECKOUT_UNAVAILABLE', `Checkout ${checkoutId} is currently ${rec.status}.`);
      }
    }
    this.db
      .prepare(
        'INSERT INTO services(id,project_id,profile_id,url,max_duration_ms,operation_id,created_at,checkout_id) VALUES(?,?,?,?,?,NULL,?,?)',
      )
      .run(
        p.id,
        host.config.workspace.id,
        p.profile_id,
        p.url,
        p.max_duration_ms,
        new Date().toISOString(),
        checkoutId,
      );
    return this.get(host, p.id);
  }
  private row(host: Host, id: string) {
    const row = this.db
      .prepare('SELECT * FROM services WHERE id=? AND project_id=?')
      .get(id, host.config.workspace.id);
    if (!row) fail('NOT_FOUND', 'Service not found in this project.');
    return row;
  }
  get(host: Host, id: string) {
    const row = this.row(host, id),
      operation = row.operation_id ? host.store.localGet(String(row.operation_id)) : null;
    return {
      id: String(row.id),
      project_id: host.config.workspace.id,
      checkout_id: row.checkout_id ? String(row.checkout_id) : 'primary',
      profile_id: String(row.profile_id),
      url: String(row.url),
      max_duration_ms: Number(row.max_duration_ms),
      operation,
      live_output: row.operation_id
        ? (this.managers
            .get(host.config.workspace.id)
            ?.running.get(String(row.operation_id))
            ?.output() ?? null)
        : null,
    };
  }
  list(host: Host) {
    return this.db
      .prepare('SELECT id FROM services WHERE project_id=? ORDER BY created_at')
      .all(host.config.workspace.id)
      .map((r) => this.get(host, String(r.id)));
  }
  async start(host: Host, id: string, key: string) {
    const row = this.row(host, id),
      checkoutId = row.checkout_id ? String(row.checkout_id) : 'primary',
      record = host.store.create('local-owner', 'service_start', key, { service_id: id, checkout_id: checkoutId });
    if (!record.fresh) return host.store.localGet(record.operation.id);
    if (host.isCheckoutBusy(checkoutId) || host.runningCommandsForCheckout(checkoutId) > 0) {
      host.store.finish(record.operation.id, 'failed', {
        error: { code: 'BUSY', message: 'Workspace is active or awaiting reconciliation.' },
      });
      return host.store.localGet(record.operation.id);
    }
    let manager = this.managers.get(host.config.workspace.id);
    if (!manager) {
      manager = new Commands(host.store, host.config.node_id, MAX_RUNNING_SERVICES);
      this.managers.set(host.config.workspace.id, manager);
      host.shutdownHooks.add(() => manager!.close());
    }
    if (row.operation_id && manager.running.has(String(row.operation_id))) {
      host.store.finish(record.operation.id, 'failed', {
        error: { code: 'BUSY', message: 'Service already running.' },
      });
      return host.store.localGet(record.operation.id);
    }
    const profile = host.config.command_profiles.find((p) => p.id === row.profile_id)!;
    try {
      const ctx = await host.checkouts.resolveContext(undefined, checkoutId);
      await ctx.files.rootCheck();
      manager.start(
        record.operation.id,
        { ...profile, timeout_ms: Number(row.max_duration_ms) },
        ctx.root,
      );
      this.db.prepare('UPDATE services SET operation_id=? WHERE id=?').run(record.operation.id, id);
    } catch (error) {
      host.store.finish(record.operation.id, 'failed', {
        // Our own refusals say what to do next; anything else may expose system detail.
        error: error instanceof CrossnodeError ? publicError(error)
          : { code: 'SERVICE_START_FAILED', message: 'Service could not start.' },
      });
    }
    return host.store.localGet(record.operation.id);
  }
  async stop(host: Host, id: string) {
    const row = this.row(host, id),
      manager = this.managers.get(host.config.workspace.id);
    if (row.operation_id && manager?.running.has(String(row.operation_id)))
      await manager.cancel(String(row.operation_id));
    return this.get(host, id);
  }
  async health(host: Host, id: string) {
    const service = this.get(host, id);
    if (service.operation?.status !== 'running')
      return { reachable: false, status: null, reason: 'not_running' };
    try {
      const result = await fetch(service.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      });
      await result.body?.cancel();
      return { reachable: true, status: result.status, healthy: result.ok };
    } catch {
      return { reachable: false, status: null, reason: 'request_failed' };
    }
  }
  active(projectId: string) {
    return (this.managers.get(projectId)?.running.size ?? 0) > 0;
  }
  async close() {
    await Promise.all([...this.managers.values()].map((m) => m.close()));
  }
}
