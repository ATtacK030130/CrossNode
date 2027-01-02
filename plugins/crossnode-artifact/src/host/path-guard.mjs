import { constants } from 'node:fs';
import { link, lstat, mkdir, open, opendir, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ARTIFACTS_REL_DIR, LIMITS, ERROR_CODES as E } from '../shared/contracts.mjs';

import { ARTIFACT_FILENAME_PATTERN, CANONICAL_EXTENSIONS, isValidArtifactId, MAX_REV, RAW_EXTENSION_TYPES,
  WINDOWS_DEVICE_NAME_PATTERN } from '../shared/protocol.mjs';

function deny(code = E.PATH_DENIED) {
  throw Object.assign(new Error(code), { code });
}

export function validateArtifactRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length > 256 ||
      !relPath.startsWith(ARTIFACTS_REL_DIR + '/')) deny();
  const name = relPath.slice(ARTIFACTS_REL_DIR.length + 1);
  // One canonical spelling. No alternate separators, URL decoding, ADS, 8.3 or subpaths.
  if (!ARTIFACT_FILENAME_PATTERN.test(name) ||
      WINDOWS_DEVICE_NAME_PATTERN.test(name.split('.')[0])) deny();
  return relPath;
}

async function guarded(action) {
  try {
    return await action();
  } catch (error) {
    // Never send filesystem details over RPC.
    if (error.code === 'ENOENT' || error.code === E.MISSING_FILE) deny(E.MISSING_FILE);
    if (error.code === 'EEXIST') deny('EEXIST');
    if (error.code === E.FILE_TOO_LARGE) deny(E.FILE_TOO_LARGE);
    deny();
  }
}

export async function verifyLocalPath(target, file) {
  const stat = await lstat(target, { bigint: true });
  if (stat.isSymbolicLink() || (file ? !stat.isFile() || stat.nlink !== 1n : !stat.isDirectory())) deny();
  if (path.relative(target, await realpath(target)) !== '') deny();
  return stat;
}

export async function verifyProjectRoot(projectRoot) {
  if (typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot) ||
      /^[\\/]{2}/.test(projectRoot) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(projectRoot))) deny();
  const root = path.resolve(projectRoot);
  let current = path.parse(root).root;
  for (const part of root.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    await verifyLocalPath(current, false);
  }
  return root;
}

async function directory(projectRoot, create = false) {
  const root = await verifyProjectRoot(projectRoot);
  const dir = path.join(root, ARTIFACTS_REL_DIR);
  if (create) {
    try { await mkdir(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  await verifyLocalPath(dir, false);
  return dir;
}

function sameFile(before, after) {
  if (before.dev !== after.dev || before.ino !== after.ino ||
      before.size !== after.size || before.ctimeNs !== after.ctimeNs ||
      before.mtimeNs !== after.mtimeNs || after.nlink !== 1n) deny();
}

export async function safeResolveAndRead({ projectRoot, relPath, maxBytes = LIMITS.MAX_ARTIFACT_BYTES }) {
  validateArtifactRelPath(relPath);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) deny();
  const cap = Math.min(maxBytes, LIMITS.MAX_ARTIFACT_BYTES);
  return guarded(async () => {
    const dir = await directory(projectRoot);
    const name = path.basename(relPath);
    const target = path.join(dir, name);
    const before = await verifyLocalPath(target, true);
    if (before.size > BigInt(cap)) deny(E.FILE_TOO_LARGE);
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0));
    try {
      sameFile(before, await handle.stat({ bigint: true }));
      await directory(projectRoot);
      sameFile(before, await verifyLocalPath(target, true));
      // Bounded even if another process appends while the handle is open.
      const buffer = Buffer.alloc(Number(before.size) + 1);
      let count = 0;
      while (count < buffer.length) {
        const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count);
        if (!bytesRead) break;
        count += bytesRead;
      }
      if (count > cap) deny(E.FILE_TOO_LARGE);
      if (count !== Number(before.size)) deny();
      sameFile(before, await handle.stat({ bigint: true }));
      await directory(projectRoot);
      sameFile(before, await verifyLocalPath(target, true));
      const bytes = buffer.subarray(0, count);
      const ext = name.split('.').at(-1);
      return { relPath, bytes, size: count, ext, type: Object.hasOwn(RAW_EXTENSION_TYPES, ext) ? RAW_EXTENSION_TYPES[ext] : 'unknown',
        sha256: createHash('sha256').update(bytes).digest('hex') };
    } finally {
      await handle.close();
    }
  });
}

