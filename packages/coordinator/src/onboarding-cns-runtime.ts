import { shellQuote, type NodeConfig } from './nodes.ts';
import { RUNTIME_BUNDLE_FILES } from './runtime-bundle-files.ts';
import { cnsInstallationPath, type CnsInstallationManifest } from './cns-installation-manifest.ts';

/** Read-only discovery of a content-addressed CNS base from an exact prior
 * registration. Do not call this for name-only directory search results. */
export function cnsRuntimeInspectionScript(config: NodeConfig, home: string, manifest?: CnsInstallationManifest) {
  const user = config.execution_user ?? config.username;
  if (!manifest && config.remote_node !== config.remote_root + '/node/bin/node') return null;
  const input = { base: config.remote_root, node: config.remote_node, user, home, ...(manifest ? {manifest} : {}) };
  const program = cnsRuntimeInspectionProgram(input);
  // Validate the exact historical executable and every parent before executing
  // it. This also prevents root SSH from following a replacement symlink.
  return String.raw`set -eu
# crossnode-onboarding-cns-runtime
base=${shellQuote(input.base)}
node=${shellQuote(input.node)}
user=${shellQuote(user)}
home=${shellQuote(home)}
uid=$(id -u)
[ "$(id -un)" = "$user" ] && [ "$(getent passwd "$user" | cut -d: -f6)" = "$home" ] || { printf '{"status":"unsafe"}\n'; exit 0; }
HOME=$home; export HOME
safe_path() {
  cursor=$1
  while [ "$cursor" != / ]; do
    [ ! -L "$cursor" ] && [ -e "$cursor" ] || return 1
    owner=$(stat -c %u -- "$cursor")
    mode=$(stat -c %a -- "$cursor")
    [ "$owner" = 0 ] || [ "$owner" = "$uid" ] || return 1
    [ "$((0$mode & 022))" = 0 ] || return 1
    cursor=$(dirname -- "$cursor")
    [ -d "$cursor" ] || return 1
  done
}
resolved_node=$(readlink -f -- "$node")
${manifest ? '' : 'if [ -L "$node" ]; then printf \'{"status":"unsafe"}\\n\'; exit 0; fi'}
if ! safe_path "$resolved_node" || ! safe_path "$base" || [ ! -f "$resolved_node" ] || [ ! -x "$resolved_node" ] || [ "$(stat -c %s -- "$resolved_node")" -gt 167772160 ]; then
  printf '{"status":"unsafe"}\n'; exit 0
fi
${manifest ? `if ! safe_path ${shellQuote(cnsInstallationPath(home, manifest.root))} || [ "$(sha256sum -- "$resolved_node" | cut -d ' ' -f1)" != ${shellQuote(manifest.node_sha256)} ]; then
  printf '{"status":"unsafe"}\\n'; exit 0
fi` : ''}
exec "$node" --input-type=commonjs --eval ${shellQuote(program)}`;
}

