import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ServiceControl,
  serviceDirectory,
  serviceCall,
} from '../packages/connection-service/src/control.ts';
import { safeCode } from '../packages/connection-service/src/contracts.ts';
import { manageAutostart } from '../packages/connection-service/src/autostart.ts';
import { rememberServiceLocation } from '../packages/connection-service/src/location.ts';
import {
  forkProtectedWorker,
  isProtectedRuntime,
  protectedLauncherPath,
} from '../packages/platform/src/protected-runtime.ts';

function option(name: string) {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? undefined : process.argv[i + 1];
}
function required(name: string) {
  const value = option(name);
  if (!value || value.startsWith('--')) throw new Error('Missing --' + name);
  return value;
}
async function credentials(): Promise<{ password: string }> {
  if (!process.stdin.isTTY)
    throw new Error(
      'Use an interactive terminal for --password. Passwords cannot be passed in arguments.',
    );
  process.stdout.write('SSH password (hidden; memory only): ');
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = '';
    const read = (chunk: string) => {
      for (const char of chunk) {
        if (['\r', '\n', '\u0003'].includes(char)) {
          process.stdin.off('data', read);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write('\n');
          if (!value || char === '\u0003') reject(new Error('Password input cancelled'));
          else resolve({ password: value });
          value = '';
          return;
        }
        if (char === '\b' || char === '\u007f') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    process.stdin.on('data', read);
  });
}
async function main() {
  const command = process.argv[2] ?? 'help';
  if (command === 'help') {
    console.log(`Crossnode connection service
start | run | status | stop
register --profile <json>
connect | retry --id <id> [--password] [--remember] [--no-saved-auth]
credential-status | forget-credentials --id <id>
disconnect --id <id>
revoke --id <id>
renew --id <id> --revision <n> --until <ISO timestamp> [--request-id <id>]
lookup --id <id> --key <original idempotency key>
events [--after <sequence>]
autostart-install | autostart-remove | autostart-status
All commands accept --state-dir <absolute directory>. Credentials are never accepted in argv.
Private-key references and explicitly remembered DPAPI authentication support restart; unsaved passwords require input after supervisor restart.`);
    return;
  }
  const directory = await serviceDirectory(option('state-dir'));
  const rememberDefault = async () => {
    if (!option('state-dir') || process.argv.includes('--default-location'))
      await rememberServiceLocation(directory);
  };
  if (command.startsWith('autostart-')) {
    const autostartEntry = isProtectedRuntime()
      ? 'connection-service'
      : fileURLToPath(import.meta.url);
    const autostartExec = isProtectedRuntime() ? protectedLauncherPath() : process.execPath;
    console.log(
      JSON.stringify(
        await manageAutostart(command, directory, autostartEntry, autostartExec),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'run') {
    const service = await ServiceControl.open(directory, { waitForRecovery: false });
    await rememberDefault();
    const finish = () => void service.close();
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
    // Fixed diagnostics only; avoid persisting exception messages that can include inputs.
    process.once('uncaughtException', (error) => {
      service.manager.catalogue.event(null, 'supervisor.fatal', { code: safeCode(error) });
      void service.close().finally(() => {
        process.exitCode = 1;
      });
    });
    process.once('unhandledRejection', (error) => {
      service.manager.catalogue.event(null, 'supervisor.rejection', { code: safeCode(error) });
      void service.close().finally(() => {
        process.exitCode = 1;
      });
    });
    process.send?.({ status: 'ready' });
    console.log(JSON.stringify({ status: 'running', pid: process.pid }));
    return;
  }
  if (command === 'start') {
    try {
      const status = await serviceCall(directory, 'service.status');
      await rememberDefault();
      console.log(JSON.stringify({ ...status, reused: true }));
      return;
    } catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error;
    }
    if (process.platform === 'win32') {
      const autostartEntry = isProtectedRuntime()
        ? 'connection-service'
        : fileURLToPath(import.meta.url);
      const autostartExec = isProtectedRuntime() ? protectedLauncherPath() : process.execPath;
      const scheduled = await manageAutostart(
        'autostart-start',
        directory,
        autostartEntry,
        autostartExec,
      );
      if (scheduled.started) {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          try {
            const status = await serviceCall(directory, 'service.status');
            await rememberDefault();
            console.log(JSON.stringify(status, null, 2));
            return;
          } catch {
            await delay(300);
          }
        }
        throw new Error('Scheduled service did not become ready.');
      }
    }
    const forkOptions = {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'] as ['ignore', 'ignore', 'ignore', 'ipc'],
    };
    const child = isProtectedRuntime()
      ? await forkProtectedWorker('native/connection-service.jsc', ['run', '--state-dir', directory], forkOptions)
      : fork(fileURLToPath(import.meta.url), ['run', '--state-dir', directory], forkOptions);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Service startup timed out'));
      }, 15000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', () => {
        clearTimeout(timer);
        reject(new Error('Service exited before ready'));
      });
      child.once('message', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    child.disconnect();
    child.unref();
    await rememberDefault();
    console.log(JSON.stringify(await serviceCall(directory, 'service.status'), null, 2));
    return;
  }
  if (command === 'status') {
    try {
      console.log(JSON.stringify(await serviceCall(directory, 'service.status'), null, 2));
    } catch (error) {
      const last = await fs
        .readFile(path.join(directory, 'service-state.json'), 'utf8')
        .then(JSON.parse, () => null);
      console.log(
        JSON.stringify(
          {
            status: 'unreachable',
            available: false,
            last_observed: last,
            error_code: safeCode(error),
          },
          null,
          2,
        ),
      );
      process.exitCode = 1;
    }
    return;
  }
  if (command === 'stop') {
    console.log(JSON.stringify(await serviceCall(directory, 'service.stop')));
    return;
  }
  if (command === 'register') {
    console.log(
      JSON.stringify(
        await serviceCall(
          directory,
          'connections.register',
          JSON.parse(await fs.readFile(required('profile'), 'utf8')),
        ),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'events') {
    console.log(
      JSON.stringify(
        await serviceCall(directory, 'connections.events', { after: Number(option('after') ?? 0) }),
        null,
        2,
      ),
    );
    return;
  }
  const id = required('id');
  if (command === 'credential-status' || command === 'forget-credentials') {
    console.log(
      JSON.stringify(
        await serviceCall(
          directory,
          command === 'credential-status'
            ? 'connections.credentials.status'
            : 'connections.credentials.forget',
          { id },
        ),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'connect' || command === 'retry') {
    const auth = process.argv.includes('--password') ? await credentials() : undefined;
    try {
      await serviceCall(
        directory,
        command === 'retry' ? 'connections.retry' : 'connections.start',
        {
          id,
          credentials: auth,
          ...(process.argv.includes('--remember') ? { remember_credentials: true } : {}),
          ...(process.argv.includes('--no-saved-auth') ? { use_saved_credentials: false } : {}),
        },
      );
    } finally {
      if (auth) auth.password = '';
    }
    const deadline = Date.now() + 25000;
    let state;
    do {
      state = await serviceCall(directory, 'connections.get', { id });
      if (!['starting', 'connecting'].includes(state.status?.state)) break;
      await delay(250);
    } while (Date.now() < deadline);
    console.log(JSON.stringify(state, null, 2));
    return;
  }
  if (command === 'disconnect') {
    console.log(JSON.stringify(await serviceCall(directory, 'connections.stop', { id })));
    return;
  }
  if (command === 'revoke') {
    console.log(
      JSON.stringify(await serviceCall(directory, 'connections.revoke', { id }), null, 2),
    );
    return;
  }
  if (command === 'renew') {
    console.log(
      JSON.stringify(
        await serviceCall(directory, 'connections.renew', {
          id,
          expected_revision: Number(required('revision')),
          expires_at: required('until'),
          request_id: option('request-id') ?? randomUUID(),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'lookup') {
    console.log(
      JSON.stringify(
        await serviceCall(directory, 'connections.lookup', {
          id,
          idempotency_key: required('key'),
        }),
        null,
        2,
      ),
    );
    return;
  }
  throw new Error('Unknown command. Run help.');
}
await main().catch((error) => {
  console.error(
    JSON.stringify({
      error: safeCode(error),
      message:
        'Connection service command failed. Check arguments, service status and events. No credentials were logged.',
    }),
  );
  process.exitCode = 1;
});
