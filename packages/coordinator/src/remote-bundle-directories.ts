/** The fixed system administrator step has already prepared runtime-bundles.
 * This Node program runs as the execution user and touches only its private
 * cache and the one new staging directory. It never changes ownership. */
export function linuxBundleDirectoriesScript(assets: string, staging: string, executionUser?: string): string {
  return String.raw`
const fs=require('fs'),path=require('path');
const assets=${JSON.stringify(assets)},stage=${JSON.stringify(staging)};
if(!/^\/[a-zA-Z0-9_./-]+$/.test(assets)||assets.split('/').includes('..')||path.dirname(stage)!==path.dirname(assets)||!/^\.staging-[a-f0-9-]+$/.test(path.basename(stage)))throw Error('Invalid runtime cache path');
const privateDirectory=file=>{const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(file)!==path.resolve(file)||s.uid!==process.getuid()||(s.mode&0o7777)!==0o700)throw Error('Unsafe private runtime cache directory');};
privateDirectory(path.dirname(assets));
try{fs.mkdirSync(assets,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
privateDirectory(assets);
fs.mkdirSync(stage,{mode:0o700});
privateDirectory(stage);
`;
}

/** Used only after the preparation command positively completed but its
 * parallel SFTP acquisition failed. Never recurse or remove shared cache. */
export function linuxBundleStagingCleanupScript(staging: string, names: readonly string[]): string {
  return String.raw`
const fs=require('fs'),path=require('path'),stage=${JSON.stringify(staging)},names=${JSON.stringify(names)};
if(!/^\/[a-zA-Z0-9_./-]+$/.test(stage)||stage.split('/').includes('..')||!/^\.staging-[a-f0-9-]+$/.test(path.basename(stage)))throw Error('Invalid staging cleanup');
let current='';for(const segment of stage.split('/').filter(Boolean)){current+='/'+segment;const s=fs.lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe staging cleanup');}
const dir=fs.lstatSync(stage);if((dir.mode&0o077)||dir.uid!==process.getuid())throw Error('Unsafe staging cleanup owner');
const files=[];for(const name of names){
 if(typeof name!=='string'||!/^[-a-zA-Z0-9_.]+$/.test(name)||name==='.'||name==='..')throw Error('Invalid staging cleanup file');
 const file=path.join(stage,name);let s;try{s=fs.lstatSync(file);}catch(e){if(e.code!=='ENOENT')throw e;continue;}
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid())throw Error('Unsafe staging cleanup file');files.push(file);
}
for(const file of files)fs.unlinkSync(file);fs.rmdirSync(stage);
`;
}
