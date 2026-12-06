import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

// Read-only official-document acquisition. No CLI/model/account operations.
const root=path.resolve('.scratch/claude-reference-20261109');
await fs.mkdir(path.join(root,'pages'),{recursive:true});
const indexResponse=await fetch('https://code.claude.com/docs/llms.txt',{signal:AbortSignal.timeout(45000)});
if(!indexResponse.ok)throw Error('Index HTTP '+indexResponse.status);
const index=await indexResponse.text();
await fs.writeFile(path.join(root,'llms.txt'),index);
const urls=[...new Set([...index.matchAll(/\]\((https:\/\/code\.claude\.com\/docs\/en\/[^)\s]+\.md)\)/g)].map(m=>m[1]))].sort();
const selected=urls.filter(u=>!u.includes('/whats-new/'));
const sources=[];let next=0;
await Promise.all(Array.from({length:6},async()=>{
 for(;;){const i=next++;if(i>=selected.length)break;const url=selected[i],name=new URL(url).pathname.replace('/docs/en/','').replaceAll('/','__');
  const file=path.join(root,'pages',name);
  try{
   const response=await fetch(url,{signal:AbortSignal.timeout(45000)});
   if(!response.ok)throw Error('HTTP '+response.status);
   const text=await response.text();
   if(!text.includes('\n# ')&&!text.startsWith('#')&&!text.startsWith('>'))throw Error('Not Markdown');
   await fs.writeFile(file,text);
   sources.push({url,final_url:response.url,file:'pages/'+name,bytes:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex'),fetched_at:new Date().toISOString(),status:'ok'});
  }catch(error){sources.push({url,file:'pages/'+name,status:'failed',error:error.message});}
 }
}));
sources.sort((a,b)=>a.url.localeCompare(b.url));
await fs.writeFile(path.join(root,'sources.json'),JSON.stringify({generated_at:new Date().toISOString(),index_url:'https://code.claude.com/docs/llms.txt',index_sha256:createHash('sha256').update(index).digest('hex'),index_unique_pages:urls.length,selected_pages:selected.length,sources},null,2)+'\n');
console.log(JSON.stringify({selected:selected.length,ok:sources.filter(x=>x.status==='ok').length,failed:sources.filter(x=>x.status!=='ok')}));
