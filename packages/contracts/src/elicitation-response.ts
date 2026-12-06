import type {
  Elicitation,
  ElicitationCompletion,
  ElicitationField,
  ElicitationFormSchema,
  ElicitationResponse,
} from './elicitation.ts';

export type {
  Elicitation,
  ElicitationCompletion,
  ElicitationField,
  ElicitationFormSchema,
  ElicitationResponse,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseElicitationResponseShape(input: unknown): ElicitationResponse {
  const invalidShape = () => new Error('The response has an unsupported shape.');
  if (!isPlainRecord(input)) throw invalidShape();
  for (const key of Object.keys(input)) {
    if (key !== 'action' && key !== 'content') throw invalidShape();
  }
  const action = input.action;
  if (action !== 'accept' && action !== 'decline' && action !== 'cancel') throw invalidShape();
  const rawContent = input.content;
  if (rawContent === undefined) return { action };
  if (!isPlainRecord(rawContent)) throw invalidShape();
  const entries: Array<[string, string | number | boolean | string[]]> = [];
  for (const [key, value] of Object.entries(rawContent)) {
    if (typeof value === 'string') {
      if (value.length > 65536) throw invalidShape();
      entries.push([key, value]);
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw invalidShape();
      entries.push([key, value]);
    } else if (typeof value === 'boolean') {
      entries.push([key, value]);
    } else if (Array.isArray(value)) {
      if (
        value.length > 1024 ||
        !value.every((item): item is string => typeof item === 'string' && item.length <= 65536)
      )
        throw invalidShape();
      entries.push([key, [...value]]);
    } else {
      throw invalidShape();
    }
  }
  return { action, content: Object.fromEntries(entries) };
}

/** No answer values enter errors. Regex checks belong in an isolated Host worker. */
export function validateElicitationResponse(
  request: Elicitation,
  input: unknown,
  options: { checkPatterns?: boolean } = {},
): ElicitationResponse {
  const response = parseElicitationResponseShape(input);
  if (JSON.stringify(response).length > 1024 * 1024) throw new Error('The response is too large.');
  if (response.action !== 'accept' || request.mode === 'url') {
    if (response.content !== undefined) throw new Error('This response must not include form values.');
    return response;
  }
  if (!response.content) throw new Error('Form values are required.');
  const schema = request.requested_schema;
  const content = response.content;
  if (Object.keys(content).some((key) => !Object.hasOwn(schema.properties, key)))
    throw new Error('The response contains an undeclared field.');
  for (const key of schema.required ?? [])
    if (!Object.hasOwn(content, key)) throw new Error('A required field is missing.');
  for (const [key, value] of Object.entries(content)) {
    const field = schema.properties[key]!;
    const invalid = () => {
      throw new Error('A form field does not meet the requested format or limits.');
    };
    if (field.type === 'string') {
      if (typeof value !== 'string') {
        invalid();
        continue;
      }
      const length = [...value].length;
      if (
        (field.minLength !== undefined && length < field.minLength) ||
        (field.maxLength !== undefined && length > field.maxLength)
      )
        invalid();
      if (field.enum && !field.enum.includes(value)) invalid();
      if (field.oneOf && !field.oneOf.some((option) => option.const === value)) invalid();
      if (field.pattern && options.checkPatterns && !new RegExp(field.pattern, 'u').test(value))
        invalid();
      if (field.format === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) invalid();
      if (field.format === 'uri') {
        try {
          new URL(value);
        } catch {
          invalid();
        }
      }
      if (
        field.format === 'date' &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
          !Number.isFinite(Date.parse(value)) ||
          new Date(value).toISOString().slice(0, 10) !== value)
      )
        invalid();
      if (
        field.format === 'date-time' &&
        (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ||
          !Number.isFinite(Date.parse(value)))
      )
        invalid();
    } else if (field.type === 'number' || field.type === 'integer') {
      if (
        typeof value !== 'number' ||
        (field.type === 'integer' && !Number.isInteger(value)) ||
        (field.minimum !== undefined && value < field.minimum) ||
        (field.maximum !== undefined && value > field.maximum)
      )
        invalid();
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') invalid();
    } else if (field.type === 'array') {
      if (!Array.isArray(value)) {
        invalid();
        continue;
      }
      const choices = field.items.enum ?? field.items.anyOf!.map((option) => option.const);
      if (
        value.some((item) => !choices.includes(item)) ||
        new Set(value).size !== value.length ||
        (field.minItems !== undefined && value.length < field.minItems) ||
        (field.maxItems !== undefined && value.length > field.maxItems)
      )
        invalid();
    }
  }
  return response;
}
