import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import path from 'node:path';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('explicit empty selection prepares once, polls never rewarm, and revisiting can prepare again',{timeout:30000},async t=>{
  const source=path.resolve('packages/workbench/src/lib-conversation-preparation.ts').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{useSelectedConversationPreparation,preparationNodeConnected}from ${JSON.stringify(source)};
    function App(){const[id,setId]=useState('chat-a'),[revision,setRevision]=useState(1),[loaded,setLoaded]=useState(false);
      const [focused,focus]=useState(true),[active,run]=useState(false);
      const c=loaded?{id,revision,turn_count:id==='chat-history'?1:0,last_session_id:null,active_session_id:active?'running':null,
        archived:false,deleted:false,forked:id==='chat-fork',native_fork_pending:false,
        agent_profile:{provider:'claude',node_id:'server'},settings:{native_controls:{provider:'claude',permission_mode:'default'}}}:undefined;
      const onEditorActivity=useSelectedConversationPreparation(id,c,focused);
      return <><p>{id+':'+revision}</p><button onClick={()=>setLoaded(true)}>load</button>
        <input onInput={onEditorActivity} onFocus={onEditorActivity}/>
        <button onClick={()=>setRevision(x=>x+1)}>poll</button>
        <button onClick={()=>setId('chat-history')}>history</button><button onClick={()=>setId('chat-a')}>empty</button>
        <button onClick={()=>setId('chat-fork')}>fork</button>
        <button onClick={()=>setId('stale')}>stale</button>
        <button onClick={()=>focus(x=>!x)}>focus</button>
        <button onClick={()=>run(x=>!x)}>busy</button>
        <button onClick={()=>preparationNodeConnected('other',11)}>other</button>
        <button onClick={()=>preparationNodeConnected('server',12)}>connect</button></>;
    }createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);
  `},bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic'});
  let release!:()=>void;
  const held=new Promise<void>(done=>{release=done;});
  const requests:any[]=[];
  const server=createServer(async(req,res)=>{
    if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].contents);return;}
    if(req.url==='/api/v1/rpc'){
      let body='';for await(const chunk of req)body+=chunk;
      const q=JSON.parse(body);requests.push(q);
      const stale=q.params.conversation_id==='stale'&&q.params.expected_revision===4;
      if(stale)await held;
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',request_id:q.request_id,ok:true,data:{status:stale?'stale':'requested'}}));return;
    }
    res.setHeader('Content-Type','text/html');res.end('<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const browser=await testBrowser(t);if(!browser)return;
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  assert.equal(requests.length,0);
  const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/rpc'));
  await page.getByRole('button',{name:'load',exact:true}).click();await response;
  assert.equal(requests.length,1);assert.equal(requests[0].method,'conversations.prepare');
  for(let i=0;i<3;i++)await page.getByRole('button',{name:'poll',exact:true}).click();
  await page.getByRole('button',{name:'history',exact:true}).click();
  await page.getByText('chat-history:4',{exact:true}).waitFor();assert.equal(requests.length,1);
  const again=page.waitForResponse(r=>r.url().endsWith('/api/v1/rpc'));
  await page.getByRole('button',{name:'empty',exact:true}).click();await again;
  assert.equal(requests.length,2);assert.equal(requests[1].params.expected_revision,4);
  await page.getByRole('button',{name:'fork',exact:true}).click();
  await page.getByText('chat-fork:4',{exact:true}).waitFor();assert.equal(requests.length,2);
  const click=(name:string)=>page.getByRole('button',{name,exact:true}).click();
  const hint=()=>page.waitForResponse(r=>r.url().endsWith('/api/v1/rpc'));
  await click('focus');await click('busy');await click('empty');await click('focus');
  assert.equal(requests.length,2);
  await Promise.all([hint(),click('busy')]);
  await click('other');await Promise.all([hint(),click('connect')]);await click('connect');
  assert.equal(requests.length,4);
  await click('focus');await click('stale');assert.equal(requests.length,4);
  await Promise.all([page.waitForRequest(r=>r.url().endsWith('/api/v1/rpc')),click('focus')]);
  await click('poll');await page.getByText('stale:5',{exact:true}).waitFor();
  const latest=page.waitForResponse(r=>r.url().endsWith('/api/v1/rpc')&&r.request().postDataJSON().params.expected_revision===5);
  release();await latest;
  assert.deepEqual(requests.slice(4).map(r=>r.params.expected_revision),[4,5]);
  const advance = (ms:number)=>page.evaluate(ms=>{
    const previous = Date.now();
    Date.now = () => previous + ms;
  },ms);
  const editor=page.getByRole('textbox');
  await editor.fill('early');
  await advance(305_000);
  await click('poll');
  assert.equal(requests.length,6,'time and polling alone never refresh a spare');
  await Promise.all([hint(),editor.fill('after reading history')]);
  await editor.fill('still typing');
  assert.equal(requests.length,7);
  assert.deepEqual(requests.at(-1).params,{conversation_id:'stale',expected_revision:6});
  await click('focus');await advance(305_000);await editor.fill('hidden');
  assert.equal(requests.length,7,'a hidden pane cannot steal the slot');
  assert.equal(await page.evaluate(()=>localStorage.getItem('crossnode.intents.v1')),null);
});
