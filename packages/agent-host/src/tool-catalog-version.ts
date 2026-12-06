import { createHash } from 'node:crypto';
import { z } from 'zod';
import { toolNames, agentToolSchemas } from '../../contracts/src/index.ts';
import { contextPolicy } from '../../contracts/src/context-policy.ts';
import { codexTitleTool } from './codex-title-tool.ts';

/** The adapter's catalog, not a claim that a resumed native thread refreshed its tools. */
export const toolCatalogVersion =
  'sha256:' +
  createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        instructions: contextPolicy,
        codexTitleTool,
        tools: toolNames.map((name) => ({ name, schema: z.toJSONSchema(agentToolSchemas[name]) })),
      }),
    )
    .digest('hex');
