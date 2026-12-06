#!/usr/bin/env node
/**
 * Crossnode Closed-Beta One-Time Activation Server (Zero external npm dependencies, Node 24+).
 *
 * Security model:
 * - Invite codes are stored hashed (SHA-256) in SQLite (`activation.sqlite`, WAL mode).
 * - First activation runs inside an atomic `BEGIN IMMEDIATE` transaction transitioning
 *   `status: 'unused' -> 'activated'` and binding `bound_machine_hash`. Once activated,
 *   the code is permanently burned (`409 CODE_ALREADY_USED`) and cannot be reused.
 * - Issues an Ed25519-signed, hardware-bound `beta-license.json` (unlimited expiry by default)
 *   verified locally by Crossnode against the build-embedded Ed25519 public key.
 * - Supports signed revocation receipts (`POST /api/v1/beta/verify`) and per-IP rate limiting.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  timingSafeEqual,
} from 'node:crypto';
import * as fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // Unambiguous 32-char alphabet (5 bits/char)

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
}

export function normalizeInviteCode(raw) {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

function hashCode(normalized) {
  return createHash('sha256').update('crossnode-beta-code-v1:' + normalized).digest('hex');
}

function maskCode(normalized) {
  if (normalized.length <= 8) return normalized.slice(0, 3) + '****';
  return normalized.slice(0, 7) + '-****-' + normalized.slice(-4);
}

export function generateInviteCode(prefix = 'CN') {
  const bytes = randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += CODE_ALPHABET[bytes[i] & 31];
  }
  const cleanPrefix = String(prefix || 'CN')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6) || 'CN';
  return `${cleanPrefix}-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function ensureSigningKeys(dataDir, providedPrivateKeyPem) {
  if (providedPrivateKeyPem) {
    const privateKey = createPrivateKey(providedPrivateKeyPem);
    const publicKey = createPublicKey(privateKey);
    const publicKeyBase64 = Buffer.from(publicKey.export({ type: 'spki', format: 'der' })).toString('base64');
    return { privateKey, publicKeyBase64, created: false };
  }
  const keyDir = path.join(dataDir, 'keys');
  const privPath = path.join(keyDir, 'beta-private.pem');
  const pubPath = path.join(keyDir, 'beta-public.b64');
  if (fs.existsSync(privPath)) {
    const pem = fs.readFileSync(privPath, 'utf8');
    const privateKey = createPrivateKey(pem);
    const publicKey = createPublicKey(privateKey);
    const publicKeyBase64 = Buffer.from(publicKey.export({ type: 'spki', format: 'der' })).toString('base64');
    return { privateKey, publicKeyBase64, created: false };
  }
  fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKeyBase64 = Buffer.from(publicKey.export({ type: 'spki', format: 'der' })).toString('base64');
  fs.writeFileSync(privPath, pem, { mode: 0o600 });
  fs.writeFileSync(pubPath, publicKeyBase64 + '\n', 'utf8');
  return { privateKey, publicKeyBase64, created: true };
}

function ensureAdminToken(dataDir, providedToken) {
  if (providedToken?.trim()) return { token: providedToken.trim(), created: false };
  const tokenPath = path.join(dataDir, 'keys', 'admin-token.txt');
  if (fs.existsSync(tokenPath)) {
    return { token: fs.readFileSync(tokenPath, 'utf8').trim(), created: false };
  }
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('base64url');
  fs.writeFileSync(tokenPath, token + '\n', { mode: 0o600 });
  return { token, created: true };
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request body too large.'), { status: 413, code: 'BODY_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Invalid JSON payload.'), { status: 400, code: 'INVALID_JSON' });
  }
}

export function createActivationServer(options = {}) {
  const dataDir = path.resolve(options.dataDir ?? process.env.DATA_DIR ?? './data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const { privateKey, publicKeyBase64, created: keyCreated } = ensureSigningKeys(
    dataDir,
    options.privateKeyPem ?? process.env.BETA_PRIVATE_KEY_PEM,
  );
  const { token: adminToken, created: tokenCreated } = ensureAdminToken(
    dataDir,
    options.adminToken ?? process.env.ADMIN_TOKEN,
  );
  const defaultWatermarkPrefix =
    options.watermarkPrefix ?? process.env.DEFAULT_WATERMARK_PREFIX ?? 'Crossnode 内测';
  const rateLimitWindowMs = Number(options.rateLimitWindowMs ?? process.env.RATE_LIMIT_WINDOW_MS ?? 60_000);
  const rateLimitMax = Number(options.rateLimitMax ?? process.env.RATE_LIMIT_MAX ?? 15);
  const trustProxy = (options.trustProxy ?? process.env.TRUST_PROXY) === '1' || options.trustProxy === true;

  const dbPath = path.join(dataDir, 'activation.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS codes (
      code_hash TEXT PRIMARY KEY,
      code_preview TEXT NOT NULL,
      tester_id TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      watermark TEXT,
      expires_at TEXT,
      max_version TEXT,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'unused',
      created_at TEXT NOT NULL,
      activated_at TEXT,
      activation_id TEXT,
      bound_machine_hash TEXT,
      activation_ip TEXT,
      activation_app_version TEXT,
      activation_platform TEXT,
      revoked_at TEXT,
      revoke_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_codes_status ON codes(status);
    CREATE INDEX IF NOT EXISTS idx_codes_activation_id ON codes(activation_id);
  `);

  const rateBuckets = new Map();
  const checkRateLimit = (ip) => {
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || now - bucket.windowStart >= rateLimitWindowMs) {
      rateBuckets.set(ip, { windowStart: now, count: 1 });
      if (rateBuckets.size > 5000) {
        for (const [k, v] of rateBuckets) {
          if (now - v.windowStart >= rateLimitWindowMs) rateBuckets.delete(k);
        }
      }
      return true;
    }
    bucket.count++;
    return bucket.count <= rateLimitMax;
  };

  const signPayload = (payload) => {
    const canonical = Buffer.from(canonicalJson(payload), 'utf8');
    return {
      payload,
      signature: cryptoSign(null, canonical, privateKey).toString('base64'),
    };
  };

  const getClientIp = (req) => {
    if (trustProxy) {
      const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
      if (forwarded) return forwarded;
    }
    return req.socket.remoteAddress ?? 'unknown';
  };

  const requireAdmin = (req) => {
    const auth = String(req.headers.authorization ?? '');
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!bearer || !safeEqual(bearer, adminToken)) {
      throw Object.assign(new Error('Unauthorized admin request.'), { status: 401, code: 'UNAUTHORIZED' });
    }
  };

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(body));
    };

    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = req.method ?? 'GET';

      if (method === 'GET' && url.pathname === '/health') {
        return send(200, { ok: true, public_key_base64: publicKeyBase64 });
      }

      // Public one-time activation endpoint.
      if (method === 'POST' && url.pathname === '/api/v1/beta/activate') {
        const ip = getClientIp(req);
        if (!checkRateLimit(ip)) {
          return send(429, {
            ok: false,
            code: 'RATE_LIMITED',
            message: '尝试次数过多，请一分钟后重试。',
          });
        }
        const body = await readJsonBody(req, 8192);
        const normalizedCode = normalizeInviteCode(body.code);
        const machineHash = String(body.machine_hash ?? '').trim().toLowerCase();
        const appVersion = String(body.app_version ?? '').trim().slice(0, 64);
        const platform = String(body.platform ?? '').trim().slice(0, 32);
        const arch = String(body.arch ?? '').trim().slice(0, 32);

        if (!normalizedCode || normalizedCode.length < 6 || normalizedCode.length > 128) {
          return send(400, { ok: false, code: 'CODE_INVALID', message: '激活码格式无效。' });
        }
        if (!/^[a-f0-9]{32,64}$/.test(machineHash)) {
          return send(400, { ok: false, code: 'INVALID_MACHINE', message: '设备指纹格式无效。' });
        }

        const hashed = hashCode(normalizedCode);
        const nowIso = new Date().toISOString();

        // Atomic single-use burn transaction: prevents concurrent double-activation races.
        db.exec('BEGIN IMMEDIATE');
        let outcome;
        try {
          const row = db
            .prepare(
              'SELECT code_hash, tester_id, label, watermark, expires_at, max_version, status, bound_machine_hash, revoke_reason FROM codes WHERE code_hash = ?',
            )
            .get(hashed);
          if (!row) {
            db.exec('ROLLBACK');
            return send(404, {
              ok: false,
              code: 'CODE_INVALID',
              message: '激活码无效，请核对后重试。',
            });
          }
          if (row.status === 'revoked') {
            db.exec('ROLLBACK');
            return send(403, {
              ok: false,
              code: 'CODE_REVOKED',
              message: row.revoke_reason || '该激活码已被管理员吊销。',
            });
          }
          if (row.status !== 'unused') {
            db.exec('ROLLBACK');
            return send(409, {
              ok: false,
              code: 'CODE_ALREADY_USED',
              message: '该激活码已被使用并永久失效，无法再次激活。',
            });
          }

          const activationId = randomUUID();
          const update = db
            .prepare(
              `UPDATE codes
               SET status = 'activated',
                   activated_at = ?,
                   activation_id = ?,
                   bound_machine_hash = ?,
                   activation_ip = ?,
                   activation_app_version = ?,
                   activation_platform = ?
               WHERE code_hash = ? AND status = 'unused'`,
            )
            .run(
              nowIso,
              activationId,
              machineHash,
              ip,
              appVersion,
              platform ? `${platform}/${arch}` : '',
              hashed,
            );

          if (Number(update.changes) !== 1) {
            db.exec('ROLLBACK');
            return send(409, {
              ok: false,
              code: 'CODE_ALREADY_USED',
              message: '该激活码已被使用并永久失效，无法再次激活。',
            });
          }
          db.exec('COMMIT');
          outcome = { row, activationId };
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {}
          throw err;
        }

        const { row, activationId } = outcome;
        const watermark =
          row.watermark || `${defaultWatermarkPrefix} · ${row.label} (${row.tester_id})`;
        const license = signPayload({
          schema_version: 1,
          tester_id: String(row.tester_id),
          label: String(row.label),
          issued_at: nowIso,
          expires_at: row.expires_at ? String(row.expires_at) : null,
          watermark,
          ...(row.max_version ? { max_version: String(row.max_version) } : {}),
          machine_hash: machineHash,
          activation_id: activationId,
        });
        return send(200, { ok: true, license });
      }

      // Public signed revocation verification endpoint.
      if (method === 'POST' && url.pathname === '/api/v1/beta/verify') {
        const body = await readJsonBody(req, 4096);
        const testerId = String(body.tester_id ?? '').trim();
        const activationId = body.activation_id ? String(body.activation_id).trim() : undefined;
        if (!testerId) {
          return send(400, { ok: false, code: 'INVALID_REQUEST', message: 'Missing tester_id.' });
        }
        const row = db
          .prepare('SELECT tester_id, status, activation_id, revoke_reason FROM codes WHERE tester_id = ?')
          .get(testerId);
        const revoked = !row || row.status === 'revoked';
        const receipt = signPayload({
          schema_version: 1,
          status: revoked ? 'revoked' : 'active',
          tester_id: testerId,
          ...(activationId ? { activation_id: activationId } : {}),
          checked_at: new Date().toISOString(),
          ...(revoked && row?.revoke_reason ? { reason: String(row.revoke_reason) } : {}),
        });
        return send(200, { ok: true, receipt });
      }

      // Admin endpoints (Bearer token required).
      if (url.pathname.startsWith('/api/v1/admin/')) {
        requireAdmin(req);

        if (method === 'POST' && url.pathname === '/api/v1/admin/codes/generate') {
          const body = await readJsonBody(req, 128 * 1024);
          const count = Math.min(Math.max(Number(body.count ?? 1), 1), 200);
          const prefix = String(body.prefix ?? 'CN');
          const testerPrefix = String(body.tester_prefix ?? 'beta');
          const labels = Array.isArray(body.labels) ? body.labels.map(String) : [];
          const customWatermark = body.watermark ? String(body.watermark) : null;
          const expiresAt = body.expires_at ? String(body.expires_at) : null;
          const maxVersion = body.max_version ? String(body.max_version) : null;
          const notes = body.notes ? String(body.notes) : null;
          const nowIso = new Date().toISOString();

          const insert = db.prepare(
            `INSERT INTO codes (code_hash, code_preview, tester_id, label, watermark, expires_at, max_version, notes, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unused', ?)`,
          );
          const generated = [];
          db.exec('BEGIN IMMEDIATE');
          try {
            for (let i = 0; i < count; i++) {
              const code = generateInviteCode(prefix);
              const normalized = normalizeInviteCode(code);
              const suffix = randomBytes(3).toString('hex');
              const testerId =
                count === 1 && body.tester_id
                  ? String(body.tester_id).trim()
                  : `${testerPrefix}-${suffix}`;
              const label =
                (labels[i] && labels[i].trim()) ||
                (count === 1 && body.label ? String(body.label).trim() : testerId);
              const watermark = customWatermark
                ? customWatermark.replaceAll('{label}', label).replaceAll('{tester_id}', testerId)
                : null;
              insert.run(
                hashCode(normalized),
                maskCode(normalized),
                testerId,
                label,
                watermark,
                expiresAt,
                maxVersion,
                notes,
                nowIso,
              );
              generated.push({ code, tester_id: testerId, label, expires_at: expiresAt });
            }
            db.exec('COMMIT');
          } catch (err) {
            try {
              db.exec('ROLLBACK');
            } catch {}
            throw err;
          }
          return send(201, {
            ok: true,
            public_key_base64: publicKeyBase64,
            codes: generated,
          });
        }

        if (method === 'GET' && url.pathname === '/api/v1/admin/codes') {
          const statusFilter = url.searchParams.get('status');
          const rows = statusFilter
            ? db
                .prepare(
                  `SELECT code_preview, tester_id, label, watermark, expires_at, status, created_at, activated_at, bound_machine_hash, activation_app_version, activation_platform, revoked_at, revoke_reason, notes
                   FROM codes WHERE status = ? ORDER BY created_at DESC`,
                )
                .all(statusFilter)
            : db
                .prepare(
                  `SELECT code_preview, tester_id, label, watermark, expires_at, status, created_at, activated_at, bound_machine_hash, activation_app_version, activation_platform, revoked_at, revoke_reason, notes
                   FROM codes ORDER BY created_at DESC`,
                )
                .all();
          return send(200, { ok: true, count: rows.length, codes: rows });
        }

        if (method === 'POST' && url.pathname === '/api/v1/admin/codes/revoke') {
          const body = await readJsonBody(req, 8192);
          const testerId = body.tester_id ? String(body.tester_id).trim() : '';
          const code = body.code ? normalizeInviteCode(body.code) : '';
          const reason = body.reason ? String(body.reason).trim() : '管理员已吊销此内测资格。';
          if (!testerId && !code) {
            return send(400, { ok: false, code: 'INVALID_REQUEST', message: 'Provide tester_id or code.' });
          }
          const nowIso = new Date().toISOString();
          const result = testerId
            ? db
                .prepare(
                  `UPDATE codes SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE tester_id = ?`,
                )
                .run(nowIso, reason, testerId)
            : db
                .prepare(
                  `UPDATE codes SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE code_hash = ?`,
                )
                .run(nowIso, reason, hashCode(code));
          if (Number(result.changes) === 0) {
            return send(404, { ok: false, code: 'NOT_FOUND', message: 'Code or tester not found.' });
          }
          return send(200, { ok: true, revoked: Number(result.changes) });
        }
      }

      return send(404, { ok: false, code: 'NOT_FOUND', message: 'Endpoint not found.' });
    } catch (err) {
      const status = typeof err?.status === 'number' ? err.status : 500;
      const code = typeof err?.code === 'string' ? err.code : 'INTERNAL_ERROR';
      const message = status >= 500 ? 'Internal server error.' : String(err?.message ?? 'Request failed.');
      return send(status, { ok: false, code, message });
    }
  });

  return {
    server,
    db,
    publicKeyBase64,
    adminToken,
    keyCreated,
    tokenCreated,
    async listen(port = 8787, host = '0.0.0.0') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve());
      });
      const addr = server.address();
      return {
        port: typeof addr === 'object' && addr ? addr.port : port,
        host,
        url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${typeof addr === 'object' && addr ? addr.port : port}`,
      };
    },
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      db.close();
    },
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '0.0.0.0';
  const instance = createActivationServer();
  const info = await instance.listen(port, host);
  console.log(
    JSON.stringify(
      {
        status: 'listening',
        host: info.host,
        port: info.port,
        public_key_base64: instance.publicKeyBase64,
        ...(instance.tokenCreated ? { generated_admin_token: instance.adminToken } : {}),
        ...(instance.keyCreated ? { note: 'Generated new Ed25519 keypair in DATA_DIR/keys' } : {}),
      },
      null,
      2,
    ),
  );
  const shutdown = () => {
    void instance.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
