import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {parsers} from 'prettier/plugins/typescript';
import {pathToFileURL} from 'node:url';

// Documentation extraction. --verify-runtime imports module exports only;
// no function, CLI process, model, login, or network transport is invoked.
const root=process.cwd(),base=path.join(root,'node_modules/@anthropic-ai/claude-agent-sdk');
const output=path.join(root,'docs/claude-native-reference');
const pkg=JSON.parse(await fs.readFile(path.join(base,'package.json'),'utf8'));
const manifest=new Map(),definitions=new Map(),files=new Map();
const sha=text=>createHash('sha256').update(text).digest('hex');
const tidy=text=>text.replace(/\/\*[\s\S]*?\*\//g,' ').replace(/(^|\n)\s*\/\/[^\n]*/g,' ').replace(/\s+/g,' ').trim();
function name(node){return node?.name??node?.value??(node?.type==='TSQualifiedName'?name(node.left)+'.'+name(node.right):node?.type==='MemberExpression'?name(node.object)+'.'+name(node.property):undefined);}
function source(mod,node){return {file:mod.file,line:node.loc.start.line,end_line:node.loc.end.line};}
function docsBefore(mod,node){
 let lo=0,hi=mod.ast.comments.length-1,at=-1;
 while(lo<=hi){const mid=(lo+hi)>>1;if(mod.ast.comments[mid].range[1]<=node.range[0]){at=mid;lo=mid+1;}else hi=mid-1;}
 const candidate=at>=0?mod.ast.comments[at]:undefined;
 const comment=candidate&&!mod.text.slice(candidate.range[1],node.range[0]).replace(/\b(export|declare|default|const|let|var)\b/g,'').trim()?candidate:undefined;
 return comment?.value??'';
}
async function load(file){
 if(files.has(file))return files.get(file);
 const text=await fs.readFile(path.join(base,file),'utf8'),ast=parsers.typescript.parse(text,{});
 const mod={file,text,ast,locals:new Map(),exports:[],star:[]};files.set(file,mod);
 for(const wrapper of ast.body){
  const node=wrapper.type==='ExportNamedDeclaration'?wrapper.declaration:wrapper;
  if(node?.id?.name)mod.locals.set(node.id.name,node);
  if(node?.type==='VariableDeclaration')for(const v of node.declarations)mod.locals.set(name(v.id),v);
  if(wrapper.type==='ExportNamedDeclaration'){
   if(node){const nodes=node.type==='VariableDeclaration'?node.declarations:[node];for(const n of nodes){const id=name(n.id);assert(id);mod.exports.push({name:id,local:id,type_only:['TSTypeAliasDeclaration','TSInterfaceDeclaration'].includes(n.type),node:n});}}
   else for(const spec of wrapper.specifiers)mod.exports.push({name:name(spec.exported),local:name(spec.local),from:wrapper.source?.value,type_only:/^\s*export\s+type\b/.test(mod.text.slice(...wrapper.range))||/^\s*type\s/.test(mod.text.slice(...spec.range)),node:spec});
  }else if(wrapper.type==='ExportAllDeclaration')mod.star.push({from:wrapper.source.value,type_only:/^\s*export\s+type\b/.test(mod.text.slice(...wrapper.range))});
 }
 return mod;
}
const target=(file,from)=>path.posix.normalize(path.posix.join(path.posix.dirname(file),from)).replace(/\.js$/,'.d.ts');
async function exported(file,trail=[]){
 if(manifest.has(file))return manifest.get(file);
 assert(!trail.includes(file),'Cyclic declaration export graph');
 const mod=await load(file),map=new Map();
 for(const e of mod.exports){
  if(e.from){const imported=await exported(target(file,e.from),[...trail,file]);assert(imported.has(e.local),'Missing reexport '+file+':'+e.local);map.set(e.name,{...imported.get(e.local),type_only:e.type_only||imported.get(e.local).type_only});}
  else {const node=mod.locals.get(e.local);assert(node,'Missing local export '+file+':'+e.local);const id=file+'#'+e.local;
   definitions.set(id,{id,name:e.local,module:file,node,source:source(mod,node),jsdoc:docsBefore(mod,node)});
   map.set(e.name,{definition:id,type_only:e.type_only||['TSTypeAliasDeclaration','TSInterfaceDeclaration'].includes(node.type)});
  }
 }
 for(const star of mod.star)for(const [n,e]of await exported(target(file,star.from),[...trail,file]))if(n!=='default'&&!map.has(n))map.set(n,{...e,type_only:star.type_only||e.type_only});
 manifest.set(file,map);return map;
}
const entrypoints=[];
for(const [entry,value]of Object.entries(pkg.exports)){
 const file=value.types.replace(/^\.\//,'');
 entrypoints.push({entry,file,runtime:value.default??null,exports:[...await exported(file)].map(([name,v])=>({name,...v})).sort((a,b)=>a.name.localeCompare(b.name))});
}
const memberTypes=new Set(['TSPropertySignature','TSMethodSignature','PropertyDefinition','MethodDefinition','TSAbstractMethodDefinition','TSAbstractPropertyDefinition','TSIndexSignature','TSCallSignatureDeclaration','TSConstructSignatureDeclaration']);
function shape(mod,node){
 if(!node)return '';
 if(node.type==='TSTypeAnnotation')return shape(mod,node.typeAnnotation);
 if(['TSTypeLiteral','TSInterfaceBody','ClassBody'].includes(node.type))return '{…}';
 if(['TSUnionType','TSIntersectionType'].includes(node.type))return node.types.map(n=>shape(mod,n)).join(node.type==='TSUnionType'?' | ':' & ');
 if(node.type==='TSArrayType')return shape(mod,node.elementType)+'[]';
 if(node.type==='TSTypeReference')return name(node.typeName)+(node.typeArguments?'<'+node.typeArguments.params.map(n=>shape(mod,n)).join(', ')+'>':'');
 if(node.type==='TSTypeOperator')return node.operator+' '+shape(mod,node.typeAnnotation);
 if(node.type==='TSParenthesizedType')return '('+shape(mod,node.typeAnnotation)+')';
 if(node.type==='TSFunctionType'||node.type==='TSConstructorType')return '('+node.params.map(p=>shape(mod,p)).join(', ')+') => '+shape(mod,node.returnType);
 if(node.type==='Identifier'&&node.typeAnnotation)return node.name+(node.optional?'?':'')+': '+shape(mod,node.typeAnnotation);
 if(node.type==='RestElement')return '...'+shape(mod,node.argument)+': '+shape(mod,node.typeAnnotation);
 const raw=tidy(mod.text.slice(...node.range));
 return raw.length>1800?raw.slice(0,1700)+' …（完整约束见来源行；字段在下表展开）':raw;
}
function signature(mod,node){
 const n=node.type==='VariableDeclarator'?node.id:node;
 if(node.type==='TSDeclareFunction')return name(node.id)+(node.typeParameters?tidy(mod.text.slice(...node.typeParameters.range)):'')+'('+node.params.map(p=>shape(mod,p)).join(', ')+'): '+shape(mod,node.returnType);
 if(memberTypes.has(n.type)){
  if(n.type==='TSMethodSignature'||n.value?.type==='FunctionExpression'||n.value?.type==='TSEmptyBodyFunctionExpression'){
   const f=n.value??n;
   return (n.static?'static ':'')+name(n.key)+(n.optional?'?':'')+(f.typeParameters?tidy(mod.text.slice(...f.typeParameters.range)):'')+'('+(f.params??[]).map(p=>shape(mod,p)).join(', ')+'): '+shape(mod,f.returnType);
  }
  if(n.type==='TSIndexSignature')return '['+n.parameters.map(p=>shape(mod,p)).join(', ')+']: '+shape(mod,n.typeAnnotation);
  if(n.type==='TSCallSignatureDeclaration'||n.type==='TSConstructSignatureDeclaration')return (n.type==='TSConstructSignatureDeclaration'?'new ':'')+'('+(n.params??[]).map(p=>shape(mod,p)).join(', ')+'): '+shape(mod,n.returnType);
  return (n.readonly?'readonly ':'')+name(n.key)+(n.optional?'?':'')+': '+shape(mod,n.typeAnnotation);
 }
 if(node.type==='ClassDeclaration')return 'class '+name(node.id)+(node.superClass?' extends '+name(node.superClass):'')+(node.implements?.length?' implements '+node.implements.map(v=>shape(mod,v)).join(', '):'');
 if(node.type==='TSInterfaceDeclaration')return 'interface '+name(node.id)+(node.extends?.length?' extends '+node.extends.map(v=>shape(mod,v)).join(', '):'');
 return (node.type==='VariableDeclarator'?'const ':'type ')+name(node.id)+' = '+shape(mod,node.typeAnnotation??node.id.typeAnnotation??node.init);
}
const category=n=>{
 if(/^(SDKControl|SDK.*Message|SDK.*Event)/.test(n))return '消息／控制类型；以判别字段选择分支';
 if(/Hook/.test(n)||n==='HOOK_EVENTS')return 'Hook 事件、输入输出或回调契约';
 if(/Mcp|MCP/.test(n))return 'MCP 连接、工具或服务定义';
 if(/Permission|CanUseTool|Sandbox/.test(n))return '权限／隔离策略';
 if(/SessionStore|SessionKey|SessionSummary/.test(n))return '会话持久化契约';
 if(/Session|Transcript|Fork/.test(n))return '会话读取、分支或恢复';
 if(/Query|Options|Startup|Spare|Prewarm/.test(n))return '运行器／初始化选项';
 if(/Input$|Output$|Schemas$/.test(n))return '原生工具输入／输出 schema';
 if(/bridge|Bridge|Credential|Remote|CodeSession/.test(n))return '远程接入／凭据与会话生命周期';
 if(/Usage|Limit|Cost|Token/.test(n))return '用量／限制信息';
 return '公开声明；具体约束按所列类型与源位置核对';
};
const notes={
 query:'创建消息异步流并控制 Agent 运行；本地入口会启动 CLI。',
 startup:'先完成初始化、配置与恢复，后续再提交 prompt。',
 prewarm:'提前准备无会话进程；不等于恢复某个旧会话。',
 tool:'定义 SDK 托管的 MCP 工具及输入校验。',
 createSdkMcpServer:'创建内嵌 MCP server；工具仍受权限处理。',
 forkSession:'独立函数复制并重映射历史；Options 同名字段是启动时分支开关。',
 getSessionMessages:'读取有效消息链；不保证返回压缩前原始记录。',
 listSessions:'列出指定工作目录的会话摘要。',getSessionInfo:'读取单个会话元信息。',
 listSubagents:'枚举会话保存的子 Agent 标识。',getSubagentMessages:'读取子 Agent 的原生记录。',
 renameSession:'更新会话标题。',tagSession:'设置或清除会话标签。',deleteSession:'删除持久化会话，不是停止任务。',
 resolveSettings:'按原生来源与优先级解析设置。',filterEscalatingDefaultMode:'过滤可能提升默认权限的设置。',
 importSessionToStore:'把磁盘会话导入外部存储。',foldSessionSummary:'根据新增记录更新摘要，不代替原历史。',
 getSseLastSequenceNum:'取得已交付的 SSE 同步位置。',getSseDropCounts:'读取传输丢弃统计。',
 getCcrEvent:'访问消息对应的 CCR 事件。',suspendSseStream:'暂停 SSE 接收。',resumeSseStream:'恢复 SSE 接收。',
 attachBridgeSession:'接入远程会话的工作端传输。',createCodeSession:'创建远程 Code 会话。',
 fetchRemoteCredentials:'取得远程会话短期凭据。',extractFromBunfs:'解析 Bun 嵌入文件的执行路径。',
 interrupt:'中断当前轮；回执不等于所有操作已经结束。',close:'关闭运行器及其资源。',
 streamInput:'持续输入消息，需关联 UUID 与接收回执。',setPermissionMode:'切换原生权限模式并等待确认。',
 setModel:'修改后续调用的模型。',setMaxThinkingTokens:'调整后续思考 token 限制。',
 rewindFiles:'只回退受跟踪文件，不回退对话。',seedReadState:'用路径和 mtime 恢复读缓存条目。',
 setMcpServers:'配置动态 MCP 集合；不删除所有插件 server。',reconnectMcpServer:'按名称重连 MCP。',
 toggleMcpServer:'启停 MCP server。',mcpServerStatus:'读取 MCP 连接状态。',
 getContextUsage:'查询上下文占用；full 与 summary 成本不同。',
 supportedCommands:'列当前命令。',supportedModels:'列当前可用模型。',supportedAgents:'列可用 Agent。',
 accountInfo:'读取运行身份信息。',reinitialize:'重新初始化可变配置。',readFile:'按会话读取权限读文件。',
 reloadPlugins:'刷新插件，可能影响工具集与缓存。',reloadSkills:'刷新 skills。',reloadOutputStyles:'刷新输出样式。',
 readMcpResource:'读取 MCP Apps 资源。',backgroundTasks:'查询背景任务。',applyFlagSettings:'更新启动参数层设置。',
 updateSettings:'更新指定作用域设置。',canUseTool:'工具授权回调。',abortController:'取消控制。',
 resume:'要恢复的原生会话 ID。',resumeSessionAt:'保留到指定 chain UUID（含目标）；用于 headless 恢复。',
 resumeDropsTurn:'声明要丢弃的用户轮 UUID；混入其它输入时拒绝。',
 sessionId:'指定 UUID；计划值不是已创建成功的证据。',continue:'恢复当前目录最近会话。',
 cwd:'运行目录，影响项目配置和历史定位。',env:'CLI 环境；凭据不得输出到日志。',
 mcpServers:'本次 MCP 配置。',strictMcpConfig:'限制本次 MCP 来源。',settingSources:'选择用户／项目等设置来源。',
 permissionMode:'初始原生权限模式。',allowDangerouslySkipPermissions:'允许之后切换 bypass，并非已启用 bypass。',
 allowedTools:'自动许可规则。',disallowedTools:'工具禁止规则。',tools:'本次工具集合。',
 model:'模型名或别名。',effort:'思考强度。',thinking:'思考模式。',maxTurns:'轮数上限。',
 maxBudgetUsd:'预算限制。',systemPrompt:'系统提示配置。',persistSession:'是否持久保存会话。',
 sessionStore:'外部持久化适配器；load 返回完整有序记录。',sessionStoreFlush:'外部存储刷写时机。',
 hooks:'Hook 回调定义。',includePartialMessages:'包含增量输出，不等于最终完成。',
 enableFileCheckpointing:'启用文件检查点。',spawnClaudeCodeProcess:'自定义进程传输。',
 pathToClaudeCodeExecutable:'显式指定 CLI。',stderr:'接收 CLI 诊断，可能包含私密内容。',
 onElicitation:'处理 MCP 信息收集请求。',onUserDialog:'处理用户交互。',
 append:'按序保存原生记录。',load:'读取完整历史，不仅是 UI 可见消息。',
 listSubkeys:'列附属记录。',listSessionSummaries:'列预计算摘要。',delete:'删除存储项。',
 isConnected:'查询传输状态，不代表模型完成。',getSequenceNum:'读取事件序号。',getEpoch:'读取工作端 epoch。',
 reconnectTransport:'换新凭据并接续传输。',waitForReady:'等待初始化。',send:'提交运行器输入。',
};
function stability(text,n){
 const f=[];if(/@alpha/.test(text))f.push('alpha');if(/@deprecated/.test(text))f.push('deprecated');
 if(/EXPERIMENTAL|experimental|unstable/.test(text+' '+n))f.push('experimental');
 if(!f.length)f.push('声明导出（不额外保证 wire 稳定）');return f.join('；');
}
function members(mod,node,basePath='',seen=new Set()){
 const result=[];
 function visit(n,p){
  if(!n||typeof n!=='object')return;
  if(Array.isArray(n)){n.forEach(v=>visit(v,p));return;}
  if(memberTypes.has(n.type)){
   if(['private','protected'].includes(n.accessibility)||n.key?.type==='PrivateIdentifier')return;
   const key=name(n.key)??(n.type==='TSIndexSignature'?'[index]':n.type==='TSConstructSignatureDeclaration'?'new':'[call]');
   const at=p?p+'.'+key:key;
   if(!seen.has(n.range[0])){seen.add(n.range[0]);result.push({path:at,name:key,signature:signature(mod,n),source:source(mod,n),stability:stability(docsBefore(mod,n),key),description:notes[key]??'类型字段／方法；按签名使用'});}
   if(n.typeAnnotation)visit(n.typeAnnotation,at);
   if(n.returnType)visit(n.returnType,at+'.return');
   if(n.params)for(const v of n.params)visit(v.typeAnnotation,at+'.parameter.'+name(v));
   if(n.value){visit(n.value.returnType,at+'.return');for(const v of n.value.params??[])visit(v.typeAnnotation,at+'.parameter.'+name(v));}
   return;
  }
  if(n.type==='TSUnionType'){n.types.forEach((v,i)=>visit(v,p+'<union:'+i+'>'));return;}
  if(n.type==='TSIntersectionType'){n.types.forEach((v,i)=>visit(v,p+'<intersection:'+i+'>'));return;}
  if(n.type==='TSArrayType'){visit(n.elementType,p+'[]');return;}
  if(n.type==='TSTypeReference'&&n.typeArguments){n.typeArguments.params.forEach((v,i)=>visit(v,p+'<arg:'+i+'>'));return;}
  if(n.type==='TSFunctionType'||n.type==='TSDeclareFunction'){for(const v of n.params)visit(v.typeAnnotation,p+'.parameter.'+name(v));visit(n.returnType,p+'.return');return;}
  for(const [k,v]of Object.entries(n))if(!['loc','range','parent','comments','tokens','id','key','typeName'].includes(k)&&typeof v==='object'){
   if(Array.isArray(v))v.forEach(x=>visit(x,p));else visit(v,p);
  }
 }
 visit(node,basePath);return result;
}
function refs(node){
 const found=new Set();
 function walk(n){if(!n||typeof n!=='object')return;if(Array.isArray(n)){n.forEach(walk);return;}
  if(n.type==='TSTypeReference')found.add(name(n.typeName));if(n.type==='TSTypeQuery')found.add(name(n.exprName));
  for(const [k,v]of Object.entries(n))if(!['loc','range','comments','tokens','parent'].includes(k)&&typeof v==='object')walk(v);
 }walk(node);return [...found].filter(Boolean);
}
const dependencies=new Map();let queue=[...definitions.values()];
while(queue.length){const item=queue.shift(),mod=await load(item.module);for(const ref of refs(item.node)){const id=item.module+'#'+ref;if(definitions.has(id)||dependencies.has(id)||!mod.locals.has(ref))continue;
 const node=mod.locals.get(ref),dep={id,name:ref,module:item.module,node,source:source(mod,node),jsdoc:docsBefore(mod,node)};
 dependencies.set(id,dep);queue.push(dep);
}}
const detailed=[...definitions.values(),...dependencies.values()].map(item=>{
 const mod=files.get(item.module),node=item.node;
 const exposure=entrypoints.flatMap(e=>e.exports.filter(v=>v.definition===item.id).map(v=>({entry:e.entry,name:v.name,type_only:v.type_only})));
 return {id:item.id,name:item.name,module:item.module,kind:node.type,source:item.source,signature:signature(mod,node),description:notes[item.name]??category(item.name),stability:stability(item.jsdoc,item.name),exported:exposure.length>0,entrypoints:exposure,members:members(mod,node),union_variants:node.typeAnnotation?.type==='TSUnionType'?node.typeAnnotation.types.map(n=>shape(mod,n)):undefined};
}).sort((a,b)=>a.module.localeCompare(b.module)||a.name.localeCompare(b.name));
const uniq=new Set();for(const d of detailed){assert(!uniq.has(d.id));uniq.add(d.id);const m=new Set();for(const p of d.members){const k=p.source.file+':'+p.source.line+':'+p.path;assert(!m.has(k),'duplicate member '+k);m.add(k);}}
const web=await fs.readFile(path.join(root,'.scratch/claude-reference-20261109/pages/agent-sdk__typescript.md'),'utf8').catch(()=>null);
const options=detailed.find(x=>x.id==='sdk.d.ts#Options'),query=detailed.find(x=>x.id==='sdk.d.ts#Query');
const officialOptions=web?[...web.slice(web.indexOf('### '+String.fromCharCode(96)+'Options'+String.fromCharCode(96)),web.indexOf('### '+String.fromCharCode(96)+'Query'+String.fromCharCode(96))).matchAll(/^\|\s*\x60([A-Za-z_$][\w$]*)\x60\s*\|/gm)].map(m=>m[1]):[];
const localOptions=options.members.filter(m=>!/[.<[]/.test(m.path)).map(m=>m.name);
const publicQuerySection=web?.slice(web.indexOf('interface Query extends'),web.indexOf('#### Methods',web.indexOf('interface Query extends')));
const officialQueryMethods=publicQuerySection?[...publicQuerySection.matchAll(/^\s{2}([A-Za-z_$][\w$]*)\s*\(/gm)].map(m=>m[1]):[];
const localQueryMethods=query.members.filter(m=>!/[.<[]/.test(m.path)).map(m=>m.name);
const docsDiff={options:{official:[...new Set(officialOptions)],only_in_docs:officialOptions.filter(n=>!localOptions.includes(n)),only_in_package:localOptions.filter(n=>!officialOptions.includes(n))},
 query:{official:[...new Set(officialQueryMethods)],only_in_docs:officialQueryMethods.filter(n=>!localQueryMethods.includes(n)),only_in_package:localQueryMethods.filter(n=>!officialQueryMethods.includes(n))}};
let runtimeVerification=null;
if(process.argv.includes('--verify-runtime')){
 runtimeVerification=[];
 for(const entry of entrypoints.filter(e=>e.runtime)){
  const actual=Object.keys(await import(pathToFileURL(path.join(base,entry.runtime)).href)).sort();
  const declared=entry.exports.filter(x=>!x.type_only).map(x=>x.name).sort();
  const missing=declared.filter(x=>!actual.includes(x));assert.equal(missing.length,0,'Declared value absent from runtime '+entry.entry);
  runtimeVerification.push({entry:entry.entry,actual,declared,missing,untyped_runtime:actual.filter(x=>!declared.includes(x))});
 }
}
const inventory={schema_version:1,checked_date:'2026-11-09',package:pkg.name,version:pkg.version,parser:'prettier/plugins/typescript ESTree AST',
 source_files:[...files.values()].map(m=>({file:m.file,sha256:sha(m.text),bytes:Buffer.byteLength(m.text)})).sort((a,b)=>a.file.localeCompare(b.file)),entrypoints,
 counts:{entrypoints:entrypoints.length,unique_exported_definitions:definitions.size,referenced_shape_dependencies:dependencies.size,export_entries:entrypoints.reduce((n,e)=>n+e.exports.length,0),public_member_declarations:detailed.filter(x=>x.exported).reduce((n,x)=>n+x.members.length,0),options_top_level:options.members.filter(m=>!/[.<[]/.test(m.path)).length,query_top_level:query.members.filter(m=>!/[.<[]/.test(m.path)).length},
 documentation_check:{official_url:'https://code.claude.com/docs/en/agent-sdk/typescript',snapshot_found:!!web,snapshot_sha256:web?sha(web):null,differences:docsDiff},
 runtime_verification:runtimeVerification,definitions:detailed};
await fs.mkdir(output,{recursive:true});
await fs.writeFile(path.join(output,'sdk-inventory.json'),JSON.stringify(inventory,null,2)+'\n');
const tick=String.fromCharCode(96),code=s=>tick+s+tick;
const esc=s=>String(s).replaceAll('|','\\|').replaceAll('\n',' ').replaceAll(tick,'&#96;');
const anchor=id=>'sdk-'+id.replace(/[^A-Za-z0-9_-]/g,'-').toLowerCase()+'-'+sha(id).slice(0,8);
const link=s=>'['+code(s.file+':'+s.line)+'](../../node_modules/@anthropic-ai/claude-agent-sdk/'+s.file+'#L'+s.line+')';
let md='# Claude Agent SDK TypeScript：完整声明索引\n\n';
md+='基准：'+code(pkg.name+'@'+pkg.version)+'，核对日期 2026-11-09。由 '+code('scripts/claude-reference-sdk.mjs')+' 解析发行包声明生成；没有启动 CLI、调用模型或读取账号。返回[SDK 使用指南](SDK.md)。\n\n';
md+='此表覆盖 package.json 的全部导出入口；类型不是 CLI 命令，控制类型不等于稳定 wire 协议。重复导出指向一个定义，别名不重复展开。'+code('{…}')+' 表示字段表展开；未展开第三方依赖、标准库和私有类成员。本包非导出依赖列为“形状依赖”，不是公共调用入口。\n\n';
md+='## 覆盖计数\n\n| 项目 | 数量 |\n| --- | ---: |\n'+Object.entries(inventory.counts).map(([k,v])=>'| '+k+' | '+v+' |').join('\n')+'\n\n';
md+='## 官方页面与固定发行包差异\n\n页面核对范围是 Options 表和 Query 示例接口，不把示例未列出等同于 API 不存在；本包全部声明仍在下表。\n\n';
for(const [group,diff]of Object.entries(docsDiff))md+='- '+group+'：仅页面列出 '+(diff.only_in_docs.map(code).join('、')||'无')+'；仅固定包列出 '+(diff.only_in_package.map(code).join('、')||'无')+'。\n';
md+='\n';
md+='## 运行文件导出核对\n\n';
if(runtimeVerification){
 md+='只读导入模块并枚举 Object.keys，未调用任何函数。未声明的额外导出仅作为版本观察，不把它们当作公开／稳定接口。\n\n| 入口 | 运行导出数 | 有类型值导出数 | 声明有而运行无 | 运行有而声明无 |\n| --- | ---: | ---: | --- | --- |\n';
 md+=runtimeVerification.map(v=>'| '+code(v.entry)+' | '+v.actual.length+' | '+v.declared.length+' | '+(v.missing.map(code).join('、')||'无')+' | '+(v.untyped_runtime.map(code).join('、')||'无')+' |').join('\n')+'\n\n';
}else md+='本次未执行运行入口核对。使用 --verify-runtime 显式复核；不能据类型表推测所有内部运行导出。\n\n';
md+='## 入口与去重映射\n\n';
for(const e of entrypoints){
 md+='### '+code(e.entry)+'\n\n类型文件 '+code(e.file)+'；运行文件 '+(e.runtime?code(e.runtime):'无（仅类型入口）')+'。\n\n';
 if(e.entry==='./core')md+='/core 的 export type * 不会把未显式导出的运行时函数变成可调用 API；“仅类型”与“值”必须区分。\n\n';
 md+='| 导出名 | 可用形式 | 规范定义 |\n| --- | --- | --- |\n'+e.exports.map(x=>'| '+code(x.name)+' | '+(x.type_only?'仅类型':'值／运行时')+' | ['+x.definition+'](#'+anchor(x.definition)+') |').join('\n')+'\n\n';
}
for(const exportedFlag of [true,false]){
 md+='## '+(exportedFlag?'公共导出定义':'本包形状依赖（非导出，禁止当作公共 API）')+'\n\n';
 for(const d of detailed.filter(x=>x.exported===exportedFlag)){
  md+='<a id="'+anchor(d.id)+'"></a>\n\n### '+code(d.id)+'\n\n'+d.description+'。'+d.stability+'。来源：'+link(d.source)+'。\n\n';
  md+=tick.repeat(3)+'ts\n'+d.signature+'\n'+tick.repeat(3)+'\n\n';
  if(d.union_variants)md+='联合分支：'+d.union_variants.map(v=>code(v)).join('、')+'。\n\n';
  if(d.members.length){md+='| 字段／方法路径 | 签名／类型 | 用途／约束入口 | 来源 |\n| --- | --- | --- | --- |\n';
   md+=d.members.map(m=>'| '+code(esc(m.path))+' | '+code(esc(m.signature))+' | '+esc(m.description)+(m.stability.startsWith('声明')?'':'；'+m.stability)+' | '+link(m.source)+' |').join('\n')+'\n\n';}
 }
}
await fs.writeFile(path.join(output,'SDK-INVENTORY.md'),md);
console.log(JSON.stringify({generated:['SDK-INVENTORY.md','sdk-inventory.json'],...inventory.counts,markdown_bytes:Buffer.byteLength(md),web_snapshot:!!web}));
