import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('configuration recovery keeps retry enabled and new-context opt-in; actual missing context keeps its guard', { timeout: 30000 }, async t => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const result = await build({ stdin: {
    contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';
      import{ContextContinuation}from ${JSON.stringify(src + '/ui-context-continuation.tsx')};
      import{ChatMessage}from ${JSON.stringify(src + '/ui-conversation.tsx')};
      import{Notice}from ${JSON.stringify(src + '/ui-kit.tsx')};
      import{contextContinuationState,isEmptyPrelaunchConfigurationRejection,configurationRejectionTitle}from ${JSON.stringify(src + '/lib-context-continuation.ts')};
      function Fixture(){const[selected,setSelected]=useState(false);const[sends,setSends]=useState([]);const code=new URLSearchParams(location.search).get('code')||'AGENT_PROFILE_CHANGED';
        const interrupted=code==='COORDINATOR_RESTARTED';
        const state=contextContinuationState({status:interrupted?'unknown':'failed',unavailable:false,latestErrorCode:code,contextRecovery:interrupted?{available:true}:undefined});
        const turn={status:'failed',error:{code,message:'Resume requires the same effective Agent runtime configuration. Start a new session after a runtime change.'},session:null,assistant_text:'',assistant_output:{version:1,messages:[],final_message_id:null,status:'interrupted',truncated:false}};
        return <><ChatMessage role='assistant' text='' agentName='DeepSeek Harness' assistantOutput={isEmptyPrelaunchConfigurationRejection(turn)?undefined:turn.assistant_output}><Notice title={configurationRejectionTitle(turn.error)}/></ChatMessage>
          {interrupted?<Notice title='上一轮已中断，原上下文仍保留'/>:<ContextContinuation selected={selected} resultUnknown={false} retryableConfiguration={state.retryableConfiguration} onChange={setSelected}/>}
          <form onSubmit={event=>{event.preventDefault();setSends(values=>[...values,selected?{new_context:true}:{}])}}><textarea aria-label='消息' defaultValue='继续之前的任务' disabled={state.needsNewContext&&!selected}/><button type='submit' disabled={state.needsNewContext&&!selected}>发送</button></form>
          <output data-testid='sends'>{JSON.stringify(sends)}</output></>};createRoot(document.getElementById('root')).render(<Fixture/>);`,
    resolveDir: process.cwd(), loader: 'tsx',
  }, bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty' } });
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/app.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/app.js' ? result.outputFiles[0].contents : '<div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(5000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  await page.goto(url + '?code=NATIVE_CONFIG_CHANGED');
  await page.getByText(/重新加载并保存成员档案/).waitFor();
  assert.equal(await page.getByText('回复已中断，未收到正文。', { exact: true }).count(), 0);
  assert.equal(await page.getByTestId('sends').innerText(), '[]');
  await page.goto(url + '?code=COORDINATOR_RESTARTED');
  assert.equal(await page.getByRole('checkbox', { name: '下一条消息使用新上下文' }).count(), 0);
  assert.equal(await page.getByRole('textbox', { name: '消息' }).isEnabled(), true);
  assert.equal(await page.getByTestId('sends').innerText(), '[]');
  await page.reload();
  assert.equal(await page.getByTestId('sends').innerText(), '[]', 'refresh must never replay interrupted work');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  assert.equal(await page.getByTestId('sends').innerText(), '[{}]', 'the new input retains context without an opt-in reset');
  await page.goto(url);
  await page.getByText('配置已更新，可先重试续接', { exact: true }).waitFor();
  const checkbox = page.getByRole('checkbox', { name: '下一条消息使用新上下文' });
  assert.equal(await checkbox.isChecked(), false);
  assert.equal(await page.getByRole('textbox', { name: '消息' }).isEnabled(), true);
  assert.equal(await page.getByText('回复已中断，未收到正文。', { exact: true }).count(), 0);
  assert.equal(await page.getByText('上一段上下文无法继续', { exact: true }).count(), 0);
  assert.equal(await page.getByTestId('sends').innerText(), '[]', 'reading historical failure must not replay a turn');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  assert.equal(await page.getByTestId('sends').innerText(), '[{}]', 'retry preserves the original native context');
  await checkbox.check();
  await page.getByRole('button', { name: '发送', exact: true }).click();
  assert.equal(await page.getByTestId('sends').innerText(), '[{},{"new_context":true}]');
  await page.goto(url + '?code=CONVERSATION_CONTEXT_UNAVAILABLE');
  await page.getByText('上一段上下文无法继续', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('checkbox').isChecked(), false);
  await page.getByRole('checkbox').check();
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isEnabled(), true);
  assert.deepEqual(errors, []);
});
