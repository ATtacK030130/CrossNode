import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';
import { browserOwnerActionSchema, browserViewportSchema } from './browser-live.ts';
import { PUBLIC_WEB_SERVICE_ID } from '../../contracts/src/browser-target.ts';

export const browserTaskTargetSchema = z
  .object({
    kind: z.enum(['conversation', 'team_conversation']),
    id,
  })
  .strict();
export type BrowserTaskTarget = z.infer<typeof browserTaskTargetSchema>;
const scope = z.object({ project_id: id, target: browserTaskTargetSchema }).strict();
const tab = scope.extend({ browser_id: id });
const launchViewport = browserViewportSchema.omit({ viewer_id: true }).partial().shape;
export const taskBrowserProcedures = {
  'task_browsers.list': scope,
  'task_browsers.clear_profile': scope,
  'task_browsers.configure': scope.extend({
    enabled: z.boolean(),
    service_ids: z.array(id).max(32),
    web_enabled: z.boolean().optional(),
  }),
  'task_browsers.open': scope
    .extend({
      id,
      service_id: id.optional(),
      url: z.string().min(1).max(2000).optional(),
      ...launchViewport,
      native_view: z.boolean().optional(),
      owner_profile: z.enum(['project', 'temporary']).optional(),
      initial_snapshot: z.boolean().optional(),
    })
    .refine(
      (input) =>
        Boolean(input.url) ||
        (Boolean(input.service_id) && input.service_id !== PUBLIC_WEB_SERVICE_ID),
      { message: 'Provide a website URL or a local service ID.' },
    ),
  'task_browsers.open_file': scope.extend({
    id,
    path: z.string().trim().min(1).max(4096),
    ...launchViewport,
    native_view: z.boolean().optional(),
    initial_snapshot: z.boolean().optional(),
  }),
  'task_browsers.prewarm': scope.extend({
    ...launchViewport,
  }),
  'task_browsers.close': tab,
  'task_browsers.state': tab,
  'task_browsers.viewport': tab.extend({ ...browserViewportSchema.shape,
    native_preset: z.enum(['fit', 'desktop', 'laptop', 'tablet', 'mobile']).optional(),
  }),
  'task_browsers.control': tab.extend({
    owner_id: id,
    action: z.enum(['take', 'return', 'disconnect']),
    control_epoch: z.number().int().nonnegative().optional(),
    automatic: z.boolean().optional(),
  }),
  'task_browsers.input': tab.extend({
    owner_id: id,
    control_epoch: z.number().int().nonnegative(),
    viewport_epoch: z.number().int().positive(),
    sequence: z.number().int().positive(),
    input: browserOwnerActionSchema,
  }),
  'task_browsers.stop': tab.extend({
    owner_id: id.optional(),
    navigation_id: z.number().int().positive().optional(),
  }),
  'task_browsers.pick': z.discriminatedUnion('action', [
    tab.extend({ action: z.literal('start') }),
    tab.extend({ action: z.literal('cancel') }),
    tab.extend({
      action: z.literal('hover'),
      x: z.number().finite().min(0).max(4096),
      y: z.number().finite().min(0).max(4096),
      page_revision: z.number().int().positive(),
      viewport_epoch: z.number().int().positive(),
    }),
    tab.extend({
      action: z.literal('select'),
      x: z.number().finite().min(0).max(4096),
      y: z.number().finite().min(0).max(4096),
      page_revision: z.number().int().positive(),
      viewport_epoch: z.number().int().positive(),
    }),
    tab.extend({
      action: z.literal('screenshot'),
      page_revision: z.number().int().positive(),
      viewport_epoch: z.number().int().positive(),
      rect: z
        .object({
          x: z.number().finite().min(0).max(4096),
          y: z.number().finite().min(0).max(4096),
          width: z.number().finite().positive().max(4096),
          height: z.number().finite().positive().max(4096),
        })
        .strict(),
      label: z.string().max(80).optional(),
    }),
  ]),
} as const;
