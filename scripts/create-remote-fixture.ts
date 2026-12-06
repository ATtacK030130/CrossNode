import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from './fixture.ts';

const parent = path.resolve('.crossnode');
await fs.mkdir(parent, { recursive: true });
const fixture = await createFixture(path.join(parent, 'remote-' + Date.now()));
const marker = 'crossnode_' + randomUUID();
await fs.writeFile(
  path.join(fixture.root, 'probe.mjs'),
  `import path from 'node:path';\nconsole.log(JSON.stringify({platform:process.platform,workspace_name:path.basename(process.cwd()),marker:${JSON.stringify(marker)}}));\n`,
);
await fs.writeFile(
  path.join(fixture.base, 'expected-probe.json'),
  JSON.stringify(
    {
      marker,
      execution_node_id: fixture.config.node_id,
      platform: process.platform,
      workspace_root: fixture.root,
    },
    null,
    2,
  ),
);
await fs.writeFile(
  path.join(fixture.base, 'prompt.txt'),
  [
    'Use only Crossnode tools to work on the execution workspace.',
    'Read arithmetic.mjs and arithmetic.test.mjs. Fix the arithmetic function using its exact file hash. Do not change the tests or any other file.',
    'Run the registered test and probe command profiles sequentially. Retrieve each operation result before starting the next command.',
    'Use workspace_info and report the execution node, actual platform, test exit code, and the probe marker returned by the tool.',
    'Do not restore the modification; the controller will verify it independently.',
    'Do not use native file or shell tools. Stop on unknown/partial states, preserve idempotency keys after any transport error, and never claim a test passed without its operation record.',
  ].join('\n') + '\n',
);
await fs.writeFile(
  path.join(parent, 'active-remote-fixture.json'),
  JSON.stringify(
    {
      base: fixture.base,
      root: fixture.root,
      state: fixture.state,
      hostFile: fixture.hostFile,
      bridgeFile: fixture.bridgeFile,
      tokenFile: fixture.tokenFile,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify(
    { base: fixture.base, host_config: fixture.hostFile, workspace: fixture.root },
    null,
    2,
  ),
);
