import {createHash} from 'node:crypto';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {isClientInstanceId} from './client-instance.ts';
import {CNS_INSTALLATIONS_RELATIVE_DIRECTORY} from './cns-installation-manifest.ts';
import {nodeRuntimeHash,remoteCommand,shellQuote,type NodeConfig,type Nodes} from './nodes.ts';
import {asUser,onboardingCommand} from './onboarding-remote.ts';
import {parseBundleDirectoryName,REPAIR_BUNDLE_SUFFIX_PATTERN} from './runtime-bundle-files.ts';
import {WINDOWS_ACL_BATCH_PROBE} from './windows-acl.ts';

export const DEFAULT_CLIENT_LEASE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_CLIENT_LEASE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const MIN_CLIENT_LEASE_TTL_MS = 60 * 1000;
export const CLIENT_LEASE_DIRECTORY_NAME = '.clients';

export type BundleReferenceSource =
  | 'current_preparation'
  | 'manifest_installed'
  | 'inflight_preparation'
  | 'active_worker'
  | 'fresh_preparation'
  | 'recoverable_durable_turn'
  | 'active_control_client'
  | 'peer_client_lease'
  | 'live_process'
  | 'rollback_retention'
  | 'incomplete_references';

export interface RemoteBundleIndexedFile {
  size: number;
  mtime_ms: number;
  ctime_ms?: number;
  sha256: string;
}

export type RemoteBundleInventoryIndex = Record<string, Record<string, RemoteBundleIndexedFile>>;

export interface RemoteBundleDirectoryEntry {
  name: string;
  path: string;
  version: string;
  repaired: boolean;
  bytes: number;
  file_count: number;
  mtime_ms: number;
  file_hashes?: string[];
  file_entries?: Record<string, RemoteBundleIndexedFile>;
}

export interface RemoteBundleCacheBlob {
  hash: string;
  bytes: number;
  mtime_ms: number;
}

export interface RemoteClientLeaseEntry {
  schema_version: 1;
  client_id: string;
  updated_at_ms: number;
  ttl_ms: number;
  bundle_directory: string | null;
  bundle_version: string | null;
  referenced_directories: string[];
  referenced_versions: string[];
  mtime_ms?: number;
  expired?: boolean;
}

export interface RemoteBundleInventory {
  remote_root: string;
  manifest_bundle_directory: string | null;
  directories: RemoteBundleDirectoryEntry[];
  cache_blobs: RemoteBundleCacheBlob[];
  cache_hashes_complete: boolean;
  hashed_files?: number;
  reused_index_files?: number;
  client_leases?: RemoteClientLeaseEntry[];
  active_process_directories?: string[];
}

/** Bounded per-node incremental index for remote bundle directories so repeated
 * inventories skip re-hashing immutable bundle files whose stat signature is unchanged. */
export class RemoteBundleInventoryCache {
  private readonly nodes = new Map<string, RemoteBundleInventoryIndex>();
  private readonly maxNodes: number;
  private readonly maxDirsPerNode: number;

  constructor(options?: { maxNodes?: number; maxDirsPerNode?: number }) {
    this.maxNodes = Math.max(1, options?.maxNodes ?? 32);
    this.maxDirsPerNode = Math.max(1, options?.maxDirsPerNode ?? 64);
  }

  private key(nodeId: string, runtimeHash: string): string {
    return nodeId + ':' + runtimeHash;
  }

  knownFiles(nodeId: string, runtimeHash: string): RemoteBundleInventoryIndex {
    const existing = this.nodes.get(this.key(nodeId, runtimeHash));
    if (!existing) return {};
    const copy: RemoteBundleInventoryIndex = {};
    for (const [dir, files] of Object.entries(existing)) {
      copy[dir] = { ...files };
    }
    return copy;
  }

  update(nodeId: string, runtimeHash: string, inventory: RemoteBundleInventory): void {
    const key = this.key(nodeId, runtimeHash);
    const next: RemoteBundleInventoryIndex = {};
    let count = 0;
    for (const entry of inventory.directories) {
      if (count >= this.maxDirsPerNode) break;
      if (!entry.file_entries || typeof entry.file_entries !== 'object') continue;
      const files: Record<string, RemoteBundleIndexedFile> = {};
      for (const [name, meta] of Object.entries(entry.file_entries)) {
        if (
          meta &&
          typeof meta.sha256 === 'string' &&
          /^[a-f0-9]{64}$/.test(meta.sha256) &&
          Number.isSafeInteger(meta.size) &&
          meta.size >= 0 &&
          typeof meta.mtime_ms === 'number' &&
          Number.isFinite(meta.mtime_ms)
        ) {
          files[name] = {
            size: meta.size,
            mtime_ms: meta.mtime_ms,
            ...(typeof meta.ctime_ms === 'number' && Number.isFinite(meta.ctime_ms) ? { ctime_ms: meta.ctime_ms } : {}),
            sha256: meta.sha256,
          };
        }
      }
      if (Object.keys(files).length > 0) {
        next[entry.name] = files;
        count++;
      }
    }
    if (this.nodes.has(key)) this.nodes.delete(key);
    while (this.nodes.size >= this.maxNodes) {
      const oldest = this.nodes.keys().next().value;
      if (oldest === undefined) break;
      this.nodes.delete(oldest);
    }
    this.nodes.set(key, next);
  }

  forgetDirectory(nodeId: string, directoryPath: string): void {
    const prefix = nodeId + ':';
    const slash = Math.max(directoryPath.lastIndexOf('/'), directoryPath.lastIndexOf('\\'));
    const dirName = slash >= 0 ? directoryPath.slice(slash + 1) : directoryPath;
    for (const [key, index] of this.nodes) {
      if (!key.startsWith(prefix)) continue;
      delete index[dirName];
    }
  }

  clear(nodeId?: string): void {
    if (nodeId === undefined) {
      this.nodes.clear();
      return;
    }
    const prefix = nodeId + ':';
    for (const key of [...this.nodes.keys()]) {
      if (key.startsWith(prefix)) this.nodes.delete(key);
    }
  }
}

export interface CnsBundleReferences {
  currentDirectories?: ReadonlyArray<string>;
  currentVersions?: ReadonlyArray<string>;
  inflightVersions?: ReadonlyArray<string>;
  activeWorkerScripts?: ReadonlyArray<{ id: string; scripts: ReadonlyArray<string | undefined> }>;
  freshPreparationScripts?: ReadonlyArray<{ id: string; scripts: ReadonlyArray<string | undefined> }>;
  recoverableDurableTurns?: ReadonlyArray<{ id: string; scripts: ReadonlyArray<string | undefined> }>;
  activeControlClientScripts?: ReadonlyArray<string>;
}

export interface BundleRetentionItem {
  name: string;
  path: string;
  version: string;
  repaired: boolean;
  bytes: number;
  file_count: number;
  mtime_ms: number;
  action: 'retain' | 'cleanup_candidate';
  eligible_for_execution: boolean;
  advisory_candidate: boolean;
  reasons: BundleReferenceSource[];
  referenced_by: string[];
}

export interface BundleCleanupPlan {
  node_id: string;
  remote_root: string;
  references_complete: boolean;
  keep_recent: number;
  total_bytes: number;
  retained_bytes: number;
  reclaimable_bytes: number;
  items: BundleRetentionItem[];
  candidates: BundleRetentionItem[];
  retained_file_hashes: string[];
  reclaimable_cache_blobs: RemoteBundleCacheBlob[];
}

export interface BundleCleanupResult {
  node_id: string;
  dry_run: boolean;
  plan: BundleCleanupPlan;
  deleted_directories: string[];
  skipped_directories: string[];
  deleted_blobs: string[];
  freed_bytes: number;
}

const normalizeDir = (value: string, windows: boolean) => (windows ? value.toLowerCase() : value);
const isWindowsPath = (value: string) => /^[A-Za-z]:\//.test(value);

/** Extract the content-addressed bundle directory (`<root>/runtime-bundles/<name>`)
 * from a worker runner, MCP script, or control service script path. */
export function extractBundleDirectoryFromScript(remoteRoot: string, scriptPath?: string): string | null {
  if (!scriptPath || !remoteRoot) return null;
  const windows = isWindowsPath(remoteRoot);
  const prefix = remoteRoot + '/runtime-bundles/';
  const normalizedScript = normalizeDir(scriptPath, windows);
  const normalizedPrefix = normalizeDir(prefix, windows);
  if (!normalizedScript.startsWith(normalizedPrefix)) return null;
  const rest = scriptPath.slice(prefix.length);
  const slash = rest.indexOf('/');
  const dirName = slash >= 0 ? rest.slice(0, slash) : rest;
  if (!parseBundleDirectoryName(dirName)) return null;
  return prefix + dirName;
}

/** Build an explainable retention & cleanup plan from remote bundle inventory
 * and live/persisted references. Without complete reference accounting, candidates
 * are reported advisory-only and never marked eligible for automatic deletion. */
