import path from 'node:path';
import * as fs from 'node:fs/promises';
import { createFixture } from './fixture.ts';

const parent = path.resolve('.crossnode');
await fs.mkdir(parent, { recursive: true });
const base = path.join(parent, 'development-' + Date.now());
const fixture = await createFixture(base);
console.log(
  JSON.stringify(
    {
      host_config: fixture.hostFile,
      bridge_config: fixture.bridgeFile,
      workspace: fixture.root,
      capability_expires_at: fixture.config.grants[0].expires_at,
      next: 'npm start -- --config "' + fixture.hostFile + '"',
    },
    null,
    2,
  ),
);
