import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

test('the single-file proxy loads ownership checks without initializing runtime schemas',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-lazy-proxy-'));
  const marker='crossnode-schema-load-'+randomUUID();
  t.after(async()=>{
    delete (globalThis as any)[marker];
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-lazy-proxy-'));
    await fs.rm(directory,{recursive:true});
  });
  const result=await build({
    stdin:{contents:`export * from './packages/agent-host/src/remote-control-runner.ts';
export async function loadService(){return await import('./packages/agent-host/src/remote-control-service.ts');}`,
      sourcefile:'lazy-proxy-fixture.ts',resolveDir:process.cwd(),loader:'ts'},
    bundle:true,platform:'node',target:'node18',format:'esm',write:false,logLevel:'silent',
    banner:{js:'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);'},
    plugins:[{name:'observe-schema-initialization',setup(build){
      build.onLoad({filter:/[\\/]runtime-control\.ts$/},async args=>({loader:'ts',
        contents:`globalThis[${JSON.stringify(marker)}]=(globalThis[${JSON.stringify(marker)}]??0)+1;\n`+await fs.readFile(args.path,'utf8')}));
    }}],
  });
  assert.equal(result.outputFiles.length,1,'remote deployment remains one independently hashed file');
  const filename=path.join(directory,'control-proxy.mjs');
  await fs.writeFile(filename,result.outputFiles[0].contents);
  const proxy=await import(pathToFileURL(filename).href);
  assert.equal(typeof proxy.readRemoteControlOwner,'function');
  assert.equal(typeof proxy.connectRemoteControlService,'function');
  assert.equal((globalThis as any)[marker],undefined,'the proxy must not initialize schemas needed only by the daemon');
  const service=await proxy.loadService();
  assert.equal(typeof service.startRemoteControlService,'function');
  assert.equal((globalThis as any)[marker],1,'the real daemon still loads its unchanged validators');
  await proxy.loadService();
  assert.equal((globalThis as any)[marker],1,'one process initializes the service once');
});