export function planCnsBundleRetention(input: {
  nodeId: string;
  remoteRoot: string;
  inventory: RemoteBundleInventory;
  references: CnsBundleReferences;
  referencesComplete: boolean;
  keepRecent?: number;
  selfClientId?: string;
}): BundleCleanupPlan {
  const windows = isWindowsPath(input.remoteRoot);
  const keepRecent = Math.max(0, Math.floor(input.keepRecent ?? 1));
  const norm = (value: string) => normalizeDir(value, windows);

  const dirReasons = new Map<string, Set<BundleReferenceSource>>();
  const dirRefs = new Map<string, Set<string>>();
  const versionReasons = new Map<string, Set<BundleReferenceSource>>();
  const versionRefs = new Map<string, Set<string>>();

  const addDirReason = (directory: string | null | undefined, source: BundleReferenceSource, ref: string) => {
    if (!directory) return;
    const key = norm(directory);
    let reasons = dirReasons.get(key);
    if (!reasons) { reasons = new Set(); dirReasons.set(key, reasons); }
    reasons.add(source);
    let refs = dirRefs.get(key);
    if (!refs) { refs = new Set(); dirRefs.set(key, refs); }
    refs.add(ref);
  };
  const addVersionReason = (version: string | null | undefined, source: BundleReferenceSource, ref: string) => {
    if (!version || !/^[a-f0-9]{64}$/.test(version)) return;
    let reasons = versionReasons.get(version);
    if (!reasons) { reasons = new Set(); versionReasons.set(version, reasons); }
    reasons.add(source);
    let refs = versionRefs.get(version);
    if (!refs) { refs = new Set(); versionRefs.set(version, refs); }
    refs.add(ref);
  };

  if (input.inventory.manifest_bundle_directory) {
    addDirReason(input.inventory.manifest_bundle_directory, 'manifest_installed', 'manifest');
  }
  for (const dir of input.references.currentDirectories ?? []) {
    addDirReason(dir, 'current_preparation', 'prepared');
  }
  for (const version of input.references.currentVersions ?? []) {
    addVersionReason(version, 'current_preparation', 'prepared');
  }
  for (const version of input.references.inflightVersions ?? []) {
    addVersionReason(version, 'inflight_preparation', 'inflight');
  }
  for (const worker of input.references.activeWorkerScripts ?? []) {
    for (const script of worker.scripts) {
      addDirReason(extractBundleDirectoryFromScript(input.remoteRoot, script), 'active_worker', 'worker:' + worker.id);
    }
  }
  for (const fresh of input.references.freshPreparationScripts ?? []) {
    for (const script of fresh.scripts) {
      addDirReason(extractBundleDirectoryFromScript(input.remoteRoot, script), 'fresh_preparation', 'fresh:' + fresh.id);
    }
  }
  for (const turn of input.references.recoverableDurableTurns ?? []) {
    for (const script of turn.scripts) {
      addDirReason(extractBundleDirectoryFromScript(input.remoteRoot, script), 'recoverable_durable_turn', 'durable_turn:' + turn.id);
    }
  }
  for (const script of input.references.activeControlClientScripts ?? []) {
    addDirReason(extractBundleDirectoryFromScript(input.remoteRoot, script), 'active_control_client', 'control_client');
  }
  const normalizedSelfClientId = input.selfClientId?.toLowerCase();
  for (const lease of input.inventory.client_leases ?? []) {
    if (!lease || lease.expired === true || typeof lease.client_id !== 'string') continue;
    if (normalizedSelfClientId && lease.client_id.toLowerCase() === normalizedSelfClientId) continue;
    const ref = 'peer_client:' + lease.client_id;
    addDirReason(lease.bundle_directory, 'peer_client_lease', ref);
    addVersionReason(lease.bundle_version, 'peer_client_lease', ref);
    for (const dir of lease.referenced_directories ?? []) {
      addDirReason(dir, 'peer_client_lease', ref);
    }
    for (const ver of lease.referenced_versions ?? []) {
      addVersionReason(ver, 'peer_client_lease', ref);
    }
  }
  for (const activeDir of input.inventory.active_process_directories ?? []) {
    if (typeof activeDir !== 'string' || !activeDir) continue;
    const resolved = parseBundleDirectoryName(activeDir)
      ? input.remoteRoot + '/runtime-bundles/' + activeDir
      : activeDir;
    addDirReason(resolved, 'live_process', 'live_process');
  }

  const items: BundleRetentionItem[] = input.inventory.directories.map(entry => {
    const reasons = new Set<BundleReferenceSource>([
      ...(dirReasons.get(norm(entry.path)) ?? []),
      ...(versionReasons.get(entry.version) ?? []),
    ]);
    const refs = new Set<string>([
      ...(dirRefs.get(norm(entry.path)) ?? []),
      ...(versionRefs.get(entry.version) ?? []),
    ]);
    return {
      name: entry.name,
      path: entry.path,
      version: entry.version,
      repaired: entry.repaired,
      bytes: entry.bytes,
      file_count: entry.file_count,
      mtime_ms: entry.mtime_ms,
      action: reasons.size ? 'retain' : 'cleanup_candidate',
      eligible_for_execution: false,
      advisory_candidate: false,
      reasons: [...reasons],
      referenced_by: [...refs].sort(),
    };
  });

  // Protect the newest `keepRecent` distinct unreferenced versions for safe rollback.
  const unreferenced = items
    .filter(item => item.reasons.length === 0)
    .sort((a, b) => (b.mtime_ms - a.mtime_ms) || b.name.localeCompare(a.name));
  const rollbackVersions = new Set<string>();
  for (const item of unreferenced) {
    if (rollbackVersions.size < keepRecent && !rollbackVersions.has(item.version)) {
      rollbackVersions.add(item.version);
      item.action = 'retain';
      item.reasons.push('rollback_retention');
      item.referenced_by.push('rollback_policy');
    } else if (input.referencesComplete) {
      item.action = 'cleanup_candidate';
      item.eligible_for_execution = true;
      item.advisory_candidate = true;
    } else {
      item.action = 'retain';
      item.eligible_for_execution = false;
      item.advisory_candidate = true;
      item.reasons.push('incomplete_references');
    }
  }

  const retainedPaths = new Set(items.filter(item => item.action === 'retain').map(item => norm(item.path)));
  const retainedFileHashes = new Set<string>();
  for (const entry of input.inventory.directories) {
    if (!retainedPaths.has(norm(entry.path))) continue;
    for (const digest of entry.file_hashes ?? []) retainedFileHashes.add(digest);
  }
  const hasInflight = (input.references.inflightVersions?.length ?? 0) > 0;
  const reclaimableBlobs = (input.referencesComplete && input.inventory.cache_hashes_complete && !hasInflight)
    ? input.inventory.cache_blobs.filter(blob => !retainedFileHashes.has(blob.hash))
    : [];

  const directoryBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  const blobBytes = input.inventory.cache_blobs.reduce((sum, blob) => sum + blob.bytes, 0);
  const candidates = items.filter(item => item.action === 'cleanup_candidate');
  const reclaimableBytes = candidates.reduce((sum, item) => sum + item.bytes, 0)
    + reclaimableBlobs.reduce((sum, blob) => sum + blob.bytes, 0);
  const totalBytes = directoryBytes + blobBytes;

  return {
    node_id: input.nodeId,
    remote_root: input.remoteRoot,
    references_complete: input.referencesComplete,
    keep_recent: keepRecent,
    total_bytes: totalBytes,
    retained_bytes: Math.max(0, totalBytes - reclaimableBytes),
    reclaimable_bytes: reclaimableBytes,
    items,
    candidates,
    retained_file_hashes: [...retainedFileHashes].sort(),
    reclaimable_cache_blobs: reclaimableBlobs,
  };
}

const bundleDirRegexSource = `^[a-f0-9]{64}(?:${REPAIR_BUNDLE_SUFFIX_PATTERN})?$`;
const clientLeaseFileRegexSource = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.json$';
const clientLeaseUuidRegexSource = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

function clampClientLeaseTtlMs(ttlMs?: number): number {
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs)) return DEFAULT_CLIENT_LEASE_TTL_MS;
  return Math.max(MIN_CLIENT_LEASE_TTL_MS, Math.min(MAX_CLIENT_LEASE_TTL_MS, Math.floor(ttlMs)));
}

function sanitizeLeaseBundleDirectory(remoteRoot: string, value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const windows = isWindowsPath(remoteRoot);
  const prefix = remoteRoot + '/runtime-bundles/';
  if (!normalizeDir(value, windows).startsWith(normalizeDir(prefix, windows))) return null;
  const dirName = value.slice(prefix.length);
  if (!dirName || dirName.includes('/') || dirName.includes('\\') || !parseBundleDirectoryName(dirName)) return null;
  return prefix + dirName;
}

