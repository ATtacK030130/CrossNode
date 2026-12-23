import {useCallback,useEffect,useRef,useState,type MouseEvent as ReactMouseEvent} from 'react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import {mutate,newId,read,toApiError,type Data} from './lib-api.ts';
import {useResource} from './lib-hooks.ts';
import {t as tr,useLocale} from './lib-i18n.ts';
import {Button,ErrorNote,Loading} from './ui-kit.tsx';
import {Icon} from './ui-icons.tsx';
import type {TaskBrowserBase} from './ui-browser-live.tsx';
import {attachTerminalSelection} from './lib-terminal-selection.ts';
import {findTerminalPreviewLinks} from './lib-terminal-links.ts';
import {terminalDocument,openTerminal} from './lib-terminal-document.ts';
import {toast,useEventCallback} from './lib-store.ts';
import {readClipboardText} from './lib-clipboard.ts';
import {shortcut,useContextMenuState} from './ui-context-menu.tsx';
import {copyItem,copyWithToast,menuIcon} from './ui-menu-items.tsx';
import '@xterm/xterm/css/xterm.css';
import './styles-terminal.css';
import { Select } from './ui-select.tsx';

type TerminalRecord=Data<'terminals.get'>;
type Scope=TaskBrowserBase;
type CreateMethod='terminals.create'|'terminals.ensure';
type Preferences={node_id:string;selected:string;dismissed?:string[];pending?:{id:string;node_id:string;method:CreateMethod;cols:number;rows:number}};
function preferences(key:string):Preferences{
  try{const p=JSON.parse(localStorage.getItem(key)??'{}');return {node_id:typeof p.node_id==='string'?p.node_id:'local',selected:typeof p.selected==='string'?p.selected:'',
    dismissed:Array.isArray(p.dismissed)?p.dismissed.filter((id:unknown)=>typeof id==='string'):[],...(p.pending&&typeof p.pending.id==='string'&&typeof p.pending.node_id==='string'?{pending:{id:p.pending.id,node_id:p.pending.node_id,method:p.pending.method==='terminals.ensure'?'terminals.ensure':'terminals.create',cols:Number.isInteger(p.pending.cols)?p.pending.cols:80,rows:Number.isInteger(p.pending.rows)?p.pending.rows:24}}:{})};}catch{return {node_id:'local',selected:''};}
}
// xterm sends Ctrl+V to the shell as a control character; only these keys reach the browser's paste.
const pasteKeys=()=>shortcut('Mod+V')==='Ctrl+V'?'Ctrl+Shift+V':shortcut('Mod+V');
const terminalAlive=(terminal:TerminalRecord)=>terminal.status==='running'||terminal.status==='starting';
const terminalFont={fontSize:13,fontFamily:"'Geist Mono Variable', 'JetBrains Mono', 'Cascadia Mono', Consolas, Menlo, monospace"};
function measureTerminalViewport(pane:HTMLElement|null){
  if(!pane)return {cols:80,rows:24};
  const existing=pane.querySelector<HTMLElement>('.terminal-session:not([hidden]) .terminal-canvas');
  const available=existing??pane.querySelector<HTMLElement>('.terminal-empty')??pane;
  const probe=document.createElement('div');probe.className='terminal-canvas';
  Object.assign(probe.style,{position:'absolute',visibility:'hidden',pointerEvents:'none',width:available.clientWidth+'px',height:Math.max(100,available.clientHeight-(existing?0:56))+'px'});
  pane.appendChild(probe);
  const terminal=new Terminal({...terminalFont,documentOverride:terminalDocument()});
  const fit=new FitAddon();
  try{terminal.loadAddon(fit);openTerminal(terminal,probe);fit.fit();return {cols:terminal.cols,rows:terminal.rows};}
  finally{terminal.dispose();probe.remove();}
}
const restartableLocal=(terminal:TerminalRecord)=>terminal.node_id==='local'&&terminal.status==='disconnected'
  &&(!terminal.error||['TERMINAL_RESTARTED','TERMINAL_APP_CLOSED','TERMINAL_PROJECT_CLOSED'].includes(terminal.error.code));
