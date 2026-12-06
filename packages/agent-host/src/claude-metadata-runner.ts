import {getSessionInfo} from '@anthropic-ai/claude-agent-sdk';
import path from 'node:path';
import {claudeSessionTitle} from './claude-metadata.ts';

// SDK getSessionInfo uses the inherited config home and bounded metadata reads.
// This dedicated process avoids mutating the shared worker's account environment.
let input='';
for await(const bytes of process.stdin){input+=bytes;if(Buffer.byteLength(input)>8192)throw Error('Metadata request too large.');}
const request=JSON.parse(input);
if(!/^[a-f0-9-]{36}$/i.test(request.session_id)||typeof request.cwd!=='string'||!path.isAbsolute(request.cwd))
  throw Error('Invalid metadata request.');
const info=await getSessionInfo(request.session_id,{dir:request.cwd});
const title=claudeSessionTitle(info,request.session_id);
// Return only title metadata, never first prompt, transcript contents or account files.
process.stdout.write(JSON.stringify({native_session_id:request.session_id,...(title?{title}:{})}));
