import { createHash } from 'node:crypto';
export function hash(data: string | Uint8Array) {
  return 'sha256:' + createHash('sha256').update(data).digest('hex');
}
export function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map(
          (key) => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key]),
        )
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
