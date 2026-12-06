import { elicitationSchema, validateElicitationResponse, type Elicitation } from '../../contracts/src/elicitation.ts';

const record = (value:unknown):value is Record<string,unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const optional = new Set(['$schema','required','title','description','default','format','minLength','maxLength',
  'minimum','maximum','enumNames','minItems','maxItems']);
function omitNullOptions(value:Record<string,unknown>):Record<string,unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key,item])=>item!==null || !optional.has(key)));
}

/** Rust serializes omitted optional MCP fields as null. Preserve real typed
 * values (including false/0/empty string), property names and choice ordering. */
export function normalizeCodexElicitation(request:Record<string,unknown>):Elicitation {
  const common={server_name:request.serverName,message:request.message};
  if(request.mode==='url') return elicitationSchema.parse({...common,mode:'url',url:request.url,elicitation_id:request.elicitationId});
  if(!['form','openai/form','openaiForm'].includes(String(request.mode)) || !record(request.requestedSchema))
    throw new Error('The native elicitation form is not supported.');
  const schema=omitNullOptions(request.requestedSchema);
  if(record(schema.properties)) schema.properties=Object.fromEntries(Object.entries(schema.properties).map(([name,raw])=>{
    if(!record(raw))return[name,raw];
    const field=omitNullOptions(raw);
    if(record(field.items))field.items=omitNullOptions(field.items);
    return[name,field];
  }));
  return elicitationSchema.parse({...common,mode:'form',requested_schema:schema});
}

/** App-server uses content:null for URL/decline/cancel, unlike Claude's omitted content. */
export function codexElicitationResponse(request:Elicitation,value:unknown) {
  const result=validateElicitationResponse(request,value);
  return {action:result.action,content:result.content??null};
}