function terminalStatus(terminal:TerminalRecord){
  return terminal.status==='running'?tr('运行中','Running'):terminal.status==='starting'?tr('启动中','Starting'):
    terminal.status==='exited'?tr('已结束','Exited'):terminal.status==='failed'?tr('启动失败','Failed'):tr('已断开','Disconnected');
}

function TerminalSurface({base,terminal,active,onState,onSelection,onAttach,onPreview,onReopen,reopening}:{base:Scope;terminal:TerminalRecord;active:boolean;onState:(terminal:TerminalRecord)=>void;onSelection:(text:string)=>void;
  /** Attaches the selected text to the chat; absent while there is nothing to attach. */
  onAttach?:()=>void;onPreview:(url:string)=>void;onReopen:()=>void;reopening:boolean}){
  useLocale();
  const surface=useRef<HTMLDivElement>(null);
  const emulator=useRef<Terminal|null>(null);
  const fit=useRef<FitAddon|null>(null);
  const socket=useRef<WebSocket|null>(null);
  const epoch=useRef('');
  const cursor=useRef(0),queued=useRef(0);
  const renderGeneration=useRef(0);
  const inputSequence=useRef(0);
  const inputReady=useRef(false),inputFlight=useRef<number|null>(null);
  const pendingInput=useRef<Array<{text:string;offset:number}>>([]),inputHead=useRef(0);
  const drainInput=useRef(()=>{});
  const [inputLoss,setInputLoss]=useState('');
  const discardedInputMessage=()=>tr('输入已中断，剩余内容未发送；未确认的输入不会重发。','Input interrupted. Remaining text was discarded; unconfirmed input will not be resent.');
  const discardInput=()=>{
    const lost=inputFlight.current!==null||inputHead.current<pendingInput.current.length;
    pendingInput.current=[];inputHead.current=0;inputFlight.current=null;inputReady.current=false;
    return lost;
  };
  const [phase,setPhase]=useState<'connecting'|'connected'|'disconnected'|'detached'>('connecting');
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [hasOutput,setHasOutput]=useState(false);
  const outputSeen=useRef(false);
  const callbacks=useRef({onState,onSelection,onPreview});callbacks.current={onState,onSelection,onPreview};
  const current=useRef(terminal);current.current=terminal;
  const visible=useRef(active);visible.current=active;
  const sendResize=useRef(()=>{});
  useEffect(()=>{
    void terminal.id;
    const initialTerminal=current.current;
    if(!surface.current||!terminalAlive(initialTerminal))return;
    const term=new Terminal({documentOverride:terminalDocument(),...terminalFont,cursorBlink:true,scrollback:10000,convertEol:false,allowProposedApi:false,minimumContrastRatio:4.5,
      ...(initialTerminal.node_id==='local'&&/Windows/i.test(navigator.userAgent)?{windowsPty:{backend:'conpty' as const}}:{})});
    const addon=new FitAddon();term.loadAddon(addon);openTerminal(term,surface.current);
    emulator.current=term;fit.current=addon;
    const theme=()=>{
      if(!surface.current)return;
      const css=getComputedStyle(surface.current);
      term.options.theme={background:css.getPropertyValue('--terminal-bg').trim()||'#17191b',foreground:css.getPropertyValue('--terminal-ink').trim()||'#e6e3dd',cursor:css.getPropertyValue('--terminal-ink').trim()||'#e6e3dd',selectionBackground:'#b17d5144'};
    };
    theme();const themes=new MutationObserver(theme);themes.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','class','style']});
    const data=term.onData(value=>{
      const ws=socket.current;
      if(!ws||ws.readyState!==WebSocket.OPEN||!inputReady.current||!epoch.current||current.current.status!=='running'){
        if(visible.current)setError(tr('连接未就绪，输入未发送。','Connection not ready. Input was not sent.'));return;
      }
      // Buffer only inside this live attachment. Ctrl+C skips unsent paste content.
      if(value==='\x03'){
        if(inputHead.current<pendingInput.current.length)setInputLoss(tr('已丢弃尚未发送的粘贴内容。','Unsent paste content was discarded.'));
        pendingInput.current=[];inputHead.current=0;
      }
      if(value)pendingInput.current.push({text:value,offset:0});
      drainInput.current();
    });
    const selection=term.onSelectionChange(()=>{if(visible.current)callbacks.current.onSelection(term.getSelection());});
    const links=term.registerLinkProvider({provideLinks(y,callback){
      const text=term.buffer.active.getLine(y-1)?.translateToString(true)??'';
      const matches=findTerminalPreviewLinks(text);
      callback(matches.map(match=>({text:match.url,range:{start:{x:match.start+1,y},end:{x:match.end,y}},activate:()=>callbacks.current.onPreview(match.url)})));
    }});
    let frame=0;
    const resize=()=>{if(frame||!visible.current)return;frame=requestAnimationFrame(()=>{frame=0;if(!surface.current||!visible.current||surface.current.clientWidth<20||surface.current.clientHeight<20)return;addon.fit();sendResize.current();});};
    const size=new ResizeObserver(resize);size.observe(surface.current);resize();
    window.addEventListener('resize',resize);
    return()=>{cancelAnimationFrame(frame);size.disconnect();themes.disconnect();window.removeEventListener('resize',resize);links.dispose();selection.dispose();data.dispose();emulator.current=null;fit.current=null;term.dispose();};
  },[terminal.id]);

  const baseProjectId=base.project_id,baseTargetKind=base.target.kind,baseTargetId=base.target.id;
  useEffect(()=>{
    if(!terminalAlive(current.current)){setPhase('disconnected');return;}
    const scopeBase:Scope={project_id:baseProjectId,target:{kind:baseTargetKind,id:baseTargetId}};
    let disposed=false,reconnect:ReturnType<typeof setTimeout>|undefined,attempt=0;
    let stopReconnect=false;
    const attach=()=>{
      if(disposed||stopReconnect)return;
      setPhase('connecting');
      const url=new URL(`/api/v1/terminals/${encodeURIComponent(terminal.id)}/stream`,window.location.origin);
      url.protocol=url.protocol==='https:'?'wss:':'ws:';
      for(const [key,value]of Object.entries({project_id:baseProjectId,target_kind:baseTargetKind,target_id:baseTargetId,after:String(cursor.current),epoch:epoch.current}))url.searchParams.set(key,value);
      const ws=new WebSocket(url);socket.current=ws;inputSequence.current=0;
      discardInput();
      let ready=false,dimensions='';
      drainInput.current=()=>{
        if(disposed||socket.current!==ws||!inputReady.current||inputFlight.current!==null||ws.readyState!==WebSocket.OPEN||current.current.status!=='running')return;
        const next=pendingInput.current[inputHead.current];if(!next)return;
        // 8K UTF-16 units also keep worst-case JSON escaped control characters
        // below a 64KiB WebSocket frame. Never cut a surrogate pair in half.
        let end=Math.min(next.text.length,next.offset+8192);
        if(end<next.text.length){const previous=next.text.charCodeAt(end-1),following=next.text.charCodeAt(end);if(previous>=0xd800&&previous<=0xdbff&&following>=0xdc00&&following<=0xdfff)end--;}
        const data=next.text.slice(next.offset,end);next.offset=end;
        if(end===next.text.length)inputHead.current++;
        if(inputHead.current===pendingInput.current.length){pendingInput.current=[];inputHead.current=0;}
        else if(inputHead.current>64){pendingInput.current=pendingInput.current.slice(inputHead.current);inputHead.current=0;}
        const sequence=++inputSequence.current;inputFlight.current=sequence;
        try{ws.send(JSON.stringify({type:'input',epoch:epoch.current,input_seq:sequence,data}));}
        catch{if(discardInput())setInputLoss(discardedInputMessage());ws.close();}
      };
      sendResize.current=()=>{const term=emulator.current;if(!ready||!term||ws.readyState!==WebSocket.OPEN||!visible.current)return;
        const next=`${term.cols}:${term.rows}`;if(next!==dimensions){dimensions=next;ws.send(JSON.stringify({type:'resize',cols:term.cols,rows:term.rows}));}};
      ws.onmessage=event=>{
        if(disposed||socket.current!==ws)return;
        let message:any;try{message=JSON.parse(String(event.data));}catch{setError(tr('终端返回了无效数据。','Terminal returned invalid data.'));return;}
        if(message.type==='ready'){
          if(typeof message.epoch!=='string'||message.terminal?.id!==terminal.id){ws.close();return;}
          if((epoch.current&&epoch.current!==message.epoch)||message.gap){
            if(epoch.current&&epoch.current!==message.epoch){if(discardInput())setInputLoss(discardedInputMessage());inputSequence.current=0;}
            renderGeneration.current++;cursor.current=Number(message.replay_from)||0;queued.current=cursor.current;
            emulator.current?.write(tr('\x1bc\x1b[90m[显示可恢复的最近输出]\x1b[0m\r\n','\x1bc\x1b[90m[Showing available recent output]\x1b[0m\r\n'));
          }
          epoch.current=message.epoch;ready=true;inputReady.current=true;attempt=0;setPhase('connected');setError('');current.current=message.terminal;callbacks.current.onState(message.terminal);
          stopReconnect=['exited','failed','disconnected'].includes(message.terminal.status);
          if(visible.current){fit.current?.fit();sendResize.current();}return;
        }
        if(message.type==='input_ack'){
          if(message.epoch===epoch.current&&Number.isSafeInteger(message.input_seq)&&message.input_seq===inputFlight.current){inputFlight.current=null;drainInput.current();}
          return;
        }
        if(message.type==='output'){
          if(!ready||message.epoch!==epoch.current||!Number.isSafeInteger(message.seq)||message.seq<0||typeof message.data!=='string')return;
          if(message.seq<=queued.current){
            // A reconnect can replay bytes that the old attachment already queued.
            emulator.current?.write('',()=>{if(!disposed&&socket.current===ws&&message.epoch===epoch.current&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'ack',seq:cursor.current}));});return;
          }
          queued.current=message.seq;
          if(message.data&&!outputSeen.current){outputSeen.current=true;setHasOutput(true);}
          const outputEpoch=epoch.current;
          const generation=renderGeneration.current;
          emulator.current?.write(message.data,()=>{
            if(epoch.current!==outputEpoch||renderGeneration.current!==generation)return;
            cursor.current=Math.max(cursor.current,message.seq);
            if(!disposed&&socket.current===ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'ack',seq:cursor.current}));
          });return;
        }
        if(message.type==='state'&&message.terminal?.id===terminal.id){current.current=message.terminal;callbacks.current.onState(message.terminal);if(['exited','failed','disconnected'].includes(message.terminal.status)){stopReconnect=true;if(discardInput())setInputLoss(discardedInputMessage());}return;}
        if(message.type==='detached'){if(discardInput())setInputLoss(discardedInputMessage());stopReconnect=true;setPhase('detached');setError(tr('此终端已在另一个窗口打开。','This terminal is open in another window.'));ws.close();return;}
        if(message.type==='error'){
          setError(message.error?.message??tr('终端连接失败','Terminal connection failed'));
          if(['AUTH_REQUIRED','SCOPE_DENIED','NOT_FOUND','TERMINAL_CLOSED','TERMINAL_DISCONNECTED','TERMINAL_RESTARTED'].includes(message.error?.code))stopReconnect=true;
          if(['TERMINAL_CLOSED','TERMINAL_DISCONNECTED','TERMINAL_RESTARTED'].includes(message.error?.code)){
            void read('terminals.get',{...scopeBase,terminal_id:terminal.id}).then(record=>{if(!disposed&&record.id===terminal.id)callbacks.current.onState(record);}).catch(()=>{});
          }
        }
      };
      ws.onclose=event=>{
        if(disposed||socket.current!==ws)return;
        if(discardInput())setInputLoss(discardedInputMessage());
        if(!stopReconnect)setPhase('disconnected');
        if([4401,4403,1008].includes(event.code))stopReconnect=true;
        if(!stopReconnect)reconnect=setTimeout(attach,Math.min(10000,750*2**attempt++));
      };
      ws.onerror=()=>{if(!disposed)setError(tr('终端连接中断，正在重连。','Terminal connection interrupted. Reconnecting.'));};
    };
    attach();
    return()=>{disposed=true;clearTimeout(reconnect);if(discardInput())toast(discardedInputMessage());socket.current?.close();socket.current=null;sendResize.current=()=>{};drainInput.current=()=>{};};
  },[terminal.id,baseProjectId,baseTargetKind,baseTargetId,retry]);
  useEffect(()=>{if(active){fit.current?.fit();sendResize.current();emulator.current?.focus();callbacks.current.onSelection(emulator.current?.getSelection()??'');}else emulator.current?.blur();},[active]);
  const menu=useContextMenuState();
  const paste=async(term:Terminal)=>{
    const text=await readClipboardText();
    if(emulator.current!==term)return;
    if(text===null)toast(tr('无法读取剪贴板，请按 {0} 粘贴','Could not read the clipboard. Press {0} to paste.',{0:pasteKeys()}),'info');
    else if(text)term.paste(text);
    term.focus();
  };
  const openMenu=(event:ReactMouseEvent<HTMLDivElement>)=>{
    const term=emulator.current;if(!term)return;
    const text=term.getSelection();
    // xterm has already moved its input under the pointer, so this is a text field to the browser.
    menu.show(event,{label:tr('终端','Terminal'),groups:[
      [{id:'attach',label:tr('附加到对话','Attach to chat'),icon:menuIcon('plus'),disabled:!onAttach,onSelect:onAttach}],
      [{...copyItem(text,{disabled:!text}),onSelect:()=>void copyWithToast(text).then(()=>term.focus())},
        {id:'paste',label:tr('粘贴','Paste'),shortcut:pasteKeys(),disabled:terminal.status!=='running'||phase!=='connected',onSelect:()=>void paste(term)},
        {id:'select-all',label:tr('全选','Select all'),onSelect:()=>term.selectAll()}],
    ]},{editable:true,overSelection:true,origin:term.textarea??null,at:event.currentTarget});
  };
  return <div className="terminal-session" hidden={!active}>
    <div className="terminal-canvas" ref={surface} onContextMenu={openMenu} style={!terminalAlive(terminal)&&!hasOutput?{display:'none'}:undefined}/>
    {menu.element}
    {!terminalAlive(terminal)&&!hasOutput?<div className="terminal-empty"><Icon name="terminal" size={26}/><strong>{terminalStatus(terminal)}</strong>
      {restartableLocal(terminal)?<span>{tr('上次终端已随应用关闭。','The previous terminal ended when the app closed.')}</span>:null}
      <Button busy={reopening} onClick={onReopen}>{tr('重新打开终端','Open a new terminal')}</Button></div>:null}
    <footer className="terminal-status"><span>{!terminalAlive(terminal)?terminalStatus(terminal):phase==='connected'?(terminal.status==='running'?tr('已连接','Connected'):terminalStatus(terminal)):phase==='connecting'?tr('正在连接…','Connecting…'):phase==='detached'?tr('已分离','Detached'):tr('连接已断开','Disconnected')}</span>
      {terminal.exit_code!==null&&terminal.exit_code!==undefined?<span>{tr('退出码','Exit code')} {terminal.exit_code}</span>:null}
      {error?<span className="terminal-error" role="status">{error}</span>:null}
      {inputLoss?<span className="terminal-error" role="status">{inputLoss}</span>:null}
      {terminalAlive(terminal)&&(phase==='disconnected'||phase==='detached')?<button type="button" onClick={()=>setRetry(value=>value+1)}>{tr('重新连接','Reconnect')}</button>:null}
      {!terminalAlive(terminal)&&hasOutput?<button type="button" disabled={reopening} onClick={onReopen}>{tr('重新打开终端','Open a new terminal')}</button>:null}
    </footer>
  </div>;
}

