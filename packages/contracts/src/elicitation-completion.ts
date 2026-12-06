/** A connection-local registry: URL completion is a fact about an accepted
 * request, never permission to execute or to answer a different request. */
export type RegisterElicitationCompletion = (notify: () => void) => void;
export class ElicitationCompletions {
  private records = new Map<string,{observed:boolean;accepted:boolean;settled:boolean;notified:boolean;notify?:()=>void}>();
  private limit:number;
  constructor(limit=1024) {this.limit=limit;}
  get pending():boolean {return [...this.records.values()].some(record=>record.accepted&&!record.observed);}
  register(id:string): {onCompletion:RegisterElicitationCompletion;answer(action:'accept'|'decline'|'cancel'):void} | undefined {
    // IDs cannot be rebound within one connection, including after completion.
    const prior=this.records.get(id);
    if(prior){prior.notify=undefined;prior.notified=true;return;}
    if(this.records.size>=this.limit)return;
    const record={observed:false,accepted:false,settled:false,notified:false,notify:undefined as (()=>void)|undefined};
    this.records.set(id,record);
    const deliver=()=>{if(this.records.get(id)===record&&record.observed&&record.accepted&&record.notify&&!record.notified){record.notified=true;try{record.notify();}catch{/* A notification cannot change a tool outcome. */}}};
    return {onCompletion:notify=>{if(!record.notify){record.notify=notify;deliver();}},answer:action=>{
      if(record.settled)return;record.settled=true;record.accepted=action==='accept';deliver();
      if(!record.accepted)record.notify=undefined;
    }};
  }
  complete(id:string):void {
    const record=this.records.get(id);if(!record||record.notified)return;
    record.observed=true;
    if(record.accepted&&record.notify){record.notified=true;try{record.notify();}catch{/* Receipt is observational only. */}}
  }
  clear(){this.records.clear();}
}
