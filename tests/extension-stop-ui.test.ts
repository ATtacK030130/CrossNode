import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('only extension cancellations replace the generic interruption, keeping partial replies and a recovery link', async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { ChatMessage, extensionStopNotice } from './packages/workbench/src/ui-conversation.tsx';
      import { InterleavedReply } from './packages/workbench/src/ui-interleaved-reply.tsx';
      import { Notice } from './packages/workbench/src/ui-kit.tsx';
      function Reply({ id, code, status = 'cancelled', text = '', timeline = false }) {
        const ids = id === 'empty' ? ['apple-design'] : ['one', 'two'];
        const turn = { status, error: code ? { code, message: 'Original error' } : null,
          session: { extensions: { extensions: ids.map(id => ({ id })) } } };
        const stopNotice = extensionStopNotice(turn, 'project A');
        const output = { version: 1, status: 'interrupted', final_message_id: null, truncated: false,
          messages: text ? [{ id, text, channel: 'answer', status: 'complete', basis: 'sequence' }] : [] };
        return <section data-testid={id}>
          <InterleavedReply projectId="project A" parts={[{ kind: 'reply', text, output }]}
            execution={timeline ? { sessionId: id, provider: 'minimax', live: false, interrupted: true } : undefined}
            element={<ChatMessage role="assistant" agentName="MiniMax" hideHeader text={text}
              assistantOutput={output} interruptionExplained={!!stopNotice}>
              {stopNotice ?? (turn.error && <Notice title={turn.error.message} />)}
            </ChatMessage>} />
        </section>;
      }
      createRoot(document.getElementById('root')).render(<>
        <Reply id="empty" code="EXTENSION_REVOKED" timeline />
        <Reply id="partial" code="BINDING_REVOKED" text="Already received." timeline />
        <Reply id="snapshot" code="INVALID_EXTENSION_SNAPSHOT" text="First paragraph." />
        <Reply id="manual" />
        <Reply id="unrelated" code="OTHER_ERROR" text="EXTENSION_REVOKED" />
        <Reply id="failed" status="failed" code="EXTENSION_REVOKED" />
      </>);
    ` },
    bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty' },
  });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route('https://workbench.test/**', route => {
    const request = route.request();
    if (request.url().endsWith('/rpc')) {
      return route.fulfill({ json: { request_id: request.postDataJSON().request_id, api_version: '1', ok: true, data: [] } });
    }
    const locale = new URL(request.url()).pathname.slice(1);
    return route.fulfill({ contentType: 'text/html', body: `<html data-locale="${locale}"><div id="root"></div></html>` });
  });
  for (const locale of ['zh-CN', 'en']) {
    await page.goto('https://workbench.test/' + locale);
    await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0]!.text });
    await page.getByTestId('empty').waitFor();
    const zh = locale === 'zh-CN';
    for (const [id, code, reason] of [
      ['empty', 'EXTENSION_REVOKED', zh ? /扩展授权已撤销/ : /access to an extension was revoked/],
      ['partial', 'BINDING_REVOKED', zh ? /分配规则/ : /assignment rules/],
      ['snapshot', 'INVALID_EXTENSION_SNAPSHOT', zh ? /无法验证/ : /could not be verified/],
    ] as const) {
      const reply = page.getByTestId(id);
      assert.equal(await reply.locator('.notice').count(), 1);
      assert.match(await reply.innerText(), reason);
      assert.match(await reply.innerText(), zh ? /核对执行记录.*继续/ : /Review the execution records.*continue/);
      assert.equal(await reply.locator('.notice .detail').innerText(), id === 'empty' ? 'apple-design · ' + code : code);
      assert.equal(await reply.getByRole('link').getAttribute('href'), '#/p/project%20A/extensions');
      assert.doesNotMatch(await reply.innerText(), /回复已中断|Reply interrupted|Original error/);
    }
    assert.equal(await page.getByText('Already received.', { exact: true }).count(), 1);
    assert.equal(await page.getByText('First paragraph.', { exact: true }).count(), 1);
    assert.match(await page.getByTestId('manual').innerText(), zh ? /未收到正文/ : /No content was received/);
    for (const id of ['failed', 'unrelated']) {
      const reply = page.getByTestId(id);
      assert.equal(await reply.getByRole('link').count(), 0);
      assert.match(await reply.innerText(), /Original error/);
      assert.match(await reply.innerText(), zh ? /回复已中断/ : /Reply interrupted/);
    }
  }
  assert.deepEqual(errors, []);
});
