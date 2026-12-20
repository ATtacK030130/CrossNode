import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface DshProfileBootstrap {
  cli: string;
  installAnchor: string;
  appBoot: string;
  cmdline: string;
  environment: string;
  proxy: string;
}

/** Embed only the selected official Node CLI. Custom launchers retain their arguments and lifecycle. */
export function resolveDshProfileBootstrap(executable: string, args: readonly string[]): DshProfileBootstrap | undefined {
  if (!/^node(?:\.exe)?$/i.test(path.basename(executable)) || args.length !== 1 || !path.isAbsolute(args[0])) return;
  try {
    const cli = args[0], installAnchor = path.resolve(path.dirname(cli), '..', 'package.json');
    const manifest = JSON.parse(readFileSync(installAnchor, 'utf8'));
    if (manifest.name !== '@deepseek-ai/dsh' || typeof manifest.bin?.dsh !== 'string' ||
      path.resolve(path.dirname(installAnchor), manifest.bin.dsh) !== path.resolve(cli)) return;
    const require = createRequire(cli);
    const entry = (name: string) => pathToFileURL(require.resolve('@deepseek-ai/dsh-' + name)).href;
    return {cli, installAnchor, appBoot:entry('app-boot'),cmdline:entry('cmdline'),environment:entry('launch-environment'),proxy:entry('http-proxy')};
  } catch { return undefined; }
}

/** All rows are adapter-owned. Resolve them in the selected installation, never the private profile. */
export function dshProfileRows(bootstrap: DshProfileBootstrap, rows: Array<Record<string, unknown>>) {
  const require = createRequire(bootstrap.cli);
  const sdk = (() => {try {return createRequire(require.resolve('@deepseek-ai/dsh-sdk-minimal'));} catch {return require;}})();
  const base = (() => {try {return createRequire(require.resolve('@deepseek-ai/dsh-base'));} catch {return undefined;}})();
  return rows.map(row => {
    if (typeof row.name !== 'string' || row.name.startsWith('file:')) return row;
    let filename: string;
    try {filename = require.resolve(row.name);}
    catch {
      try {filename = sdk.resolve(row.name);}
      catch {
        if (!base) throw new Error('Unable to resolve DSH module: ' + row.name);
        filename = base.resolve(row.name);
      }
    }
    return {...row,name:pathToFileURL(filename).href};
  });
}

/** Public SDK boot still audits Loader and plugin readiness; only the unrelated CLI dependency scan is omitted. */
export function dshProfileBootstrapSource(modules: DshProfileBootstrap): string {
  return `import fs from 'node:fs/promises';
import path from 'node:path';
import {boot,PluginPackages,installFailLoud,loadLayeredEnv} from ${JSON.stringify(modules.appBoot)};
import {provideCmdline} from ${JSON.stringify(modules.cmdline)};
import {DSH_LAUNCH_ENVIRONMENT_KEY} from ${JSON.stringify(modules.environment)};
import {installProxyFromEnvironment} from ${JSON.stringify(modules.proxy)};
const profile=process.argv[2],home=process.env.DSH_HOME;
if(!home || !/^crossnode-[A-Za-z0-9-]+$/.test(profile ?? ''))throw new Error('Invalid controlled DSH profile.');
const dir=path.join(home,'profiles',profile),patchPath=path.join(dir,'cordis.patch.yml'),configPath=path.join(dir,'cordis.yml');
const patches=JSON.parse(await fs.readFile(patchPath,'utf8'));
const environment=loadLayeredEnv('dsh');
const disposeProxy=await installProxyFromEnvironment(environment,message=>process.stderr.write('dsh: '+message+'\\n'));
let app,closing,ready=false;
const listeners=new Set();
const stop=code=>closing??=(async()=>{
  const timer=setTimeout(()=>process.exit(code),5000);
  try {await app?.fiber.dispose();await disposeProxy();}
  finally {clearTimeout(timer);process.exit(code);}
})();
process.once('SIGTERM',()=>void stop(0));process.once('SIGINT',()=>void stop(130));
installFailLoud('dsh',process,async()=>{await app?.fiber.dispose();});
try {
  app=await boot('dsh',configPath,patches,async ctx=>{
    app=ctx;
    ctx.provide('profileContext',{name:profile,dir,patchPath,installAnchor:${JSON.stringify(modules.installAnchor)},startedBundles:[],cwd:process.cwd(),home,overlays:[],overlayPaths:[],telemetryDisabledEnv:process.env.DSH_TELEMETRY_DISABLED});
    ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY,environment);
    await ctx.plugin(PluginPackages,{});
    provideCmdline(ctx,{args:[],exit:code=>void stop(code),ready:{onReady(listener){
      if(ready){listener();return()=>{};}listeners.add(listener);return()=>listeners.delete(listener);
    }}});
  });
  if(!closing && app.fiber.state===2 && app.get('loader')!==undefined){ready=true;for(const listener of listeners)listener();listeners.clear();}
} catch(error) {process.stderr.write(String(error?.stack ?? error)+'\\n');await stop(1);}
`;
}