export type TerminalFocusRequest = { node_id?: string; terminal_id?: string; nonce: number };

export function TerminalPane({base,active,focusRequest,onPreview,nativeView}:{base:Scope;active:boolean;nativeView?:boolean;focusRequest?:TerminalFocusRequest;onPreview?:(browser:Data<'task_browsers.open'>)=>void}){
  useLocale();
  const pane=useRef<HTMLElement>(null);
  const key=`crossnode.terminals.v1.${base.project_id}.${base.target.kind}.${base.target.id}`;
  const [saved]=useState(()=>preferences(key));
  const [node,setNode]=useState(saved.node_id),[selected,setSelected]=useState(saved.selected);
  const [terminals,setTerminals]=useState<TerminalRecord[]>([]);
  const [loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false);
  const [error,setError]=useState<ReturnType<typeof toApiError>>();
  const [selection,setSelection]=useState('');
  const [selectionNote,setSelectionNote]=useState(''),[attaching,setAttaching]=useState(false);
  const [showHistory,setShowHistory]=useState(false);
  const selectionBusy=useRef(false);
  const pending=useRef(saved.pending),working=useRef(false),alive=useRef(true),autoStarted=useRef(false);
  const dismissed=useRef(new Set(saved.dismissed));
  const stateGeneration=useRef(0),reloadSequence=useRef(0),activated=useRef(false);
  const listLoading=useRef(false),knownTerminals=useRef<TerminalRecord[]>([]);
  const baseProjectId=base.project_id,baseTargetKind=base.target.kind,baseTargetId=base.target.id;
  const targets=useResource(`terminal-targets:${baseProjectId}:${baseTargetKind}:${baseTargetId}`,signal=>read('terminals.targets',{project_id:baseProjectId,target:{kind:baseTargetKind,id:baseTargetId}},signal));
  const reloadTargets=targets.reload;
  const accept=useCallback((terminal:TerminalRecord)=>{if(!dismissed.current.has(terminal.id)){stateGeneration.current++;setTerminals(previous=>[...previous.filter(item=>item.id!==terminal.id),terminal].sort((a,b)=>a.created_at.localeCompare(b.created_at)));}},[]);
  const save=useCallback((patch:Partial<Preferences>)=>{try{localStorage.setItem(key,JSON.stringify({...preferences(key),...patch}));}catch{}},[key]);
  const reload=useCallback(async()=>{
    const generation=stateGeneration.current,sequence=++reloadSequence.current;
    listLoading.current=true;
    try{const result=await read('terminals.list',{project_id:baseProjectId,target:{kind:baseTargetKind,id:baseTargetId}});if(alive.current&&sequence===reloadSequence.current){knownTerminals.current=result.terminals;if(generation===stateGeneration.current)setTerminals(result.terminals.filter(item=>!dismissed.current.has(item.id)));setLoaded(true);}}
    catch(failure){if(alive.current){setError(toApiError(failure));setLoaded(true);}}
    finally{if(sequence===reloadSequence.current)listLoading.current=false;}
  },[baseProjectId,baseTargetKind,baseTargetId]);
  useEffect(()=>{alive.current=true;void reload();return()=>{alive.current=false;};},[reload]);
  useEffect(()=>{if(!active){autoStarted.current=false;return;}if(activated.current){autoStarted.current=false;void reload();reloadTargets();}activated.current=true;},[active,reload,reloadTargets]);
  const lastFocusNonce=useRef(0);
  useEffect(()=>{
    if(!focusRequest||!focusRequest.nonce||focusRequest.nonce===lastFocusNonce.current)return;
    lastFocusNonce.current=focusRequest.nonce;
    if(focusRequest.node_id)setNode(focusRequest.node_id);
    if(focusRequest.terminal_id){
      setSelected(focusRequest.terminal_id);
      const matched=knownTerminals.current.find(item=>item.id===focusRequest.terminal_id);
      if(matched&&!terminalAlive(matched))setShowHistory(true);
    }
  },[focusRequest]);
  useEffect(()=>{save({node_id:node,selected});},[save,node,selected]);
  const available=targets.data?.targets.find(item=>item.node_id===node);
  const sessions=terminals.filter(item=>item.node_id===node);
  const living=sessions.filter(terminalAlive),history=sessions.filter(item=>!terminalAlive(item));
  const tabs=showHistory?sessions:living;
  const current=sessions.find(item=>item.id===selected&&(showHistory||terminalAlive(item)))??living.at(-1)??sessions.at(-1);
  const create=useEventCallback(async(method:CreateMethod='terminals.create')=>{
    if(working.current||!available)return;
    working.current=true;setBusy(true);setError(undefined);
    try{const request=pending.current??{id:newId('terminal'),node_id:node,method,...measureTerminalViewport(pane.current)};pending.current=request;save({pending:request});
      const terminal=await mutate(request.method,{...base,id:request.id,node_id:request.node_id,cols:request.cols,rows:request.rows},tr('打开终端','Open terminal'),{project_id:base.project_id});
      pending.current=undefined;save({pending:undefined,selected:terminal.id});if(alive.current){accept(terminal);setNode(terminal.node_id);setSelected(terminal.id);}}
    catch(failure){const failureState=toApiError(failure);if(!failureState.uncertain){pending.current=undefined;save({pending:undefined});}if(alive.current)setError(failureState);}
    finally{working.current=false;if(alive.current)setBusy(false);}
  });
  useEffect(()=>{
    if(!active||!loaded||listLoading.current||!targets.data||error||autoStarted.current)return;
    autoStarted.current=true;
    const existing=pending.current&&terminals.find(item=>item.id===pending.current!.id);
    if(existing){pending.current=undefined;save({pending:undefined});setSelected(existing.id);setNode(existing.node_id);if(terminalAlive(existing))return;}
    if(node!=='local'||pending.current)return;
    const live=terminals.filter(item=>item.node_id===node&&terminalAlive(item)).at(-1);
    if(live){setSelected(live.id);return;}
    const knownLocal=knownTerminals.current.filter(item=>item.node_id==='local')
      .sort((a,b)=>a.updated_at.localeCompare(b.updated_at)||a.created_at.localeCompare(b.created_at));
    const latest=knownLocal.at(-1);
    // Older exits must not prevent recovery of the terminal used most recently.
    // Include dismissed records so explicitly closing the latest terminal stays final.
    if(!latest||(restartableLocal(latest)&&!dismissed.current.has(latest.id)))void create('terminals.ensure');
  },[active,loaded,targets.data,terminals,node,error,save,create]);
  const close=async(id:string)=>{
    if(working.current)return;working.current=true;setBusy(true);setError(undefined);
    try{const terminal=await mutate('terminals.close',{...base,terminal_id:id},tr('结束终端','Close terminal'),{project_id:base.project_id});
      dismissed.current.add(id);save({dismissed:[...dismissed.current]});
      stateGeneration.current++;
      if(alive.current){setTerminals(previous=>previous.filter(item=>item.id!==id));if(selected===id)setSelected('');}}
    catch(failure){if(alive.current)setError(toApiError(failure));}finally{working.current=false;if(alive.current)setBusy(false);}
  };
  const preview=async(url:string)=>{
    if(!current)return;
    try{const tab=await mutate('terminals.preview',{...base,terminal_id:current.id,id:newId('terminal-browser'),url,...(nativeView?{native_view:true}:{})},tr('预览终端服务','Preview terminal service'),{project_id:base.project_id});onPreview?.(tab);}
    catch(failure){if(alive.current)setError(toApiError(failure));}
  };
  const attachSelection=async()=>{
    if(!current||!selection||selectionBusy.current)return;
    selectionBusy.current=true;setAttaching(true);setSelectionNote('');
    try{
      const result=await attachTerminalSelection({...base,terminal_id:current.id,text:selection});
      if(!alive.current)return;
      if(result.ok){setSelection('');setSelectionNote(tr('已附加到输入框','Added to the chat draft'));}
      else setSelectionNote(result.reason==='too_large'?tr('选中内容与草稿合计超出消息长度，请缩小选择。','The selection and draft exceed the message length. Select less text.')
        :result.reason==='uncertain'?tr('附加结果未确认，请先检查输入框。','Attachment is unconfirmed. Check the chat draft before retrying.')
        :tr('请返回对应会话的输入框后重试。','Return to this conversation’s composer and try again.'));
    }catch{if(alive.current)setSelectionNote(tr('附加结果未确认，请先检查输入框。','Attachment is unconfirmed. Check the chat draft before retrying.'));}
    finally{selectionBusy.current=false;if(alive.current)setAttaching(false);}
  };
  const tabMenu=useContextMenuState();
  const openTabMenu=(event:ReactMouseEvent<HTMLDivElement>,session:TerminalRecord,name:string)=>{
    const tab=event.currentTarget;
    tabMenu.show(event,{label:tr('终端','Terminal'),header:{title:tr('终端','Terminal'),meta:terminalStatus(session),preview:name},groups:[
      [{id:'close',label:tr('结束终端','Close terminal'),icon:menuIcon('close'),danger:true,disabled:busy,onSelect:()=>void close(session.id)}],
    ]},{highlight:tab,origin:tab.querySelector<HTMLElement>('[role=tab]')});
  };
  return <section ref={pane} className="terminal-pane" hidden={!active} aria-label={tr('会话终端','Conversation terminal')}>
    <header className="terminal-toolbar">
      <Select aria-label={tr('终端运行位置','Terminal machine')} value={node} disabled={busy||!!pending.current} onChange={event=>{setNode(event.target.value);setSelected('');setSelection('');}}>
        {(targets.data?.targets??[{node_id:'local',name:tr('本机','Local'),kind:'local'}]).map(item=><option key={item.node_id} value={item.node_id}>{item.kind==='local'?tr('本机','Local'):item.name}</option>)}
      </Select><span className="terminal-machine-detail" title={current?.cwd}>{[current?.username??available?.username,current?.shell??available?.shell].filter(Boolean).join(' · ')}</span>
      <Button small iconOnly icon="plus" disabled={busy||!available} onClick={()=>void create()}>{tr('新建终端','New terminal')}</Button>
      {history.length?<Button small variant="quiet" aria-pressed={showHistory} onClick={()=>setShowHistory(value=>!value)}>{tr('历史','History')} {history.length}</Button>:null}
      <Button small disabled={!selection} busy={attaching} onClick={()=>void attachSelection()}>{tr('附加到对话','Attach to chat')}</Button>
    </header>
    {selectionNote?<div className="terminal-status" role="status">{selectionNote}</div>:null}
    <ErrorNote error={error??targets.error} onRetry={()=>{setError(undefined);void reload();targets.reload();}}/>
    {pending.current&&!busy?<Button small onClick={()=>void create()}>{tr('按原编号重试','Retry original request')}</Button>:null}
    {!loaded?<Loading label={tr('读取终端','Loading terminals')}/>:null}
    {!!tabs.length&&<div className="terminal-tabs" role="tablist" aria-label={tr('终端会话','Terminal sessions')}>{tabs.map((session,index)=><div key={session.id} data-selected={session.id===current?.id} onContextMenu={event=>openTabMenu(event,session,session.name||`Terminal ${index+1}`)}>
      <button type="button" role="tab" aria-selected={session.id===current?.id} onClick={()=>{setSelected(session.id);setSelection('');}}>{session.name||`Terminal ${index+1}`}{session.status!=='running'?<small>{terminalStatus(session)}</small>:null}</button>
      <button type="button" disabled={busy} aria-label={tr('结束终端','Close terminal')} title={tr('结束终端','Close terminal')} onClick={()=>void close(session.id)}><Icon name="close" size={12}/></button>
    </div>)}</div>}
    {tabMenu.element}
    {sessions.filter(session=>terminalAlive(session)||session.id===current?.id).map(session=><TerminalSurface key={session.id} base={base} terminal={session} active={active&&session.id===current?.id} onState={accept} onSelection={setSelection} onAttach={selection&&!attaching?()=>void attachSelection():undefined} onPreview={url=>void preview(url)} onReopen={()=>void create('terminals.ensure')} reopening={busy}/>)}
    {loaded&&!sessions.length?<div className="terminal-empty"><Icon name="terminal" size={26}/><Button busy={busy} disabled={!available} onClick={()=>void create()}>{available?.connected===false?tr('连接并打开终端','Connect and open terminal'):tr('打开终端','Open terminal')}</Button></div>:null}
  </section>;
}
