import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeDshGoalExecution as observe} from '../packages/agent-host/src/dsh-goal-execution.ts';
test('goal created in an ordinary input keeps its first terminal across clear and new goal creation',()=>{
 let state=observe(undefined,{operation:'create',goal:{id:'old',phase:'active'}});
 state=observe(state,{operation:'complete',goal:{id:'old',phase:'complete'}});
 state=observe(state,{operation:'clear',cleared:{id:'old'}});
 state=observe(state,{operation:'create',goal:{id:'new',phase:'active'}});
 assert.deepEqual(state,{id:'old',terminal:'completed'});
});
test('goal pause/clear/block have distinct terminal semantics and foreign goals cannot settle ownership',()=>{
 for(const [operation,goal,cleared,terminal] of [['pause',{id:'g',phase:'paused'},undefined,'cancelled'],['clear',undefined,{id:'g'},'cancelled'],['block',{id:'g',phase:'blocked'},undefined,'failed']] as const){
  let state=observe(undefined,{operation:'resume',goal:{id:'g',phase:'active'}});
  state=observe(state,{operation:'complete',goal:{id:'other',phase:'complete'}});assert.equal(state?.terminal,undefined);
  state=observe(state,{operation,goal,cleared});assert.equal(state?.terminal,terminal);
 }
});
