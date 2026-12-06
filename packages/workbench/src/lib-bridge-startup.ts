import type {StartupEvent} from './lib-agent-activity.ts';

/** Durations come only from this session's persisted events; missing evidence is not zero. */
export function bridgeStartup(events: readonly StartupEvent[], sessionId: string) {
  const rows = [...new Map(events.filter(e=>e.session_id===sessionId).map(e=>[e.sequence,e])).values()]
    .sort((a,b)=>a.sequence-b.sequence);
  const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'?value as Record<string,unknown>:{};
  const first=(phases:string[])=>rows.find(e=>e.kind==='session.activity'&&phases.includes(String(object(e.payload).phase)));
  const duration=(start:StartupEvent|undefined,end:StartupEvent|undefined)=>{
    if(!start||!end||end.sequence<start.sequence)return null;
    const value=Date.parse(end.created_at)-Date.parse(start.created_at);
    return Number.isFinite(value)&&value>=0?value:null;
  };
  const preparation=(stages:string[])=>rows.find(e=>e.kind==='session.preparation'&&stages.includes(String(object(e.payload).stage)));
  const elapsed=(event:StartupEvent|undefined)=>{
    const value=object(event?.payload).elapsed_ms;
    return typeof value==='number'&&Number.isFinite(value)&&value>=0?value:null;
  };
  const components=preparation(['components_reused','components_uploaded']);
  const upload=rows.findLast(e=>e.kind==='session.preparation'&&object(e.payload).stage==='uploading_components');
  const bytes=object(upload?.payload).transferred_bytes;
  const cli=first(['starting_cli']),restore=first(['restoring_session']);
  const fork=first(['forking_session']);
  const forkEnd=rows.find(e=>fork&&e.sequence>fork.sequence&&
    (e.kind==='session.activity'&&object(e.payload).phase!=='forking_session'||
      object(object(e.payload).native).type==='crossnode.error'||['session.failed','session.cancelled'].includes(e.kind)));
  const accepted=first(['validating_message','configuring_permissions','submitting_message','waiting_model']);
  const waiting=first(['waiting_model']);
  const output=rows.find(e=>waiting&&e.sequence>waiting.sequence&&
    (e.kind==='message.delta'||(e.kind==='session.activity'&&['thinking','responding'].includes(String(object(e.payload).phase)))));
  const reused=rows.find(e=>e.kind==='runtime.reused');
  const separatedRuntimeCheck=preparation(['checking_previous_runtime','previous_runtime_checked']);
  return {
    component_mode: components ? String(object(components.payload).stage)==='components_reused'?'reused' as const:'uploaded' as const : null,
    upload_bytes:typeof bytes==='number'&&Number.isSafeInteger(bytes)&&bytes>=0?bytes:null,
    runtime_reused:typeof object(reused?.payload).reused==='boolean'?object(reused?.payload).reused as boolean:null,
    stages:[
      {id:'connection',milliseconds:duration(first(['connecting_node']),first(['preparing_runtime']))},
      {id:'runtime_identity',milliseconds:elapsed(preparation(['runtime_identity_ready']))},
      ...(separatedRuntimeCheck ? [
        {id:'previous_runtime_check',milliseconds:elapsed(preparation(['previous_runtime_checked']))},
        {id:'previous_runtime_close',milliseconds:elapsed(preparation(['previous_runtime_stopped']))},
      ] : [{id:'previous_runtime',milliseconds:elapsed(preparation(['previous_runtime_stopped']))}]),
      {id:'components',milliseconds:elapsed(components)},
      {id:'tunnel',milliseconds:elapsed(preparation(['tunnel_ready']))},
      {id:'file_channel',milliseconds:elapsed(preparation(['file_channel_ready']))},
      {id:'runtime_directory',milliseconds:elapsed(preparation(['runtime_directory_ready']))},
      {id:'bootstrap',milliseconds:elapsed(preparation(['bootstrap_staged']))},
      {id:'remote_preparation',milliseconds:duration(preparation(['preparing_remote_runtime']),preparation(['starting_worker']))},
      {id:'worker_start',milliseconds:elapsed(preparation(['worker_started']))},
      {id:'worker_handshake',milliseconds:elapsed(preparation(['worker_ready']))},
      {id:'turn_files',milliseconds:elapsed(preparation(['turn_files_ready']))},
      {id:'fork',milliseconds:duration(fork,forkEnd)},
      {id:'agent',milliseconds:duration(cli,restore??accepted)},
      {id:'restore',milliseconds:duration(restore,accepted)},
      {id:'submission',milliseconds:duration(first(['submitting_message']),waiting)},
      {id:'first_output',milliseconds:duration(waiting,output)},
    ],
  };
}
