import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { chromium, type Page } from 'playwright-core';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { fail } from '../packages/contracts/src/index.ts';

async function openSettings(page: Page, name: '设置' | 'Settings') {
 const workspace = page.getByRole('button', {name, exact:true});
 const preferences = page.getByRole('link', {name, exact:true});
 await workspace.or(preferences).first().waitFor();
 if(await workspace.isVisible()) await workspace.click();
 await preferences.click();
}

test('actual workbench language setting switches, persists on a new origin, and keeps English pages usable', {timeout:120000}, async t=>{
 const f=await createFixture(path.join(os.tmpdir(),'crossnode-language-browser-'+Date.now()));
 const host=await Host.open(f.config);const calls:string[]=[];
 const options={allowQuotaReads:false,connectionServiceDirectory:path.join(f.base,'connections'),rpcGuard(method:string){calls.push(method);if(method==='system.preferences.set'||/\.(get|list|state|capabilities|summary|catalogue|status|diagnostics|history|taxonomy)$/.test(method))return;fail('SCOPE_DENIED','Isolated language preview.');}};
 let server=new WorkbenchServer(host,options);
 const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
 t.after(async()=>{await browser.close();await server.close();await host.close();});
 const context=await browser.newContext({viewport:{width:1400,height:1000}});
 const page=await context.newPage();page.setDefaultTimeout(10000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const screenshots=path.resolve('.scratch/i18n-acceptance');await fs.mkdir(screenshots,{recursive:true});
 await page.goto((await server.listen()).launch_url);
 await openSettings(page,'设置');
 // Native-only titles have no optional generation setting.
 assert.equal(await page.getByRole('checkbox', {name:'启用智能标题', exact:true}).count(), 0);
 // Execution permission checks no longer need a user approval notification.
 assert.equal(await page.getByRole('checkbox',{name:'需要审批时提醒',exact:true}).count(),0);
 assert.equal(await page.getByRole('link',{name:'待处理审批',exact:true}).count(),0);
 const completion=page.getByRole('combobox',{name:'完成提醒',exact:true});
 await completion.selectOption('always');
 await page.waitForFunction(()=>{const select=document.querySelector('[aria-labelledby="settings-notifications"] select')as HTMLSelectElement;return select?.value==='always'&&!select.disabled;});
 assert.equal(server.backend.preferences.get().notify_mode,'always');
 await page.getByRole('combobox',{name:'界面语言',exact:true}).selectOption('en');
 await page.getByRole('heading',{name:'Appearance',exact:true}).waitFor();
 assert.equal(await page.locator('html').getAttribute('lang'),'en');
 assert.equal(server.backend.preferences.get().locale,'en');
 await page.screenshot({path:path.join(screenshots,'preferences-en-light.png')});
 await page.setViewportSize({width:390,height:844});
 await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
 await page.screenshot({path:path.join(screenshots,'preferences-en-narrow.png')});
 assert.equal(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth+1),true,'English preferences fit mobile viewport');
 await page.setViewportSize({width:1400,height:1000});
 const untranslated:Record<string,string[]>={};
 for(const route of ['agents','nodes','connections','extensions','squads','records','approvals','lab','sessions']){
   await page.evaluate(route=>{const p=location.hash.split('/')[2]; location.hash='/p/'+p+'/'+route;},route);
   await page.waitForTimeout(450);
   await page.screenshot({path:path.join(screenshots,route+'-en.png')});
   const text=await page.locator('#main').innerText();
   untranslated[route]=text.split('\n').filter(line=>/[\u4e00-\u9fff]/.test(line));
   assert.deepEqual(untranslated[route], [], route+' has no untranslated application copy');
   assert.equal(text.includes('This page could not be displayed'),false,route+' rendered');
 }
 await fs.writeFile(path.join(screenshots,'untranslated.json'),JSON.stringify(untranslated,null,2));
 // The compact chat rail exposes management pages through its Settings entry.
 await openSettings(page,'Settings');
 await page.getByRole('link',{name:'Agents',exact:true}).click();
 await page.getByRole('button',{name:'Register profile',exact:true}).click();
 await page.getByRole('textbox',{name:'Name',exact:true}).fill('我的 Agent — keep me');
 await page.evaluate(()=>{(window as any).nameNode=document.querySelector('input[value="我的 Agent — keep me"]');});
 const settings=await page.context().newPage();settings.setDefaultTimeout(10000);
 await settings.goto(server.endpoint+'/#/p/p0-workspace/system/preferences');
 await settings.getByRole('combobox',{name:'Interface language',exact:true}).selectOption('zh-CN');
 await page.getByRole('textbox',{name:'名称',exact:true}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'名称',exact:true}).inputValue(),'我的 Agent — keep me');
 assert.equal(await page.evaluate(()=>(window as any).nameNode===document.querySelector('input[value="我的 Agent — keep me"]')),true);
 await settings.getByRole('combobox',{name:'界面语言',exact:true}).selectOption('en');
 await page.getByRole('textbox',{name:'Name',exact:true}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'Name',exact:true}).inputValue(),'我的 Agent — keep me');
 await settings.close();
 // Close the backend and use a fresh browser context and ephemeral port: storage cannot mask DB persistence.
 await page.close();await server.close();server=new WorkbenchServer(host,options);
 const freshContext=await browser.newContext();const fresh=await freshContext.newPage();fresh.setDefaultTimeout(10000);
 fresh.on('pageerror',e=>errors.push(e.message));
 const second=await server.listen();await fresh.goto(second.launch_url);
 assert.equal(await fresh.locator('html').getAttribute('lang'),'en');
 await openSettings(fresh,'Settings');
 assert.equal(await fresh.getByRole('combobox',{name:'Interface language',exact:true}).inputValue(),'en');
 await fresh.getByRole('combobox',{name:'Interface language',exact:true}).selectOption('zh-TW');
 await fresh.getByRole('heading',{name:'外觀',exact:true}).waitFor();
 assert.equal(await fresh.locator('html').getAttribute('lang'),'zh-TW');
 assert.equal(server.backend.preferences.get().locale,'zh-TW');
 await fresh.getByRole('combobox',{name:'介面語言',exact:true}).selectOption('zh-CN');
 await fresh.getByRole('heading',{name:'外观',exact:true}).waitFor();
 assert.equal(server.backend.preferences.get().locale,'zh-CN');
 assert.equal(calls.some(method=>/sessions\.(start|create)|agent_profiles\.test.start|conversations\.send/.test(method)),false);
 assert.deepEqual(errors,[]);
});