function checkRevision(id, rev) {
  if (typeof id !== 'string' || !isValidArtifactId(id) || WINDOWS_DEVICE_NAME_PATTERN.test(id) ||
      !Number.isSafeInteger(rev) || rev < 1 || rev > MAX_REV) deny();
}

export async function resolveArtifactByIdRev({ projectRoot, id, rev, maxBytes }) {
  checkRevision(id, rev);
  const prefix = id + '.r' + rev + '.';
  return guarded(async () => {
    let relPath;
    for await (const entry of await opendir(await directory(projectRoot))) {
      if (!entry.name.toLowerCase().startsWith(prefix)) continue;
      if (relPath || !entry.name.startsWith(prefix)) deny(); // ambiguous revision
      relPath = validateArtifactRelPath(ARTIFACTS_REL_DIR + '/' + entry.name);
    }
    if (!relPath) deny(E.MISSING_FILE);
    return { id, rev, ...await safeResolveAndRead({ projectRoot, relPath, maxBytes }) };
  });
}

/** Enumerate names once. An invalid sibling sharing a revision also poisons that group.
 * The caller must still use safeResolveAndRead for each snapshot, never readFile. */
export async function listArtifactFilesSafe({ projectRoot }) {
  return guarded(async () => {
    const dir = await directory(projectRoot);
    const groups = new Map();
    for await (const entry of await opendir(dir)) {
      const prefix = /^[a-z0-9][a-z0-9_-]{1,63}\.r[1-9][0-9]{0,5}\./.exec(entry.name.toLowerCase())?.[0];
      if (!prefix) continue;
      const name = ARTIFACT_FILENAME_PATTERN.exec(entry.name);
      if (groups.has(prefix) || !entry.isFile() || !name || WINDOWS_DEVICE_NAME_PATTERN.test(name[1])) {
        groups.set(prefix, null);
        continue;
      }
      groups.set(prefix, { id: name[1], rev: Number(name[2]), ext: name[3],
        relPath: validateArtifactRelPath(ARTIFACTS_REL_DIR + '/' + entry.name) });
    }
    await directory(projectRoot);
    return [...groups.values()].filter(Boolean);
  });
}

/**
 * Only the canonical, unambiguous revision resolved from the directory may be
 * removed. Capture its identity before the ledger write, then recheck both the
 * bytes and identity at commit so a replacement isn't silently deleted.
 */
export async function prepareArtifactDeletion({ projectRoot, id, rev, relPath, expectedSha256 }) {
  checkRevision(id, rev);
  validateArtifactRelPath(relPath);
  if (!path.basename(relPath).startsWith(id + '.r' + rev + '.')) deny();
  const target = path.join(await guarded(() => directory(projectRoot)), path.basename(relPath));
  const identity = await guarded(() => verifyLocalPath(target, true));
  async function verify() {
    const current = await resolveArtifactByIdRev({ projectRoot, id, rev });
    if (current.relPath !== relPath) deny();
    if (current.sha256 !== expectedSha256) deny(E.HASH_MISMATCH);
    await guarded(async () => {
      await directory(projectRoot);
      sameFile(identity, await verifyLocalPath(target, true));
    });
  }
  await verify();
  return async () => {
    await verify();
    await guarded(() => unlink(target));
  };
}

const pendingRevisions = new Set();

export async function safeWriteArtifactExclusive({ projectRoot, id, rev, ext, bytes }) {
  checkRevision(id, rev);
  if (!Object.values(CANONICAL_EXTENSIONS).includes(ext) || !(bytes instanceof Uint8Array)) deny();
  if (bytes.byteLength > LIMITS.MAX_ARTIFACT_BYTES) deny(E.FILE_TOO_LARGE);
  const snapshot = Buffer.from(bytes);
  const prefix = id + '.r' + rev + '.';
  const relPath = validateArtifactRelPath(ARTIFACTS_REL_DIR + '/' + prefix + ext);
  return guarded(async () => {
    const dir = await directory(projectRoot, true);
    const key = path.join(dir, prefix);
    if (pendingRevisions.has(key)) deny('EEXIST');
    pendingRevisions.add(key);
    try {
      for await (const entry of await opendir(dir)) {
        if (entry.name.toLowerCase().startsWith(prefix)) deny('EEXIST');
      }
      const target = path.join(await directory(projectRoot), prefix + ext);
      const tmp = path.join(dir, '.tmp-' + process.pid + '-' + randomUUID());
      const handle = await open(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY |
        (constants.O_NOFOLLOW ?? 0), 0o600);
      let identity;
      try {
        identity = await handle.stat({ bigint: true });
        await directory(projectRoot);
        sameFile(identity, await verifyLocalPath(tmp, true));
        await handle.writeFile(snapshot);
        await handle.sync();
        const written = await handle.stat({ bigint: true });
        if (written.size !== BigInt(snapshot.byteLength)) deny();
        await directory(projectRoot);
        sameFile(written, await verifyLocalPath(tmp, true));
        // link publishes the complete file or fails with EEXIST. rename can overwrite.
        await link(tmp, target);
      } finally {
        await handle.close();
        await directory(projectRoot);
        const actual = await lstat(tmp, { bigint: true });
        if (!identity || identity.dev !== actual.dev || identity.ino !== actual.ino) deny();
        await unlink(tmp);
      }
      const published = await verifyLocalPath(target, true);
      if (published.dev !== identity.dev || published.ino !== identity.ino ||
          published.size !== BigInt(snapshot.byteLength)) deny();
      return { id, rev, ext, relPath, type: RAW_EXTENSION_TYPES[ext], size: snapshot.byteLength,
        sha256: createHash('sha256').update(snapshot).digest('hex') };
    } finally {
      pendingRevisions.delete(key);
    }
  });
}

