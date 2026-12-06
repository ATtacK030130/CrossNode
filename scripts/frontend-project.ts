import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { frontendConnectionBase } from './frontend-connection.ts';

export function frontendProjectIdentity(
  workspace: string,
  host: string,
  remoteRoot: string,
  directory?: string,
) {
  const resolved = path.resolve(workspace);
  const canonical = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const key = createHash('sha256')
    .update(JSON.stringify([canonical, host, remoteRoot]))
    .digest('hex')
    .slice(0, 32);
  const parent =
    directory ?? path.join(path.dirname(frontendConnectionBase('placeholder')), 'project-bindings');
  return {
    key,
    workspace: resolved,
    host,
    remoteRoot,
    filename: path.join(parent, key + '.json'),
    defaultDirectory: remoteRoot + '/frontend-' + key,
  };
}

type Identity = ReturnType<typeof frontendProjectIdentity>;
function validate(identity: Identity, value: Record<string, unknown>) {
  if (
    value.version !== 1 ||
    value.key !== identity.key ||
    value.host !== identity.host ||
    value.remoteRoot !== identity.remoteRoot ||
    typeof value.remoteDirectory !== 'string'
  )
    throw new Error('Project binding identity changed; refusing to select another workspace.');
  const prefix = identity.remoteRoot + '/frontend-';
  if (
    !value.remoteDirectory.startsWith(prefix) ||
    !/^[a-f0-9-]{16,64}$/.test(value.remoteDirectory.slice(prefix.length))
  )
    throw new Error('Invalid persistent remote project directory.');
  return value.remoteDirectory;
}

export async function readFrontendProject(identity: Identity) {
  try {
    return validate(identity, JSON.parse(await fs.readFile(identity.filename, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function rememberFrontendProject(identity: Identity, remoteDirectory: string) {
  const value = {
    version: 1,
    key: identity.key,
    host: identity.host,
    remoteRoot: identity.remoteRoot,
    remoteDirectory,
  };
  validate(identity, value);
  await fs.mkdir(path.dirname(identity.filename), { recursive: true });
  try {
    await fs.writeFile(identity.filename, JSON.stringify(value, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if ((await readFrontendProject(identity)) !== remoteDirectory)
      throw new Error('Another remote directory already belongs to this project.');
  }
}

export async function lockFrontendProject(identity: Identity) {
  await fs.mkdir(path.dirname(identity.filename), { recursive: true });
  const lock = identity.filename + '.lock',
    owner = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await fs.writeFile(lock, JSON.stringify({ pid: process.pid, owner }), {
        flag: 'wx',
        mode: 0o600,
      });
      return async () => {
        try {
          if (JSON.parse(await fs.readFile(lock, 'utf8')).owner === owner) await fs.unlink(lock);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const old = JSON.parse(await fs.readFile(lock, 'utf8'));
      if (!Number.isInteger(old.pid) || old.pid <= 0)
        throw new Error('Invalid project connection lock; review it locally.');
      try {
        process.kill(old.pid, 0);
      } catch (probe) {
        if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe;
        await fs.unlink(lock);
        continue;
      }
      throw new Error('This project already has an active bridge; keep using that connection.');
    }
  }
  throw new Error('Project connection lock changed; reconnect cancelled.');
}