export function cnsRuntimeInspectionProgram(input: { base: string; node: string; user: string; home: string; manifest?: CnsInstallationManifest }) {
  return String.raw`
const fs=require('fs'),crypto=require('crypto'),os=require('os');
const input=${JSON.stringify(input)},names=${JSON.stringify([...RUNTIME_BUNDLE_FILES].sort())};
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const uid=process.getuid();
const safe=(name,directory,max)=>{try{const s=fs.lstatSync(name);return (directory?s.isDirectory():s.isFile())&&!s.isSymbolicLink()&&!(s.mode&0o022)&&(s.uid===0||s.uid===uid)&&(max===undefined||s.size<=max)}catch{return false}};
const safePath=(name,directory,max)=>{if(!safe(name,directory,max))return false;for(let cursor=name.slice(0,name.lastIndexOf('/'))||'/';;){if(!safe(cursor,true))return false;if(cursor==='/')return true;cursor=cursor.slice(0,cursor.lastIndexOf('/'))||'/';}};
let result={status:'unrecognized'};
try{
 if(process.platform!=='linux'||os.userInfo().username!==input.user||os.userInfo().homedir!==input.home||process.env.HOME!==input.home)throw Error('identity');
 if(typeof process.execPath==='string'&&typeof fs.realpathSync==='function'){
  const resolvedNode=fs.realpathSync(input.node),execNode=fs.realpathSync(process.execPath);
  if(execNode!==resolvedNode&&!safePath(execNode,false,160*1024*1024))throw Error('unsafe');
 }
 const runtime=input.base+'/runtime-'+input.user;
 if(fs.existsSync(runtime)&&!safe(runtime,true))throw Error('unsafe');
 const repairSuffix=/^-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
 const validBundle=(root,bundle,version)=>bundle===root||bundle===root+'/runtime-bundles/'+version||(bundle.startsWith(root+'/runtime-bundles/'+version)&&repairSuffix.test(bundle.slice((root+'/runtime-bundles/'+version).length)));
 if(input.manifest){
  const m=input.manifest;
  if(m.root!==input.base||m.execution_user!==input.user||m.home!==input.home||m.remote_node!==input.node||m.runtime_directory!==runtime)throw Error('identity');
  if(!validBundle(input.base,m.bundle_directory,m.bundle_version))throw Error('identity');
  if(m.bundle_directory!==input.base&&!safe(input.base+'/runtime-bundles',true))throw Error('unsafe');
  if(!safe(m.bundle_directory,true)||!safe(runtime,true))throw Error('unsafe');
  if(sha(fs.readFileSync(input.node))!==m.node_sha256)throw Error('identity');
  const hashes={};
  for(const name of Object.keys(m.files).sort()){
   const file=m.bundle_directory+'/'+name,expected=m.files[name];
   if(!safe(file,false,32*1024*1024))throw Error('unsafe');
   const bytes=fs.readFileSync(file);if(bytes.length!==expected.size||sha(bytes)!==expected.sha256)throw Error('changed');hashes[name]=expected.sha256;
  }
  if(sha(Buffer.from(JSON.stringify(hashes)))!==m.bundle_version)throw Error('changed');
  result={status:'runtime_base',version:process.version,node_sha256:m.node_sha256};
 }else{
 const parent=input.base+'/runtime-bundles';
 if(!safe(parent,true))throw Error('unsafe');
 const bundleDirName=/^[a-f0-9]{64}(?:-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?$/;
 for(const entry of fs.readdirSync(parent).sort()){
  if(!bundleDirName.test(entry))continue;
  const expectedVersion=entry.slice(0,64);
  const directory=parent+'/'+entry;
  if(!safe(directory,true)||!names.every(name=>safe(directory+'/'+name,false,32*1024*1024)))continue;
  const hashes=Object.fromEntries(names.map(name=>[name,sha(fs.readFileSync(directory+'/'+name))]));
  if(sha(Buffer.from(JSON.stringify(hashes)))!==expectedVersion)continue;
  result={status:'runtime_base',version:process.version,node_sha256:sha(fs.readFileSync(input.node))};break;
 }
 }
}catch(error){result={status:error.message==='unsafe'?'unsafe':'unrecognized'}}
console.log(JSON.stringify(result));
`;
}

export function parseCnsRuntimeInspection(output: string):
  | { status: 'runtime_base'; version: string; node_sha256: string }
  | { status: 'unrecognized' | 'unsafe' } {
  const value = JSON.parse(output);
  if (value?.status === 'runtime_base' && /^v\d+\.\d+\.\d+$/.test(value.version) &&
      Number(value.version.slice(1).split('.')[0]) >= 18 && /^[a-f0-9]{64}$/.test(value.node_sha256))
    return { status: 'runtime_base', version: value.version, node_sha256: value.node_sha256 };
  return { status: value?.status === 'unsafe' ? 'unsafe' : 'unrecognized' };
}
