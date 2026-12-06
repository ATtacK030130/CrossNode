import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('a historical unexecuted check links to its operation record without approval actions or polling', {timeout:20000}, async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{CheckRow}from ${JSON.stringify(source+'/view-review.tsx')};
    window.calls=[];window.fetch=async(_url,init)=>{const request=JSON.parse(init.body);window.calls.push(request);
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data:{execution_node_id:'local',workspace_id:'project',data:{id:'old-check',status:'awaiting_approval',result:{}}}}),{headers:{'Content-Type':'application/json'}});
    };
    createRoot(document.getElementById('root')).render(<CheckRow project={{id:'project',name:'Fixture',node_id:'local'}} check={{operation_id:'old-check',profile_id:'check',at:new Date().toISOString()}} onResult={()=>{}}/>);
  `},plugins:[{name:'expose-check-row',setup(builder){
    builder.onLoad({filter:/view-review\.tsx$/},async args=>({contents:(await fs.readFile(args.path,'utf8')).replace('function CheckRow(', 'export function CheckRow('),loader:'tsx',resolveDir:path.dirname(args.path)}));
  }}],bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty','.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty'}});
  const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?built.outputFiles[0].contents:'<div id="root"></div><script type="module" src="/app.js"></script>');});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install();await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  const link=page.getByRole('link',{name:'查看操作记录',exact:true});await link.waitFor();
  assert.equal(await link.getAttribute('href'),'#/p/project/records/old-check');
  assert.equal(await page.getByRole('link',{name:/审批|批准/}).count(),0);
  assert.equal(await page.getByRole('button',{name:/审批|批准/}).count(),0);
  await page.clock.fastForward(6000);
  const calls=await page.evaluate(()=>(window as any).calls);
  assert.equal(calls.length,1,'a legacy receipt is not treated as a live command to poll');
  assert.equal(calls[0].method,'tools.invoke');assert.equal(calls[0].params.request.tool,'commands_status');
  assert.deepEqual(errors,[]);
});
