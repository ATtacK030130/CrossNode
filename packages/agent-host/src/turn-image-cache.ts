import { z } from 'zod';
import {
  attachmentTransportLimits, imageLimitsForProvider, nativeImageInputsSchema, rasterMediaTypes, validateNativeImageInputs,
  type AgentImageInput,
} from './image-input.ts';

const maxEntries = 32;
const maxEncodedBytes = 16 * 1024 * 1024;
type Provider = Parameters<typeof imageLimitsForProvider>[0];
const key = (image: Omit<AgentImageInput,'image_base64'>) =>
  JSON.stringify([image.sha256,image.bytes,image.mime_type]);

/** Host-side references contain no authority. The session has already checked the
 * current grant and verified every attachment, including repeated inputs. */
export function packTurnImages(images: readonly AgentImageInput[], known?: ReadonlySet<string>) {
  const seen = new Set(known);
  const keys: string[] = [];
  let saved = 0, references = 0;
  const wire = images.map(image => {
    const id = key(image);
    keys.push(id);
    if (!seen.has(id)) { seen.add(id); return image; }
    const ref = {image_ref:true,sha256:image.sha256,bytes:image.bytes,mime_type:image.mime_type};
    saved += image.image_base64.length + '"image_base64":""'.length - '"image_ref":true'.length;
    references++;
    return ref;
  });
  // Don't add an extra validation pass to a cold batch of oversized inputs
  // which cannot populate the cache and contains no repeated images.
  const enabled = !images.length || references>0 || images.some(image=>image.image_base64.length<=maxEncodedBytes);
  return {wire, keys, saved, references, enabled};
}

const imageRef = z.object({
  image_ref:z.literal(true), sha256:z.string().regex(/^sha256:[a-f0-9]{64}$/),
  bytes:z.number().int().positive(), mime_type:z.enum(rasterMediaTypes),
}).strict();

const receipt = z.object({
  session:z.string().min(1).max(512),
  indices:z.array(z.number().int().nonnegative()).max(maxEntries).optional(),
}).strict();
export type ImageManifest = {session:string; keys:Set<string>};

/** Only selected positions go in the durable receipt. The coordinator never
 * learns any new content identifiers or base64 from a worker. */
export function readImageManifest(value:unknown, sent:string[]|undefined, previous?:ImageManifest):ImageManifest|undefined {
  const parsed=receipt.safeParse(value);
  if (!parsed.success) return;
  const {session,indices}=parsed.data;
  if (!indices) return !sent?.length && previous?.session===session ? previous : undefined;
  if (!sent || !indices.length || indices.some(i=>i>=sent.length)) return;
  return {session,keys:new Set(indices.map(i=>sent[i]))};
}

/** Private to one durable worker, never shared between leases or saved to disk.
 * Keep only the last successful image batch. Text-only turns can retain it. */
export class TurnImageCache {
  private session?:string;
  private readonly retained=new Map<string,AgentImageInput>();
  private readonly lease:string;

  constructor(lease:string) { this.lease=lease; }

  expand(wire:unknown):unknown {
    const command=wire as {input?:Record<string,unknown>} | null;
    const input=command?.input;
    if (!input || input.image_refs!==true) return wire;
    if (input.dsh_lease_id!==this.lease || !Array.isArray(input.images) ||
        input.images.length>attachmentTransportLimits.count ||
        typeof input.provider!=='string' || !imageLimitsForProvider(input.provider as Provider))
      throw Error('Invalid image transfer.');
    if (!input.images.length) return wire;
    const previous = !input.fork && this.session && input.resume===this.session ? this.retained : undefined;
    const batch=new Map<string,AgentImageInput>();
    const images=input.images.map(item=>{
      if (item?.image_ref===true) {
        const id=key(imageRef.parse(item));
        const image=batch.get(id) ?? previous?.get(id);
        if (!image) throw Error('Unconfirmed image reference.');
        return image;
      }
      const image=nativeImageInputsSchema.parse([item])[0];
      batch.set(key(image),image);
      return image;
    });
    // Enforce limits on expanded inputs, including duplicate positions. Check
    // SHA-256, length, encoding and format before claim, even for cache hits.
    validateNativeImageInputs(images,imageLimitsForProvider(input.provider as Provider));
    // journal.claim binds the untouched, compact wire representation.
    return {...command,input:{...input,images}};
  }

  finish(session:string|null|undefined,images:AgentImageInput[]) {
    if (!session || this.session!==session || images.length) this.retained.clear();
    this.session=session ?? undefined;
    if (!session) return;
    if (!images.length) return this.retained.size ? {session} : undefined;
    const indices:number[]=[];
    let remaining=maxEncodedBytes;
    for(let i=0;i<images.length && indices.length<maxEntries;i++){
      const image=images[i],id=key(image);
      if (this.retained.has(id) || image.image_base64.length>remaining) continue;
      remaining-=image.image_base64.length;
      // Detach substrings from the source JSON. A retained thumbnail must
      // never pin a much larger command or neighboring image in V8.
      this.retained.set(id,structuredClone(image));
      indices.push(i);
    }
    return indices.length ? {session,indices} : undefined;
  }
}
