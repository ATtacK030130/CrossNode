import { execFileSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BetaPackPolicy } from './protected-pack.ts';

export interface BetaLicensePayload {
  schema_version: 1;
  tester_id: string;
  label: string;
  issued_at: string;
  expires_at?: string | null;
  watermark?: string;
  max_version?: string;
  machine_hash?: string;
  activation_id?: string;
  notes?: string;
}

export interface SignedBetaLicense {
  payload: BetaLicensePayload;
  signature: string;
}

export interface SignedRevocationReceipt {
  payload: {
    schema_version: 1;
    status: 'active' | 'revoked';
    tester_id: string;
    activation_id?: string;
    checked_at: string;
    reason?: string;
  };
  signature: string;
}

export interface BetaStatusInfo {
  protected: boolean;
  channel: string;
  build_id: string;
  expires_at?: string;
  watermark?: string;
  tester_id?: string;
  tester_label?: string;
  activation_id?: string;
  licensed: boolean;
  license_required: boolean;
  activated?: boolean;
  activation_url?: string;
  activation_code?: string;
  activation_reason?: string;
}

export interface BetaEvaluationResult {
  allowed: boolean;
  code?:
    | 'BETA_EXPIRED'
    | 'BETA_LICENSE_REQUIRED'
    | 'BETA_LICENSE_INVALID'
    | 'BETA_MACHINE_MISMATCH'
    | 'BETA_VERSION_EXCEEDED'
    | 'BETA_LICENSE_REVOKED';
  reason?: string;
  info: BetaStatusInfo;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
}

function parseSemver(version: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function generateBetaKeypair(): {
  publicKeyBase64: string;
  privateKeyPem: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    publicKeyBase64: Buffer.from(spkiDer).toString('base64'),
    privateKeyPem,
  };
}

export function signBetaLicense(
  payload: BetaLicensePayload,
  privateKeyPem: string,
): SignedBetaLicense {
  if (payload.schema_version !== 1) throw new Error('Unsupported beta license schema version.');
  if (!payload.tester_id?.trim() || !payload.label?.trim()) {
    throw new Error('Beta license requires tester_id and label.');
  }
  if (payload.expires_at !== undefined && payload.expires_at !== null && payload.expires_at !== '') {
    const expiresMs = Date.parse(payload.expires_at);
    if (!Number.isFinite(expiresMs)) throw new Error('Beta license expires_at must be a valid ISO timestamp.');
  }
  const canonical = Buffer.from(canonicalJson(payload), 'utf8');
  const key = createPrivateKey(privateKeyPem);
  const sig = cryptoSign(null, canonical, key);
  return {
    payload,
    signature: sig.toString('base64'),
  };
}

let cachedMachineFingerprint: string | undefined;

function readHardwareMachineId(): string | undefined {
  if (process.platform === 'win32') {
    try {
      const output = execFileSync(
        'reg',
        ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        {
          encoding: 'utf8',
          timeout: 3000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      const match = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(output);
      if (match?.[1]) return 'win32:machine-guid:' + match[1].trim().toLowerCase();
    } catch {
      // Fall back below.
    }
  } else if (process.platform === 'darwin') {
    try {
      const output = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(output);
      if (match?.[1]) return 'darwin:platform-uuid:' + match[1].trim().toLowerCase();
    } catch {
      // Fall back below.
    }
  } else {
    for (const candidate of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      try {
        const value = fs.readFileSync(candidate, 'utf8').trim();
        if (value) return `${process.platform}:machine-id:${value.toLowerCase()}`;
      } catch {
        // Try next candidate.
      }
    }
  }
  return undefined;
}

export function computeMachineFingerprint(): string {
  if (cachedMachineFingerprint) return cachedMachineFingerprint;
  const hwId = readHardwareMachineId();
  const raw = hwId
    ? `crossnode-beta-machine-v2|${process.platform}|${process.arch}|${hwId}`
    : [
        'crossnode-beta-machine-v2-fallback',
        process.platform,
        process.arch,
        os.hostname().toLowerCase(),
        os.homedir().toLowerCase(),
        (os.cpus()[0]?.model ?? 'unknown-cpu').trim(),
        String(os.cpus().length),
      ].join('|');
  cachedMachineFingerprint = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return cachedMachineFingerprint;
}

export function verifyRevocationReceipt(
  receipt: unknown,
  publicKeyBase64: string,
): { valid: boolean; status?: 'active' | 'revoked'; reason?: string; tester_id?: string; activation_id?: string } {
  if (!receipt || typeof receipt !== 'object') return { valid: false };
  const parsed = receipt as Partial<SignedRevocationReceipt>;
  if (!parsed.payload || typeof parsed.signature !== 'string') return { valid: false };
  const p = parsed.payload;
  if (
    p.schema_version !== 1 ||
    (p.status !== 'active' && p.status !== 'revoked') ||
    typeof p.tester_id !== 'string' ||
    !p.tester_id.trim() ||
    typeof p.checked_at !== 'string'
  ) {
    return { valid: false };
  }
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(publicKeyBase64.trim(), 'base64'),
      format: 'der',
      type: 'spki',
    });
    const ok = cryptoVerify(
      null,
      Buffer.from(canonicalJson(p), 'utf8'),
      publicKey,
      Buffer.from(parsed.signature.trim(), 'base64'),
    );
    if (!ok) return { valid: false };
    return {
      valid: true,
      status: p.status,
      reason: p.reason,
      tester_id: p.tester_id,
      activation_id: p.activation_id,
    };
  } catch {
    return { valid: false };
  }
}

