// Rebuild the documentation ledger from versioned, offline public artifacts.
// This script never starts an Agent or reads user configuration/credentials.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = process.cwd();
const input = path.resolve(process.argv[2] ?? '.scratch/codex-native-archive-20261113');
const output = path.resolve('docs/codex-native-reference');
const hash = value => createHash('sha256').update(value).digest('hex');
const read = async name => JSON.parse(await fs.readFile(path.join(input,name),'utf8'));
const kinds = ['ClientRequest','ClientNotification','ServerRequest','ServerNotification'];
const directions = {ClientRequest:'host_to_codex_request',ClientNotification:'host_to_codex_notification',ServerRequest:'codex_to_host_request',ServerNotification:'codex_to_host_notification'};
const methodsOf = schema => (schema.oneOf ?? schema.anyOf ?? []).map(row => ({method:row.properties?.method?.enum?.[0],row})).filter(row=>row.method);
const implementation = new Set(['initialize','initialized','thread/start','thread/resume','thread/fork','thread/read','thread/settings/update','thread/compact/start','turn/start','turn/steer','turn/interrupt','model/list','collaborationMode/list','config/read','configRequirements/read','account/read','account/rateLimits/read',
  'item/tool/call','item/tool/requestUserInput','item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval','currentTime/read','mcpServer/elicitation/request','permissionProfile/list','mcpServerStatus/list','config/mcpServer/reload','mcpServer/startupStatus/updated','mcpServer/oauth/login','mcpServer/oauthLogin/completed','item/plan/delta',
  'thread/goal/set','thread/goal/get','thread/goal/clear','thread/goal/updated','thread/goal/cleared','thread/inject_items','thread/unsubscribe',
  'thread/started','thread/name/updated','thread/settings/updated','thread/tokenUsage/updated','turn/started','turn/completed','item/started','item/completed','item/agentMessage/delta','serverRequest/resolved','account/updated','account/rateLimits/updated','model/rerouted','thread/compacted']);
