import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

const input=path.resolve('.scratch/claude-reference-20261109'),out=path.resolve('docs/claude-native-reference');
const source=JSON.parse(await fs.readFile(path.join(input,'sources.json'),'utf8'));
const index=await fs.readFile(path.join(input,'llms.txt'),'utf8');
const titleMap=new Map([...index.matchAll(/\[([^\]]+)\]\((https:\/\/code\.claude\.com\/docs\/en\/[^)\s]+\.md)\)/g)].map(x=>[x[2],x[1]]));
const catalog=[];
for(const [url,title] of [...titleMap].sort((a,b)=>a[0].localeCompare(b[0]))){
 const snap=source.sources.find(x=>x.url===url);
 const record={url,title};
 if(snap?.status==='ok'){
  const bytes=await fs.readFile(path.join(input,snap.file));
  if(createHash('sha256').update(bytes).digest('hex')!==snap.sha256)throw Error('Source hash drift '+url);
  Object.assign(record,{status:'captured',file:snap.file,bytes:snap.bytes,sha256:snap.sha256,fetched_at:snap.fetched_at});
 }else if(url.includes('/whats-new/'))Object.assign(record,{status:'navigation_only',reason:'周报不是规范接口源；当前changelog另行采集'});
 else if(url.endsWith('/claude-tag.md'))Object.assign(record,{status:'external_product_navigation',redirect:'https://claude.com/docs/claude-tag/overview',reason:'官方入口重定向到Claude Tag的Slack产品文档，不属于CLI原生接口规范'});
 else Object.assign(record,{status:'unavailable',reason:snap?.error??'not captured'});
 catalog.push(record);
}
const md=['# 官方资料来源目录','','[返回主档案](../CLAUDE_NATIVE_INTERFACES.md)','','核对日期：2026-11-09。原始官方Markdown保存在本机工作区的 .scratch/claude-reference-20261109/pages，仅用于核对；交付档案保存中文摘要、接口事实与来源定位，不镜像整站原文。','','同一URL在官方目录中多次出现，只计一次。周报保留导航，接口以参考页和changelog为准。Claude Tag是另一个产品的重定向入口，单列不冒充CLI接口。','','| 官方页 | 采集状态 | 内容SHA-256 |','| --- | --- | --- |'];
for(const r of catalog)md.push('| ['+r.title.replaceAll('|','／')+']('+r.url+') | '+({captured:'已采集',navigation_only:'周报导航',external_product_navigation:'外部产品导航',unavailable:'未取得'}[r.status])+' | '+(r.sha256??r.reason)+' |');
md.push('','## 版本与证据','','- 本机 CLI 版本及递归帮助结果见 CLI 清单；没有执行登录或模型任务。','- TypeScript SDK 版本及声明文件哈希见 sdk-inventory.json；运行导出与仅类型声明分别记录。','- Python SDK 以官方文档为依据；没有把未安装的Python包声称为已验收版本。','- 来源记录中的行号指本次Markdown快照或安装包声明行号，不是未来网页永远固定的行号。','- 官方页标题包含“完整”不代表其可跨版本覆盖所有平台，仍需结合安装包与实测。','','## 数据文件','','- sources.json：规范URL、抓取时间、原文哈希和范围分类。','- cli-inventory.json / sdk-inventory.json / python-inventory.json / config-inventory.json：可机器比较的接口清单。','- COVERAGE.md / coverage.json：唯一键、枚举源与本地链接校验结果。','');
await fs.writeFile(path.join(out,'SOURCES.md'),md.join('\n'));
await fs.writeFile(path.join(out,'sources.json'),JSON.stringify({schema_version:1,checked_date:'2026-11-09',index_url:source.index_url,index_sha256:source.index_sha256,unique_pages:catalog.length,captured_pages:catalog.filter(x=>x.status==='captured').length,pages:catalog},null,2)+'\n');
console.log(JSON.stringify({pages:catalog.length,captured:catalog.filter(x=>x.status==='captured').length,unavailable:catalog.filter(x=>x.status==='unavailable')}));
