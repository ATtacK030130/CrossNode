import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

test('A browser launch lasting longer than the old fifteen-second transport window completes once, while cancellation stays responsive', {timeout:25000},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-browser-wait-'));
  const token=path.join(dir,'token');await fs.writeFile(token,'x'.repeat(48));
  let submissions=0;
  const timers=new Set<ReturnType<typeof setTimeout>>();
  const server=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    const request=JSON.parse(body);assert.equal(request.tool,'browser_open');submissions++;
    const timer=setTimeout(()=>{timers.delete(timer);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,result:{data:{status:'succeeded',id:'op-long-browser',result:{browser_id:'long-browser'}}}}));},16050);
    timers.add(timer);
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{for(const timer of timers)clearTimeout(timer);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));const real=await fs.realpath(dir);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));assert.ok(path.basename(real).startsWith('crossnode-browser-wait-'));await fs.rm(real,{recursive:true});});
  const bridge=new BridgeClient({endpoint:'http://127.0.0.1:'+String((server.address() as {port:number}).port),token_file:token});
  const result=await bridge.call('browser_open',{url:'https://github.com/',idempotency_key:'slow-open'}) as {data:{status:string}};
  assert.equal(result.data.status,'succeeded');assert.equal(submissions,1);
  const cancel=new AbortController();
  const pending=bridge.call('browser_open',{url:'https://github.com/',idempotency_key:'cancel-open'},{signal:cancel.signal});
  setTimeout(()=>cancel.abort(),30);
  await assert.rejects(pending,{code:'CANCELLED'});assert.equal(submissions,2);
});
