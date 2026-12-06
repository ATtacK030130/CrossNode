/**
 * Generates the compact, zero-secret CommonJS protected runtime loader (`dist/native/cn-boot.cjs`).
 *
 * Security invariants:
 * - Contains ZERO keys, secrets, or application logic.
 * - Rejects debugger/inspector/preload flags (`--inspect`, `--require`, `--import`, `--loader`, `NODE_OPTIONS`).
 * - Fetches domain-scoped keys once over an authenticated loopback socket (SHA-256-CTR masked)
 *   and deletes handshake env vars immediately.
 * - Decrypts the CNPK v1 index and requested V8 bytecode entry in memory (AES-256-GCM),
 *   enforces closed-beta expiration & optional Ed25519 license verification,
 *   wipes raw key hex buffers after converting them to `crypto.KeyObject`,
 *   and executes V8 bytecode with zero JS source string (`' '.repeat(sourceLength)`).
 */
export function generateProtectedBootLoaderSource(): string {
  return `'use strict';
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const v8 = require('node:v8');
const vm = require('node:vm');
const { inflateRawSync } = require('node:zlib');

const MAGIC = Buffer.from([0x43, 0x4e, 0x50, 0x4b, 0x00, 0x01, 0x00, 0x00]);
const HEADER_SIZE = 64;
const TAG_SIZE = 16;
const BOOT_SYMBOL = Symbol.for('crossnode.protected.bootstrap.v1');

function failBoot(message) {
  process.stderr.write(String(message) + '\\n');
  process.exit(1);
}

function rejectUnsafeFlags() {
  const blocked = [
    '--inspect', '--inspect-brk', '--inspect-port', '--inspect-wait',
    '--debug', '--debug-brk', '--require', '-r', '--import', '--loader',
    '--experimental-loader', '--eval', '-e', '--print', '-p',
  ];
  const check = (value) => {
    const lower = String(value || '').toLowerCase();
    return blocked.some((flag) => lower === flag || lower.startsWith(flag + '='));
  };
  for (const arg of process.execArgv) {
    if (check(arg)) failBoot('Protected runtime cannot start with debugger or preload flags.');
  }
  if (process.env.NODE_OPTIONS) {
    for (const token of process.env.NODE_OPTIONS.split(/\\s+/).filter(Boolean)) {
      if (check(token)) failBoot('Protected runtime forbids NODE_OPTIONS injection.');
    }
    delete process.env.NODE_OPTIONS;
  }
  delete process.env.NODE_PATH;
  delete process.env.NODE_INSPECT_RESUME_ON_START;
  delete process.env.V8_FLAGS;
}

function u32be(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v >>> 0, 0);
  return b;
}

function u64be(v) {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64BE(BigInt(v), 0);
  return b;
}

function sha256CtrXor(nonce, data) {
  const out = Buffer.allocUnsafe(data.length);
  let counter = 0;
  let offset = 0;
  while (offset < data.length) {
    const ctr = u32be(counter++);
    const block = crypto.createHash('sha256').update('cn-boot-mask-v1:').update(nonce).update(ctr).digest();
    const n = Math.min(block.length, data.length - offset);
    for (let i = 0; i < n; i++) out[offset + i] = data[offset + i] ^ block[i];
    offset += n;
  }
  return out;
}

function receiveBootPayload() {
  const portRaw = process.env.CROSSNODE_BOOT_PORT;
  const nonceHex = process.env.CROSSNODE_BOOT_NONCE;
  delete process.env.CROSSNODE_BOOT_PORT;
  delete process.env.CROSSNODE_BOOT_NONCE;
  if (!portRaw || !nonceHex || !/^[0-9a-f]{64}$/i.test(nonceHex)) {
    return Promise.reject(new Error('Protected runtime must be launched by Crossnode.'));
  }
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.reject(new Error('Invalid protected bootstrap channel.'));
  }
  const nonce = Buffer.from(nonceHex, 'hex');
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      nonce.fill(0);
      if (err) reject(err);
      else resolve(val);
    };
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(nonce);
    });
    const timer = setTimeout(() => {
      socket.destroy();
      done(new Error('Protected bootstrap handoff timed out.'));
    }, 10000);
    const chunks = [];
    let total = 0;
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total > 1024 * 1024) {
        socket.destroy();
        done(new Error('Protected bootstrap payload exceeded limit.'));
      }
    });
    socket.on('error', (err) => done(err));
    socket.on('end', () => {
      try {
        const raw = Buffer.concat(chunks);
        if (raw.length < 4) throw new Error('Protected bootstrap payload truncated.');
        const len = raw.readUInt32BE(0);
        if (raw.length < 4 + len) throw new Error('Protected bootstrap frame incomplete.');
        const masked = raw.subarray(4, 4 + len);
        const plain = sha256CtrXor(nonce, masked);
        const parsed = JSON.parse(plain.toString('utf8'));
        plain.fill(0);
        raw.fill(0);
        done(null, parsed);
      } catch (err) {
        done(err);
      }
    });
  });
}

function readExactSync(fd, size, position) {
  const buf = Buffer.allocUnsafe(size);
  let total = 0;
  while (total < size) {
    const n = fs.readSync(fd, buf, total, size - total, position + total);
    if (n <= 0) throw new Error('Unexpected EOF reading protected archive.');
    total += n;
  }
  return buf;
}

function readPackIndexAndEntrySync(packPath, entryPath, keyObjects) {
  const fd = fs.openSync(packPath, 'r');
  try {
    const header = readExactSync(fd, HEADER_SIZE, 0);
    if (!header.subarray(0, 8).equals(MAGIC)) throw new Error('Invalid protected archive magic.');
    const chunkSize = header.readUInt32LE(12);
    const indexOffset = Number(header.readBigUInt64LE(48));
    const indexCipherLen = header.readUInt32LE(56);
    const indexBlock = readExactSync(fd, indexCipherLen, indexOffset);
    const indexNonce = crypto.createHmac('sha256', keyObjects.index).update('index:v1').digest().subarray(0, 12);
    const idxDec = crypto.createDecipheriv('aes-256-gcm', keyObjects.index, indexNonce);
    idxDec.setAAD(header);
    idxDec.setAuthTag(indexBlock.subarray(indexBlock.length - TAG_SIZE));
    const indexRaw = inflateRawSync(Buffer.concat([idxDec.update(indexBlock.subarray(0, indexBlock.length - TAG_SIZE)), idxDec.final()]));
    const index = JSON.parse(indexRaw.toString('utf8'));
    const entry = index.entries.find((e) => e.path === entryPath);
    if (!entry) throw new Error('Protected entry not found: ' + entryPath);
    const domainKey = keyObjects[entry.domain];
    if (!domainKey) throw new Error('Missing key for entry domain: ' + entry.domain);

    const out = Buffer.allocUnsafe(entry.size);
    const totalChunks = entry.size === 0 ? 0 : Math.ceil(entry.size / chunkSize);
    const stride = chunkSize + TAG_SIZE;
    let writePos = 0;
    for (let i = 0; i < totalChunks; i++) {
      const plainLen = i === totalChunks - 1 ? entry.size - i * chunkSize : chunkSize;
      const block = readExactSync(fd, plainLen + TAG_SIZE, entry.offset + i * stride);
      const nonce = crypto
        .createHmac('sha256', domainKey)
        .update(Buffer.concat([Buffer.from('nonce:'), u32be(entry.id), u32be(i)]))
        .digest()
        .subarray(0, 12);
      const aad = Buffer.concat([Buffer.from(entry.path, 'utf8'), Buffer.from([0]), u32be(i), u64be(entry.size)]);
      const dec = crypto.createDecipheriv('aes-256-gcm', domainKey, nonce);
      dec.setAAD(aad);
      dec.setAuthTag(block.subarray(plainLen));
      const plain = Buffer.concat([dec.update(block.subarray(0, plainLen)), dec.final()]);
      plain.copy(out, writePos);
      writePos += plain.length;
    }
    return { index, entry, bytes: out };
  } finally {
    fs.closeSync(fd);
  }
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
}

function machineFingerprint() {
  let hwId = null;
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKLM\\\\SOFTWARE\\\\Microsoft\\\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const m = /MachineGuid\\s+REG_SZ\\s+(\\S+)/i.exec(out);
      if (m && m[1]) hwId = 'win32:machine-guid:' + m[1].trim().toLowerCase();
    } catch {}
  } else if (process.platform === 'darwin') {
    try {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const m = /"IOPlatformUUID"\\s*=\\s*"([^"]+)"/.exec(out);
      if (m && m[1]) hwId = 'darwin:platform-uuid:' + m[1].trim().toLowerCase();
    } catch {}
  } else {
    for (const c of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      try {
        const v = fs.readFileSync(c, 'utf8').trim();
        if (v) { hwId = process.platform + ':machine-id:' + v.toLowerCase(); break; }
      } catch {}
    }
  }
  const cpus = os.cpus();
  const raw = hwId
    ? 'crossnode-beta-machine-v2|' + process.platform + '|' + process.arch + '|' + hwId
    : [
        'crossnode-beta-machine-v2-fallback', process.platform, process.arch,
        os.hostname().toLowerCase(), os.homedir().toLowerCase(),
        (cpus[0] && cpus[0].model ? cpus[0].model.trim() : 'unknown-cpu'), String(cpus.length),
      ].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

function checkBetaPolicy(index, runtimeRoot, entryPath) {
  const policy = index.beta;
  const info = {
    protected: true,
    channel: (policy && policy.channel) || 'beta',
    build_id: (policy && policy.build_id) || index.build_id || 'protected',
    ...(policy && policy.expires_at ? { expires_at: policy.expires_at } : {}),
    ...(policy && policy.watermark ? { watermark: policy.watermark } : {}),
    ...(policy && policy.activation_url ? { activation_url: policy.activation_url } : {}),
    licensed: false,
    license_required: !!(policy && policy.require_license),
    activated: true,
  };
  if (!policy) return info;
  const nowMs = Date.now();
  if (policy.expires_at) {
    const exp = Date.parse(policy.expires_at);
    if (!Number.isFinite(exp) || nowMs > exp) {
      failBoot('此 Crossnode 内测版本已于 ' + policy.expires_at + ' 到期，请联系发布方获取最新版本。');
    }
  }
  const canShowActivationGate =
    entryPath === 'native/workbench-host.jsc' && !!(policy.activation_url || policy.license_pubkey);
  const rejectOrGate = (code, message) => {
    if (canShowActivationGate) {
      info.licensed = false;
      info.activated = false;
      info.activation_code = code;
      info.activation_reason = message;
      return info;
    }
    failBoot(message);
  };
  if (policy.license_pubkey) {
    const dataRoot = process.env.CROSSNODE_INSTALLED_DATA;
    const candidates = [
      process.env.CROSSNODE_BETA_LICENSE_FILE,
      dataRoot ? path.join(dataRoot, 'beta-license.json') : null,
      path.join(runtimeRoot, 'beta-license.json'),
      path.join(path.dirname(runtimeRoot), 'beta-license.json'),
    ].filter(Boolean);
    let licenseFile = null;
    for (const c of candidates) {
      try { if (fs.statSync(c).isFile()) { licenseFile = c; break; } } catch {}
    }
    if (!licenseFile) {
      if (policy.require_license) {
        return rejectOrGate(
          'BETA_LICENSE_REQUIRED',
          policy.activation_url
            ? '请输入您的专属内测激活码完成本机绑定。每个激活码仅限激活一台设备，激活后即永久失效。'
            : '此内测版本需要有效授权文件（beta-license.json）。请导入授权文件或联系发布方。',
        );
      }
      return info;
    }
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(licenseFile, 'utf8')); }
    catch { return rejectOrGate('BETA_LICENSE_INVALID', '本地内测授权文件格式无效，请重新激活。'); }
    if (!parsed || !parsed.payload || typeof parsed.signature !== 'string') {
      return rejectOrGate('BETA_LICENSE_INVALID', '本地内测授权文件缺少必要字段，请重新激活。');
    }
    const payload = parsed.payload;
    try {
      const pub = crypto.createPublicKey({
        key: Buffer.from(policy.license_pubkey.trim(), 'base64'),
        format: 'der',
        type: 'spki',
      });
      const ok = crypto.verify(null, Buffer.from(canonicalJson(payload), 'utf8'), pub, Buffer.from(parsed.signature.trim(), 'base64'));
      if (!ok) return rejectOrGate('BETA_LICENSE_INVALID', '本地内测授权签名校验失败，请重新激活。');
    } catch {
      return rejectOrGate('BETA_LICENSE_INVALID', '本地内测授权签名校验失败，请重新激活。');
    }
    if (payload.expires_at) {
      const licExp = Date.parse(payload.expires_at);
      if (!Number.isFinite(licExp) || nowMs > licExp) {
        return rejectOrGate('BETA_EXPIRED', '该内测授权已于 ' + payload.expires_at + ' 到期。');
      }
      if (!info.expires_at || licExp < Date.parse(info.expires_at)) info.expires_at = payload.expires_at;
    }
    if (payload.machine_hash) {
      const cur = machineFingerprint();
      if (String(payload.machine_hash).trim().toLowerCase() !== cur.toLowerCase()) {
        return rejectOrGate(
          'BETA_MACHINE_MISMATCH',
          '本地授权文件与当前设备硬件不匹配（请勿拷贝其他设备的授权文件）。请使用新的激活码激活本机。',
        );
      }
    }
    info.licensed = true;
    info.activated = true;
    info.tester_id = payload.tester_id;
    info.tester_label = payload.label;
    if (payload.activation_id) info.activation_id = payload.activation_id;
    info.watermark = payload.watermark || (policy.watermark
      ? policy.watermark + ' · ' + payload.label + ' (' + payload.tester_id + ')'
      : 'Crossnode 内测 · ' + payload.label + ' (' + payload.tester_id + ')');
  }
  return info;
}

async function boot() {
  rejectUnsafeFlags();
  try {
    v8.setFlagsFromString('--no-lazy');
    v8.setFlagsFromString('--no-flush-bytecode');
  } catch {}
  const payload = await receiveBootPayload();
  if (!payload || payload.v !== 1 || typeof payload.pack !== 'string' || typeof payload.root !== 'string' || typeof payload.entry !== 'string' || !payload.keys) {
    failBoot('Invalid protected bootstrap payload.');
  }
  const keyObjects = {};
  for (const domain of ['index', 'assets', 'host', 'workers', 'runners']) {
    const hex = payload.keys[domain];
    if (typeof hex === 'string' && /^[0-9a-f]{64}$/i.test(hex)) {
      const raw = Buffer.from(hex, 'hex');
      keyObjects[domain] = crypto.createSecretKey(raw);
      raw.fill(0);
    }
  }
  payload.keys = null;
  if (!keyObjects.index) failBoot('Missing protected archive index key.');

  const { index, entry, bytes } = readPackIndexAndEntrySync(payload.pack, payload.entry, keyObjects);
  const betaInfo = checkBetaPolicy(index, payload.root, entry.path);

  const virtualFilename = path.join(payload.root, 'dist', 'native', path.basename(entry.path).replace(/\\.jsc$/, '.cjs'));
  const virtualDir = path.dirname(virtualFilename);
  const mod = new Module(virtualFilename);
  mod.filename = virtualFilename;
  mod.paths = Module._nodeModulePaths(virtualDir);
  const modRequire = Module.createRequire(virtualFilename);

  Object.defineProperty(globalThis, '__CROSSNODE_RUNTIME_ROOT__', {
    value: pathToFileURL(payload.root).href.replace(/\\/?$/, '/'),
    writable: false,
    enumerable: false,
    configurable: false,
  });
  Object.defineProperty(globalThis, BOOT_SYMBOL, {
    value: {
      runtimeRoot: payload.root,
      packPath: payload.pack,
      entry: payload.entry,
      keys: keyObjects,
      betaInfo,
      ...(index.beta ? { betaPolicy: index.beta } : {}),
    },
    writable: false,
    enumerable: false,
    configurable: true,
  });

  // Passing a custom JS callback to vm.Script's importModuleDynamically throws
  // ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG without --experimental-vm-modules
  // in Node 24. USE_MAIN_CONTEXT_DEFAULT_LOADER enables dynamic import() (e.g. ssh2,
  // playwright-core, @napi-rs/canvas) inside V8 bytecode scripts with no extra flags,
  // resolving relative to virtualFilename regardless of process.cwd().
  const importModuleDynamically = vm.constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER;

  if (entry.source_len && entry.source_len > 0) {
    const dummySource = ' '.repeat(entry.source_len);
    const script = new vm.Script(dummySource, {
      cachedData: bytes,
      filename: virtualFilename,
      importModuleDynamically,
    });
    if (script.cachedDataRejected) {
      failBoot('Protected V8 bytecode was rejected by this Node runtime (' + process.versions.node + ').');
    }
    const wrapper = script.runInThisContext();
    wrapper.call(mod.exports, mod.exports, modRequire, mod, virtualFilename, virtualDir);
    mod.loaded = true;
  } else {
    const code = bytes.toString('utf8');
    const wrapped = Module.wrap(code);
    const script = new vm.Script(wrapped, {
      filename: virtualFilename,
      importModuleDynamically,
    });
    const wrapper = script.runInThisContext();
    wrapper.call(mod.exports, mod.exports, modRequire, mod, virtualFilename, virtualDir);
    mod.loaded = true;
  }
}

boot().catch((error) => {
  failBoot(error instanceof Error ? error.message : String(error));
});
`;
}
