import {durableMaxFrameBytes} from './durable-runtime.ts';

export const controlProtocolVersion = 1;
// A complete small turn fits in a single existing stage chunk.
export const singleTurnPayloadLimit = 256 * 1024;
export const controlMetadataLimit = 64 * 1024;
export const controlPayloadLimit = durableMaxFrameBytes + 1024;
export interface ControlFrame {meta: Record<string, any>; payload: Buffer}
const invalid = () => Object.assign(new Error('Invalid remote control frame.'), {code:'CONTROL_PROTOCOL_INVALID'});
const utf8FatalDecoder = new TextDecoder('utf-8', {fatal: true});

export interface ControlFrameWritable {
  write(chunk: Buffer, cb?: (error?: Error | null) => void): boolean;
  cork?: () => void;
  uncork?: () => void;
}

/** Encode only the 8-byte header + UTF-8 metadata JSON into one small Buffer,
 * letting callers stream large payloads directly without a full payload copy. */
export function encodeControlFrameHeader(meta: Record<string, unknown>, payloadLength = 0): Buffer {
  const json=Buffer.from(JSON.stringify(meta));
  if(!json.length||json.length>controlMetadataLimit||!Number.isSafeInteger(payloadLength)||payloadLength<0||payloadLength>controlPayloadLimit)throw invalid();
  const packet=Buffer.allocUnsafe(8+json.length);
  packet.writeUInt32BE(json.length,0);
  packet.writeUInt32BE(payloadLength,4);
  json.copy(packet,8);
  return packet;
}

export function encodeControlFrame(meta: Record<string, unknown>, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header=encodeControlFrameHeader(meta,payload.length);
  return payload.length?Buffer.concat([header,payload],header.length+payload.length):header;
}

/** Write a control frame to a Writable/Socket without Buffer.concat copying large
 * payloads. Uses cork()/uncork() when supported to keep header+payload coalesced. */
export function writeControlFrame(
  stream: ControlFrameWritable,
  meta: Record<string, unknown>,
  payload?: Buffer,
  callback?: (error?: Error | null) => void,
): boolean {
  const body=payload&&payload.length?payload:undefined;
  const header=encodeControlFrameHeader(meta,body?body.length:0);
  if(!body)return stream.write(header,callback);
  const corked=typeof stream.cork==='function'&&typeof stream.uncork==='function';
  if(corked)stream.cork!();
  try{
    const firstOk=stream.write(header);
    const secondOk=stream.write(body,callback);
    return firstOk&&secondOk;
  }finally{
    if(corked)stream.uncork!();
  }
}

/** Bounded framing with one allocation per body, rather than concatenating
 * every incoming chunk of a large tool event or attachment. */
export class ControlFrameDecoder {
  private header=Buffer.alloc(8);private headerUsed=0;
  private body?:Buffer;private bodyUsed=0;private metadataBytes=0;
  push(chunk:Buffer):ControlFrame[]{
    const frames:ControlFrame[]=[];let offset=0;
    while(offset<chunk.length){
      if(!this.body){
        const count=Math.min(8-this.headerUsed,chunk.length-offset);chunk.copy(this.header,this.headerUsed,offset,offset+count);this.headerUsed+=count;offset+=count;
        if(this.headerUsed<8)continue;
        const metadata=this.header.readUInt32BE(0),data=this.header.readUInt32BE(4);
        if(!metadata||metadata>controlMetadataLimit||data>controlPayloadLimit)throw invalid();
        this.metadataBytes=metadata;this.body=Buffer.allocUnsafe(metadata+data);this.bodyUsed=0;
      }
      const count=Math.min(this.body.length-this.bodyUsed,chunk.length-offset);chunk.copy(this.body,this.bodyUsed,offset,offset+count);this.bodyUsed+=count;offset+=count;
      if(this.bodyUsed===this.body.length){
        let meta:unknown;try{meta=JSON.parse(utf8FatalDecoder.decode(this.body.subarray(0,this.metadataBytes)));}catch{throw invalid();}
        if(!meta||typeof meta!=='object'||Array.isArray(meta))throw invalid();
        const payload=this.body.length>this.metadataBytes?this.body.subarray(this.metadataBytes):Buffer.alloc(0);
        frames.push({meta:meta as Record<string,any>,payload});
        this.body=undefined;this.headerUsed=0;this.bodyUsed=0;
      }
    }
    return frames;
  }
  get incomplete(){return this.headerUsed!==0||this.body!==undefined;}
}
