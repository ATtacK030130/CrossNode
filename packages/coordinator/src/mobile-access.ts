import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from '../../contracts/src/index.ts';
import type { procedures } from './contracts.ts';

export type MobileConfig = Required<ReturnType<(typeof procedures)['mobile.configure']['parse']>> & {
  enabled: boolean;
};
type PairInput = ReturnType<(typeof procedures)['mobile.pair.create']['parse']>;
export type MobileDevice = PairInput & { id: string; created_at: number; last_seen_at: number };
export const idleSeconds = 30 * 86400;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

export class MobileAccess {
  private db: DatabaseSync;
  private active = new Map<string, MobileDevice>();
  private savedAt = new WeakMap<MobileDevice, number>();
  private pairs = new Map<
    string,
    PairInput & { id: string; code: string; expires_at: number; failures: number }
  >();
  config: MobileConfig;

  constructor(stateDir: string) {
    const dir = path.join(stateDir, 'mobile');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(dir, 'mobile-access.sqlite'));
    // Independent of the project catalogue, including catalogue backup/restore.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, name TEXT, scope TEXT,
        token_hash TEXT UNIQUE, created_at INTEGER, last_seen_at INTEGER, revoked_at INTEGER);`);
    const row = this.db.prepare('SELECT json FROM config WHERE id=1').get();
    const saved = row ? JSON.parse(String(row.json)) : {};
    const defaults: MobileConfig = {
      enabled: false,
      mode: 'relay_http',
      node_id: '',
      listen_port: randomInt(20000, 60001),
      prefix: Array.from(randomBytes(16), (byte) => 'abcdefghijklmnopqrstuvwxyz234567'[byte & 31]).join(''),
      tls_cert_path: '',
      tls_key_path: '',
      public_host: '',
    };
    this.config = { ...defaults, ...saved };
    if (Object.keys(defaults).some((key) => !Object.hasOwn(saved, key))) this.save(this.config);
    for (const row of this.db.prepare('SELECT * FROM devices WHERE revoked_at IS NULL').all()) {
      const { token_hash, revoked_at, ...device } = row;
      this.active.set(String(token_hash), device as MobileDevice);
    }
  }

  save(config: MobileConfig) {
    this.db.prepare('INSERT OR REPLACE INTO config VALUES(1,?)').run(JSON.stringify(config));
    this.config = config;
  }

  pair(url: string, input: PairInput) {
    const now = Date.now();
    for (const [token, pair] of this.pairs) if (pair.expires_at <= now) this.pairs.delete(token);
    if (this.pairs.size >= 3) this.pairs.delete(this.pairs.keys().next().value!);
    // One distinct leading digit per live code lets a typo count against just that code.
    const used = new Set([...this.pairs.values()].map((p) => p.code[0]));
    const free = [...'0123456789'].filter((n) => !used.has(n));
    const code = free[randomInt(free.length)] + String(randomInt(10000000)).padStart(7, '0');
    const token = secret(),
      expires_at = now + 600000,
      id = randomUUID();
    this.pairs.set(token, { ...input, id, code, expires_at, failures: 0 });
    return { url: url + '#pair=' + token, code, expires_at, device_id: id };
  }

  redeem(value: string, userAgent: string) {
    const now = Date.now();
    const single = this.pairs.size === 1;
    for (const [token, pair] of this.pairs) if (pair.expires_at <= now) this.pairs.delete(token);
    // Normalize only short codes. A hyphen can be part of a base64url QR token.
    const code = value.replace(/[\s-]/g, '');
    const short = /^\d{8}$/.test(code);
    const pairs = [...this.pairs];
    const match = pairs.find(([token, pair]) => value === token || (short && pair.code === code));
    if (!match) {
      const target = short && pairs.find(([, pair]) => single || pair.code[0] === code[0]);
      if (!target) fail('AUTH_REQUIRED', '配对未完成，配对码无效或已过期，请到电脑端重新生成。');
      const [token, pair] = target;
      if (++pair.failures >= 10) {
        this.pairs.delete(token);
        fail('AUTH_REQUIRED', '配对未完成，短码已失效，请到电脑端重新生成。');
      }
      fail('AUTH_REQUIRED', '配对未完成，请核对电脑上的 8 位短码后重试。');
    }
    const [token, pair] = match;
    const session = secret();
    const hash = digest(session);
    const device: MobileDevice = {
      id: pair.id,
      name: pair.name || /iPhone|iPad|Android/i.exec(userAgent)?.[0] || '手机',
      scope: pair.scope,
      created_at: now,
      last_seen_at: now,
    };
    this.db
      .prepare('INSERT INTO devices VALUES(?,?,?,?,?,?,NULL)')
      .run(device.id, device.name, device.scope, hash, now, now);
    this.active.set(hash, device);
    this.pairs.delete(token);
    return { device, session };
  }

  authenticate(session: string) {
    const device = this.active.get(digest(session)),
      now = Date.now();
    if (!device || now - device.last_seen_at >= idleSeconds * 1000) return;
    const saved = this.savedAt.get(device) ?? device.last_seen_at;
    device.last_seen_at = Math.max(now, device.last_seen_at);
    if (now - saved >= 60000) {
      this.db.prepare('UPDATE devices SET last_seen_at=? WHERE id=?').run(now, device.id);
      this.savedAt.set(device, now);
    } else if (!this.savedAt.has(device)) this.savedAt.set(device, saved);
    return device;
  }

  list() {
    return [...this.active.values()].filter(
      (device) => Date.now() - device.last_seen_at < idleSeconds * 1000,
    );
  }

  revoke(id: string) {
    this.db.prepare('UPDATE devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(Date.now(), id);
    for (const [hash, device] of this.active) if (device.id === id) this.active.delete(hash);
  }

  clearPairs() {
    this.pairs.clear();
  }
  close() {
    const update = this.db.prepare('UPDATE devices SET last_seen_at=? WHERE id=?');
    for (const device of this.active.values()) {
      const saved = this.savedAt.get(device);
      if (saved !== undefined && device.last_seen_at > saved) update.run(device.last_seen_at, device.id);
    }
    this.db.close();
  }
}
