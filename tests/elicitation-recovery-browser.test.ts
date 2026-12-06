import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createElicitationRecoveryFixture } from './helpers/elicitation-recovery-fixture.ts';
import { createElicitationOwnerUi } from './helpers/elicitation-owner-ui.ts';

test('actual UI reconciles a persisted answer after its real Owner HTTP reply is lost', {timeout:45000}, async t => {
  const f = await createElicitationRecoveryFixture();
  const pending = f.ask(); pending.catch(()=>{});
  const question = await f.question();
  // Freeze only the list observer to expose the original-request reconciliation
  // UI. Neither the Owner answer nor the Agent bridge is mocked.
  const ui = await createElicitationOwnerUi({rpcUrl:()=>f.ownerUrl + '/rpc',scope:f.scope,pauseRefresh:true});
  const browser = await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await ui.close();await f.close();});
  const page = await browser.newPage();page.setDefaultTimeout(7000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(ui.url);await page.getByLabel('项目名称',{exact:true}).fill('synthetic-owner-answer');
  await f.dropNextOwnerReply();
  await page.getByRole('button',{name:'提交信息',exact:true}).click();
  await page.getByRole('button',{name:'核对原提交',exact:true}).waitFor();
  assert.equal(await page.getByLabel('项目名称',{exact:true}).isDisabled(),true);
  const before = await f.inspect();
  assert.equal(before.questions.length,1);assert.equal(before.questions[0].operation.id,question.id);
  assert.equal(before.questions[0].operation.status,'succeeded');
  assert.equal(f.messages.some(message=>message.event==='owner_reply_dropped'),true);
  await page.getByRole('button',{name:'核对原提交',exact:true}).click();
  await page.getByText('补充信息已提交给工具。',{exact:true}).waitFor();
  const answer = await pending as any;
  assert.deepEqual(answer.data.result.elicitation_response,{action:'accept',content:{label:'synthetic-owner-answer',count:0,enabled:false}});
  const submissions = ui.requests.filter(request=>request.method==='questions.respond');
  assert.equal(submissions.length,2);assert.equal(submissions[0].request_id,submissions[1].request_id);
  assert.deepEqual(submissions[0].params,submissions[1].params);
  const after=await f.inspect();
  assert.equal(after.questions.length,1);assert.equal(after.approvals,0);assert.equal(after.session.native_session_id,'recovery-native-context');
  assert.equal(after.events.filter((event:any)=>event.kind==='question.answered').length,1);
  assert.equal(f.bridgeCalls.filter(call=>call.tool==='agent_user_input').length,1);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/synthetic-owner-answer|questions.respond/);
  assert.deepEqual(errors,[]);
});

test('UI reload after actual Host crash shows the original cancelled question instead of resubmitting it', {timeout:45000}, async t => {
  const f=await createElicitationRecoveryFixture();const pending=f.ask();pending.catch(()=>{});
  const question=await f.question();
  const ui=await createElicitationOwnerUi({rpcUrl:()=>f.ownerUrl+'/rpc',scope:f.scope});
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await ui.close();await f.close();});
  const page=await browser.newPage();page.setDefaultTimeout(7000);
  await page.goto(ui.url);await page.getByLabel('项目名称',{exact:true}).fill('unsubmitted-draft');
  await f.crash();await f.restart();
  await page.getByRole('button',{name:'重新读取问题',exact:true}).click();
  await page.getByText('已取消本次请求',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'提交信息',exact:true}).count(),0);
  assert.equal(ui.requests.some(request=>request.method==='questions.respond'),false);
  const after=await f.inspect();assert.equal(after.questions.length,1);
  assert.equal(after.questions[0].operation.id,question.id);assert.equal(after.questions[0].operation.status,'cancelled');
  assert.equal(after.grant_revoked,true);assert.equal(after.session.native_session_id,'recovery-native-context');
  assert.equal(f.bridgeCalls.filter(call=>call.tool==='agent_user_input').length,1);
});
