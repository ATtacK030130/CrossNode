import { z } from 'zod';
import { modelIdentifier } from './model-identifier-pattern.ts';

export { modelIdentifier };
// Keep the Zod/JSON-Schema pattern free of Perl lookarounds so RE2-based MCP
// clients (e.g. Antigravity's Go jsonschema draft-07 validator) accept tool schemas.
export const modelIdentifierSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*(?:\[1m\])?$/);
