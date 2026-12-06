// Verifies the ledger against the saved upstream schema, not against hand-maintained counts.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const root=path.resolve('docs/codex-native-reference');
const read=async name=>JSON.parse(await fs.readFile(path.join(root,name),'utf8'));
const ledger=await read('app-server-inventory.json'),bundle=await read('schema/codex_app_server_protocol.schemas.json');
const ids=[];
for(const family of ['ClientRequest','ClientNotification','ServerRequest','ServerNotification']){
 const expected=bundle.definitions[family].oneOf.map(row=>family+':'+row.properties.method.enum[0]).sort();
 const actual=ledger.entries.filter(entry=>entry.schema_family===family).map(entry=>entry.id).sort();
 assert.deepEqual(actual,expected,family+' is missing or contains an extra method');
 assert.equal(actual.length,ledger.counts[family]);ids.push(...actual);
}
assert.equal(ids.length,new Set(ids).size,'duplicate direction/method');
assert.equal(ids.length,ledger.total);
for(const entry of ledger.entries){assert.ok(entry.status&&entry.disposition&&entry.reason&&entry.review_decision?.decision&&entry.review_decision?.priority);}
for(const artifact of ledger.schema_artifacts.filter(file=>file.file.startsWith('schema/'))){
 const bytes=await fs.readFile(path.join(root,artifact.file));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256);
}
const sdk=await read('sdk-inventory.json');
assert.equal(new Set(sdk.typescript.exports.map(item=>item.name)).size,sdk.typescript.exports.length);
for(const value of sdk.typescript.exports)assert.ok(sdk.typescript.declarations.some(item=>item.name===value.name));
assert.equal(new Set(sdk.python.root_exports).size,sdk.python.root_exports.length);
for(const value of sdk.python.root_exports)assert.ok(sdk.python.declarations.some(item=>item.name===value));
const cli=await read('cli-inventory.json'),commands=new Set(cli.commands.map(item=>item.command));
assert.equal(commands.size,cli.count);
for(const item of cli.commands)for(const child of item.children)assert.ok(commands.has(item.command+' '+child.name));
const report={checked_at:new Date().toISOString(),protocol_methods:ids.length,duplicates:0,missing:0,typescript_exports:sdk.typescript.exports.length,python_exports:sdk.python.root_exports.length,cli_nodes:cli.count,schema_hashes_verified:true,scope:'inventory completeness and saved artifact identity only; no functional runtime claims'};
await fs.writeFile(path.join(root,'inventory-verification.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