export interface CnsClientLeasePublishInput {
  root: string;
  user: string;
  clientId: string;
  ttlMs?: number;
  bundleDirectory: string | null;
  bundleVersion: string | null;
  referencedDirectories: string[];
  referencedVersions: string[];
  platform?: 'linux' | 'windows';
}

/** Remote program that atomically publishes `<root>/runtime-bundles/.clients/<client_id>.json`
 * with private permissions, rejecting symlinks and tampered owners/ACLs. */
export function cnsClientLeasePublishProgram(input: CnsClientLeasePublishInput): string {
  if (!isClientInstanceId(input.clientId)) {
    throw new CrossnodeError('INVALID_CONFIG', 'Client instance ID must be a valid UUID.');
  }
  const isWindows = input.platform === 'windows';
  const clientId = input.clientId.toLowerCase();
  const ttlMs = clampClientLeaseTtlMs(input.ttlMs);
  const bundleDirectory = sanitizeLeaseBundleDirectory(input.root, input.bundleDirectory);
  const bundleVersion = typeof input.bundleVersion === 'string' && /^[a-f0-9]{64}$/.test(input.bundleVersion)
    ? input.bundleVersion
    : null;
  const referencedDirectories = [...new Set(
    input.referencedDirectories
      .map(dir => sanitizeLeaseBundleDirectory(input.root, dir))
      .filter((dir): dir is string => dir !== null),
  )].sort().slice(0, 128);
  const referencedVersions = [...new Set(
    input.referencedVersions.filter(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)),
  )].sort().slice(0, 128);

  const programInput = {
    root: input.root,
    user: input.user,
    client_id: clientId,
    ttl_ms: ttlMs,
    bundle_directory: bundleDirectory,
    bundle_version: bundleVersion,
    referenced_directories: referencedDirectories,
    referenced_versions: referencedVersions,
  };

  if (isWindows) {
    return String.raw`
// crossnode-cns-client-lease-publish
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const input=${JSON.stringify(programInput)},aclBatch=${JSON.stringify(WINDOWS_ACL_BATCH_PROBE)};
const fail=code=>{throw Object.assign(Error(code),{code});};
const exists=p=>{try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const psPath=()=>path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const aclCache=new Map();
const privateAclMany=(paths,force=false)=>{
 const seen=new Map();
 for(const p of paths){if(!p)continue;const r=path.win32.resolve(p),k=r.toLowerCase();if((force||!aclCache.has(k))&&!seen.has(k))seen.set(k,r);}
 if(!seen.size)return;
 const keys=[...seen.keys()],vals=[...seen.values()];
 const code=aclBatch.replace('__PATHS_BASE64__',Buffer.from(JSON.stringify(vals),'utf8').toString('base64'));
 const r=cp.spawnSync(psPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,timeout:15000,encoding:'utf8'});
 if(r.error||r.status!==0)return;
 const parts=r.stdout.trim().split(',');
 if(parts.length!==keys.length)return;
 for(let i=0;i<keys.length;i++)aclCache.set(keys[i],parts[i]==='1');
};
const privateAcl=p=>{const k=path.win32.resolve(p).toLowerCase();if(!aclCache.has(k))privateAclMany([p]);return aclCache.get(k)===true;};
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p).toLowerCase()===path.win32.resolve(p).toLowerCase()&&privateAcl(p);}catch{return false;}};
const ensurePrivateDir=name=>{
 const resolved=path.win32.resolve(name);
 const b64=Buffer.from(resolved,'utf8').toString('base64');
 const code="$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+b64+"'));$u=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$a=@($u,'S-1-5-18','S-1-5-32-544');if(-not(Test-Path -LiteralPath $p)){[void][IO.Directory]::CreateDirectory($p)};$s=New-Object Security.AccessControl.DirectorySecurity;$s.SetAccessRuleProtection($true,$false);$i=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit;foreach($x in $a){$s.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($x)),'FullControl',$i,'None','Allow')))};[IO.Directory]::SetAccessControl($p,$s);exit 0";
 const r=cp.spawnSync(psPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,timeout:10000,stdio:'ignore'});
 if(r.error||r.status!==0)fail('CNS_LEASE_WRITE_FAILED');
 privateAclMany([resolved],true);
 if(!safeDir(resolved))fail('CNS_LEASE_UNSAFE_PATH');
};
let temp;
try{
 const parent=input.root+'/runtime-bundles';
 privateAclMany([input.root,parent]);
 if(!safeDir(input.root)||!safeDir(parent))fail('CNS_LEASE_UNSAFE_PATH');
 const clientsDir=parent+'/'+${JSON.stringify(CLIENT_LEASE_DIRECTORY_NAME)};
 const existingDir=exists(clientsDir);
 if(!existingDir)ensurePrivateDir(clientsDir);
 else if(!safeDir(clientsDir))fail('CNS_LEASE_UNSAFE_PATH');
 const file=clientsDir+'/'+input.client_id+'.json';
 const prev=exists(file);
 if(prev){
  if(!prev.isFile()||prev.isSymbolicLink()||!privateAcl(file))fail('CNS_LEASE_UNSAFE_PATH');
 }
 const lease={
  schema_version:1,
  client_id:input.client_id,
  updated_at_ms:Date.now(),
  ttl_ms:input.ttl_ms,
  bundle_directory:input.bundle_directory,
  bundle_version:input.bundle_version,
  referenced_directories:input.referenced_directories,
  referenced_versions:input.referenced_versions,
 };
 const serialized=JSON.stringify(lease,null,2)+'\n';
 temp=clientsDir+'/.tmp-'+input.client_id+'-'+crypto.randomBytes(8).toString('hex')+'.json';
 const fd=fs.openSync(temp,'wx',0o600);
 try{fs.writeFileSync(fd,serialized,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(temp,file);temp=undefined;
 console.log(JSON.stringify({ok:true,lease}));
}catch(error){
 console.log(JSON.stringify({ok:false,code:/^CNS_LEASE_[A-Z_]+$/.test(error&&error.code||'')?error.code:'CNS_LEASE_WRITE_FAILED'}));
}finally{
 if(temp)try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}
}
`;
  }

  return String.raw`
// crossnode-cns-client-lease-publish
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const input=${JSON.stringify(programInput)};
const uid=process.getuid();
const fail=code=>{throw Object.assign(Error(code),{code});};
const exists=p=>{try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()&&!(s.mode&0o022)&&(s.uid===0||s.uid===uid);}catch{return false;}};
let temp;
try{
 const parent=input.root+'/runtime-bundles';
 if(!safeDir(input.root)||!safeDir(parent))fail('CNS_LEASE_UNSAFE_PATH');
 const clientsDir=parent+'/'+${JSON.stringify(CLIENT_LEASE_DIRECTORY_NAME)};
 const existingDir=exists(clientsDir);
 if(!existingDir){fs.mkdirSync(clientsDir,{mode:0o700});}
 const cs=fs.lstatSync(clientsDir);
 if(!cs.isDirectory()||cs.isSymbolicLink()||cs.uid!==uid||(cs.mode&0o077))fail('CNS_LEASE_UNSAFE_PATH');
 if(typeof fs.realpathSync==='function'&&fs.realpathSync(clientsDir)!==fs.realpathSync(parent)+'/'+${JSON.stringify(CLIENT_LEASE_DIRECTORY_NAME)})fail('CNS_LEASE_UNSAFE_PATH');
 const file=clientsDir+'/'+input.client_id+'.json';
 const prev=exists(file);
 if(prev){
  if(!prev.isFile()||prev.isSymbolicLink()||prev.uid!==uid||(prev.mode&0o077))fail('CNS_LEASE_UNSAFE_PATH');
 }
 const lease={
  schema_version:1,
  client_id:input.client_id,
  updated_at_ms:Date.now(),
  ttl_ms:input.ttl_ms,
  bundle_directory:input.bundle_directory,
  bundle_version:input.bundle_version,
  referenced_directories:input.referenced_directories,
  referenced_versions:input.referenced_versions,
 };
 const serialized=JSON.stringify(lease,null,2)+'\n';
 temp=clientsDir+'/.tmp-'+input.client_id+'-'+crypto.randomBytes(8).toString('hex')+'.json';
 const fd=fs.openSync(temp,'wx',0o600);
 try{fs.writeFileSync(fd,serialized,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(temp,file);temp=undefined;
 console.log(JSON.stringify({ok:true,lease}));
}catch(error){
 console.log(JSON.stringify({ok:false,code:/^CNS_LEASE_[A-Z_]+$/.test(error&&error.code||'')?error.code:'CNS_LEASE_WRITE_FAILED'}));
}finally{
 if(temp)try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}
}
`;
}

/** Read-only remote inventory program for `<root>/runtime-bundles`. Never reads
 * session logs, credentials, or files outside content-addressed bundle directories.
 * Accepts optional `knownFiles` incremental index to skip re-hashing unchanged bundle files. */
