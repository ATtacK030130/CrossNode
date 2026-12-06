/** Mirrors the SDK's first-terminal rule for goals created inside ordinary prompts. */
export interface DshGoalExecution {id:string;terminal?:'completed'|'cancelled'|'failed'}
export function observeDshGoalExecution(current:DshGoalExecution|undefined, change:Record<string,any>):DshGoalExecution|undefined {
  const goal=change.goal;
  if(!current && ['create','resume'].includes(change.operation) && typeof goal?.id==='string') current={id:goal.id};
  if(!current || current.terminal) return current;
  if(change.operation==='clear' && change.cleared?.id===current.id) current.terminal='cancelled';
  else if(goal?.id===current.id && ['complete','paused','blocked'].includes(goal.phase))
    current.terminal=goal.phase==='complete'?'completed':goal.phase==='paused'?'cancelled':'failed';
  return current;
}
