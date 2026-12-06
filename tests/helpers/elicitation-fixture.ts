import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import type { UserInputRecord } from '../../packages/contracts/src/user-input.ts';

export const elicitationFixtureRecords: UserInputRecord[] = [
  {
    id: 'form', project_id: 'fixture-project', conversation_id: 'fixture-chat', session_id: 'fixture-session',
    team_id: null, member_id: null, job_id: null, provider: 'claude', native_tool: 'elicitation', execution_node: 'fixture-node',
    status: 'pending', questions: [], answers: null, created_at: '2026-11-10T00:00:00.000Z', updated_at: '2026-11-10T00:00:00.000Z',
    elicitation: {
      mode: 'form', server_name: '素材整理服务', title: '完善素材整理要求',
      message: '请补充本次整理需要的信息。提交后，工具将继续当前任务。',
      property_order: ['title', 'count', 'enabled', 'format', 'tags', 'notes'],
      requested_schema: {
        type: 'object', required: ['title', 'count', 'enabled', 'format', 'tags'], properties: {
          title: { type: 'string', title: '项目名称', description: '用于整理后的素材目录名称。', default: '海岛故事', minLength: 1 },
          count: { type: 'integer', title: '额外副本数量', minimum: 0, maximum: 10, default: 0 },
          enabled: { type: 'boolean', title: '包含草稿素材', default: false },
          format: { type: 'string', title: '输出格式', oneOf: [{ const: 'png', title: 'PNG · 透明背景' }, { const: 'jpg', title: 'JPEG · 小体积' }], default: 'png' },
          tags: { type: 'array', title: '素材用途', items: { anyOf: [{ const: 'cover', title: '视频封面' }, { const: 'still', title: '关键静帧' }, { const: 'reference', title: '参考图' }] }, default: ['still'] },
          notes: { type: 'string', title: '补充说明', maxLength: 200 },
        },
      },
    },
  },
  {
    id: 'url', project_id: 'fixture-project', conversation_id: 'fixture-chat', session_id: 'fixture-session',
    team_id: null, member_id: null, job_id: null, provider: 'claude', native_tool: 'elicitation', execution_node: 'fixture-node',
    status: 'pending', questions: [], answers: null, created_at: '2026-11-10T00:00:00.000Z', updated_at: '2026-11-10T00:00:00.000Z',
    elicitation: { mode: 'url', server_name: '素材整理服务', title: '连接素材库', message: '请在素材库网站中选择本次使用的账户。', url: 'https://example.test/connect/synthetic-private-path?code=synthetic-secret', elicitation_id: 'fixture-url' },
  },
  {
    id: 'legacy', project_id: 'fixture-project', conversation_id: 'fixture-chat', session_id: 'fixture-session',
    team_id: null, member_id: null, job_id: null, provider: 'claude', native_tool: 'AskUserQuestion', execution_node: 'fixture-node',
    status: 'pending', questions: [{ id: 'legacy-q', question: '仍然使用原有问题卡吗？', options: [{ label: '继续' }, { label: '稍后' }], allow_custom: true, multi_select: false, secret: false }],
    answers: null, created_at: '2026-11-10T00:00:00.000Z', updated_at: '2026-11-10T00:00:00.000Z',
  },
];

/** Test-only local UI: no model, remote node, account or production database access. */
export async function createElicitationFixture() {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import {UserQuestionCard} from ${JSON.stringify(src + '/ui-user-questions.tsx')};
    import ${JSON.stringify(src + '/styles.css')}; import ${JSON.stringify(src + '/styles-theme.css')}; import ${JSON.stringify(src + '/styles-extra.css')}; import ${JSON.stringify(src + '/styles-feedback.css')};
    const records=${JSON.stringify(elicitationFixtureRecords)};
    function Fixture(){ const [mode,setMode]=useState(new URLSearchParams(location.search).get('mode')||'form');const [show,setShow]=useState(true);const [theme,setTheme]=useState('light');const record=records.find(r=>r.id===mode)||records[0];
      return <main style={{maxWidth:760,margin:'32px auto',padding:'0 16px'}}><header style={{marginBottom:24}}><strong>Crossnode · 工具补充信息</strong><div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:12}}><button className='btn' onClick={()=>setMode('form')}>表单示例</button><button className='btn' onClick={()=>setMode('url')}>网页示例</button><button className='btn' onClick={()=>setMode('legacy')}>原有问题卡</button><button className='btn' onClick={()=>setShow(v=>!v)}>切换可见性</button><button className='btn' onClick={()=>{const next=theme==='light'?'dark':'light';document.documentElement.dataset.theme=next;setTheme(next)}}>切换主题</button></div></header>
      {show&&<UserQuestionCard key={record.id} record={record} name='Claude Code' onChanged={()=>{}}/>}</main>;
    } createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>);
  ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic', loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const requests: Array<{ request_id: string; method: string; params: Record<string, unknown> }> = [];
  let failNext = false;
  const server = createServer(async (request, response) => {
    if (request.url === '/app.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(script); }
    else if (request.url === '/app.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); }
    else if (request.url === '/api/v1/rpc') {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const envelope = JSON.parse(Buffer.concat(chunks).toString()); requests.push(envelope);
      if (failNext) {
        failNext = false; response.statusCode = 503; response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ api_version: '1', request_id: envelope.request_id, ok: false, error: { code: 'TRANSPORT_UNKNOWN', message: 'The response was dispatched but not confirmed.', outcome: 'unknown' } })); return;
      }
      const original = elicitationFixtureRecords.find(record => record.id === envelope.params.question_id)!;
      const data = { ...original, status: envelope.params.response?.action === 'cancel' ? 'cancelled' : 'answered', answers: envelope.params.answers ?? null, elicitation_response: envelope.params.response, updated_at: '2026-11-10T00:01:00.000Z' };
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ api_version: '1', request_id: envelope.request_id, ok: true, data }));
    } else { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><html data-theme="light"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    requests,
    failNext: () => { failNext = true; },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