export function cnsBundleInventoryProgram(input: {
  root: string;
  user: string;
  platform?: 'linux' | 'windows';
  knownFiles?: RemoteBundleInventoryIndex;
}): string {
  const isWindows = input.platform === 'windows';
  const manifestRel = CNS_INSTALLATIONS_RELATIVE_DIRECTORY;
  const programInput = {
    root: input.root,
    user: input.user,
    ...(isWindows ? { platform: 'windows' as const } : {}),
    knownFiles: input.knownFiles ?? {},
  };
  if (isWindows) {
    return String.raw`
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const input=${JSON.stringify(programInput)},manifestRel=${JSON.stringify(manifestRel)},aclBatch=${JSON.stringify(WINDOWS_ACL_BATCH_PROBE)};
const knownFiles=input.knownFiles&&typeof input.knownFiles==='object'?input.knownFiles:{};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const wire=p=>p.replaceAll('\\','/');
const psPath=()=>path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const aclCache=new Map();
const privateAclMany=paths=>{
 const seen=new Map();
 for(const p of paths){if(!p)continue;const r=path.win32.resolve(p),k=r.toLowerCase();if(!aclCache.has(k)&&!seen.has(k))seen.set(k,r);}
 if(!seen.size)return;
 const keys=[...seen.keys()],vals=[...seen.values()];
 const code=aclBatch.replace('__PATHS_BASE64__',Buffer.from(JSON.stringify(vals),'utf8').toString('base64'));
 const r=cp.spawnSync(psPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,timeout:15000,encoding:'utf8'});
 if(r.error||r.status!==0)return;
 const parts=r.stdout.trim().split(',');
 if(parts.length!==keys.length)return;
 for(let i=0;i<keys.length;i++)aclCache.set(keys[i],parts[i]==='1');
};
const privateAcl=p=>{const k=path.win32.resolve(p).toLowerCase();if(!aclCache.has(k))privateAclMany([p]);return aclCache.get(k)===true;};
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p).toLowerCase()===path.win32.resolve(p).toLowerCase()&&privateAcl(p);}catch{return false;}};
const bundleName=new RegExp(${JSON.stringify(bundleDirRegexSource)});
const bundleFile=/^crossnode-[a-z-]+\.mjs$/;
const digest=/^[a-f0-9]{64}$/;
const leaseFileRe=new RegExp(${JSON.stringify(clientLeaseFileRegexSource)},'i');
let manifestDir=null;
try{
 const home=wire(os.userInfo().homedir),mPath=home+'/'+manifestRel+'/'+sha(input.root)+'.json';
 const ms=fs.lstatSync(mPath);
 if(ms.isFile()&&!ms.isSymbolicLink()&&ms.size<=65536){
  const parsed=JSON.parse(fs.readFileSync(mPath,'utf8'));
  if(typeof parsed.bundle_directory==='string')manifestDir=parsed.bundle_directory;
 }
}catch{}
const parent=input.root+'/runtime-bundles';
const filesDir=parent+'/.files';
const clientsDir=parent+'/'+${JSON.stringify(CLIENT_LEASE_DIRECTORY_NAME)};
privateAclMany([input.root,parent,filesDir,clientsDir]);
if(!safeDir(input.root)||!safeDir(parent)){
 console.log(JSON.stringify({ok:true,remote_root:input.root,manifest_bundle_directory:manifestDir,directories:[],cache_blobs:[],client_leases:[],cache_hashes_complete:true,hashed_files:0,reused_index_files:0}));
 return;
}
const directories=[],cache_blobs=[],client_leases=[];let cacheHashesComplete=true,hashed_files=0,reused_index_files=0;
for(const entry of fs.readdirSync(parent).sort()){
 if(!bundleName.test(entry))continue;
 const dir=parent+'/'+entry;
 const s=fs.lstatSync(dir);
 if(!s.isDirectory()||s.isSymbolicLink())continue;
 let bytes=0,file_count=0;const file_hashes=[],file_entries={};
 const knownDir=knownFiles[entry]&&typeof knownFiles[entry]==='object'?knownFiles[entry]:null;
 try{
  for(const name of fs.readdirSync(dir).sort()){
   const full=dir+'/'+name,fsStat=fs.lstatSync(full);
   if(!fsStat.isFile()||fsStat.isSymbolicLink()||fsStat.size>32*1024*1024){cacheHashesComplete=false;continue;}
   bytes+=fsStat.size;file_count++;
   if(bundleFile.test(name)){
    const mtime=Math.round(fsStat.mtimeMs),ctime=typeof fsStat.ctimeMs==='number'&&Number.isFinite(fsStat.ctimeMs)?Math.round(fsStat.ctimeMs):undefined;
    const cached=knownDir&&knownDir[name];
    let fileHash;
    if(cached&&typeof cached.sha256==='string'&&digest.test(cached.sha256)&&cached.size===fsStat.size&&cached.mtime_ms===mtime&&(cached.ctime_ms===undefined||ctime===undefined||cached.ctime_ms===ctime)){
     fileHash=cached.sha256;reused_index_files++;
    }else{
     fileHash=sha(fs.readFileSync(full));hashed_files++;
    }
    file_hashes.push(fileHash);
    file_entries[name]={size:fsStat.size,mtime_ms:mtime,...(ctime!==undefined?{ctime_ms:ctime}:{}),sha256:fileHash};
   }else cacheHashesComplete=false;
  }
 }catch{cacheHashesComplete=false;}
 directories.push({name:entry,path:dir,version:entry.slice(0,64),repaired:entry.length>64,bytes,file_count,mtime_ms:Math.round(s.mtimeMs),file_hashes:[...new Set(file_hashes)].sort(),file_entries});
}
if(safeDir(filesDir)){
 for(const entry of fs.readdirSync(filesDir).sort()){
  if(!digest.test(entry))continue;
  try{
   const s=fs.lstatSync(filesDir+'/'+entry);
   if(s.isFile()&&!s.isSymbolicLink())cache_blobs.push({hash:entry,bytes:s.size,mtime_ms:Math.round(s.mtimeMs)});
  }catch{}
 }
}
if(safeDir(clientsDir)){
 const nowMs=Date.now();
 const entries=fs.readdirSync(clientsDir).sort().filter(e=>!e.startsWith('.tmp-')&&leaseFileRe.test(e));
 privateAclMany(entries.map(e=>clientsDir+'/'+e));
 for(const entry of entries){
  const full=clientsDir+'/'+entry;
  try{
   const s=fs.lstatSync(full);
   if(!s.isFile()||s.isSymbolicLink()||s.size>65536||!privateAcl(full))continue;
   const parsed=JSON.parse(fs.readFileSync(full,'utf8'));
   const expectedId=entry.slice(0,-5).toLowerCase();
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.schema_version!==1||typeof parsed.client_id!=='string'||parsed.client_id.toLowerCase()!==expectedId)continue;
   const rawTtl=typeof parsed.ttl_ms==='number'&&Number.isFinite(parsed.ttl_ms)?parsed.ttl_ms:${DEFAULT_CLIENT_LEASE_TTL_MS};
   const ttlMs=Math.max(${MIN_CLIENT_LEASE_TTL_MS},Math.min(${MAX_CLIENT_LEASE_TTL_MS},Math.floor(rawTtl)));
   if(nowMs-s.mtimeMs>ttlMs)continue;
   client_leases.push({
    schema_version:1,
    client_id:expectedId,
    updated_at_ms:typeof parsed.updated_at_ms==='number'&&Number.isFinite(parsed.updated_at_ms)?Math.round(parsed.updated_at_ms):Math.round(s.mtimeMs),
    ttl_ms:ttlMs,
    bundle_directory:typeof parsed.bundle_directory==='string'?parsed.bundle_directory:null,
    bundle_version:typeof parsed.bundle_version==='string'&&digest.test(parsed.bundle_version)?parsed.bundle_version:null,
    referenced_directories:Array.isArray(parsed.referenced_directories)?parsed.referenced_directories.filter(d=>typeof d==='string').slice(0,128):[],
    referenced_versions:Array.isArray(parsed.referenced_versions)?parsed.referenced_versions.filter(v=>typeof v==='string'&&digest.test(v)).slice(0,128):[],
    mtime_ms:Math.round(s.mtimeMs),
   });
  }catch{}
 }
}
console.log(JSON.stringify({ok:true,remote_root:input.root,manifest_bundle_directory:manifestDir,directories,cache_blobs,client_leases,cache_hashes_complete:cacheHashesComplete,hashed_files,reused_index_files}));
`;
  }
  return String.raw`
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const input=${JSON.stringify(programInput)},manifestRel=${JSON.stringify(manifestRel)};
const knownFiles=input.knownFiles&&typeof input.knownFiles==='object'?input.knownFiles:{};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const uid=process.getuid();
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()&&!(s.mode&0o022)&&(s.uid===0||s.uid===uid);}catch{return false;}};
const bundleName=new RegExp(${JSON.stringify(bundleDirRegexSource)});
const bundleFile=/^crossnode-[a-z-]+\.mjs$/;
const digest=/^[a-f0-9]{64}$/;
const leaseFileRe=new RegExp(${JSON.stringify(clientLeaseFileRegexSource)},'i');
let manifestDir=null;
try{
 const home=os.userInfo().homedir,mPath=home+'/'+manifestRel+'/'+sha(input.root)+'.json';
 const ms=fs.lstatSync(mPath);
 if(ms.isFile()&&!ms.isSymbolicLink()&&!(ms.mode&0o022)&&(ms.uid===0||ms.uid===uid)&&ms.size<=65536){
  const parsed=JSON.parse(fs.readFileSync(mPath,'utf8'));
  if(typeof parsed.bundle_directory==='string')manifestDir=parsed.bundle_directory;
 }
}catch{}
const parent=input.root+'/runtime-bundles';
if(!safeDir(input.root)||!safeDir(parent)){
 console.log(JSON.stringify({ok:true,remote_root:input.root,manifest_bundle_directory:manifestDir,directories:[],cache_blobs:[],client_leases:[],cache_hashes_complete:true,hashed_files:0,reused_index_files:0}));
 return;
}
const directories=[],cache_blobs=[],client_leases=[];let cacheHashesComplete=true,hashed_files=0,reused_index_files=0;
for(const entry of fs.readdirSync(parent).sort()){
 if(!bundleName.test(entry))continue;
 const dir=parent+'/'+entry;
 const s=fs.lstatSync(dir);
 if(!s.isDirectory()||s.isSymbolicLink())continue;
 let bytes=0,file_count=0;const file_hashes=[],file_entries={};
 const knownDir=knownFiles[entry]&&typeof knownFiles[entry]==='object'?knownFiles[entry]:null;
 try{
  for(const name of fs.readdirSync(dir).sort()){
   const full=dir+'/'+name,fsStat=fs.lstatSync(full);
   if(!fsStat.isFile()||fsStat.isSymbolicLink()||fsStat.size>32*1024*1024){cacheHashesComplete=false;continue;}
   bytes+=fsStat.size;file_count++;
   if(bundleFile.test(name)){
    const mtime=Math.round(fsStat.mtimeMs),ctime=typeof fsStat.ctimeMs==='number'&&Number.isFinite(fsStat.ctimeMs)?Math.round(fsStat.ctimeMs):undefined;
    const cached=knownDir&&knownDir[name];
    let fileHash;
    if(cached&&typeof cached.sha256==='string'&&digest.test(cached.sha256)&&cached.size===fsStat.size&&cached.mtime_ms===mtime&&(cached.ctime_ms===undefined||ctime===undefined||cached.ctime_ms===ctime)){
     fileHash=cached.sha256;reused_index_files++;
    }else{
     fileHash=sha(fs.readFileSync(full));hashed_files++;
    }
    file_hashes.push(fileHash);
    file_entries[name]={size:fsStat.size,mtime_ms:mtime,...(ctime!==undefined?{ctime_ms:ctime}:{}),sha256:fileHash};
   }else cacheHashesComplete=false;
  }
 }catch{cacheHashesComplete=false;}
 directories.push({name:entry,path:dir,version:entry.slice(0,64),repaired:entry.length>64,bytes,file_count,mtime_ms:Math.round(s.mtimeMs),file_hashes:[...new Set(file_hashes)].sort(),file_entries});
}
const filesDir=parent+'/.files';
if(safeDir(filesDir)){
 for(const entry of fs.readdirSync(filesDir).sort()){
  if(!digest.test(entry))continue;
  try{
   const s=fs.lstatSync(filesDir+'/'+entry);
   if(s.isFile()&&!s.isSymbolicLink())cache_blobs.push({hash:entry,bytes:s.size,mtime_ms:Math.round(s.mtimeMs)});
  }catch{}
 }
}
const clientsDir=parent+'/'+${JSON.stringify(CLIENT_LEASE_DIRECTORY_NAME)};
if(safeDir(clientsDir)){
 const nowMs=Date.now();
 for(const entry of fs.readdirSync(clientsDir).sort()){
  if(entry.startsWith('.tmp-')||!leaseFileRe.test(entry))continue;
  const full=clientsDir+'/'+entry;
  try{
   const s=fs.lstatSync(full);
   if(!s.isFile()||s.isSymbolicLink()||s.size>65536||(s.mode&0o022)||(s.uid!==0&&s.uid!==uid))continue;
   const parsed=JSON.parse(fs.readFileSync(full,'utf8'));
   const expectedId=entry.slice(0,-5).toLowerCase();
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.schema_version!==1||typeof parsed.client_id!=='string'||parsed.client_id.toLowerCase()!==expectedId)continue;
   const rawTtl=typeof parsed.ttl_ms==='number'&&Number.isFinite(parsed.ttl_ms)?parsed.ttl_ms:${DEFAULT_CLIENT_LEASE_TTL_MS};
   const ttlMs=Math.max(${MIN_CLIENT_LEASE_TTL_MS},Math.min(${MAX_CLIENT_LEASE_TTL_MS},Math.floor(rawTtl)));
   if(nowMs-s.mtimeMs>ttlMs)continue;
   client_leases.push({
    schema_version:1,
    client_id:expectedId,
    updated_at_ms:typeof parsed.updated_at_ms==='number'&&Number.isFinite(parsed.updated_at_ms)?Math.round(parsed.updated_at_ms):Math.round(s.mtimeMs),
    ttl_ms:ttlMs,
    bundle_directory:typeof parsed.bundle_directory==='string'?parsed.bundle_directory:null,
    bundle_version:typeof parsed.bundle_version==='string'&&digest.test(parsed.bundle_version)?parsed.bundle_version:null,
    referenced_directories:Array.isArray(parsed.referenced_directories)?parsed.referenced_directories.filter(d=>typeof d==='string').slice(0,128):[],
    referenced_versions:Array.isArray(parsed.referenced_versions)?parsed.referenced_versions.filter(v=>typeof v==='string'&&digest.test(v)).slice(0,128):[],
    mtime_ms:Math.round(s.mtimeMs),
   });
  }catch{}
 }
}
console.log(JSON.stringify({ok:true,remote_root:input.root,manifest_bundle_directory:manifestDir,directories,cache_blobs,client_leases,cache_hashes_complete:cacheHashesComplete,hashed_files,reused_index_files}));
`;
}

