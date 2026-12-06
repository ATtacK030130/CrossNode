import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {build} from 'esbuild';
import path from 'node:path';

test('compact node telemetry keeps core gauges visible and folds diagnostics', async () => {
  const entry=path.resolve('packages/workbench/src/ui-telemetry.tsx').replaceAll('\\','/');
  const result=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';
    import {SnapshotView} from ${JSON.stringify(entry)};
    module.exports=()=>renderToStaticMarkup(<SnapshotView compact dim={false} samples={[]} interval={5000} snapshot={{
      system:{platform:'linux',architecture:'x64',kernel_release:'6.8',uptime_seconds:120},
      cpu:{model:'CPU',logical_processors:4,frequency_mhz:2400,used_percent:36,load_average:[0.4,0.5,0.6]},
      memory:{total_bytes:8*1024*1024*1024,available_bytes:5*1024*1024*1024,used_bytes:3*1024*1024*1024,used_percent:37,available_estimated:false,source:'linux',swap:{total_bytes:0,used_bytes:0,used_percent:null}},
      disks:[{mount:'/',device:'/dev/vda1',filesystem:'ext4',status:'available',total_bytes:80*1024*1024*1024,used_bytes:12*1024*1024*1024,available_bytes:68*1024*1024*1024,used_percent:15,reserved_bytes:0}],warnings:[]}}/>);
  `},bundle:true,write:false,platform:'node',format:'cjs',packages:'external',logLevel:'silent',loader:{'.css':'empty','.svg':'empty','.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty'}});
  const mod={exports:{}} as any;new Function('require','module','exports',result.outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
  const html=mod.exports();assert.match(html,/tele-body/);assert.match(html,/data-compact="1"/);assert.match(html,/硬件详情|Hardware details/);assert.match(html,/CPU/);assert.match(html,/内存|Memory/);assert.match(html,/交换空间|Swap/);assert.match(html,/系统|System/);
});
