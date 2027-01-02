import { randomBytes, createHash } from 'node:crypto';
import { GATE_STATES, LIMITS, ERROR_CODES as E } from '../shared/contracts.mjs';

const key = () => randomBytes(32).toString('base64url');

function reject(code = E.CAPABILITY_INVALID) {
  throw Object.assign(new Error(code), { code });
}

export function createCapabilityStore({ gateState, now = Date.now, maxSessions = 12 } = {}) {
  const sessions = new Map();
  const shells = new Map();
  const frames = new Map();
  const inlinePreviews = new Map();
  const passed = () => (typeof gateState === 'function' ? gateState() : gateState)
    === GATE_STATES.PASSED_REAL_SHELL;

  function revokePreview(id) {
    const s = sessions.get(id);
    if (!s) return false;
    shells.delete(s.shellToken);
    frames.delete(s.frameToken);
    return sessions.delete(id);
  }

  function revokeArtifact({ projectId, checkoutId, artifactId, rev }) {
    const matches = s => s.projectId === projectId && s.checkoutId === checkoutId &&
      s.artifactId === artifactId && s.rev === rev;
    for (const s of sessions.values()) {
      if (matches(s)) revokePreview(s.previewInstanceId);
    }
    for (const [token, s] of inlinePreviews) {
      if (matches(s)) inlinePreviews.delete(token);
    }
  }

  function cleanupExpired() {
    let count = 0;
    for (const s of sessions.values()) {
      if (now() >= s.deadline || (s.interactiveAllowed && !passed())) {
        revokePreview(s.previewInstanceId);
        count++;
      }
    }
    for (const [token, record] of inlinePreviews) {
      if (now() >= record.expiresAt) {
        inlinePreviews.delete(token);
        count++;
      }
    }
    return count;
  }

  function verifiedBytes(contentBytes, sha256, staticHtml) {
    if (!(contentBytes instanceof Uint8Array)) reject();
    if (contentBytes.byteLength > LIMITS.MAX_ARTIFACT_BYTES ||
        (typeof staticHtml === 'string' && Buffer.byteLength(staticHtml) > 6 * LIMITS.MAX_ARTIFACT_BYTES))
      reject(E.FILE_TOO_LARGE);
    const bytes = Buffer.from(contentBytes);
    if (sha256 !== createHash('sha256').update(bytes).digest('hex')) reject(E.HASH_MISMATCH);
    return bytes;
  }

  // Static-only snapshots have no shell, lease, online grant or session ID.
  function issueInlinePreview({ projectId, checkoutId, artifactId, rev, sha256, type, contentBytes, staticHtml, imageManifest,
    workbenchOrigin, ttlMs = LIMITS.INLINE_PREVIEW_TTL_MS }) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || typeof staticHtml !== 'string' ||
        typeof workbenchOrigin !== 'string' || !workbenchOrigin) reject();
    const bytes = verifiedBytes(contentBytes, sha256, staticHtml);
    cleanupExpired();
    if (inlinePreviews.size >= LIMITS.MAX_INLINE_PREVIEW_ENTRIES)
      inlinePreviews.delete(inlinePreviews.keys().next().value);
    const inlineToken = key();
    const expiresAt = now() + Math.min(ttlMs, LIMITS.INLINE_PREVIEW_TTL_MS);
    inlinePreviews.set(inlineToken, { projectId, checkoutId, artifactId, rev, sha256, type, contentBytes: bytes,
      staticHtml, imageManifest, workbenchOrigin, expiresAt, interactiveAllowed: false, onlineApproved: false });
    return { inlineToken, expiresAt };
  }

  function readInlinePreview(token, requestOrigin) {
    const record = inlinePreviews.get(token);
    if (!record || (requestOrigin !== undefined && requestOrigin !== record.workbenchOrigin)) return null;
    inlinePreviews.delete(token);
    if (now() >= record.expiresAt) return { expired: true, reason: 'expired' };
    // Refresh LRU order only. Reads cannot extend the deadline or mutate the snapshot.
    inlinePreviews.set(token, record);
    const { projectId, checkoutId, ...snapshot } = record;
    return { ...snapshot, contentBytes: Buffer.from(record.contentBytes) };
  }

  function issuePreviewSession({ projectId, checkoutId, artifactId, rev, sha256, type, contentBytes, contentType,
    staticHtml, imageManifest, interactiveAllowed, workbenchOrigin, ttlMs = LIMITS.CAPABILITY_TTL_MS }) {
    cleanupExpired();
    if (sessions.size >= maxSessions || !Number.isSafeInteger(ttlMs) || ttlMs < 1) reject();
    const bytes = verifiedBytes(contentBytes, sha256, staticHtml);
    const credentials = {
      previewInstanceId: key(), shellToken: key(), frameToken: key(), handshakeNonce: key(),
      expiresAt: now() + Math.min(ttlMs, LIMITS.CAPABILITY_TTL_MS),
    };
    const session = {
      ...credentials, projectId, checkoutId, artifactId, rev, sha256, type, contentType, workbenchOrigin, staticHtml, imageManifest,
      contentBytes: bytes, interactiveAllowed: type === 'html' && interactiveAllowed === true && passed(),
      onlineApproved: false, onlineGrantId: null, deadline: credentials.expiresAt, stage: 'issued',
    };
    sessions.set(credentials.previewInstanceId, session);
    shells.set(credentials.shellToken, session);
    frames.set(credentials.frameToken, session);
    return credentials;
  }

  function getSession(id) {
    cleanupExpired();
    const s = sessions.get(id);
    if (!s) return null;
    const { artifactId, rev, sha256, type, interactiveAllowed, onlineApproved, onlineGrantId,
      previewInstanceId, expiresAt, stage } = s;
    return { artifactId, rev, sha256, type, interactiveAllowed, onlineApproved, onlineGrantId,
      previewInstanceId, expiresAt, stage };
  }

  function consume(map, token, stage) {
    const s = map.get(token);
    if (!s) return null;
    if (now() >= s.deadline) {
      revokePreview(s.previewInstanceId);
      return { expired: true, reason: 'expired' };
    }
    if (s.stage !== stage || (s.interactiveAllowed && !passed())) return null;
    map.delete(token);
    if (map === shells) {
      s.stage = 'shell';
      return { ...getSession(s.previewInstanceId), frameToken: s.frameToken,
        handshakeNonce: s.handshakeNonce, workbenchOrigin: s.workbenchOrigin };
    }
    s.stage = 'active';
    s.deadline = now() + LIMITS.INTERACTIVE_TIMEOUT_MS;
    const result = { ...getSession(s.previewInstanceId), contentBytes: s.contentBytes,
      staticHtml: s.staticHtml, imageManifest: s.imageManifest, workbenchOrigin: s.workbenchOrigin };
    s.contentBytes = s.staticHtml = s.imageManifest = undefined;
    return result;
  }

  function grantOnline({ sha256, previewInstanceId }) {
    const info = getSession(previewInstanceId);
    if (!info?.interactiveAllowed || info.stage === 'active' || info.sha256 !== sha256 ||
        info.onlineApproved) return null;
    const s = sessions.get(previewInstanceId);
    s.onlineApproved = true;
    s.onlineGrantId = key();
    return { onlineGrantId: s.onlineGrantId, sha256, previewInstanceId, expiresAt: s.expiresAt };
  }

  function touch(id) {
    cleanupExpired();
    const s = sessions.get(id);
    if (s?.stage !== 'active') return false;
    s.deadline = now() + LIMITS.INTERACTIVE_TIMEOUT_MS;
    return true;
  }

  return {
    issueInlinePreview, readInlinePreview,
    issuePreviewSession, getSession, grantOnline, revokePreview, revokeArtifact, cleanupExpired, touch,
    consumeShellToken: token => consume(shells, token, 'issued'),
    consumeFrameToken: token => consume(frames, token, 'shell'),
    revokeAll() { sessions.clear(); shells.clear(); frames.clear(); inlinePreviews.clear(); },
  };
}