/** Safe, targeted remote cleanup program. Re-verifies root/parent safety,
 * server manifest, peer client leases, live process references, and surviving
 * directory blob hashes on the node before unlinking any bundle or cache blob. */
export function cnsBundleCleanupProgram(input: {
  root: string;
  user: string;
  directories: string[];
  blobs: string[];
  platform?: 'linux' | 'windows';
  selfClientId?: string;
}): string {
  const isWindows = input.platform === 'windows';
  const manifestRel = CNS_INSTALLATIONS_RELATIVE_DIRECTORY;
  const programInput = {
    root: input.root,
    user: input.user,
    directories: input.directories,
    blobs: input.blobs,
    ...(isWindows ? { platform: 'windows' as const } : {}),
    ...(input.selfClientId && isClientInstanceId(input.selfClientId)
      ? { selfClientId: input.selfClientId.toLowerCase() }
      : {}),
  };
  if (isWindows) {
    return String.raw`
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const input=${JSON.stringify(programInput)},manifestRel=${JSON.stringify(manifestRel)},aclBatch=${JSON.stringify(WINDOWS_ACL_BATCH_PROBE)};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const wire=p=>p.replaceAll('\\','/');
const psPath=()=>path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const aclCache=new Map();
const privateAclMany=paths=>{
 const seen=new Map();
 for(const p of paths){if(!p)continue;const r=path.win32.resolve(p),k=r.toLowerCase();if(!aclCache.has(k)&&!seen.has(k))seen.set(k,r);}
 if(!seen.size)return;
 const keys=[...seen.keys()],vals=[...seen.values()];
 const code=aclBatch.replace('__PATHS_BASE64__',Buffer.from(JSON.stringify(vals),'utf8').toString('base64'));
 const r=cp.spawnSync(psPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,timeout:15000,encoding:'utf8'});
 if(r.error||r.status!==0)return;
 const parts=r.stdout.trim().split(',');
 if(parts.length!==keys.length)return;
 for(let i=0;i<keys.length;i++)aclCache.set(keys[i],parts[i]==='1');
};
const privateAcl=p=>{const k=path.win32.resolve(p).toLowerCase();if(!aclCache.has(k))privateAclMany([p]);return aclCache.get(k)===true;};
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p).toLowerCase()===path.win32.resolve(p).toLowerCase()&&privateAcl(p);}catch{return false;}};
const bundleName=new RegExp(${JSON.stringify(bundleDirRegexSource)});
const bundleFile=/^crossnode-[a-z-]+\.mjs$/;
const digest=/^[a-f0-9]{64}$/;
const leaseFileRe=new RegExp(${JSON.stringify(clientLeaseFileRegexSource)},'i');
const selfClientId=typeof input.selfClientId==='string'?input.selfClientId.toLowerCase():null;
let manifestDir=null;
try{
 const home=wire(os.userInfo().homedir),mPath=home+'/'+manifestRel+'/'+sha(input.root)+'.json';
 const ms=fs.lstatSync(mPath);
 if(ms.isFile()&&!ms.isSymbolicLink()&&ms.size<=65536){
  const parsed=JSON.parse(fs.readFileSync(mPath,'utf8'));
  if(typeof parsed.bundle_directory==='string')manifestDir=parsed.bundle_directory.toLowerCase();
 }
}catch{}
const parent=input.root+'/runtime-bundles';
const filesDir=parent+'/.files';
const clientsDir=parent+'/'+${JSON.stringify(CLIENT_LEASE_DIRECTORY_NAME)};
privateAclMany([input.root,parent,filesDir,clientsDir]);
if(!safeDir(input.root)||!safeDir(parent)){
 console.log(JSON.stringify({ok:false,code:'CNS_BUNDLE_CLEANUP_UNSAFE_PATH'}));return;
}
const peerProtectedDirs=new Set(),peerProtectedVersions=new Set();
if(safeDir(clientsDir)){
 const nowMs=Date.now();
 const leaseEntries=fs.readdirSync(clientsDir).sort().filter(e=>!e.startsWith('.tmp-')&&leaseFileRe.test(e));
 privateAclMany(leaseEntries.map(e=>clientsDir+'/'+e));
 const addDir=d=>{if(typeof d==='string'&&d)peerProtectedDirs.add(d.replaceAll('\\','/').toLowerCase());};
 const addVer=v=>{if(typeof v==='string'&&digest.test(v))peerProtectedVersions.add(v.toLowerCase());};
 for(const entry of leaseEntries){
  const full=clientsDir+'/'+entry;
  try{
   const s=fs.lstatSync(full);
   if(!s.isFile()||s.isSymbolicLink()||s.size>65536||!privateAcl(full))continue;
   const parsed=JSON.parse(fs.readFileSync(full,'utf8'));
   const expectedId=entry.slice(0,-5).toLowerCase();
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.schema_version!==1||typeof parsed.client_id!=='string'||parsed.client_id.toLowerCase()!==expectedId)continue;
   if(selfClientId&&expectedId===selfClientId)continue;
   const rawTtl=typeof parsed.ttl_ms==='number'&&Number.isFinite(parsed.ttl_ms)?parsed.ttl_ms:${DEFAULT_CLIENT_LEASE_TTL_MS};
   const ttlMs=Math.max(${MIN_CLIENT_LEASE_TTL_MS},Math.min(${MAX_CLIENT_LEASE_TTL_MS},Math.floor(rawTtl)));
   if(nowMs-s.mtimeMs>ttlMs)continue;
   addDir(parsed.bundle_directory);addVer(parsed.bundle_version);
   if(Array.isArray(parsed.referenced_directories))for(const d of parsed.referenced_directories)addDir(d);
   if(Array.isArray(parsed.referenced_versions))for(const v of parsed.referenced_versions)addVer(v);
  }catch{}
 }
}
const liveProcessDirs=new Set();
if(input.directories.length>0||input.blobs.length>0){
 try{
  const parentWireLower=wire(path.win32.resolve(parent)).toLowerCase();
  const parentPrefixLower=parentWireLower.endsWith('/')?parentWireLower:parentWireLower+'/';
  const selfPid=typeof process.pid==='number'?process.pid:-1;
  const psCode="[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';Get-CimInstance Win32_Process | ForEach-Object { if ($_.ProcessId -ne "+selfPid+" -and $_.CommandLine) { [Console]::Out.WriteLine($_.CommandLine) } }; exit 0";
  const r=cp.spawnSync(psPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(psCode,'utf16le').toString('base64')],{windowsHide:true,timeout:15000,encoding:'utf8',maxBuffer:8*1024*1024});
  if(!r.error&&r.status===0&&typeof r.stdout==='string'){
   for(const line of r.stdout.split(/\r?\n/)){
    if(!line)continue;
    const normLine=line.replaceAll('\\','/').toLowerCase();
    let pos=0;
    while(true){
     const idx=normLine.indexOf(parentPrefixLower,pos);
     if(idx<0)break;
     const rest=normLine.slice(idx+parentPrefixLower.length);
     const match=rest.match(/^([a-f0-9]{64}(?:-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?)(?:[/"'\s]|$)/);
     if(match&&bundleName.test(match[1]))liveProcessDirs.add(match[1]);
     pos=idx+parentPrefixLower.length;
    }
   }
  }
 }catch{}
}
const deleted_directories=[],skipped_directories=[],deleted_blobs=[];let freed_bytes=0;
for(const name of input.directories){
 if(!bundleName.test(name)){skipped_directories.push(name);continue;}
 const dir=parent+'/'+name;
 const dirLower=dir.toLowerCase();
 const versionLower=name.slice(0,64).toLowerCase();
 if((manifestDir&&dirLower===manifestDir)||peerProtectedDirs.has(dirLower)||peerProtectedVersions.has(versionLower)||liveProcessDirs.has(name.toLowerCase())){
  skipped_directories.push(name);continue;
 }
 try{
  const s=fs.lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink()||!privateAcl(dir)){skipped_directories.push(name);continue;}
  const entries=fs.readdirSync(dir);
  let safeToRemove=true;let bytes=0;
  for(const item of entries){
   const full=dir+'/'+item,st=fs.lstatSync(full);
   if(!bundleFile.test(item)||!st.isFile()||st.isSymbolicLink()){safeToRemove=false;break;}
   bytes+=st.size;
  }
  if(!safeToRemove){skipped_directories.push(name);continue;}
  for(const item of entries)fs.unlinkSync(dir+'/'+item);
  fs.rmdirSync(dir);
  deleted_directories.push(dir);freed_bytes+=bytes;
 }catch(error){if(error.code!=='ENOENT')skipped_directories.push(name);}
}
if(input.blobs.length>0&&safeDir(filesDir)){
 const retainedBlobHashes=new Set();
 let survivingScanComplete=true;
 try{
  for(const entry of fs.readdirSync(parent)){
   if(!bundleName.test(entry))continue;
   const dir=parent+'/'+entry;
   try{
    const ds=fs.lstatSync(dir);
    if(!ds.isDirectory()||ds.isSymbolicLink())continue;
    for(const fname of fs.readdirSync(dir)){
     if(!bundleFile.test(fname))continue;
     const fpath=dir+'/'+fname,fst=fs.lstatSync(fpath);
     if(!fst.isFile()||fst.isSymbolicLink()||fst.size>32*1024*1024){survivingScanComplete=false;continue;}
     retainedBlobHashes.add(sha(fs.readFileSync(fpath)));
    }
   }catch{survivingScanComplete=false;}
  }
 }catch{survivingScanComplete=false;}
 if(survivingScanComplete){
  for(const blob of input.blobs){
   if(!digest.test(blob)||retainedBlobHashes.has(blob))continue;
   const full=filesDir+'/'+blob;
   try{
    const s=fs.lstatSync(full);
    if(!s.isFile()||s.isSymbolicLink())continue;
    fs.unlinkSync(full);deleted_blobs.push(blob);freed_bytes+=s.size;
   }catch{}
  }
 }
}
console.log(JSON.stringify({ok:true,deleted_directories,skipped_directories,deleted_blobs,freed_bytes}));
`;
  }
  return String.raw`
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const input=${JSON.stringify(programInput)},manifestRel=${JSON.stringify(manifestRel)};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const uid=process.getuid();
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()&&!(s.mode&0o022)&&(s.uid===0||s.uid===uid);}catch{return false;}};
const bundleName=new RegExp(${JSON.stringify(bundleDirRegexSource)});
const bundleFile=/^crossnode-[a-z-]+\.mjs$/;
const digest=/^[a-f0-9]{64}$/;
const leaseFileRe=new RegExp(${JSON.stringify(clientLeaseFileRegexSource)},'i');
const selfClientId=typeof input.selfClientId==='string'?input.selfClientId.toLowerCase():null;
let manifestDir=null;
try{
 const home=os.userInfo().homedir,mPath=home+'/'+manifestRel+'/'+sha(input.root)+'.json';
 const ms=fs.lstatSync(mPath);
 if(ms.isFile()&&!ms.isSymbolicLink()&&!(ms.mode&0o022)&&(ms.uid===0||ms.uid===uid)&&ms.size<=65536){
  const parsed=JSON.parse(fs.readFileSync(mPath,'utf8'));
  if(typeof parsed.bundle_directory==='string')manifestDir=parsed.bundle_directory;
 }
}catch{}
const parent=input.root+'/runtime-bundles';
if(!safeDir(input.root)||!safeDir(parent)){
 console.log(JSON.stringify({ok:false,code:'CNS_BUNDLE_CLEANUP_UNSAFE_PATH'}));return;
}
const peerProtectedDirs=new Set(),peerProtectedVersions=new Set();
const clientsDir=parent+'/'+${JSON.stringify(CLIENT_LEASE_DIRECTORY_NAME)};
if(safeDir(clientsDir)){
 const nowMs=Date.now();
 const addDir=d=>{if(typeof d==='string'&&d)peerProtectedDirs.add(path.posix.normalize(d));};
 const addVer=v=>{if(typeof v==='string'&&digest.test(v))peerProtectedVersions.add(v);};
 for(const entry of fs.readdirSync(clientsDir).sort()){
  if(entry.startsWith('.tmp-')||!leaseFileRe.test(entry))continue;
  const full=clientsDir+'/'+entry;
  try{
   const s=fs.lstatSync(full);
   if(!s.isFile()||s.isSymbolicLink()||s.size>65536||(s.mode&0o022)||(s.uid!==0&&s.uid!==uid))continue;
   const parsed=JSON.parse(fs.readFileSync(full,'utf8'));
   const expectedId=entry.slice(0,-5).toLowerCase();
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.schema_version!==1||typeof parsed.client_id!=='string'||parsed.client_id.toLowerCase()!==expectedId)continue;
   if(selfClientId&&expectedId===selfClientId)continue;
   const rawTtl=typeof parsed.ttl_ms==='number'&&Number.isFinite(parsed.ttl_ms)?parsed.ttl_ms:${DEFAULT_CLIENT_LEASE_TTL_MS};
   const ttlMs=Math.max(${MIN_CLIENT_LEASE_TTL_MS},Math.min(${MAX_CLIENT_LEASE_TTL_MS},Math.floor(rawTtl)));
   if(nowMs-s.mtimeMs>ttlMs)continue;
   addDir(parsed.bundle_directory);addVer(parsed.bundle_version);
   if(Array.isArray(parsed.referenced_directories))for(const d of parsed.referenced_directories)addDir(d);
   if(Array.isArray(parsed.referenced_versions))for(const v of parsed.referenced_versions)addVer(v);
  }catch{}
 }
}
const liveProcessDirs=new Set();
if(input.directories.length>0||input.blobs.length>0){
 try{
  const parentNorm=path.posix.normalize(parent);
  const parentPrefix=parentNorm.endsWith('/')?parentNorm:parentNorm+'/';
  const selfPid=typeof process.pid==='number'?process.pid:-1;
  for(const pidEntry of fs.readdirSync('/proc')){
   if(!/^\d+$/.test(pidEntry)||Number(pidEntry)===selfPid)continue;
   try{
    const pDir='/proc/'+pidEntry;
    const ps=fs.lstatSync(pDir);
    if(ps.uid!==uid)continue;
    const raw=fs.readFileSync(pDir+'/cmdline');
    if(!raw||!raw.length)continue;
    for(const arg of raw.toString('utf8').split('\0')){
     if(!arg||!arg.includes('runtime-bundles'))continue;
     const norm=path.posix.normalize(arg);
     if(norm.startsWith(parentPrefix)){
      const rest=norm.slice(parentPrefix.length);
      const slash=rest.indexOf('/');
      const dirName=slash>=0?rest.slice(0,slash):rest;
      if(bundleName.test(dirName))liveProcessDirs.add(dirName);
     }else{
      let pos=0;
      while(true){
       const idx=arg.indexOf(parentPrefix,pos);
       if(idx<0)break;
       const rest=arg.slice(idx+parentPrefix.length);
       const match=rest.match(/^([a-f0-9]{64}(?:-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?)(?:[/"'\s]|$)/);
       if(match&&bundleName.test(match[1]))liveProcessDirs.add(match[1]);
       pos=idx+parentPrefix.length;
      }
     }
    }
   }catch{}
  }
 }catch{}
}
const deleted_directories=[],skipped_directories=[],deleted_blobs=[];let freed_bytes=0;
for(const name of input.directories){
 if(!bundleName.test(name)){skipped_directories.push(name);continue;}
 const dir=parent+'/'+name;
 const dirNorm=path.posix.normalize(dir);
 const version=name.slice(0,64);
 if((manifestDir&&dir===manifestDir)||peerProtectedDirs.has(dirNorm)||peerProtectedVersions.has(version)||liveProcessDirs.has(name)){
  skipped_directories.push(name);continue;
 }
 try{
  const s=fs.lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o022)){skipped_directories.push(name);continue;}
  const entries=fs.readdirSync(dir);
  let safeToRemove=true;let bytes=0;
  for(const item of entries){
   const full=dir+'/'+item,st=fs.lstatSync(full);
   if(!bundleFile.test(item)||!st.isFile()||st.isSymbolicLink()||st.uid!==uid||(st.mode&0o022)){safeToRemove=false;break;}
   bytes+=st.size;
  }
  if(!safeToRemove){skipped_directories.push(name);continue;}
  for(const item of entries)fs.unlinkSync(dir+'/'+item);
  fs.rmdirSync(dir);
  deleted_directories.push(dir);freed_bytes+=bytes;
 }catch(error){if(error.code!=='ENOENT')skipped_directories.push(name);}
}
const filesDir=parent+'/.files';
if(input.blobs.length>0&&safeDir(filesDir)){
 const retainedBlobHashes=new Set();
 let survivingScanComplete=true;
 try{
  for(const entry of fs.readdirSync(parent)){
   if(!bundleName.test(entry))continue;
   const dir=parent+'/'+entry;
   try{
    const ds=fs.lstatSync(dir);
    if(!ds.isDirectory()||ds.isSymbolicLink())continue;
    for(const fname of fs.readdirSync(dir)){
     if(!bundleFile.test(fname))continue;
     const fpath=dir+'/'+fname,fst=fs.lstatSync(fpath);
     if(!fst.isFile()||fst.isSymbolicLink()||fst.size>32*1024*1024){survivingScanComplete=false;continue;}
     retainedBlobHashes.add(sha(fs.readFileSync(fpath)));
    }
   }catch{survivingScanComplete=false;}
  }
 }catch{survivingScanComplete=false;}
 if(survivingScanComplete){
  for(const blob of input.blobs){
   if(!digest.test(blob)||retainedBlobHashes.has(blob))continue;
   const full=filesDir+'/'+blob;
   try{
    const s=fs.lstatSync(full);
    if(!s.isFile()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o022))continue;
    fs.unlinkSync(full);deleted_blobs.push(blob);freed_bytes+=s.size;
   }catch{}
  }
 }
}
console.log(JSON.stringify({ok:true,deleted_directories,skipped_directories,deleted_blobs,freed_bytes}));
`;
}

