import {spawn} from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
export function terminalCargoPlan(platform: string = process.platform, hostArch: string = process.arch, targetArch: string = hostArch) {
  const args = ['build', '--release', '--locked', '--manifest-path', 'native/terminal-host/Cargo.toml'];
  const suffix = platform === 'win32' ? '.exe' : '';
  if (platform === 'darwin' && targetArch !== hostArch) {
    if (!['arm64', 'x64'].includes(targetArch)) throw new Error('Unsupported macOS terminal target architecture: ' + targetArch);
    const triple = targetArch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
    args.push('--target', triple);
    return { args, binaryRelativePath: path.join('native/terminal-host/target', triple, 'release/crossnode-terminal') };
  }
  if (targetArch !== hostArch) throw new Error('Cross-architecture terminal builds are only supported on macOS.');
  return { args, binaryRelativePath: path.join('native/terminal-host/target/release', 'crossnode-terminal' + suffix) };
}
export async function buildTerminalHost(targetArch: string = process.env.CROSSNODE_TARGET_ARCH?.trim() || process.arch){
  if(!['win32','darwin','linux'].includes(process.platform))return;
  const toolRoot=path.join(root,'.crossnode','toolchains');
  const suffix=process.platform==='win32'?'.exe':'';
  const localCargo=path.join(toolRoot,'cargo','bin','cargo'+suffix);
  const hasLocal=await fs.access(localCargo).then(()=>true,()=>false);
  const env: NodeJS.ProcessEnv={...process.env,...(hasLocal?{CARGO_HOME:path.join(toolRoot,'cargo'),RUSTUP_HOME:path.join(toolRoot,'rustup')}:{})};
  if(process.platform==='win32'&&!env.RUSTFLAGS?.includes('crt-static')){
    env.RUSTFLAGS=env.RUSTFLAGS?.trim()?`${env.RUSTFLAGS.trim()} -C target-feature=+crt-static`:'-C target-feature=+crt-static';
  }
  if(process.platform==='darwin'&&!env.MACOSX_DEPLOYMENT_TARGET){
    env.MACOSX_DEPLOYMENT_TARGET='13.5';
  }
  const plan=terminalCargoPlan(process.platform,process.arch,targetArch);
  const code=await new Promise<number|null>((resolve,reject)=>{
    const child=spawn(hasLocal?localCargo:'cargo',plan.args,{cwd:root,env,windowsHide:true,stdio:'inherit'});
    child.once('error',reject);child.once('close',resolve);
  });
  if(code!==0)throw new Error('Terminal host build failed.');
  const targetDir=path.resolve(root,env.CARGO_TARGET_DIR || 'native/terminal-host/target');
  const bytes=await fs.readFile(path.join(targetDir,path.relative('native/terminal-host/target',plan.binaryRelativePath)));
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const folder=path.join(process.env.CROSSNODE_BUILD_OUTPUT ?? path.join(root,'dist'),'native');await fs.mkdir(folder,{recursive:true});
  const file=`crossnode-terminal-${sha256.slice(0,16)}${suffix}`;
  const old=await fs.readFile(path.join(folder,file)).catch(()=>null);
  if(!old?.equals(bytes))await fs.writeFile(path.join(folder,file),bytes,{mode:0o755});
  if(process.platform!=='win32')await fs.chmod(path.join(folder,file),0o755);
  // Active terminals keep their helper image. New terminals choose the new image.
  const temporary=path.join(folder,'terminal-'+randomUUID()+'.tmp');
  await fs.writeFile(temporary,JSON.stringify({file,sha256})+'\n');
  await fs.rename(temporary,path.join(folder,'crossnode-terminal.json'));
  const entries=await fs.readdir(folder).catch(()=>[] as string[]);
  for(const entry of entries){
    if(entry!==file&&entry.startsWith('crossnode-terminal-')&&entry.endsWith(suffix)){
      await fs.unlink(path.join(folder,entry)).catch(()=>{/* In-use helper images stay until their terminals exit. */});
    }
  }
  console.log('Built dist/native/'+file);
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const i=process.argv.indexOf('--arch');
  await buildTerminalHost(i>=0?process.argv[i+1]:undefined);
}