const probeOnly = new Set();
const relevantGaps = new Set(['thread/settings/update','turn/settings/update','thread/unsubscribe','thread/loaded/list','thread/turns/list','thread/items/list','thread/items/read','thread/revert','thread/status/changed','thread/closed','modelProvider/capabilities/read','permissionProfile/list','mcpServerStatus/list','config/mcpServer/reload','mcpServer/oauth/login','mcpServer/resource/read','mcpServer/tool/call','mcpServer/elicitation/request','item/permissions/requestApproval','account/chatgptAuthTokens/refresh','thread/goal/updated','thread/goal/cleared','turn/plan/updated','item/plan/delta','item/reasoning/summaryTextDelta','item/reasoning/summaryPartAdded','item/reasoning/textDelta','error','warning','configWarning','deprecationNotice','modelProvider/authRecoveryStarted','modelProvider/authRecoveryCompleted','mcpServer/oauthLogin/completed','mcpServer/startupStatus/updated']);
const lifecycleAlternatives = new Set(['thread/archive','thread/delete','thread/unarchive','thread/name/set','thread/queue/add','thread/queue/list','thread/queue/update','thread/queue/delete','thread/queue/reorder','thread/queue/start','thread/archived','thread/deleted','thread/unarchived','thread/queue/changed']);
const categoryDecisions = {
 connection_lifecycle:{priority:'P0',product_relation:'当前主链路',decision:'核对握手、消息归属、子进程拥有与退出；server/diagnostics作为诊断增益评估，不为连接添加新前置限制。',pending:'冷启动/复用/断线与进程退出验收'},
 conversation_execution:{priority:'P0',product_relation:'当前主链路及其原生替代',decision:'现有聊天、续聊、分支、停止、输出和历史读取必须逐项复盘；独立队列、持久附件管理及原生删除/回滚先比对本地产品语义，不能等同本地记录操作。',pending:'原生interrupt贯通、恢复响应减负、实时设置、上下文与输出归属、远端耐久恢复'},
 permissions_approval:{priority:'P0',product_relation:'当前执行授权边界',decision:'原审批实现及新permissions请求需核对实际请求范围、返回子集和期限；原生permissionProfile目录可替代硬编码，但不可默认扩大grant。',pending:'新permissions request、permissionProfile及不同版决定集合'},
 interactive_requests:{priority:'P0',product_relation:'当前MCP/问题交互承诺',decision:'覆盖用户问题、form/url elicitation、取消和serverRequest/resolved；相同UI可复用，原请求身份与迟到结果必须分别核实。',pending:'MCP请求端到端、浏览器完成回执、取消/恢复'},
 configuration_models:{priority:'P1',product_relation:'当前配置和模型选择',decision:'完整分页目录、描述、推理选项、requirements和配置层级应准确反映。配置写API不必取代现有profile文件管理，但不能遗漏native有效配置变化。',pending:'共享schema探测、项目/managed配置指纹、常驻metadata与运行中model/effort'},
 authentication_account:{priority:'P1',product_relation:'账号诊断/额度为现有能力；账号管理为可选表面',decision:'account/read/rateLimits与外部token刷新核对生命周期；登录切换、Bedrock/GCP配置、消费重置额度及发邮件属于显式用户账号动作，复盘记录但本目标不自动执行或顺带新增产品按钮。',pending:'账号metadata复用、声明能力与token刷新职责核实；非账号动作不触发认证变更'},
 goals:{priority:'P1',product_relation:'现有持续执行功能的原生优化',decision:'必须核实native set/get/clear与自主轮次、目标终态、Host grant和恢复合同。只检测字段不等于已迁移；当前Crossnode目标控制不能静默替换。',pending:'原生goal元数据、原生持续执行与暂停/重启/核对'},
 mcp:{priority:'P1',product_relation:'现有第三方MCP及项目工具',decision:'诊断、重连、OAuth及elicitation相关路径应复盘。资源/tool直接RPC是可复用接入能力，不自动把Crossnode执行端工具改成云端执行。',pending:'MCP状态/定向重连/缓存/取消与工具目录生命周期'},
 skills_plugins_apps:{priority:'P2',product_relation:'既有扩展需兼容；原生商店管理可选',decision:'核对既有native技能/钩子/插件加载与权限、工具schema、刷新。安装、分享、远端商店管理属于新产品操作，不因清单存在就自动启用或改用户配置。',pending:'原生配置保真、工具schema曝光、可选目录和变更通知'},
 execution_files:{priority:'P2',product_relation:'项目执行已有本地工具边界',decision:'Crossnode文件/命令/浏览器工具继续在选定执行节点授权。原生fs、process、command直调可服务终端产品，但不能用更高权限通路绕过现有tools。',pending:'本地替代与native执行语义、输出/图片/后台任务、确需复用的API'},
 environment_transport:{priority:'P2',product_relation:'现有CNS/SSH连接；官方remote-control为可选替代',decision:'本目标核对本地/云端运行与Windows准备。官方remoteControl和environment管理不自动替换CNS节点注册、认证和恢复；需要明确迁移收益与验收。',pending:'平台实际支持、SSH恢复和可选native远程运行比较'},
 project_organization:{priority:'P3',product_relation:'Crossnode已有独立项目/分支目录',decision:'将所有原生project/section方法归档并核对身份；本轮不把两个产品的项目数据库自动同步，也不添加重复项目管理入口。',pending:'无实现承诺；已有会话/项目标识交叉影响仍须测试'},
 realtime:{priority:'P3',product_relation:'当前无音频/Realtime产品承诺',decision:'完整归档原生Realtime方法/通知；音频输入输出、SDP和voice等属于新产品表面，不为编码会话兼容任务新增。',pending:'仅记录公开接口与边界，不标为已支持'},
 diagnostics_misc:{priority:'P2',product_relation:'部分为现有诊断，部分为独立功能',decision:'原生错误、warning、弃用和currentTime如影响当前调用应正确处理；反馈上传、实验mock与独立服务不作为实现清单强行启用。',pending:'准确失败原因、敏感内容过滤、版本弃用提示、显式主机请求'},
};
function category(method) {
  if(method==='initialize'||method==='initialized'||method==='server/diagnostics')return 'connection_lifecycle';
  if(method.includes('requestApproval')||method.endsWith('Approval')||method.startsWith('permissionProfile/'))return 'permissions_approval';
  if(/requestUserInput|elicitation|serverRequest\/resolved/.test(method))return 'interactive_requests';
  if(method.startsWith('account')||method.startsWith('attestation/')||method.startsWith('userVerification/'))return 'authentication_account';
  if(method.startsWith('thread/goal'))return 'goals';
  if(method.startsWith('thread/realtime/'))return 'realtime';
  if(method.startsWith('thread/')||method.startsWith('turn/')||method.startsWith('item/'))return 'conversation_execution';
  if(method.startsWith('mcp'))return 'mcp';
  if(/^(config|externalAgentConfig|experimentalFeature|model)/.test(method))return 'configuration_models';
  if(/^(skills|hooks|plugin|marketplace|app\/)/.test(method))return 'skills_plugins_apps';
  if(/^(fs\/|command\/|process\/|fuzzyFileSearch)/.test(method))return 'execution_files';
  if(/^(remoteControl|environment|windows)/.test(method))return 'environment_transport';
  if(/^(project|threadSection)/.test(method))return 'project_organization';
  return 'diagnostics_misc';
}
function coverage(kind,method) {
  if(implementation.has(method))return {status:'implemented_needs_current_validation',disposition:'review_existing_contract',reason:'现有适配代码有显式调用或处理；具体版本、语义及现场验收须由覆盖报告证明。'};
  if(probeOnly.has(method))return {status:'capability_probe_only',disposition:'review_product_integration_gap',reason:'当前能力探测涉及原生goal元数据，但未据此证明目标执行控制已接入。'};
  if(relevantGaps.has(method))return {status:'not_fully_integrated',disposition:'review_product_integration_gap',reason:'与已有会话、设置、工具或恢复产品能力相关；须核对原生替代、现有映射和缺口。'};
  if(lifecycleAlternatives.has(method))return {status:'local_product_alternative',disposition:'review_native_local_boundary',reason:'Crossnode已有本地归档、命名或队列产品流程；不能直接把远端破坏性/自动执行方法等同本地操作。'};
  if(kind==='ServerRequest')return {status:'not_integrated',disposition:'review_host_request_obligation',reason:'当前请求处理器未显式实现；核对是否声明/需要该能力，保持准确拒绝而非伪造回执。'};
  if(kind==='ServerNotification')return {status:'generic_event_or_unhandled',disposition:'review_notification_projection',reason:'可能经通用事件存储到达；通用持久化不等同特定语义、UI与恢复支持。'};
  return {status:'not_integrated',disposition:'optional_product_surface',reason:'已列入复盘；对应Codex独立管理/产品表面，未发现当前Crossnode显式调用。先判定是否能改进已有能力，不为清单强加新产品功能。'};
}
async function files(directory) {const out=[];for(const entry of await fs.readdir(directory,{withFileTypes:true})){const p=path.join(directory,entry.name);if(entry.isDirectory()){if(!['assets','node_modules','target'].includes(entry.name))out.push(...await files(p));}else if(/\.[cm]?[jt]sx?$/.test(entry.name))out.push(p);}return out;}
const sourceFiles=(await Promise.all(['packages/agent-host/src','packages/coordinator/src','packages/workbench/src'].map(files))).flat();
const tests=await files('tests');
const content=await Promise.all([...sourceFiles,...tests].map(async file=>({file:file.replaceAll('\\','/'),text:await fs.readFile(file,'utf8')})));
const refs=(method,test)=>content.filter(item=>item.file.startsWith('tests/')===test).flatMap(item=>{
 const quote="'"+method+"'",double='"'+method+'"';const lines=item.text.split(/\r?\n/);return lines.flatMap((line,index)=>line.includes(quote)||line.includes(double)?[{file:item.file,line:index+1}]:[]);
});
const entries=[],schemas=[];
for(const kind of kinds){
 const all=await read('schema-all/'+kind+'.json'),normal=await read('schema-stable/'+kind+'.json');
 const defaults=new Set(methodsOf(normal).map(item=>item.method));
 for(const file of ['schema-all/'+kind+'.json','schema-stable/'+kind+'.json']){const bytes=await fs.readFile(path.join(input,file));schemas.push({file,sha256:hash(bytes),bytes:bytes.length});}
 for(const {method,row} of methodsOf(all)) {
  const ref=row.properties?.params?.$ref;const params=ref?all.definitions?.[ref.split('/').at(-1)]:row.properties?.params;
  const fields=Object.entries(params?.properties??{}).map(([name,schema])=>({name,required:params?.required?.includes(name)??false,schema}));
  entries.push({id:kind+':'+method,direction:directions[kind],method,schema_family:kind,in_default_generated_surface:defaults.has(method),experimental_method:!defaults.has(method),params_type:ref?.split('/').at(-1)??null,params_required:row.required?.includes('params')??false,fields,params_composition:params?.allOf??params?.oneOf??params?.anyOf??null,category:category(method),review_decision:categoryDecisions[category(method)],...coverage(kind,method),source_references:refs(method,false),test_references:refs(method,true),verification:'static_inventory_only'});
 }
}
entries.sort((a,b)=>a.id.localeCompare(b.id));
if(new Set(entries.map(entry=>entry.id)).size!==entries.length)throw Error('duplicate protocol entry');
const declaration=await fs.readFile(path.join(input,'package/dist/index.d.ts'),'utf8');
const declarations=[...declaration.matchAll(/^(?:declare )?(class|type|interface) (\w+)/gm)];
const declared=declarations.map((match,index)=>{
 const block=declaration.slice(match.index,declarations[index+1]?.index??declaration.indexOf('export {',match.index));
 const item={kind:match[1],name:match[2],line:declaration.slice(0,match.index).split('\n').length};
 if(match[1]==='class')return {...item,members:[...block.matchAll(/^    ((?:get )?(?:constructor|[A-Za-z]\w*)\([^\n]*|get \w+\(\)[^\n]*)$/gm)].map(row=>({name:row[1].match(/^(?:get )?(\w+)/)[1],signature:row[1].trim(),line:item.line+block.slice(0,row.index).split('\n').length-1}))};
 return {...item,declaration:block.trim()};
});
const exported=(declaration.match(/export \{([\s\S]*?)\};/)?.[1]??'').split(',').map(item=>item.trim()).filter(Boolean).map(item=>({name:item.replace(/^type /,''),type_only:item.startsWith('type ')}));
const counts=Object.fromEntries(kinds.map(kind=>[kind,entries.filter(entry=>entry.schema_family===kind).length]));
const sdkPackage=await read('package/package.json');
const python=await read('python-inventory.json');
await fs.mkdir(output,{recursive:true});
await fs.mkdir(path.join(output,'schema'),{recursive:true});
for(const name of ['codex_app_server_protocol.schemas.json','codex_app_server_protocol.v2.schemas.json']) {
 const bytes=await fs.readFile(path.join(input,'schema-all',name));
 await fs.writeFile(path.join(output,'schema',name),bytes);
 schemas.push({file:'schema/'+name,sha256:hash(bytes),bytes:bytes.length});
}
await fs.writeFile(path.join(output,'app-server-inventory.json'),JSON.stringify({schema_version:1,captured_date:'2026-11-13',runtime_version:'codex-cli 0.167.0-alpha.4.1',source:'codex app-server generate-json-schema [--experimental]',scope:'All named methods in the four exported protocol unions; top-level parameter schemas retain type references. Default schema membership is not a stability guarantee. Notifications may have experimental fields even when their method exists in the default surface.',counts,total:entries.length,schema_artifacts:schemas,entries},null,2)+'\n');
await fs.writeFile(path.join(output,'sdk-inventory.json'),JSON.stringify({schema_version:1,captured_date:'2026-11-13',typescript:{package:sdkPackage.name,version:sdkPackage.version,tarball_sha256:hash(await fs.readFile(path.join(input,'openai-codex-sdk-0.167.2.tgz'))),exports:exported,declarations:declared,architecture:'exec JSONL wrapper; public API mapped to equivalent App Server semantics, not executed by Crossnode'},python:{...python,wheel_sha256:hash(await fs.readFile(path.join(input,'openai_codex-0.167.2-py3-none-any.whl'))),architecture:'sync/async app-server wrapper; low-level RPC methods refer to the wire inventory'},verification:'package declarations/source inspection only; neither SDK was imported or used to call a model'},null,2)+'\n');
const cli=await read('cli-inventory.json');
await fs.writeFile(path.join(output,'cli-inventory.json'),JSON.stringify({...cli,captured_date:'2026-11-13',scope:'Recursive advertised non-help commands and long flags, from --help only. Aliases remain in child summaries; no action command was invoked.',verification:'help_only'},null,2)+'\n');
await fs.writeFile(path.join(output,'category-decisions.json'),JSON.stringify({captured_date:'2026-11-13',categories:Object.fromEntries(Object.entries(categoryDecisions).map(([name,decision])=>[name,{...decision,method_count:entries.filter(entry=>entry.category===name).length}]))},null,2)+'\n');
const rows=entries.map(e=>`| ${e.schema_family} | \`${e.method}\` | ${e.experimental_method?'实验方法':'默认导出'} | ${e.category} | ${e.status} | ${e.source_references.slice(0,2).map(r=>`[${path.basename(r.file)}:${r.line}](../../${r.file}#L${r.line})`).join('、')||'无精确字面量引用'} |`);
await fs.writeFile(path.join(output,'METHOD_COVERAGE.md'),`# Codex 方法级覆盖台账\n\n版本：codex-cli 0.167.0-alpha.4.1；采集日2026-11-13。此表由refresh-inventory.mjs生成，每个方向+方法只出现一次。静态引用不证明该方法合同正确或测试通过；下游实验字段以生成schema为准。\n\n${JSON.stringify(counts)}；合计${entries.length}项。完整参数顶层字段、测试引用与处理原因见app-server-inventory.json。\n\n| 方向类型 | 方法 | 导出表面 | 类别 | 当前复盘状态 | 源码引用（定位线索） |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n`);
console.log(JSON.stringify({protocol_entries:entries.length,counts,typescript_exports:exported.length,typescript_classes:declared.filter(x=>x.kind==='class').length,python_exports:python.root_exports.length,python_methods:python.declarations.reduce((n,x)=>n+(x.methods?.length??0),0),cli_commands:cli.count}));
