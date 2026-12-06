import { z } from 'zod';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  toolSchemas,
  invokeSchema,
  hostConfigSchema,
  bridgeConfigSchema,
} from '../packages/contracts/src/index.ts';

const destination = path.resolve('packages/contracts/generated');
await fs.mkdir(destination, { recursive: true });
const schemas = {
  invoke: invokeSchema,
  host_config: hostConfigSchema,
  bridge_config: bridgeConfigSchema,
  ...toolSchemas,
};
for (const [name, schema] of Object.entries(schemas))
  await fs.writeFile(
    path.join(destination, name + '.schema.json'),
    JSON.stringify(z.toJSONSchema(schema, { target: 'draft-2020-12' }), null, 2) + '\n',
  );
console.log(
  `Exported ${Object.keys(schemas).length} schemas. Runtime Zod validation remains authoritative for cross-field constraints.`,
);
