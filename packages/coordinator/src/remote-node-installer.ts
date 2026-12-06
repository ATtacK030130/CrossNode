import { randomUUID } from 'node:crypto';
import { fail } from '../../contracts/src/index.ts';
import { Nodes, shellQuote } from './nodes.ts';
import { asUser, onboardingCommand } from './onboarding-remote.ts';
import type { RuntimeProgressCallback } from './portable-node.ts';

export interface RemoteNodeRelease {
  version: string; architecture: 'x64' | 'arm64'; filename: string; sha256: string; source: string;
}
/** If the desktop cannot reach nodejs.org, resolve the small checksum list on
 * the authenticated server using HTTPS with normal certificate validation. */
export async function resolveNodeReleaseOnServer(options: {
  nodes: Nodes; id: string; architecture: 'x64' | 'arm64'; username: string;
  executionUser?: string; signal: AbortSignal;
}): Promise<RemoteNodeRelease> {
  const script = `set -eu
if command -v curl >/dev/null 2>&1; then
  exec curl --fail --silent --show-error --proto '=https' --connect-timeout 10 --max-time 20 https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
elif command -v wget >/dev/null 2>&1; then
  exec wget --quiet --https-only --max-redirect=0 --timeout=15 --tries=1 --output-document=- https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
else exit 1
fi`;
  const sums = await onboardingCommand(options.nodes, options.id,
    asUser(options.username, options.executionUser, script), options.signal, 25000, 131072);
  const match = sums.split(/\r?\n/).map(line => line.match(/^([a-f0-9]{64})\s+(node-(v24\.\d+\.\d+)-linux-(x64|arm64)\.tar\.gz)$/))
    .find(item => item?.[4] === options.architecture);
  if (!match) fail('NODE_DOWNLOAD_FAILED', 'No official Node.js 24 checksum for this server.');
  const [, sha256, filename, version] = match;
  return { version, architecture: options.architecture, filename, sha256,
    source: `https://nodejs.org/dist/${version}/${filename}` };
}
export function remoteNodeDownloadScript(release: RemoteNodeRelease, archive: string) {
  const expected = `node-${release.version}-linux-${release.architecture}.tar.gz`;
  if (!/^v24\.\d+\.\d+$/.test(release.version) || !['x64','arm64'].includes(release.architecture)
    || release.filename !== expected || release.source !== `https://nodejs.org/dist/${release.version}/${expected}`
    || !/^[a-f0-9]{64}$/.test(release.sha256)) fail('INVALID_CONFIG', 'Invalid official Node release.');
  const url=shellQuote(release.source), target=shellQuote(archive);
  return `set -eu
umask 077
for tool in tar gzip sha256sum; do command -v "$tool" >/dev/null 2>&1 || { printf unavailable; exit 0; }; done
if command -v curl >/dev/null 2>&1; then
  curl --fail --silent --show-error --proto '=https' --connect-timeout 12 --max-time 180 --output ${target} ${url} 2>/dev/null || { printf failed; exit 0; }
elif command -v wget >/dev/null 2>&1; then
  wget --quiet --https-only --max-redirect=0 --timeout=30 --tries=1 --output-document=${target} ${url} 2>/dev/null || { printf failed; exit 0; }
else printf unavailable; exit 0
fi
printf downloaded`;
}

/** A new, software-owned runtime directory only. No package manager or system Node changes. */
export async function installNodeOnServer(options: {
  nodes: Nodes; id: string; root: string; release: RemoteNodeRelease;
  username: string; executionUser?: string; signal: AbortSignal; progress?: RuntimeProgressCallback;
}): Promise<{ node_sha256: string } | null> {
  const {nodes,id,root,release,username,executionUser,signal,progress}=options;
  if (!root.startsWith('/') || root.includes('\0')) fail('INVALID_CONFIG','Invalid installation directory.');
  const suffix=randomUUID(), archive=root+'/.node-download-'+suffix+'.tar.gz', extracted=root+'/.node-extracted-'+suffix;
  const run=(script:string, timeout=15000)=>onboardingCommand(nodes,id,asUser(username,executionUser,script),signal,timeout,4096);
  const cleanup=`rm -f -- ${shellQuote(archive)} ${shellQuote(extracted)}`;
  try {
    progress?.({phase:'remote_downloading',filename:release.filename,transferred_bytes:0,total_bytes:null});
    const result=await run(remoteNodeDownloadScript(release,archive),190000);
    if(result.trim()!=='downloaded')return null;
    signal.throwIfAborted();
    progress?.({phase:'remote_verifying',filename:release.filename});
    const checked=await run(`set -eu\nprintf '%s  %s\\n' ${shellQuote(release.sha256)} ${shellQuote(archive)} | sha256sum -c - >/dev/null && printf verified`,30000);
    if(checked.trim()!=='verified')return null;
    progress?.({phase:'remote_extracting',filename:release.filename});
    const member=`node-${release.version}-linux-${release.architecture}/bin/node`;
    // The archive was verified against locally resolved official metadata. Extract
    // only the exact executable to a new file, then atomically publish without overwrite.
    const output=await run(`set -eu
umask 077
tar -xOzf ${shellQuote(archive)} ${shellQuote(member)} > ${shellQuote(extracted)}
chmod 700 -- ${shellQuote(extracted)}
[ "$(${shellQuote(extracted)} --version)" = ${shellQuote(release.version)} ]
ln -- ${shellQuote(extracted)} ${shellQuote(root+'/node/bin/node')}
sha256sum -- ${shellQuote(root+'/node/bin/node')}`,60000);
    const digest=output.match(/^([a-f0-9]{64})\s/);
    if(!digest)fail('NODE_RUNTIME_VERIFICATION_FAILED','Remote Node digest was not returned.');
    return {node_sha256:digest[1]};
  } catch(error) {
    signal.throwIfAborted();
    // Unknown SSH/command outcomes cannot safely fall through to a second writer.
    // Only definite unsupported/download failures above return null.
    throw error;
  } finally {
    if(!signal.aborted)await run(cleanup).catch(()=>{});
  }
}