export function defaultBetaLicenseSavePath(options: {
  dataRoot?: string;
  stateDir?: string;
  runtimeRoot?: string;
}): string {
  const explicit = process.env.CROSSNODE_BETA_LICENSE_FILE?.trim();
  if (explicit) return path.resolve(explicit);
  if (options.dataRoot?.trim()) return path.join(options.dataRoot, 'beta-license.json');
  if (options.stateDir?.trim()) return path.join(options.stateDir, 'beta-license.json');
  if (options.runtimeRoot?.trim()) return path.join(options.runtimeRoot, 'beta-license.json');
  return path.resolve('beta-license.json');
}

export function verifyBetaLicense(
  rawJson: string,
  publicKeyBase64: string,
  options: { nowMs?: number; currentVersion?: string; machineHash?: string } = {},
): {
  valid: boolean;
  code?: BetaEvaluationResult['code'];
  reason?: string;
  license?: BetaLicensePayload;
} {
  let parsed: SignedBetaLicense;
  try {
    parsed = JSON.parse(rawJson) as SignedBetaLicense;
  } catch {
    return { valid: false, code: 'BETA_LICENSE_INVALID', reason: '内测授权文件格式无效。' };
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.payload || typeof parsed.signature !== 'string') {
    return { valid: false, code: 'BETA_LICENSE_INVALID', reason: '内测授权文件缺少必要字段。' };
  }
  const payload = parsed.payload;
  if (
    payload.schema_version !== 1 ||
    typeof payload.tester_id !== 'string' ||
    !payload.tester_id.trim() ||
    typeof payload.label !== 'string' ||
    !payload.label.trim() ||
    (payload.expires_at !== undefined &&
      payload.expires_at !== null &&
      typeof payload.expires_at !== 'string')
  ) {
    return { valid: false, code: 'BETA_LICENSE_INVALID', reason: '内测授权内容不完整。' };
  }
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(publicKeyBase64.trim(), 'base64'),
      format: 'der',
      type: 'spki',
    });
    const canonical = Buffer.from(canonicalJson(payload), 'utf8');
    const sig = Buffer.from(parsed.signature.trim(), 'base64');
    if (!cryptoVerify(null, canonical, publicKey, sig)) {
      return { valid: false, code: 'BETA_LICENSE_INVALID', reason: '内测授权签名校验失败。' };
    }
  } catch {
    return { valid: false, code: 'BETA_LICENSE_INVALID', reason: '内测授权公钥或签名无效。' };
  }

  const nowMs = options.nowMs ?? Date.now();
  if (payload.expires_at) {
    const expiresMs = Date.parse(payload.expires_at);
    if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
      return {
        valid: false,
        code: 'BETA_EXPIRED',
        reason: `该内测授权已于 ${payload.expires_at} 到期，请联系发布方获取新版内测包。`,
      };
    }
  }
  if (payload.max_version && options.currentVersion) {
    if (compareSemver(options.currentVersion, payload.max_version) > 0) {
      return {
        valid: false,
        code: 'BETA_VERSION_EXCEEDED',
        reason: `当前版本 (${options.currentVersion}) 超出授权最高版本 (${payload.max_version})。`,
      };
    }
  }
  if (payload.machine_hash) {
    const currentMachine = options.machineHash ?? computeMachineFingerprint();
    if (payload.machine_hash.trim().toLowerCase() !== currentMachine.toLowerCase()) {
      return {
        valid: false,
        code: 'BETA_MACHINE_MISMATCH',
        reason: `该内测授权未绑定当前设备（设备指纹：${currentMachine}）。`,
      };
    }
  }
  return { valid: true, license: payload };
}

