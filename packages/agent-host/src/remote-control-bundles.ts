import fs from 'node:fs/promises';
import {constants,type Stats} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {controlError,validateControlRoot,samePlatformPath} from './remote-control-identity.ts';
import {isCanonicalWindowsPath,windowsPrivateAclCheckMany,windowsRealPathMatchesAsync} from './windows-control-platform.ts';

/** Only immutable executable components are readable through this RPC. */
export const controlBundleFiles=['crossnode-persistent-session.mjs','crossnode-mcp.mjs','crossnode-claude-fork.mjs','crossnode-claude-metadata.mjs','crossnode-control-service.mjs'] as const;
const bundleDirectory=/^[a-f0-9]{64}(?:-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?$/;
const digest=/^[a-f0-9]{64}$/;
const maximumSize=32*1024*1024;
type Manifest={roots:string[];hashes:Record<string,string>;sizes:Record<string,number>};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function invalid():never{throw controlError('INVALID_REQUEST');}

function manifest(root:string,value:unknown):Manifest{
  if(!object(value)||Object.keys(value).length!==3||!Array.isArray(value.roots)||value.roots.length<1||value.roots.length>3||
    !object(value.hashes)||!object(value.sizes))invalid();
  const hashes=value.hashes,sizes=value.sizes;
  const names=Object.keys(hashes);
  const expected=names.includes('crossnode-claude-metadata.mjs')?controlBundleFiles:controlBundleFiles.filter(name=>name!=='crossnode-claude-metadata.mjs');
  if(names.length!==expected.length||Object.keys(sizes).length!==expected.length||
    expected.some(name=>typeof hashes[name]!=='string'||!digest.test(hashes[name] as string)||
      !Number.isSafeInteger(sizes[name])||(sizes[name] as number)<0||(sizes[name] as number)>maximumSize))invalid();
  const parent=path.join(root,'runtime-bundles');
  for(const directory of value.roots){
    const validPath=process.platform==='win32'
      ?typeof directory==='string'&&isCanonicalWindowsPath(directory)
      :typeof directory==='string'&&directory.length<=4096&&directory===path.resolve(directory);
    const sameRoot=validPath&&samePlatformPath(directory,root);
    const inBundles=validPath&&samePlatformPath(path.dirname(directory),parent)&&bundleDirectory.test(path.basename(directory));
    if(!validPath||(!sameRoot&&!inBundles))invalid();
  }
  if(new Set(value.roots).size!==value.roots.length)invalid();
  return{roots:value.roots as string[],hashes:hashes as Record<string,string>,sizes:sizes as Record<string,number>};
}

const owned=(stat:Stats)=>process.platform==='win32'||stat.uid===process.getuid?.()&&!(stat.mode&0o022);
const same=(left:Stats,right:Stats)=>left.dev===right.dev&&left.ino===right.ino&&left.size===right.size&&left.mode===right.mode&&
  left.uid===right.uid&&left.mtimeMs===right.mtimeMs&&left.ctimeMs===right.ctimeMs;
const realMatches=async(file:string)=>process.platform==='win32'?windowsRealPathMatchesAsync(file):await fs.realpath(file)===file;
async function directories(root:string,directory:string):Promise<boolean>{
  // Check every ancestor inside the authenticated root, including the bundle
  // parent. Canonical real paths exclude symlink ancestors outside that root.
  validateControlRoot(root);
  const chain=samePlatformPath(directory,root)?[]:[path.join(root,'runtime-bundles'),directory];
  for(const name of chain){
    const stat=await fs.lstat(name);
    if(!stat.isDirectory()||stat.isSymbolicLink()||!owned(stat)||!await realMatches(name))return false;
  }
  return true;
}

async function verifiedFile(file:string,expected:string,size:number):Promise<boolean>{
  const initial=await fs.lstat(file);
  if(!initial.isFile()||initial.isSymbolicLink()||!owned(initial)||initial.size!==size)return false;
  // O_NOFOLLOW protects the final component; inode and canonical-path checks
  // also catch replacement between lstat and open. Never read an unbounded
  // file after trusting a size from an earlier stat.
  const handle=await fs.open(file,constants.O_RDONLY|(process.platform==='linux'?constants.O_NOFOLLOW|constants.O_NONBLOCK:0));
  try{
    const opened=await handle.stat();
    if(!opened.isFile()||!same(initial,opened)||!await realMatches(file))return false;
    const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(Math.min(256*1024,Math.max(1,size)));
    let offset=0;
    while(offset<size){
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-offset),offset);
      if(!bytesRead)return false;
      hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;
    }
    const final=await fs.lstat(file);
    return final.isFile()&&!final.isSymbolicLink()&&same(initial,final)&&same(initial,await handle.stat())&&
      await realMatches(file)&&hash.digest('hex')===expected;
  }finally{await handle.close();}
}

/** Read-only, bounded, and freshly hashed on every request. A miss tells the
 * Host to use its existing component repair path; it grants no file access. */
export async function verifyControlBundle(root:string,request:unknown):Promise<{directory:string|null}>{
  const value=manifest(root,request);
  for(const directory of value.roots){
    try{
      if(!await directories(root,directory))continue;
      const names=Object.keys(value.hashes);
      let valid=true;
      for(const name of names){
        if(!await verifiedFile(path.join(directory,name),value.hashes[name],value.sizes[name])){valid=false;break;}
      }
      if(valid&&await directories(root,directory))return{directory};
    }catch{/* Missing, replaced, unreadable or unsafe components require repair. */}
  }
  return{directory:null};
}

