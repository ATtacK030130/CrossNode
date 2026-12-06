import {
  validateElicitationResponse,
  type Elicitation,
  type ElicitationField,
  type ElicitationFormSchema,
  type ElicitationResponse,
} from '../../contracts/src/elicitation-response.ts';

export interface ElicitationFieldDraft {
  included: boolean;
  value: string | boolean | string[] | undefined;
}
export type ElicitationDrafts = Record<string, ElicitationFieldDraft>;

/** Display labels never replace the values sent back to the requesting server. */
export function elicitationOptions(field: ElicitationField): Array<{ value: string; label: string }> {
  if (field.type === 'array') {
    if (field.items.anyOf)
      return field.items.anyOf.map(option => ({ value: option.const, label: option.title }));
    return (field.items.enum ?? []).map(value => ({ value, label: value }));
  }
  if (field.type !== 'string') return [];
  if ('oneOf' in field && field.oneOf)
    return field.oneOf.map(option => ({ value: option.const, label: option.title }));
  if ('enum' in field && field.enum)
    return field.enum.map((value, index) => ({
      value,
      label: 'enumNames' in field ? field.enumNames?.[index] ?? value : value,
    }));
  return [];
}

export function elicitationFieldNames(schema: ElicitationFormSchema, order: string[] = []) {
  return [...new Set([...order.filter(name => Object.hasOwn(schema.properties, name)), ...Object.keys(schema.properties)])];
}

/** Optional omitted values remain distinct from false, zero, an empty string or an empty list. */
export function initialElicitationDrafts(schema: ElicitationFormSchema): ElicitationDrafts {
  return Object.fromEntries(Object.entries(schema.properties).map(([name, field]) => {
    const hasDefault = field.default !== undefined;
    const value = hasDefault
      ? Array.isArray(field.default) ? [...field.default] : typeof field.default === 'number' ? String(field.default) : field.default!
      : field.type === 'array' ? [] : field.type === 'boolean' || elicitationOptions(field).length ? undefined : '';
    return [name, { included: !!schema.required?.includes(name) || hasDefault, value }];
  }));
}

export function elicitationDraftResponse(
  schema: ElicitationFormSchema,
  drafts: ElicitationDrafts,
): ElicitationResponse {
  const entries: Array<[string, string | number | boolean | string[]]> = [];
  for (const [name, field] of Object.entries(schema.properties)) {
    const draft = drafts[name];
    if (!draft?.included || draft.value === undefined) continue;
    if (field.type === 'number' || field.type === 'integer') {
      // Leave an unfilled numeric field absent so shared schema validation can report it.
      if (typeof draft.value === 'string' && draft.value.trim() !== '')
        entries.push([name, Number(draft.value)]);
    } else if (field.type === 'boolean') {
      if (typeof draft.value === 'boolean') entries.push([name, draft.value]);
    } else entries.push([name, draft.value]);
  }
  return { action: 'accept', content: Object.fromEntries(entries) };
}

/** Reuse the shared validator to identify fields without exposing answer values in errors. */
export function invalidElicitationFields(request: Extract<Elicitation, { mode: 'form' }>, response: ElicitationResponse): string[] {
  const schema = request.requested_schema;
  return Object.keys(schema.properties).filter(name => {
    const required = schema.required?.includes(name) ? [name] : [];
    const content = Object.hasOwn(response.content ?? {}, name) ? Object.fromEntries([[name, response.content![name]]]) : {};
    try {
      validateElicitationResponse({ ...request, requested_schema: { type: 'object', properties: { [name]: schema.properties[name] }, required } }, { action: 'accept', content }, { checkPatterns: false });
      return false;
    } catch { return true; }
  });
}

/** Signed paths and query strings belong only in the user-activated link, never its label. */
export function elicitationUrlTarget(value: string): { href: string; host: string; origin: string } | null {
  try {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password) return null;
    return { href: url.href, host: url.host, origin: url.origin };
  } catch { return null; }
}