async function runRemoteBundleProgram(options: { nodes: Nodes; nodeId: string; config: NodeConfig; program: string; signal: AbortSignal }): Promise<string> {
  const { nodes, nodeId, config, program, signal } = options;
  const windows = config.remote_platform === 'windows';
  const user = config.execution_user ?? config.username;
  if (windows) {
    return onboardingCommand(nodes, nodeId, remoteCommand(config, ['--input-type=commonjs', '-']), signal, 30000, 512 * 1024, '(function(){' + program + '})()');
  }
  const script = 'HOME=$(getent passwd ' + shellQuote(user) + ' | cut -d: -f6); export HOME; exec ' + shellQuote(config.remote_node) + ' --input-type=commonjs --eval ' + shellQuote('(function(){' + program + '})()');
  return onboardingCommand(nodes, nodeId, asUser(config.username, config.execution_user, script), signal, 30000, 512 * 1024);
}

const leaseUuidRe = new RegExp(clientLeaseUuidRegexSource, 'i');

function parseRemoteClientLeases(remoteRoot: string, raw: unknown): RemoteClientLeaseEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RemoteClientLeaseEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (entry.schema_version !== 1 || typeof entry.client_id !== 'string' || !leaseUuidRe.test(entry.client_id)) continue;
    const ttlMs = clampClientLeaseTtlMs(typeof entry.ttl_ms === 'number' ? entry.ttl_ms : undefined);
    const updatedAt = typeof entry.updated_at_ms === 'number' && Number.isFinite(entry.updated_at_ms)
      ? Math.round(entry.updated_at_ms)
      : 0;
    out.push({
      schema_version: 1,
      client_id: entry.client_id.toLowerCase(),
      updated_at_ms: updatedAt,
      ttl_ms: ttlMs,
      bundle_directory: sanitizeLeaseBundleDirectory(remoteRoot, entry.bundle_directory),
      bundle_version: typeof entry.bundle_version === 'string' && /^[a-f0-9]{64}$/.test(entry.bundle_version)
        ? entry.bundle_version
        : null,
      referenced_directories: Array.isArray(entry.referenced_directories)
        ? entry.referenced_directories
            .map(dir => sanitizeLeaseBundleDirectory(remoteRoot, dir))
            .filter((dir): dir is string => dir !== null)
            .slice(0, 128)
        : [],
      referenced_versions: Array.isArray(entry.referenced_versions)
        ? entry.referenced_versions
            .filter((v): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
            .slice(0, 128)
        : [],
      ...(typeof entry.mtime_ms === 'number' && Number.isFinite(entry.mtime_ms) ? { mtime_ms: Math.round(entry.mtime_ms) } : {}),
    });
  }
  return out;
}

