// Documentation capture only: every invocation is --help, --version or schema generation.
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile), executable=process.argv[2], destination=path.resolve(process.argv[3]??'.scratch/codex-native-archive-20261113');
if(!executable||!path.isAbsolute(executable))throw Error('Pass the absolute Codex binary path.');
await fs.mkdir(destination,{recursive:true});
for(const [kind,args] of [['schema-stable',['generate-json-schema']],['schema-all',['generate-json-schema','--experimental']],['types',['generate-ts','--experimental']]])
 await run(executable,['app-server',...args,'--out',path.join(destination,kind)],{windowsHide:true,maxBuffer:2e6,timeout:60000});
const seen=new Set(),commands=[];
async function inspect(parts){
 const key=parts.join(' ');if(seen.has(key))return;seen.add(key);
 const {stdout}=await run(executable,[...parts,'--help'],{windowsHide:true,maxBuffer:2e6,timeout:10000});
 const children=[];
 const section=stdout.match(/(?:^|\n)Commands:\n([\s\S]*?)(?=\n[A-Z][^\n]*:|$)/)?.[1]??'';
 for(const line of section.split('\n')){const match=line.match(/^  ([a-z][a-z0-9-]*)\s{2,}(.*)/);if(match&&match[1]!=='help')children.push({name:match[1],summary:match[2]});}
 const flags=[...new Set([...stdout.matchAll(/(?:^|\n)\s{2,}(?:-[A-Za-z], )?(--[a-z][a-z0-9-]*)/g)].map(match=>match[1]))];
 commands.push({command:'codex'+(key?' '+key:''),args:parts,usage:stdout.match(/Usage:\s*([^\n]+(?:\n\s+codex[^\n]+)*)/)?.[1]??'',flags,children});
 await fs.mkdir(path.join(destination,'cli-help'),{recursive:true});
 await fs.writeFile(path.join(destination,'cli-help',(key.replaceAll(' ','__')||'root')+'.txt'),stdout);
 for(const child of children)await inspect([...parts,child.name]);
}
await inspect([]);
await fs.writeFile(path.join(destination,'cli-inventory.json'),JSON.stringify({version:(await run(executable,['--version'],{windowsHide:true})).stdout.trim(),count:commands.length,commands},null,2));
console.log(JSON.stringify({destination,commands:commands.length}));
