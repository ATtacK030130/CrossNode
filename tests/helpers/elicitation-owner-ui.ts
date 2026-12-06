import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';

/** Only page hosting and HTTP forwarding; responses come from the real isolated Owner API. */
export async function createElicitationOwnerUi(options: {
  rpcUrl: () => string;
  rpcHeaders?: () => Record<string,string>;
  scope: { project_id: string; conversation_id: string };
  pauseRefresh?: boolean;
}) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React,{useEffect,useState} from 'react'; import {createRoot} from 'react-dom/client';
    import {UserQuestionCard} from ${JSON.stringify(src + '/ui-user-questions.tsx')};
    import {read} from ${JSON.stringify(src + '/lib-api.ts')};
    import ${JSON.stringify(src + '/styles.css')}; import ${JSON.stringify(src + '/styles-theme.css')};
    import ${JSON.stringify(src + '/styles-extra.css')}; import ${JSON.stringify(src + '/styles-feedback.css')};
    const scope=${JSON.stringify(options.scope)};
    function Fixture(){const [records,setRecords]=useState([]);const [error,setError]=useState('');
      const refresh=()=>read('questions.list',{...scope,include_resolved:true}).then(setRecords).catch(e=>setError(e.message));
      useEffect(()=>{void refresh();},[]);
      return <main style={{maxWidth:760,margin:'32px auto',padding:'0 16px'}}><h1>隔离恢复验收</h1>
        <button className='btn' onClick={refresh}>重新读取问题</button>{error&&<p role='alert'>{error}</p>}
        {records.map(record=><UserQuestionCard key={record.id} record={record} name='Claude Code' onChanged={()=>{${options.pauseRefresh ? '' : 'void refresh();'}}}/>)}
      </main>;
    }createRoot(document.getElementById('root')).render(<Fixture/>);
  ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const requests: Array<{request_id: string; method: string; params: Record<string, unknown>}> = [];
  const server = createServer(async (request, response) => {
    if (request.url === '/app.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(script); }
    else if (request.url === '/app.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); }
    else if (request.url === '/api/v1/rpc') {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks); const envelope = JSON.parse(body.toString()); requests.push(envelope);
      try {
        const upstream = await fetch(options.rpcUrl(), {method: 'POST', headers: {'Content-Type': 'application/json',...options.rpcHeaders?.()}, body});
        const bytes = Buffer.from(await upstream.arrayBuffer());
        response.statusCode = upstream.status; response.setHeader('Content-Type', 'application/json'); response.end(bytes);
      } catch {
        // Preserve an actually lost upstream response as unknown. A fixed 503
        // prevents Chromium from transparently retrying a dropped TCP socket.
        response.statusCode = 503; response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({api_version:'1',request_id:envelope.request_id,ok:false,
          error:{code:'TRANSPORT_UNKNOWN',message:'The Owner response was not received.',outcome:'unknown'}}));
      }
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><html data-theme="light"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {url: 'http://127.0.0.1:' + (server.address() as {port:number}).port, requests,
    close: () => new Promise<void>(resolve => {server.closeAllConnections(); server.close(()=>resolve());})};
}
