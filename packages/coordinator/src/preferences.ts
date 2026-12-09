import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';

export type WorkbenchLocale = 'zh-CN' | 'zh-TW' | 'en';
export const workbenchLastRouteSchema = z.object({
  project_id: id,
  view: z.enum(['sessions', 'team', 'squad-run']),
  item: z.string().nullable(),
}).strict();
export type WorkbenchLastRoute = z.infer<typeof workbenchLastRouteSchema>;
export type NotificationMode = 'never' | 'background' | 'always';
export type SwarmAutoBootstrapMode = 'on_user_request' | 'always' | 'manual_only';
export interface WorkbenchPreferenceValues {
  locale: WorkbenchLocale;
  notify_mode: NotificationMode;
  notify_approvals: boolean;
  memory_enabled: boolean;
  usage_limit_auto_continue: boolean;
  swarm_auto_bootstrap: SwarmAutoBootstrapMode;
  last_route: WorkbenchLastRoute | null;
}
export class WorkbenchPreferences {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS workbench_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }
  get(): WorkbenchPreferenceValues {
    const row = this.db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('locale');
    const mode = this.db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('notify_mode');
    const approvals = this.db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('notify_approvals');
    const memory = this.db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('memory_enabled');
    const usageLimitAutoContinue = this.db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('usage_limit_auto_continue');
    const swarmAutoBootstrapRow = this.db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('swarm_auto_bootstrap');
    const saved = this.db.prepare('SELECT value FROM workbench_preferences WHERE key=?').get('last_route');
    let last_route: WorkbenchLastRoute | null = null;
    if (saved) {
      try { last_route = workbenchLastRouteSchema.safeParse(JSON.parse(String(saved.value))).data ?? null; }
      catch { /* An unreadable optional position does not prevent opening the workbench. */ }
    }
    const notify_mode: NotificationMode =
      mode?.value === 'never' || mode?.value === 'always' ? mode.value : 'background';
    const swarm_auto_bootstrap: SwarmAutoBootstrapMode =
      swarmAutoBootstrapRow?.value === 'always' || swarmAutoBootstrapRow?.value === 'manual_only'
        ? swarmAutoBootstrapRow.value
        : 'on_user_request';
    return {
      locale: row?.value === 'en' ? 'en' : row?.value === 'zh-TW' ? 'zh-TW' : 'zh-CN',
      notify_mode,
      notify_approvals: approvals?.value !== '0',
      memory_enabled: memory?.value !== '0',
      usage_limit_auto_continue: usageLimitAutoContinue?.value !== '0',
      swarm_auto_bootstrap,
      last_route,
    };
  }
  set(
    locale: WorkbenchLocale,
    lastRoute?: WorkbenchLastRoute | null,
    notifyMode?: NotificationMode,
    notifyApprovals?: boolean,
    memoryEnabled?: boolean,
    usageLimitAutoContinue?: boolean,
    swarmAutoBootstrap?: SwarmAutoBootstrapMode,
  ) {
    this.db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('locale', locale);
    if (notifyMode !== undefined)
      this.db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('notify_mode', notifyMode);
    if (notifyApprovals !== undefined)
      this.db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('notify_approvals', notifyApprovals ? '1' : '0');
    if (memoryEnabled !== undefined)
      this.db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('memory_enabled', memoryEnabled ? '1' : '0');
    if (usageLimitAutoContinue !== undefined)
      this.db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('usage_limit_auto_continue', usageLimitAutoContinue ? '1' : '0');
    if (swarmAutoBootstrap !== undefined)
      this.db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('swarm_auto_bootstrap', swarmAutoBootstrap);
    if (lastRoute === null) this.db.prepare('DELETE FROM workbench_preferences WHERE key=?').run('last_route');
    else if (lastRoute !== undefined)
      this.db.prepare('INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run('last_route', JSON.stringify(lastRoute));
    return this.get();
  }
}