export async function publishCnsClientLease(options: {
  nodes: Nodes;
  nodeId: string;
  clientId?: string;
  bundleDirectory: string | null;
  bundleVersion: string | null;
  referencedDirectories: string[];
  referencedVersions: string[];
  ttlMs?: number;
  signal: AbortSignal;
}): Promise<RemoteClientLeaseEntry | null> {
  const clientId = options.clientId ?? (options.nodes as Partial<Nodes>).clientInstanceId;
  if (!clientId || !isClientInstanceId(clientId)) return null;
  const config = options.nodes.config(options.nodeId);
  const originalHash = nodeRuntimeHash(config);
  const user = config.execution_user ?? config.username;
  const program = cnsClientLeasePublishProgram({
    root: config.remote_root,
    user,
    clientId,
    ttlMs: options.ttlMs,
    bundleDirectory: options.bundleDirectory,
    bundleVersion: options.bundleVersion,
    referencedDirectories: options.referencedDirectories,
    referencedVersions: options.referencedVersions,
    ...(config.remote_platform === 'windows' ? { platform: 'windows' as const } : {}),
  });
  const output = await runRemoteBundleProgram({ nodes: options.nodes, nodeId: options.nodeId, config, program, signal: options.signal });
  options.signal.throwIfAborted();
  if (nodeRuntimeHash(options.nodes.config(options.nodeId)) !== originalHash)
    throw new CrossnodeError('NODE_CONFIG_CHANGED', 'Node configuration changed during CNS client lease publication.');
  let parsed: any;
  try { parsed = JSON.parse(output); } catch { throw new CrossnodeError('CNS_LEASE_WRITE_FAILED', 'Invalid remote CNS client lease response.'); }
  if (parsed?.ok !== true || !parsed.lease)
    throw new CrossnodeError(typeof parsed?.code === 'string' ? parsed.code : 'CNS_LEASE_WRITE_FAILED', 'Remote CNS client lease publication failed.');
  const leases = parseRemoteClientLeases(config.remote_root, [parsed.lease]);
  return leases[0] ?? null;
}

