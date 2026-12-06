import * as fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import type { HostConfig, BridgeConfig } from '../packages/contracts/src/index.ts';
import {
  hasWindowsSysHelper,
  sysHelperAclCheck,
  sysHelperProcessIdentity,
} from '../packages/platform/src/windows-syshelper.ts';

const run = promisify(execFile);
let cachedWindowsSid: Promise<string> | undefined;

function currentWindowsSid(): Promise<string> {
  if (cachedWindowsSid) return cachedWindowsSid;
  const pending = (async () => {
    if (hasWindowsSysHelper()) {
      try {
        const identity = await sysHelperProcessIdentity(process.pid);
        if (identity.user_sid && /^S-\d(?:-\d+)+$/.test(identity.user_sid)) {
          return identity.user_sid;
        }
      } catch {
        // Fall through to PowerShell lookup when the helper is unavailable or fails.
      }
    }
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const powershell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const sid = (
      await run(
        powershell,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
        ],
        { windowsHide: true },
      )
    ).stdout.trim();
    if (!/^S-\d(?:-\d+)+$/.test(sid)) throw new Error('Cannot determine current Windows SID.');
    return sid;
  })();
  cachedWindowsSid = pending;
  void pending.catch(() => {
    if (cachedWindowsSid === pending) cachedWindowsSid = undefined;
  });
  return pending;
}

export async function secureDirectory(directory: string) {
  if (process.platform === 'win32') {
    // Skip expensive icacls/PowerShell spawns when the native helper already confirms
    // a non-reparse directory with a private ACL for the current user.
    if (hasWindowsSysHelper() && (await sysHelperAclCheck([directory]))) return;
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const sid = await currentWindowsSid();
    await run(
      path.join(system, 'System32', 'icacls.exe'),
      [directory, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'],
      { windowsHide: true },
    );
  } else await fs.chmod(directory, 0o700);
}

export async function createFixture(base: string) {
  base = path.resolve(base);
  await fs.mkdir(base, { recursive: false, mode: 0o700 });
  await secureDirectory(base);
  const root = path.join(base, 'project'),
    state = path.join(base, 'state');
  await fs.mkdir(root);
  await fs.mkdir(state);
  await fs.writeFile(
    path.join(root, 'arithmetic.mjs'),
    'export function sum(a, b) { return a - b; }\n',
  );
  await fs.writeFile(
    path.join(root, 'arithmetic.test.mjs'),
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './arithmetic.mjs';\ntest('sum adds positive numbers', () => assert.equal(sum(2, 3), 5));\ntest('sum adds negative numbers', () => assert.equal(sum(-2, -3), -5));\n",
  );
  await fs.writeFile(
    path.join(root, 'probe.mjs'),
    "console.log(JSON.stringify({platform:process.platform,cwd:process.cwd(),marker:'CROSSNODE_LOCAL_EXECUTION',secretVisible:Boolean(process.env.CROSSNODE_TEST_SECRET),args:process.argv.slice(2)}));\n",
  );
  const token = randomBytes(32).toString('base64url');
  const tokenFile = path.join(base, 'capability.token');
  await fs.writeFile(tokenFile, token + '\n', { mode: 0o600, flag: 'wx' });
  const config: HostConfig = {
    protocol_version: '0.1',
    node_id: 'windows-local-p0',
    workspace: { id: 'p0-workspace', root },
    state_dir: state,
    port: 0,
    acknowledge_p0_limits: true,
    command_slots: 2,
    grants: [
      {
        id: 'p0-developer',
        token_hash: tokenHash(token),
        session_id: 'p0-session',
        workspace_id: 'p0-workspace',
        modes: ['read', 'edit', 'execute'],
        expires_at: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
        command_profiles: ['test', 'probe'],
        visual_origins: [],
      },
    ],
    command_profiles: [
      {
        id: 'test',
        executable: process.execPath,
        args: ['--test', 'arithmetic.test.mjs'],
        timeout_ms: 30_000,
        max_output_bytes: 262144,
      },
      {
        id: 'probe',
        executable: process.execPath,
        args: ['probe.mjs'],
        timeout_ms: 10_000,
        max_output_bytes: 262144,
      },
    ],
  };
  const bridge: BridgeConfig = {
    endpoint_file: path.join(state, 'ready.json'),
    token_file: tokenFile,
  };
  const hostFile = path.join(base, 'host.json'),
    bridgeFile = path.join(base, 'bridge.json');
  await fs.writeFile(hostFile, JSON.stringify(config, null, 2), { mode: 0o600 });
  await fs.writeFile(bridgeFile, JSON.stringify(bridge, null, 2), { mode: 0o600 });
  return { base, root, state, config, bridge, hostFile, bridgeFile, token, tokenFile };
}
