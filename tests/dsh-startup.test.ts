import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {dshProfileBootstrapSource,dshProfileRows,resolveDshProfileBootstrap} from '../packages/agent-host/src/dsh-startup.ts';

async function fixture(t:TestContext){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-dsh-startup-'));
  t.after(async()=>{const actual=await fs.realpath(root);assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));assert.ok(path.basename(actual).startsWith('crossnode-dsh-startup-'));await fs.rm(actual,{recursive:true});});
  const cli=path.join(root,'cli','lib','bin.js');await fs.mkdir(path.dirname(cli),{recursive:true});
  await fs.writeFile(cli,'throw new Error("The generic CLI must not run in the direct boot fixture");');
  await fs.writeFile(path.join(root,'cli','package.json'),JSON.stringify({name:'@deepseek-ai/dsh',bin:{dsh:'lib/bin.js'}}));
  const log=path.join(root,'events.jsonl');
  const prefix=`import fs from 'node:fs';const note=value=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(value)+'\\n');\n`;
  const module=async(name:string,body:string)=>{
    const dir=path.join(root,'cli','node_modules','@deepseek-ai','dsh-'+name);await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh-'+name,type:'module',exports:'./index.js'}));
    const filename=path.join(dir,'index.js');await fs.writeFile(filename,prefix+body);return filename;
  };
  await module('app-boot',`
    export const PluginPackages=class {};
    export function installFailLoud(){note('fail-loud');}
    export function loadLayeredEnv(){note('environment');return {synthetic:true};}
    export async function boot(name,config,patches,prepare){
      note(['boot',name,JSON.parse(fs.readFileSync(config,'utf8')),patches]);
      const services=new Map([['loader',{}]]);
      const ctx={provide(key,value){services.set(key,value);note(['provide',key,value]);},
        get(key){return services.get(key);},
        async plugin(value,options){note(['packages',options]);},
        fiber:{state:2,async dispose(){note('disposed');}}};
      await prepare(ctx);note('audited');return ctx;
    }
  `);
  await module('cmdline',`export function provideCmdline(ctx,host){note(['args',host.args]);host.ready.onReady(()=>{note('ready');setImmediate(()=>host.exit(0));});}`);
  await module('launch-environment',`export const DSH_LAUNCH_ENVIRONMENT_KEY='launchEnvironment';`);
  await module('http-proxy',`export async function installProxyFromEnvironment(environment){note(['proxy',environment]);return async()=>note('proxy-disposed');}`);
  const tool=await module('test-tool','export const name="fixture";');
  return {root,cli,log,tool,read:async()=>String(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

test('direct SDK boot is selected only for the official Node CLI, preserving custom launchers',async t=>{
  const f=await fixture(t);
  assert.ok(resolveDshProfileBootstrap(process.execPath,[f.cli]));
  assert.equal(resolveDshProfileBootstrap(process.execPath,[f.cli,'--custom']),undefined);
  assert.equal(resolveDshProfileBootstrap('custom-launcher.exe',[f.cli]),undefined);
  assert.equal(resolveDshProfileBootstrap(process.execPath,[path.join(f.root,'wrapper.mjs')]),undefined);
  await fs.writeFile(path.join(f.root,'cli','package.json'),JSON.stringify({name:'custom-wrapper',bin:{dsh:'lib/bin.js'}}));
  assert.equal(resolveDshProfileBootstrap(process.execPath,[f.cli]),undefined);
});

test('the controlled profile resolves only its own rows, retaining explicit plugin URLs',async t=>{
  const f=await fixture(t),bootstrap=resolveDshProfileBootstrap(process.execPath,[f.cli])!;
  const guard={id:'guard',name:pathToFileURL(path.join(f.root,'guard.mjs')).href};
  const rows=[{id:'tool',name:'@deepseek-ai/dsh-test-tool',config:{mode:'read-only'}},guard];
  assert.deepEqual(dshProfileRows(bootstrap,rows),[{...rows[0],name:pathToFileURL(f.tool).href},guard]);
  assert.equal(rows[0].name,'@deepseek-ai/dsh-test-tool');
  assert.throws(()=>dshProfileRows(bootstrap,[{name:'not-in-this-installation'}]));
});

test('direct profile boot preserves environment, proxy, startup audit, readiness and orderly shutdown',async t=>{
  const f=await fixture(t),bootstrap=resolveDshProfileBootstrap(process.execPath,[f.cli])!;
  const home=path.join(f.root,'owned'),profile='crossnode-fixture',dir=path.join(home,'profiles',profile);
  await fs.mkdir(dir,{recursive:true});
  const patches=[{insert:dshProfileRows(bootstrap,[{id:'tool',name:'@deepseek-ai/dsh-test-tool'}])}];
  await fs.writeFile(path.join(dir,'cordis.patch.yml'),JSON.stringify(patches));await fs.writeFile(path.join(dir,'cordis.yml'),'[]\n');
  const entry=path.join(dir,'bootstrap.mjs');await fs.writeFile(entry,dshProfileBootstrapSource(bootstrap));
  const output=await promisify(execFile)(process.execPath,[entry,profile],{env:{...process.env,DSH_HOME:home},windowsHide:true,timeout:10000});
  assert.equal(output.stdout,'');assert.equal(output.stderr,'');
  const events=await f.read();
  assert.deepEqual(events.find(e=>Array.isArray(e)&&e[0]==='boot'),['boot','dsh',[],patches]);
  assert.deepEqual(events.find(e=>Array.isArray(e)&&e[0]==='packages'),['packages',{}]);
  assert.deepEqual(events.find(e=>Array.isArray(e)&&e[0]==='args'),['args',[]]);
  assert.ok(events.indexOf('audited')<events.indexOf('ready'));
  assert.deepEqual(events.slice(-2),['disposed','proxy-disposed']);
  const context=events.find(e=>Array.isArray(e)&&e[0]==='provide'&&e[1]==='profileContext')[2];
  assert.equal(context.home,home);assert.equal(context.installAnchor,bootstrap.installAnchor);
  assert.deepEqual(context.startedBundles,[]);
});
