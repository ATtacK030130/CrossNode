import assert from'node:assert/strict';import{test}from'node:test';import{DatabaseSync}from'node:sqlite';import{Nodes}from'../packages/coordinator/src/nodes.ts';import{readAgentModels,closeAgentModelCatalogs}from'../packages/coordinator/src/agent-models.ts';import{catalogProfileSchema,emptyModelCatalog}from'../packages/agent-host/src/model-catalog.ts';
test('Codex foreground and background refresh use fresh resident RPC instead of another CLI',async()=>{
 const db=new DatabaseSync(':memory:'),nodes=new Nodes(db);let reads=0;
 const profile=catalogProfileSchema.parse({provider:'codex',node_id:'local',executable:process.execPath});
 const options={readResident:async()=>{reads++;return{...emptyModelCatalog('codex'),current_model:'configured-default',models:[{id:'model-'+reads,name:'Model '+reads,reasoning_efforts:[],default_reasoning_effort:null,is_default:true}]};}};
 try{
  const initial=await readAgentModels({profile},nodes,options);assert.equal(initial.models[0].id,'model-1');assert.equal(reads,1);
  assert.equal((await readAgentModels({profile},nodes,options)).models[0].id,'model-1');assert.equal(reads,1);
  const refresh=await readAgentModels({profile,refresh:true},nodes,options);assert.equal(refresh.models[0].id,'model-2');assert.equal(reads,2);assert.equal(refresh.current_model,'configured-default');
 }finally{closeAgentModelCatalogs(nodes);db.close();}
});
