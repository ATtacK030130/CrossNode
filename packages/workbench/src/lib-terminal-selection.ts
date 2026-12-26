import {useEffect,useRef,type RefObject} from 'react';

export type TerminalSelectionTarget={kind:'conversation'|'team_conversation';id:string};
export type TerminalSelection={project_id:string;target:TerminalSelectionTarget;terminal_id:string;text:string};
export type TerminalSelectionResult={ok:true}|{ok:false;reason:'empty'|'too_large'|'no_composer'|'uncertain'};
type Receiver={projectId:string;target:TerminalSelectionTarget;visible():boolean;accept(selection:TerminalSelection):TerminalSelectionResult};
const receivers=new Map<string,Receiver>();
const channelName='crossnode-terminal-selection-v1';
let channel:BroadcastChannel|null=null;
let windowId:string|undefined;
const uid=()=>crypto.randomUUID();
const receiverScope=(receiver:Receiver,selection:Pick<TerminalSelection,'project_id'|'target'>)=>receiver.projectId===selection.project_id&&receiver.target.kind===selection.target.kind&&receiver.target.id===selection.target.id;
function validScope(value:unknown):value is Pick<TerminalSelection,'project_id'|'target'>{
  if(!value||typeof value!=='object')return false;
  const input=value as TerminalSelection;
  return typeof input.project_id==='string'&&input.project_id.length>0&&input.project_id.length<=200
    &&!!input.target&&['conversation','team_conversation'].includes(input.target.kind)
    &&typeof input.target.id==='string'&&input.target.id.length>0&&input.target.id.length<=200;
}
export function appendTerminalSelection(draft:string,selection:string,maximum:number,label='Terminal output'):
  {ok:true;text:string}|{ok:false;reason:'empty'|'too_large'}{
  if(!selection.trim())return {ok:false,reason:'empty'};
  if(selection.length>maximum)return {ok:false,reason:'too_large'};
  const runs=selection.match(/`{3,}/g)??[];
  const fence='`'.repeat(Math.max(3,...runs.map(run=>run.length+1)));
  const text=draft+(draft?'\n\n':'')+label+':\n'+fence+'text\n'+selection+'\n'+fence;
  return text.length>maximum?{ok:false,reason:'too_large'}:{ok:true,text};
}

function ensureChannel(){
  if(channel||typeof BroadcastChannel==='undefined')return;
  try{channel=new BroadcastChannel(channelName);}catch{return;}
  windowId??=uid();
  // Selection text exists only in a short-lived commit message, never in storage.
  const completed=new Map<string,TerminalSelectionResult>();
  channel.onmessage=({data})=>{
    if(!data||typeof data!=='object'||typeof data.id!=='string'||data.id.length>100||typeof data.at!=='number'||Math.abs(Date.now()-data.at)>5000)return;
    const requestId=data.id;
    if(data.type==='offer'&&validScope(data)){
      const match=[...receivers].find(([,receiver])=>receiverScope(receiver,data)&&receiver.visible());
      if(match)channel?.postMessage({type:'ready',id:requestId,window_id:windowId,receiver_id:match[0]});
    }else if(data.type==='commit'&&data.window_id===windowId&&validScope(data.selection)){
      if(completed.has(data.id)){channel?.postMessage({type:'ack',id:data.id,result:completed.get(data.id)});return;}
      const selection=data.selection as TerminalSelection;
      const receiver=receivers.get(data.receiver_id);
      const result:TerminalSelectionResult=typeof selection.text!=='string'||selection.text.length>100000
        ?{ok:false,reason:'too_large'}
        :!receiver||!receiverScope(receiver,selection)||!receiver.visible()?{ok:false,reason:'no_composer'}:receiver.accept(selection);
      completed.set(data.id,result);
      if(completed.size>64)completed.delete(completed.keys().next().value!);
      channel?.postMessage({type:'ack',id:data.id,result});
    }
  };
}

/** Scope registration contains callbacks only; no terminal output is retained here. */
export function registerTerminalSelectionReceiver(receiver:Receiver){
  const id=uid();receivers.set(id,receiver);ensureChannel();
  return()=>{receivers.delete(id);if(!receivers.size){channel?.close();channel=null;}};
}

/** User-invoked copy into one exact visible draft, including a detached tools window. */
export async function attachTerminalSelection(selection:TerminalSelection):Promise<TerminalSelectionResult>{
  if(!validScope(selection)||typeof selection.text!=='string'||!selection.text.trim())return {ok:false,reason:'empty'};
  if(selection.text.length>100000)return {ok:false,reason:'too_large'};
  for(const receiver of receivers.values())if(receiverScope(receiver,selection)&&receiver.visible())return receiver.accept(selection);
  if(typeof BroadcastChannel==='undefined')return {ok:false,reason:'no_composer'};
  let sender:BroadcastChannel;
  try{sender=new BroadcastChannel(channelName);}catch{return {ok:false,reason:'no_composer'};}
  const id=uid(),at=Date.now();
  return await new Promise<TerminalSelectionResult>(resolve=>{
    let committed=false,finished=false;
    const finish=(result:TerminalSelectionResult)=>{if(finished)return;finished=true;clearTimeout(timeout);sender.close();resolve(result);};
    const timeout=setTimeout(()=>finish({ok:false,reason:committed?'uncertain':'no_composer'}),1800);
    sender.onmessage=({data})=>{
      if(data?.id!==id)return;
      if(data.type==='ready'&&!committed&&typeof data.window_id==='string'&&typeof data.receiver_id==='string'){
        committed=true;sender.postMessage({type:'commit',id,at,window_id:data.window_id,receiver_id:data.receiver_id,selection});
      }else if(data.type==='ack'&&committed){
        if(data.result?.ok===true)finish({ok:true});
        else if(['empty','too_large','no_composer'].includes(data.result?.reason))finish({ok:false,reason:data.result.reason});
      }
    };
    sender.postMessage({type:'offer',id,at,project_id:selection.project_id,target:selection.target});
  });
}

function isComposerInputDisabled(input:HTMLElement){
  return input instanceof HTMLTextAreaElement?input.disabled:input.getAttribute('aria-disabled')==='true'||input.contentEditable==='false';
}
function focusComposerInputAtEnd(input:HTMLElement){
  input.focus({preventScroll:true});
  if(input instanceof HTMLTextAreaElement){
    input.setSelectionRange(input.value.length,input.value.length);
  }else if(input.isContentEditable){
    const sel=window.getSelection();
    if(!sel)return;
    const range=document.createRange();
    if(input.lastChild instanceof HTMLBRElement&&input.lastChild.dataset.quoteSentinel==='1'){
      range.setStartBefore(input.lastChild);
      range.collapse(true);
    }else{
      range.selectNodeContents(input);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }
  if(input.scrollHeight>input.clientHeight)input.scrollTop=input.scrollHeight;
}

export function useTerminalSelectionDraft(options:{projectId?:string;target?:TerminalSelectionTarget;draft:string;setDraft(text:string):void;input:RefObject<HTMLTextAreaElement|HTMLElement|null>;maximum:number;label?:string}){
  const current=useRef(options);current.current=options;
  const projectId=options.projectId;
  const targetKind=options.target?.kind;
  const targetId=options.target?.id;
  useEffect(()=>{
    const target=current.current.target;
    if(!projectId||!targetKind||!targetId||!target)return;
    return registerTerminalSelectionReceiver({projectId,target,
      visible(){const input=current.current.input.current;return document.visibilityState!=='hidden'&&!!input?.isConnected&&!isComposerInputDisabled(input)&&input.getClientRects().length>0;},
      accept(selection){const value=current.current;
        const next=appendTerminalSelection(value.draft,selection.text,value.maximum,value.label);
        if(!next.ok)return next;
        current.current={...value,draft:next.text};value.setDraft(next.text);
        requestAnimationFrame(()=>{const input=current.current.input.current;if(input)focusComposerInputAtEnd(input);});
        return {ok:true};
      },
    });
  },[projectId,targetKind,targetId]);
}
