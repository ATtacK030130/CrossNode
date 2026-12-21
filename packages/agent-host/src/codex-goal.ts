import {codexNativeGoalSchema,type CodexGoalPauseOrigin,type CodexNativeGoalState,type CodexNativeGoalResult} from '../../contracts/src/codex-native-goal.ts';
import {codexNativeTurnError} from './codex-native-error.ts';

type Goal=NonNullable<CodexNativeGoalState['goal']>;
/** One Host-authorized goal may contain several SDK turns. Only this object
 * owns their aggregate completion; native goal updates alone do not finish it. */
export class CodexGoalExecution {
  private options:{id:string;objective:string;session:string;
    rpc:(method:string,params:unknown)=>Promise<any>;
    state:(value:CodexNativeGoalState)=>void;
    submitted?:()=>void;
    quiescent:()=>boolean;
    interrupt:()=>Promise<void>;
    finish:(value:CodexNativeGoalResult)=>Promise<void>;
  };
  accepted=false;
  private snapshot:Goal|null|undefined;
  private createdAt?:number;
  private seen=new Set<string>();
  private running=new Set<string>();
  private lastFailure?:{code:string;message:string};
  private lastStatus?:string;
  private pauseOrigin?:CodexGoalPauseOrigin;
  private finishing=false;
  private controlPending=0;
  private resolve!:()=>void;
  private done:Promise<void>;
  private prepared?:boolean;
  constructor(options:CodexGoalExecution['options']){this.options=options;this.done=new Promise(resolve=>{this.resolve=resolve;});}
  get iterations(){return this.seen.size;}
  get active(){return this.snapshot?.status==='active';}
  private parse(value:unknown):Goal {
    const result=codexNativeGoalSchema.parse(value);
    if(result.threadId!==this.options.session||result.objective!==this.options.objective||
      this.accepted&&this.createdAt!==undefined&&result.createdAt!==this.createdAt)
      throw Object.assign(new Error('Codex goal state belongs to another objective or native context.'),{code:'NATIVE_GOAL_MISMATCH'});
    return result;
  }
  private update(goal:Goal|null,source:CodexNativeGoalState['source'],pauseOrigin?:CodexGoalPauseOrigin){
    // Notifications carry no actor. Only repeat the origin for the same paused/cleared state.
    const repeated = goal === null ? this.snapshot === null : this.snapshot?.status === goal.status;
    this.pauseOrigin = goal === null || goal.status === 'paused'
      ? pauseOrigin ?? (repeated ? this.pauseOrigin : undefined) ?? 'agent_or_unknown'
      : undefined;
    this.snapshot=goal;
    this.options.state({provider:'codex',native_session_id:this.options.session,goal_id:this.options.id,goal,
      iterations:this.iterations,source,...(this.pauseOrigin?{pause_origin:this.pauseOrigin}:{})});
  }
  async prepare(resume:boolean){
    if(this.prepared===resume)return;
    if(!this.options.objective.trim()||Array.from(this.options.objective).length>4000)
      throw Object.assign(new Error('Codex native goal objectives must contain 1–4,000 characters.'),{code:'INVALID_REQUEST'});
    if(resume){
      const current=await this.options.rpc('thread/goal/get',{threadId:this.options.session});
      this.snapshot=this.parse(current.goal);
      if(this.snapshot.status==='complete')throw Object.assign(new Error('The native goal has already completed.'),{code:'NATIVE_GOAL_COMPLETED'});
    }
    this.prepared=resume;
  }
  async begin(resume:boolean){
    await this.prepare(resume);
    this.options.submitted?.();
    const response=await this.options.rpc('thread/goal/set',{threadId:this.options.session,
      ...(resume?{}:{objective:this.options.objective}),status:'active',origin:'user'});
    const goal=this.parse(response.goal);this.createdAt=goal.createdAt;this.accepted=true;this.update(goal,resume?'resume':'set');
  }
  async observe(message:Record<string,any>):Promise<boolean> {
    if(message.params?.threadId!==this.options.session)return false;
    if(message.method==='thread/goal/updated'){
      const parsed=this.parse(message.params.goal);
      if (this.finishing || this.pauseOrigin === 'user_stop') return true;
      // A delayed pre-pause notification must not re-arm the goal. Equal timestamps
      // do not establish ordering, so keep native delivery order for those.
      if (this.snapshot?.status === 'paused' && parsed.status === 'active' && parsed.updatedAt < this.snapshot.updatedAt) return true;
      this.update(parsed,'update');await this.settle();return true;
    }
    if(message.method==='thread/goal/cleared'){
      if (this.finishing) return true;
      this.update(null,'update');await this.settle();return true;
    }
    return false;
  }
  started(id:string){
    if(this.seen.has(id))return false;
    this.seen.add(id);this.running.add(id);this.lastStatus=undefined;
    if(this.snapshot!==undefined)this.update(this.snapshot,'update');return true;
  }
  async completed(message:Record<string,any>){
    const id=message.params?.turn?.id;if(typeof id!=='string'||!this.running.delete(id))return;
    this.lastStatus=message.params.turn.status;
    this.lastFailure=codexNativeTurnError(message);
    if(this.lastStatus!=='completed'&&this.active){
      // A failed or interrupted native turn must not leave an armed persisted
      // objective that would silently run on a later ordinary thread resume.
      await this.pauseBeforeClose('turn_error');
    }
    await this.settle();
  }
  async pauseBeforeClose(origin:'runtime_shutdown'|'turn_error'='runtime_shutdown'){
    if (!this.active) return;
    // A notification can precede the RPC receipt. Do not settle it as an unknown pause,
    // or replace a user's successful pause/clear while this automatic request was in flight.
    this.controlPending++;
    try {
      const value=await this.options.rpc('thread/goal/set',{threadId:this.options.session,status:'paused',origin:'automatic'});
      const goal = this.parse(value.goal);
      if (this.active || this.pauseOrigin === 'agent_or_unknown' && this.snapshot?.status === 'paused') {
        this.update(goal,'control',origin);
      }
    } finally { this.controlPending--; }
  }
  async control(action:'pause'|'clear',signal?:AbortSignal,interrupt=true){
    signal?.throwIfAborted();this.controlPending++;
    try{
      if(action==='pause'){
        const value=await this.options.rpc('thread/goal/set',{threadId:this.options.session,status:'paused',origin:'user'});
        const goal=this.parse(value.goal);if(goal.status!=='paused')throw Error('Codex did not pause its goal.');
        this.update(goal,'control','user_pause');
      }else{
        const value=await this.options.rpc('thread/goal/clear',{threadId:this.options.session,origin:'user'});
        if(typeof value.cleared!=='boolean')throw Error('Codex returned an invalid goal clear receipt.');
        const current=await this.options.rpc('thread/goal/get',{threadId:this.options.session});
        if(current.goal!=null)throw Error('Codex has not cleared its goal.');this.update(null,'control','user_stop');
      }
      if(interrupt)await this.options.interrupt();
    }finally{this.controlPending--;}
    await this.settle();
    if(!interrupt)return;
    await new Promise<void>((resolve,reject)=>{
      const abort=()=>reject(signal?.reason??new Error('Native goal control was interrupted.'));
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
      void this.done.then(resolve).finally(()=>signal?.removeEventListener('abort',abort));
    });
  }
  async settle(){
    if(!this.accepted||this.finishing||this.controlPending||this.running.size||!this.options.quiescent()||this.snapshot===undefined||this.active)return;
    this.finishing=true;
    const goal_status=this.snapshot?.status??'cleared';
    const status=this.lastFailure||this.lastStatus==='failed'?'failed':goal_status==='complete'?'completed':
      goal_status==='paused'||goal_status==='cleared'?'cancelled':'failed';
    const value:CodexNativeGoalResult={provider:'codex',native_session_id:this.options.session,goal_id:this.options.id,
      status,goal_status:goal_status as CodexNativeGoalResult['goal_status'],iterations:this.iterations,
      ...(this.pauseOrigin?{pause_origin:this.pauseOrigin}:{}),
      ...(this.lastFailure?{error:this.lastFailure}:{})};
    await this.options.finish(value);this.resolve();
  }
}
