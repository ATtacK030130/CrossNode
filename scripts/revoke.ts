import * as fs from 'node:fs/promises';
import path from 'node:path';
import { readConfig } from '../packages/p0-host/src/host.ts';
import { Store } from '../packages/p0-host/src/store.ts';

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const configFile = option('--config'),
  grantId = option('--grant');
if (!configFile || !grantId) {
  console.error('Usage: npm run revoke -- --config <host.json> --grant <grant-id>');
  process.exitCode = 1;
} else {
  const config = await readConfig(path.resolve(configFile));
  if (!config.grants.some((grant) => grant.id === grantId))
    throw new Error('Grant is not registered in this local configuration.');
  const database = path.join(config.state_dir, 'operations.sqlite');
  await fs.access(database);
  const store = new Store(database);
  try {
    store.revoke(grantId);
    console.log(
      JSON.stringify({
        grant_id: grantId,
        revoked: true,
        scope: 'new operations; running operations retain their existing lifecycle',
      }),
    );
  } finally {
    store.close();
  }
}
