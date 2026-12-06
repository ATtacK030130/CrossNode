import type {DashboardQuota} from './dashboard.ts';

export const CLAUDE_FABLE_QUOTA_ID = 'seven_day_fable';
// Previous Crossnode IDs are SHA-256 prefixes of the exact canonical scopes:
// {model:{display_name:'Fable'}}, {model:{id:'fable'}}, {model:{id:'claude-fable'}}.
// Do not match arbitrary scoped windows merely because their labels/values agree.
const oldFableIds = new Set([
  'limit:weekly_scoped:e156db7845534515',
  'limit:weekly_scoped:0f215f5b3becd733',
  'limit:weekly_scoped:128e512f64269da7',
]);
const object = (v:unknown):v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Only the explicit whole Fable model-family bucket aliases the legacy slot. */
export function claudeModelQuotaId(scope:unknown):string|undefined {
  if (!object(scope) || Object.keys(scope).some(k=>k!=='model' && scope[k]!=null) || !object(scope.model)) return;
  const model=scope.model;
  if(Object.keys(model).some(k=>!['id','display_name'].includes(k) && model[k]!=null))return;
  const id=typeof model.id==='string'?model.id.toLowerCase():undefined;
  const label=typeof model.display_name==='string'?model.display_name.trim().toLowerCase():undefined;
  if(id && !['fable','claude-fable'].includes(id))return;
  if(label && label!=='fable')return;
  if(id || label==='fable')return CLAUDE_FABLE_QUOTA_ID;
}

/** Compatibility projection only. Percentages and reset timestamps never identify a bucket. */
export function normalizeClaudeQuota<T extends {windows:DashboardQuota['windows']}>(quota:T):T {
  const windows:DashboardQuota['windows']=[];
  const priorities:number[]=[];
  for(const original of quota.windows){
    let window=original;
    const fable=original.id===CLAUDE_FABLE_QUOTA_ID || original.id==='seven_day_overage_included' ||
      oldFableIds.has(original.id) && original.scope==='Fable';
    if(fable && original.unit==='percent')window={...original,id:CLAUDE_FABLE_QUOTA_ID,label:'Fable 每周额度',scope:'Fable',window_minutes:10080};
    if(original.id==='overage' || original.id==='extra_usage'){
      window={...original,id:'extra_usage',label:original.id==='extra_usage' ? original.label ?? '额外付费用量' : '额外付费用量',calendar_period:'month'};
      delete window.scope;delete window.window_minutes;
    }
    const priority=original.id==='seven_day_overage_included'?0:oldFableIds.has(original.id)?1:
      original.id==='overage'?0:original.id==='extra_usage' && ['USD','CNY'].includes(original.unit)?3:2;
    const previous=windows.findIndex(v=>v.id===window.id && (window.id==='extra_usage' || v.unit===window.unit && v.scope===window.scope));
    if(previous<0){windows.push(window);priorities.push(priority);}
    else if(priority>=priorities[previous]){windows[previous]=window;priorities[previous]=priority;}
  }
  return {...quota,windows};
}
