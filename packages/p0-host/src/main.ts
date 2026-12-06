import path from 'node:path';
import * as fs from 'node:fs/promises';
import { Host, readConfig } from './host.ts';
import { publicError } from '../../contracts/src/index.ts';

const index = process.argv.indexOf('--config');
if (index < 0 || !process.argv[index + 1]) {
  console.error('Usage: npm start -- --config <absolute host.json>');
  process.exitCode = 1;
} else {
  try {
    const host = await Host.open(await readConfig(path.resolve(process.argv[index + 1])));
    const endpoint = await host.listen();
    await fs.writeFile(
      path.join(host.config.state_dir, 'ready.json'),
      JSON.stringify({ endpoint, node_id: host.config.node_id, protocol_version: '0.1' }, null, 2),
      { mode: 0o600 },
    );
    console.log(
      JSON.stringify({ status: 'listening', endpoint, node_id: host.config.node_id }),
    );
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await host.close();
      await fs.unlink(path.join(host.config.state_dir, 'ready.json')).catch(() => {});
      if (process.connected) process.disconnect();
    };
    process.once('SIGINT', () => {
      void stop();
    });
    process.once('SIGTERM', () => {
      void stop();
    });
    process.on('message', (message: unknown) => {
      if (
        message &&
        typeof message === 'object' &&
        (message as { type?: string }).type === 'shutdown'
      )
        void stop();
    });
  } catch (error) {
    console.error(JSON.stringify(publicError(error)));
    process.exitCode = 1;
  }
}
