import { z } from 'zod';

/** Also a folder name and a URL segment, so it stays within what both accept everywhere. */
export const pluginIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Use lowercase letters, digits, - or _.');
const plugin = z.object({ id: pluginIdSchema }).strict();

export const pluginProcedures = {
  'plugins.list': z.object({}).strict(),
  /** A local folder (used in place), a Git address, or GitHub `owner/repo`; `#ref` picks a branch or tag. */
  'plugins.install': z.object({ source: z.string().trim().min(1).max(2000) }).strict(),
  /** Writes a starter plugin to disk and installs it from there. */
  'plugins.create': z
    .object({
      id: pluginIdSchema,
      name: z.string().trim().min(1).max(80).optional(),
      directory: z.string().trim().min(1).max(4096).optional(),
    })
    .strict(),
  'plugins.set_enabled': plugin.extend({ enabled: z.boolean() }),
  'plugins.reload': plugin,
  'plugins.update': plugin,
  'plugins.remove': plugin,
  /** Runs a handler registered by the plugin's own host.mjs. */
  'plugins.call': plugin.extend({
    method: z.string().min(1).max(200),
    params: z.unknown().optional(),
  }),
};