// Serialize policy decisions for this host so concurrent creates share the same counts.
const writesByRoot = new Map();

export async function safeWriteArtifactWithPolicy({
  projectRoot, id, rev = null, ext, bytes, dedupByHash = true,
  maxSnapshotsPerArtifact = LIMITS.MAX_SNAPSHOTS_PER_ARTIFACT, pruneOld = false,
}) {
  checkRevision(id, rev ?? 1);
  if (!Number.isSafeInteger(maxSnapshotsPerArtifact) || maxSnapshotsPerArtifact < 1 ||
      !Object.values(CANONICAL_EXTENSIONS).includes(ext) || !(bytes instanceof Uint8Array)) deny();
  if (bytes.byteLength > LIMITS.MAX_ARTIFACT_BYTES) deny(E.FILE_TOO_LARGE);
  const snapshot = Buffer.from(bytes);
  const cap = Math.min(maxSnapshotsPerArtifact, LIMITS.MAX_SNAPSHOTS_PER_ARTIFACT);
  const dir = await guarded(() => directory(projectRoot, true));
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
  const pending = (writesByRoot.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
    const files = await listArtifactFilesSafe({ projectRoot });
    const versions = files.filter(file => file.id === id).sort((a, b) => b.rev - a.rev);
    if (dedupByHash) {
      const sha256 = createHash('sha256').update(snapshot).digest('hex');
      for (const version of versions) {
        if (version.ext !== ext) continue;
        const { sha256: prior, size, type } = await safeResolveAndRead({ projectRoot, relPath: version.relPath });
        if (prior === sha256) return { ...version, sha256, size, type, reused: true, deduped: true, pruned: [] };
      }
    }
    const next = rev ?? (versions[0]?.rev || 0) + 1;
    checkRevision(id, next);
    if (versions.some(v => v.rev === next)) deny('EEXIST');
    const excess = Math.max(0, versions.length + 1 - cap);
    // Never delete a different artifact to make room, or trim history on a backfill.
    if ((excess && (pruneOld !== true || next <= versions[0].rev)) ||
        files.length + 1 - excess > LIMITS.MAX_PROJECT_SNAPSHOTS) deny('SNAPSHOT_LIMIT');
    const victims = [];
    for (const file of versions.slice(versions.length - excess).reverse()) {
      if (!Object.values(CANONICAL_EXTENSIONS).includes(file.ext)) deny();
      const target = path.join(dir, path.basename(validateArtifactRelPath(file.relPath)));
      const before = await guarded(() => verifyLocalPath(target, true));
      victims.push({ file, target, before });
    }
    const written = await safeWriteArtifactExclusive({ projectRoot, id, rev: next, ext, bytes: snapshot });
    const pruned = [];
    for (const { file, target, before } of victims) {
      try {
        await directory(projectRoot);
        sameFile(before, await verifyLocalPath(target, true));
        await unlink(target);
        pruned.push(file.relPath);
      } catch {
        // The new revision is committed. Stop on any identity change and report partial retention.
        break;
      }
    }
    return { ...written, reused: false, deduped: false, pruned, pruneIncomplete: pruned.length !== excess };
  });
  writesByRoot.set(key, pending);
  try { return await pending; }
  finally { if (writesByRoot.get(key) === pending) writesByRoot.delete(key); }
}
