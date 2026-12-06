import * as fs from 'node:fs/promises';
import path from 'node:path';
import { serviceCall } from '../packages/connection-service/src/control.ts';
import { Store } from '../packages/p0-host/src/store.ts';
const directory = await fs.realpath(process.argv[2]);
if (
  path.dirname(directory) !== path.resolve('.crossnode') ||
  !path.basename(directory).startsWith('frontend-acceptance-')
)
  throw new Error('Only an isolated acceptance fixture may be seeded.');
if (process.argv.includes('--unknown')) {
  const store = new Store(path.join(directory, 'state', 'operations.sqlite'));
  try {
    const op = store.create('p0-developer', 'changes_apply', 'acceptance-unknown', {
      files: [
        { path: 'uncertain.txt', expected_hash: null, content: 'synthetic intent, never executed' },
      ],
      idempotency_key: 'acceptance-unknown',
    }).operation;
    store.finish(op.id, 'unknown', { synthetic_test: true });
    console.log(JSON.stringify({ operation: op.id, key: op.key }));
  } finally {
    store.close();
  }
} else {
  console.log(
    JSON.stringify(
      await serviceCall(path.join(directory, 'connection-service'), 'connections.register', {
        version: 1,
        id: 'acceptance-link',
        host_config_file: path.join(directory, 'host.json'),
        grant_id: 'p0-developer',
        node: {
          id: 'acceptance-node',
          name: '验收节点（不连接远端）',
          host: '127.0.0.1',
          username: 'fixture',
          host_key_sha256: 'SHA256:' + 'a'.repeat(43),
          remote_root: '/test',
          remote_claude: '/bin/claude',
        },
        remote_directory: '/test/bridge',
      }),
    ),
  );
}
