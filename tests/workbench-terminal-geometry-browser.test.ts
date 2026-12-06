import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {WorkbenchServer} from '../packages/workbench/server.ts';

test('real PowerShell PTY and Owner browser keep terminal cells, cursor and column count aligned',{skip:process.platform!=='win32',timeout:90000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-terminal-geometry-'));
  const previousEnvironment={APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA};
  for(const key of ['APPDATA','LOCALAPPDATA'] as const){const isolated=path.join(directory,key.toLowerCase());await fs.mkdir(isolated);process.env[key]=isolated;}
  t.after(()=>{for(const key of ['APPDATA','LOCALAPPDATA'] as const){if(previousEnvironment[key]===undefined)delete process.env[key];else process.env[key]=previousEnvironment[key];}});
  const evidence=path.resolve('.scratch/terminal-geometry-'+Date.now());await fs.mkdir(evidence,{recursive:true});
  const fixture=await createFixture(path.join(directory,'fixture'));
  const assets=path.join(directory,'assets');await fs.mkdir(assets);
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const realXterm=path.resolve('node_modules/@xterm/xterm/lib/xterm.mjs').replaceAll('\\','/');
  await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{TaskBrowserWorkspace,TaskBrowserHeaderTools}from ${JSON.stringify(source+'/ui-task-browser.tsx')};
    import ${JSON.stringify(source+'/styles.css')};import ${JSON.stringify(source+'/styles-theme.css')};
    import ${JSON.stringify(source+'/styles-extra.css')};import ${JSON.stringify(source+'/styles-feedback.css')};
    createRoot(document.getElementById('root')).render(<div className="geometry-workspace"><TaskBrowserWorkspace projectId=${JSON.stringify(fixture.config.workspace.id)} target={{kind:'conversation',id:'geometry-chat'}}><TaskBrowserHeaderTools/><textarea aria-label="Fixture chat"/></TaskBrowserWorkspace></div>);
  `},bundle:true,outdir:assets,entryNames:'app',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'},plugins:[{name:'observe-real-xterm',setup(build){
    build.onResolve({filter:/^@xterm\/xterm$/},()=>({path:'observe-real-xterm',namespace:'geometry'}));
    build.onLoad({filter:/.*/,namespace:'geometry'},()=>({contents:`import{Terminal as RealTerminal}from ${JSON.stringify(realXterm)};export class Terminal extends RealTerminal{constructor(options){super(options);window.geometryTerminal=this;}}`,loader:'js',resolveDir:process.cwd()}));
  }}]});
  await fs.writeFile(path.join(assets,'fixture.css'),'html,body,#root{height:100%;margin:0}.geometry-workspace{height:calc(100vh - 32px);width:1000px;max-width:calc(100vw - 32px);margin:16px}.geometry-workspace textarea{width:100%;height:100%;resize:none}');
  await fs.writeFile(path.join(assets,'index.html'),'<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  await fs.copyFile(path.join(assets,'app.js'),path.join(evidence,'app.js'));
  const host=await Host.open(fixture.config);await host.listen();
  const workbench=new WorkbenchServer(host,{assetsRoot:assets,connectionServiceDirectory:path.join(directory,'connections'),allowQuotaReads:false});
  const started=await workbench.listen();
  const login=await fetch(started.launch_url,{redirect:'manual'}),cookie=login.headers.get('set-cookie')!.split(';')[0];
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await workbench.close();await host.close();const real=await fs.realpath(directory);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));assert.ok(path.basename(real).startsWith('crossnode-terminal-geometry-'));await fs.rm(real,{recursive:true});});
  const call=async(method:string,params:unknown)=>{
    const response=await fetch(started.endpoint+'/api/v1/rpc',{method:'POST',headers:{Cookie:cookie,Origin:started.endpoint,'Content-Type':'application/json','X-Crossnode-Control':'1'},body:JSON.stringify({api_version:'1',request_id:randomUUID(),method,params})});
    const value=await response.json() as any;assert.equal(value.ok,true,JSON.stringify(value.error));return value.data;
  };
  await call('agent_profiles.create',{id:'geometry-agent',name:'Geometry fixture',provider:'claude',node_id:'local',executable:process.execPath});
  await call('conversations.create',{id:'geometry-chat',project_id:fixture.config.workspace.id,agent_profile_id:'geometry-agent',expected_profile_revision:1});
  const scope={project_id:fixture.config.workspace.id,target:{kind:'conversation',id:'geometry-chat'}};
  const context=await browser.newContext({viewport:{width:1100,height:820}});
  const equal=cookie.indexOf('=');await context.addCookies([{name:cookie.slice(0,equal),value:cookie.slice(equal+1),url:started.endpoint,httpOnly:true,sameSite:'Strict'}]);
  const page=await context.newPage();page.setDefaultTimeout(15000);
  const errors:string[]=[],violations:string[]=[],resizeFrames:any[]=[],inputFrames:any[]=[],outputFrames:any[]=[],creationRequests:any[]=[],inputAcks:any[]=[];
  let violationCount=0;
  const violationLocations:Array<{text:string;location:unknown}>=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(/Content Security Policy|Refused to apply/i.test(message.text())){violationCount++;if(violationLocations.length<10)violationLocations.push({text:message.text(),location:message.location()});if(!violations.includes(message.text()))violations.push(message.text());}});
  page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/api/v1/rpc')){const value=request.postDataJSON();if(['terminals.create','terminals.ensure'].includes(value.method))creationRequests.push(value);}});
  page.on('websocket',socket=>{socket.on('framesent',frame=>{try{const value=JSON.parse(String(frame.payload));if(value.type==='resize')resizeFrames.push(value);if(value.type==='input')inputFrames.push(value);}catch{}});socket.on('framereceived',frame=>{try{const value=JSON.parse(String(frame.payload));if(value.type==='output')outputFrames.push(value);if(value.type==='input_ack')inputAcks.push(value);}catch{}});});
  const diagnostics:any[]=[];
  t.after(async()=>{await fs.writeFile(path.join(evidence,'diagnostics.json'),JSON.stringify({diagnostics,errors,violationCount,violations,violationLocations,creationRequests,resizeFrames,inputFrames,inputAcks,outputFrames},null,2));console.log('Geometry evidence: '+evidence);});
  const text=()=>page.evaluate(()=>{const term=(window as any).geometryTerminal;return Array.from({length:term?.buffer.active.length??0},(_,i)=>term.buffer.active.getLine(i)?.translateToString(true)??'').join('\n');});
  const waitText=async(marker:string)=>page.waitForFunction(expected=>{const term=(window as any).geometryTerminal;return term&&Array.from({length:term.buffer.active.length},(_,i)=>term.buffer.active.getLine(i)?.translateToString(true)??'').some(line=>line.includes(expected));},marker);
  const waitPrompt=()=>page.waitForFunction(()=>{const term=(window as any).geometryTerminal;if(!term)return false;const line=term.buffer.active.getLine(term.buffer.active.baseY+term.buffer.active.cursorY)?.translateToString(true)??'';return term.buffer.active.cursorX>0&&line.trimEnd().endsWith('>');});
  const enter=async(command:string)=>{await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type(command,{delay:3});await page.keyboard.press('Enter');};
  await page.goto(started.endpoint);
  await page.getByRole('button',{name:'终端',exact:true}).click();
  await page.getByRole('tab',{name:'Terminal',exact:true}).waitFor();
  await waitPrompt();
  assert.equal(creationRequests.length,1);assert.equal(creationRequests[0].method,'terminals.ensure');
  const startupSize=await page.evaluate(()=>({cols:(window as any).geometryTerminal.cols,rows:(window as any).geometryTerminal.rows}));
  assert.deepEqual({cols:creationRequests[0].params.cols,rows:creationRequests[0].params.rows},startupSize,'Create should start at the measured visible size');
  assert.deepEqual({cols:resizeFrames[0].cols,rows:resizeFrames[0].rows},startupSize,'First resize must not move a prompt started at a different size');
  await page.screenshot({path:path.join(evidence,'00-first-prompt.png'),fullPage:true});
  await enter("Write-Output ('GEOMETRY_'+'READY')");await waitText('GEOMETRY_READY');
  await enter("dir; Write-Output ('DIRECTORY_'+'DONE')");await waitText('DIRECTORY_DONE');
  await page.screenshot({path:path.join(evidence,'01-dir.png'),fullPage:true});
  const inspect=async(page:Page,startRow:number)=>page.evaluate(startRow=>{
    const term=(window as any).geometryTerminal,buffer=term.buffer.active;
    const row=document.querySelectorAll<HTMLElement>('.xterm-rows>div')[buffer.cursorY];
    const cursor=row?.querySelector<HTMLElement>('.xterm-cursor');
    const dimensions=term._core._renderService.dimensions.css;
    const glyphs:Array<{text:string;left:number;width:number;row:number}>=[];
    const renderedRows=[...document.querySelectorAll<HTMLElement>('.xterm-rows>div')];
    for(let rowIndex=Math.max(0,startRow-buffer.baseY);rowIndex<=buffer.cursorY;rowIndex++){
      const rendered=renderedRows[rowIndex];if(!rendered)continue;
      const walk=document.createTreeWalker(rendered,NodeFilter.SHOW_TEXT);let node:Node|null;
      while((node=walk.nextNode())){let offset=0;for(const character of node.textContent??''){const range=document.createRange();range.setStart(node,offset);offset+=character.length;range.setEnd(node,offset);const rect=range.getBoundingClientRect();glyphs.push({text:character,left:rect.left,width:rect.width,row:rowIndex});}}
    }
    const bufferRow=buffer.baseY+buffer.cursorY,line=buffer.getLine(bufferRow);
    // A prompt's path changes where input wraps. Inspect the whole typed span,
    // including rows scrolled upward while typing, rather than only the cursor row.
    const cells=Array.from({length:bufferRow-startRow+1},(_,offset)=>{
      const row=startRow+offset,line=buffer.getLine(row);
      return Array.from({length:term.cols},(_,column)=>({row,column,text:line?.getCell(column)?.getChars(),width:line?.getCell(column)?.getWidth()}));
    }).flat();
    return {cols:term.cols,rows:term.rows,cursorX:buffer.cursorX,cursorY:buffer.cursorY,bufferRow,cell:dimensions.cell,
      rowLeft:row?.getBoundingClientRect().left,cursorLeft:cursor?.getBoundingClientRect().left,text:line?.translateToString(true),
      cells,glyphs,
      colors:row?[...new Set([...row.querySelectorAll('span')].map(element=>getComputedStyle(element).color))]:[],
      font:row?getComputedStyle(row).fontFamily:'',screenWidth:document.querySelector('.xterm-screen')?.getBoundingClientRect().width};
  },startRow);
  for(const [name,width,wrapAfterText]of [['wide',1100,false],['narrow',430,false],['wide-again',1100,false],['wide-wrapped',1100,true]] as const){
    await page.setViewportSize({width,height:820});
    await page.waitForTimeout(350);
    const size=await page.evaluate(()=>({cols:(window as any).geometryTerminal.cols,rows:(window as any).geometryTerminal.rows}));
    const marker='WIDTH_'+name.replaceAll('-','_');
    await enter(`Write-Output ('WIDTH_'+'${name.replaceAll('-','_')}:'+ $Host.UI.RawUI.WindowSize.Width)`);
    await waitText(marker+':'+size.cols);
    await waitPrompt();
    assert.deepEqual({cols:resizeFrames.at(-1).cols,rows:resizeFrames.at(-1).rows},size);
    // One full row of trailing input forces the CJK cells above the cursor row,
    // independently of the machine's temporary directory and prompt length.
    const command="Write-Output 'AB中文CD'"+(wrapAfterText?' '.repeat(size.cols):'');
    const start=await page.evaluate(()=>{const buffer=(window as any).geometryTerminal.buffer.active;return {x:buffer.cursorX,y:buffer.cursorY,row:buffer.baseY+buffer.cursorY};});
    await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type(command,{delay:8});
    await page.waitForTimeout(250);
    const measured=await inspect(page,start.row);diagnostics.push({name,size,start,...measured});
    await page.screenshot({path:path.join(evidence,name+'.png'),fullPage:true});
    const expectedCursor=start.x+Array.from(command).reduce((sum,c)=>sum+(c==='中'||c==='文'?2:1),0);
    assert.equal(measured.cursorX,expectedCursor%measured.cols,'Logical cursor should follow the typed command');
    assert.match(measured.font,/Cascadia Mono|Consolas|monospace/);
    assert.equal(measured.cells.find((cell:any)=>cell.text==='中')?.width,2);
    assert.equal(measured.cells.find((cell:any)=>cell.text==='文')?.width,2);
    if(wrapAfterText)assert.ok(measured.cells.find((cell:any)=>cell.text==='中')!.row<measured.bufferRow,'Wrapped CJK input must be checked even when it is above the cursor row');
    assert.ok(typeof measured.rowLeft==='number'&&typeof measured.cursorLeft==='number','DOM cursor should be rendered');
    assert.ok(Math.abs(measured.cursorLeft!-measured.rowLeft!-measured.cursorX*measured.cell.width)<2,'DOM cursor must match xterm column geometry');
    const ascii=measured.glyphs.filter(glyph=>/^[A-Za-z0-9]$/.test(glyph.text));
    assert.ok(ascii.length>8);
    for(const glyph of ascii)assert.ok(Math.abs(glyph.width-measured.cell.width)<1,`ASCII glyph ${glyph.text} width ${glyph.width} differs from cell ${measured.cell.width}`);
    for(let index=1;index<measured.glyphs.length;index++)if(measured.glyphs[index].row===measured.glyphs[index-1].row)assert.ok(measured.glyphs[index].left+0.6>=measured.glyphs[index-1].left+measured.glyphs[index-1].width,'Adjacent glyphs must not overlap');
    await page.keyboard.press('Enter');await waitText('AB中文CD');await waitPrompt();
  }
  assert.deepEqual(errors,[]);assert.equal(violationCount,0,violations.slice(0,2).join('\n'));
  assert.ok((await text()).includes('AB中文CD'));
  assert.equal((await call('terminals.list',scope)).terminals.length,1);
  assert.equal(workbench.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n,0);
});
