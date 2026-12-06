import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {readLocalModelCatalog,codexModels,modelCatalogSchema} from '../packages/agent-host/src/model-catalog.ts';

for(const mode of ['paged','repeat','invalid','failed-page','overflow'])test('Codex model listing follows the official cursor protocol: '+mode,async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-model-pages-'));const script=path.join(root,'cli.mjs'),log=path.join(root,'rpc.jsonl');
 t.after(async()=>{assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-model-pages-'));await fs.rm(root,{recursive:true,force:true});});
 await fs.writeFile(script,`import fs from 'node:fs';import{createInterface}from'node:readline';
const send=m=>console.log(JSON.stringify(m));const mode=${JSON.stringify(mode)};let pages=0;
for await(const line of createInterface({input:process.stdin})){
 const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(m)+'\\n');if(!m.id)continue;
 if(m.method==='initialize')send({id:m.id,result:{}});
 else if(m.method==='config/read')send({id:m.id,result:{config:{model:'fixture-a'}}});
 else if(m.method==='model/list'){
 pages++;
 if(mode==='failed-page'&&pages===2){send({id:m.id,error:{code:-1,message:'private'}});continue;}
 const data=mode==='overflow'?Array.from({length:250},(_,i)=>({model:'m'+pages+'-'+i})): [{model:pages===1?'fixture-a':'fixture-b',displayName:pages===1?'Fixture A':'Fixture B',description:'Official description '+pages,supportedReasoningEfforts:[{reasoningEffort:'high'}]}];
 send({id:m.id,result:{data,nextCursor:mode==='invalid'?42:mode==='overflow'?'page-'+pages:mode==='repeat'?'next':pages===1?'next':null}});
 } else throw Error('unexpected method '+m.method);
}
`);
 const result=await readLocalModelCatalog({provider:'codex',node_id:'local',executable:process.execPath,executable_args:[script],web_search:'disabled',environment_keys:[]});
 const requests=(await fs.readFile(log,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
 assert.ok(requests.every(m=>['initialize','initialized','config/read','model/list'].includes(m.method)));
 if(mode==='paged') {
  assert.deepEqual(result.models.map(m=>m.id),['fixture-a','fixture-b']);assert.equal(result.models[1].description,'Official description 2');
  assert.equal(requests.filter(m=>m.method==='model/list')[1].params.cursor,'next');modelCatalogSchema.parse(result);
 } else {
  assert.deepEqual(result.models,[],'an incomplete first page must not replace the last complete cached catalog');
  assert.equal(result.reason,mode==='failed-page'?'MODEL_CATALOG_REJECTED':mode==='overflow'?'MODEL_CATALOG_LIMIT':'MODEL_CATALOG_INVALID');
 }
});

test('Codex catalog safely ignores malformed items and does not silently truncate oversized responses',()=>{
 const catalog=codexModels({data:[null,{model:'a',description:'Useful detail'}]},{});assert.equal(catalog.models.length,1);assert.equal(catalog.models[0].description,'Useful detail');
 assert.equal(codexModels({data:Array.from({length:501},(_,i)=>({model:'m'+i}))},{}).reason,'MODEL_CATALOG_LIMIT');
});