export async function inspectRemoteBundleInventory(options: {
  nodes: Nodes;
  nodeId: string;
  signal: AbortSignal;
  inventoryCache?: RemoteBundleInventoryCache;
}): Promise<RemoteBundleInventory> {
  const config = options.nodes.config(options.nodeId);
  const originalHash = nodeRuntimeHash(config);
  const user = config.execution_user ?? config.username;
  const knownFiles = options.inventoryCache?.knownFiles(options.nodeId, originalHash);
  const program = cnsBundleInventoryProgram({
    root: config.remote_root,
    user,
    ...(config.remote_platform === 'windows' ? { platform: 'windows' as const } : {}),
    ...(knownFiles && Object.keys(knownFiles).length > 0 ? { knownFiles } : {}),
  });
  const output = await runRemoteBundleProgram({ nodes: options.nodes, nodeId: options.nodeId, config, program, signal: options.signal });
  options.signal.throwIfAborted();
  if (nodeRuntimeHash(options.nodes.config(options.nodeId)) !== originalHash)
    throw new CrossnodeError('NODE_CONFIG_CHANGED', 'Node configuration changed during CNS bundle inventory.');
  let parsed: any;
  try { parsed = JSON.parse(output); } catch { throw new CrossnodeError('CNS_BUNDLE_INVENTORY_INVALID', 'Invalid remote CNS bundle inventory response.'); }
  if (parsed?.ok !== true || !Array.isArray(parsed.directories) || !Array.isArray(parsed.cache_blobs))
    throw new CrossnodeError('CNS_BUNDLE_INVENTORY_INVALID', 'Remote CNS bundle inventory failed.');
  const inventory: RemoteBundleInventory = {
    remote_root: config.remote_root,
    manifest_bundle_directory: typeof parsed.manifest_bundle_directory === 'string' ? parsed.manifest_bundle_directory : null,
    directories: parsed.directories.filter((item: any) => item && typeof item.name === 'string' && !!parseBundleDirectoryName(item.name)),
    cache_blobs: parsed.cache_blobs.filter((item: any) => item && typeof item.hash === 'string' && /^[a-f0-9]{64}$/.test(item.hash)),
    cache_hashes_complete: parsed.cache_hashes_complete === true,
    client_leases: parseRemoteClientLeases(config.remote_root, parsed.client_leases),
    ...(Array.isArray(parsed.active_process_directories)
      ? { active_process_directories: parsed.active_process_directories.filter((d: unknown): d is string => typeof d === 'string') }
      : {}),
    ...(typeof parsed.hashed_files === 'number' ? { hashed_files: parsed.hashed_files } : {}),
    ...(typeof parsed.reused_index_files === 'number' ? { reused_index_files: parsed.reused_index_files } : {}),
  };
  options.inventoryCache?.update(options.nodeId, originalHash, inventory);
  return inventory;
}

export async function executeRemoteBundleCleanup(options: {
  nodes: Nodes;
  nodeId: string;
  plan: BundleCleanupPlan;
  signal: AbortSignal;
  dryRun?: boolean;
  selfClientId?: string;
  onDirectoryDeleted?: (directory: string) => void;
}): Promise<BundleCleanupResult> {
  if (options.dryRun) {
    return {
      node_id: options.nodeId,
      dry_run: true,
      plan: options.plan,
      deleted_directories: [],
      skipped_directories: [],
      deleted_blobs: [],
      freed_bytes: 0,
    };
  }
  if (!options.plan.references_complete) {
    throw new CrossnodeError('CNS_BUNDLE_REFERENCES_INCOMPLETE', 'Cannot delete historical CNS bundles without complete worker and durable-session reference accounting.');
  }
  const directories = options.plan.candidates.filter(item => item.eligible_for_execution).map(item => item.name);
  const blobs = options.plan.reclaimable_cache_blobs.map(blob => blob.hash);
  if (!directories.length && !blobs.length) {
    return {
      node_id: options.nodeId,
      dry_run: false,
      plan: options.plan,
      deleted_directories: [],
      skipped_directories: [],
      deleted_blobs: [],
      freed_bytes: 0,
    };
  }
  const config = options.nodes.config(options.nodeId);
  const originalHash = nodeRuntimeHash(config);
  const user = config.execution_user ?? config.username;
  const selfClientId = options.selfClientId ?? (options.nodes as Partial<Nodes>).clientInstanceId;
  const program = cnsBundleCleanupProgram({
    root: config.remote_root,
    user,
    directories,
    blobs,
    ...(selfClientId && isClientInstanceId(selfClientId) ? { selfClientId } : {}),
    ...(config.remote_platform === 'windows' ? { platform: 'windows' as const } : {}),
  });
  const output = await runRemoteBundleProgram({ nodes: options.nodes, nodeId: options.nodeId, config, program, signal: options.signal });
  options.signal.throwIfAborted();
  if (nodeRuntimeHash(options.nodes.config(options.nodeId)) !== originalHash)
    throw new CrossnodeError('NODE_CONFIG_CHANGED', 'Node configuration changed during CNS bundle cleanup.');
  let parsed: any;
  try { parsed = JSON.parse(output); } catch { throw new CrossnodeError('CNS_BUNDLE_CLEANUP_FAILED', 'Invalid remote CNS bundle cleanup response.'); }
  if (parsed?.ok !== true)
    throw new CrossnodeError(typeof parsed?.code === 'string' ? parsed.code : 'CNS_BUNDLE_CLEANUP_FAILED', 'Remote CNS bundle cleanup was rejected.');
  const deletedDirs = Array.isArray(parsed.deleted_directories) ? parsed.deleted_directories.filter((d: unknown): d is string => typeof d === 'string') : [];
  for (const dir of deletedDirs) options.onDirectoryDeleted?.(dir);
  return {
    node_id: options.nodeId,
    dry_run: false,
    plan: options.plan,
    deleted_directories: deletedDirs,
    skipped_directories: Array.isArray(parsed.skipped_directories) ? parsed.skipped_directories.filter((d: unknown): d is string => typeof d === 'string') : [],
    deleted_blobs: Array.isArray(parsed.deleted_blobs) ? parsed.deleted_blobs.filter((b: unknown): b is string => typeof b === 'string') : [],
    freed_bytes: typeof parsed.freed_bytes === 'number' && Number.isFinite(parsed.freed_bytes) ? parsed.freed_bytes : 0,
  };
}