export function locateBetaLicenseFile(options: {
  explicitPath?: string;
  dataRoot?: string;
  runtimeRoot?: string;
}): string | undefined {
  const candidates = [
    options.explicitPath,
    process.env.CROSSNODE_BETA_LICENSE_FILE,
    options.dataRoot ? path.join(options.dataRoot, 'beta-license.json') : undefined,
    options.runtimeRoot ? path.join(options.runtimeRoot, 'beta-license.json') : undefined,
    options.runtimeRoot ? path.join(path.dirname(options.runtimeRoot), 'beta-license.json') : undefined,
  ].filter((value): value is string => !!value?.trim());

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Ignore missing candidates.
    }
  }
  return undefined;
}

export function evaluateBetaPolicy(
  policy: BetaPackPolicy | undefined,
  options: {
    nowMs?: number;
    currentVersion?: string;
    dataRoot?: string;
    runtimeRoot?: string;
    explicitLicensePath?: string;
    machineHash?: string;
  } = {},
): BetaEvaluationResult {
  const nowMs = options.nowMs ?? Date.now();
  const baseInfo: BetaStatusInfo = {
    protected: true,
    channel: policy?.channel ?? 'beta',
    build_id: policy?.build_id ?? 'protected',
    ...(policy?.expires_at ? { expires_at: policy.expires_at } : {}),
    ...(policy?.watermark ? { watermark: policy.watermark } : {}),
    licensed: false,
    license_required: !!policy?.require_license,
  };

  if (!policy) return { allowed: true, info: baseInfo };

  if (policy.expires_at) {
    const expiresMs = Date.parse(policy.expires_at);
    if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
      return {
        allowed: false,
        code: 'BETA_EXPIRED',
        reason: `此 Crossnode 内测版本已于 ${policy.expires_at} 到期，请联系发布方获取最新版本。`,
        info: baseInfo,
      };
    }
  }

  if (policy.license_pubkey) {
    const licenseFile = locateBetaLicenseFile({
      explicitPath: options.explicitLicensePath,
      dataRoot: options.dataRoot,
      runtimeRoot: options.runtimeRoot,
    });
    if (!licenseFile) {
      if (policy.require_license) {
        return {
          allowed: false,
          code: 'BETA_LICENSE_REQUIRED',
          reason:
            '此内测版本需要有效授权文件（beta-license.json）。请将授权文件放置在安装目录或数据目录后重试。',
          info: baseInfo,
        };
      }
      return { allowed: true, info: baseInfo };
    }

    let raw: string;
    try {
      raw = fs.readFileSync(licenseFile, 'utf8');
    } catch {
      return {
        allowed: false,
        code: 'BETA_LICENSE_INVALID',
        reason: '无法读取内测授权文件 beta-license.json。',
        info: baseInfo,
      };
    }

    const verified = verifyBetaLicense(raw, policy.license_pubkey, {
      nowMs,
      currentVersion: options.currentVersion,
      machineHash: options.machineHash,
    });
    if (!verified.valid || !verified.license) {
      return {
        allowed: false,
        code: verified.code ?? 'BETA_LICENSE_INVALID',
        reason: verified.reason ?? '内测授权校验失败。',
        info: baseInfo,
      };
    }

    const effectiveExpiry = (() => {
      if (!policy.expires_at) return verified.license.expires_at || undefined;
      if (!verified.license.expires_at) return policy.expires_at;
      return Date.parse(verified.license.expires_at) < Date.parse(policy.expires_at)
        ? verified.license.expires_at
        : policy.expires_at;
    })();
    const effectiveWatermark =
      verified.license.watermark ??
      (policy.watermark
        ? `${policy.watermark} · ${verified.license.label} (${verified.license.tester_id})`
        : `Crossnode 内测 · ${verified.license.label} (${verified.license.tester_id})`);

    return {
      allowed: true,
      info: {
        ...baseInfo,
        ...(effectiveExpiry ? { expires_at: effectiveExpiry } : {}),
        watermark: effectiveWatermark,
        tester_id: verified.license.tester_id,
        tester_label: verified.license.label,
        ...(verified.license.activation_id ? { activation_id: verified.license.activation_id } : {}),
        licensed: true,
        activated: true,
      },
    };
  }

  return { allowed: true, info: baseInfo };
}
