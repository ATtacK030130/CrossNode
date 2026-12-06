import { Worker } from 'node:worker_threads';
import { validateElicitationResponse, type Elicitation, type ElicitationResponse } from '../../contracts/src/elicitation.ts';

/** Third-party patterns must not block the Host event loop (or its SSH heartbeats). */
export async function validateElicitationAnswer(request:Elicitation,input:unknown):Promise<ElicitationResponse> {
  const response = validateElicitationResponse(request,input);
  if (request.mode !== 'form' || response.action !== 'accept') return response;
  const patterns = Object.entries(request.requested_schema.properties).flatMap(([key,field]) =>
    field.type === 'string' && field.pattern && Object.hasOwn(response.content!,key)
      ? [[field.pattern,response.content![key]]] : []);
  if (!patterns.length) return response;
  await new Promise<void>((resolve,reject) => {
    const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads');
      try { parentPort.postMessage(workerData.every(([pattern,value])=>new RegExp(pattern,'u').test(value))); }
      catch { parentPort.postMessage(false); }`,{eval:true,workerData:patterns});
    let finished = false;
    const finish = (valid:boolean) => {
      if (finished) return;
      finished = true; clearTimeout(timer); void worker.terminate();
      valid ? resolve() : reject(new Error('A form field does not meet its requested pattern, or validation timed out.'));
    };
    const timer = setTimeout(()=>finish(false),1500);
    worker.once('message',valid=>finish(valid === true));
    worker.once('error',()=>finish(false));
    worker.once('exit',()=>finish(false));
  });
  return response;
}
