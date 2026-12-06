import { z } from 'zod';

const text = z.string().max(65536);
const choice = z.object({ const: text, title: text }).strict();
const common = { title: text.optional(), description: text.optional() };
const stringField = z.object({
  ...common, type: z.literal('string'), default: text.optional(),
  minLength: z.number().int().nonnegative().optional(), maxLength: z.number().int().nonnegative().optional(),
  pattern: z.string().max(4096).optional(), format: z.enum(['email','uri','date','date-time']).optional(),
  enum: z.array(text).min(1).max(1024).optional(), enumNames: z.array(text).max(1024).optional(),
  oneOf: z.array(choice).min(1).max(1024).optional(),
}).strict();
const numericField = z.object({
  ...common, type: z.enum(['number','integer']), default: z.number().finite().optional(),
  minimum: z.number().finite().optional(), maximum: z.number().finite().optional(),
}).strict();
const booleanField = z.object({ ...common, type: z.literal('boolean'), default: z.boolean().optional() }).strict();
const arrayField = z.object({
  ...common, type: z.literal('array'),
  items: z.object({type:z.literal('string').optional(), enum:z.array(text).min(1).max(1024).optional(), anyOf:z.array(choice).min(1).max(1024).optional()}).strict()
    .refine(v => Boolean(v.enum) !== Boolean(v.anyOf), 'Selection items need exactly one choice list.'),
  minItems:z.number().int().nonnegative().optional(), maxItems:z.number().int().nonnegative().optional(),
  default:z.array(text).max(1024).optional(),
}).strict();
export const elicitationFieldSchema = z.union([stringField,numericField,booleanField,arrayField]);
export type ElicitationField = z.infer<typeof elicitationFieldSchema>;
export const elicitationFormSchema = z.object({
  type:z.literal('object'), properties:z.record(z.string(),elicitationFieldSchema), required:z.array(text).max(256).optional(),
  title:text.optional(), description:text.optional(), additionalProperties:z.literal(false).optional(),
  $schema:z.string().optional(),
}).strict().superRefine((value,ctx) => {
  if (Object.keys(value.properties).length > 256) ctx.addIssue({code:'custom',message:'Too many form fields.'});
  if (value.required?.some(key => !Object.hasOwn(value.properties,key))) ctx.addIssue({code:'custom',message:'Required field is not declared.'});
});
export type ElicitationFormSchema = z.infer<typeof elicitationFormSchema>;
const source = {server_name:z.string().min(1).max(1024),message:text,title:text.optional(),display_name:text.optional(),description:text.optional()};
const safeUrl = z.string().max(16384).refine(value => {
  try {
    const u = new URL(value);
    return !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname)));
  } catch { return false; }
}, 'A secure URL or loopback HTTP URL is required.');
export const elicitationSchema = z.discriminatedUnion('mode',[
  z.object({...source,mode:z.literal('form'),requested_schema:elicitationFormSchema,property_order:z.array(text).max(256).optional()}).strict(),
  z.object({...source,mode:z.literal('url'),url:safeUrl,elicitation_id:z.string().min(1).max(4096)}).strict(),
]);
export type Elicitation = z.infer<typeof elicitationSchema>;
export const elicitationResponseSchema = z.object({
  action:z.enum(['accept','decline','cancel']),
  content:z.record(z.string(),z.union([text,z.number().finite(),z.boolean(),z.array(text).max(1024)])).optional(),
}).strict();
export type ElicitationResponse = z.infer<typeof elicitationResponseSchema>;
/** Server-reported completion of the web step; it does not certify the
 * business outcome or authorize any further action. */
export interface ElicitationCompletion { status:'completed'; completed_at:string }

export { validateElicitationResponse } from './elicitation-response.ts';
