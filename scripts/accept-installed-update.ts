import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { assertDisposableWindowsRunner } from './installer-acceptance-guard.ts';
import { sourceRoot, run } from './build-installed-runtime.ts';
import { hashFileStreaming } from '../packages/platform/src/stream-hash.ts';

const execute = promisify(execFile);
const psQuote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const exists = (file: string) => fs.access(file).then(() => true, () => false);
async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string, timeout = 120000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await read(); if (ready(value)) return value; await delay(100); }
  throw new Error('Installer acceptance timeout: ' + label);
}
export function nextAcceptanceVersion(value: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) throw new Error('Acceptance requires an ordinary stable three-part version.');
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}
export function acceptanceInstallArgs(installation: string, update = false) {
  // Match Tauri updater replacement semantics. /D must remain last; /R is
  // deliberately omitted so acceptance controls when the installed Host starts.
  return ['/S', ...(update ? ['/UPDATE'] : []), '/D=' + installation];
}
async function ps(script: string) {
  return execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, maxBuffer: 1024 * 1024 });
}
async function changeVersion(version: string) {
  for (const filename of ['release.json', 'package.json', 'package-lock.json', 'native/desktop/tauri.conf.json']) {
    const file = path.join(sourceRoot, filename), value = JSON.parse(await fs.readFile(file, 'utf8'));
    value.version = version;
    if (filename === 'package-lock.json') value.packages[''].version = version;
    await fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');
  }
  const cargo = path.join(sourceRoot, 'native/desktop/Cargo.toml');
  await fs.writeFile(cargo, (await fs.readFile(cargo, 'utf8')).replace(/^version = "[^"]+"/m, `version = "${version}"`));
  const lock = path.join(sourceRoot, 'native/desktop/Cargo.lock');
  await fs.writeFile(lock, (await fs.readFile(lock, 'utf8')).replace(/(name = "crossnode-desktop"\r?\n)version = "[^"]+"/, `$1version = "${version}"`));
}
export async function acceptanceOwnerRpc(launch: string) {
  const origin = new URL(launch).origin;
  const login = await fetch(launch, { redirect: 'manual' });
  if (login.status !== 303) throw new Error('Owner login failed.');
  const cookie = login.headers.get('set-cookie')!.split(';')[0]; await login.body?.cancel();
  const rpc = async (method: string, params: object = {}) => {
    const response = await fetch(origin + '/api/v1/rpc', { method: 'POST', headers: {
      Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Crossnode-Control': '1' },
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }) });
    const body = await response.json() as any;
    if (!body.ok) throw new Error('Owner RPC failed: ' + method + '/' + body.error?.code);
    return body.data;
  };
  return rpc;
}
export async function seedAcceptanceConversation(rpc: (method:string, params?:object)=>Promise<any>, installation:string, stable:string, projectId:string) {
  const cli = path.join(stable + '.control', 'acceptance-agent.mjs');
  await fs.mkdir(path.dirname(cli), {recursive:true});
  await fs.writeFile(cli, "throw new Error('Installer acceptance must never launch a model');\n");
  const profile = await rpc('agent_profiles.create', { id: 'acceptance-agent', name: 'No model invoked', provider: 'claude', node_id: 'local',
    executable: path.join(installation, 'runtime/node.exe'), executable_args: [cli], web_search: 'disabled' });
  const chat = await rpc('conversations.create', { id: 'acceptance-history', project_id: projectId,
    agent_profile_id: profile.id, expected_profile_revision: profile.revision });
  await rpc('conversations.update', {conversation_id:chat.id, expected_revision:chat.revision, title:'Installer preserved chat'});
}
export async function verifyAcceptanceConversation(rpc: (method:string, params?:object)=>Promise<any>) {
  const chat = await rpc('conversations.get', { conversation_id: 'acceptance-history' });
  if (chat.id !== 'acceptance-history' || chat.title !== 'Installer preserved chat') throw new Error('Conversation identity changed.');
  const rows = await rpc('conversations.messages', { conversation_id: 'acceptance-history' });
  if (!Array.isArray(rows) || !rows.some((row: any) => row.text === 'Synthetic saved question' && row.assistant_text === 'Synthetic saved answer'))
    throw new Error('Saved conversation contents changed.');
}
async function installedHost(installation: string, stable: string, action: (rpc: (method: string, params?: object) => Promise<any>) => Promise<void>) {
  const runtime = path.join(installation, 'runtime');
  const child = spawn(path.join(runtime, 'node.exe'), ['dist/native/workbench-host.mjs', '--desktop'], {
    cwd: runtime, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CROSSNODE_PACKAGED: '1', CROSSNODE_INSTALLED_DATA: stable, CROSSNODE_NATIVE_BROWSER: '0' },
  });
  let launchError: Error | undefined;
  child.once('error', error => { launchError = error; });
  const ended = new Promise<number | null>(resolve => { child.once('exit', resolve); child.once('error', () => resolve(-1)); });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout = (stdout + String(data)).slice(-65536); });
  child.stderr.on('data', data => { stderr = (stderr + String(data)).slice(-8192); });
  let primaryError: unknown;
  try {
    const launch = await until(async () => {
      if (launchError) throw launchError;
      if (child.exitCode !== null) throw new Error('Installed Host exited before ready: ' + stderr);
      for (const line of stdout.split(/\r?\n/)) { try { const data = JSON.parse(line); if (data.desktop_launch) return data.desktop_launch as string; } catch {} }
      return null;
    }, Boolean, 'installed Host startup');
    const rpc = await acceptanceOwnerRpc(launch!);
    await action(rpc);
  } catch (error) {
    primaryError = error;
  } finally {
    child.stdin.end();
  }
  const code = await Promise.race([ended, delay(30000).then(() => { throw new Error('Installed Host did not stop gracefully.'); })]);
  if (primaryError !== undefined) throw primaryError;
  if (code !== 0) throw new Error('Installed Host exited ' + code + ': ' + stderr);
}
async function captureHistory(installation: string, stable: string, seed = false) {
  let identity = '';
  await installedHost(installation, stable, async rpc => {
    const selected = JSON.parse(await fs.readFile(path.join(stable, 'installed-config.json'), 'utf8'));
    identity = JSON.stringify(selected);
    if (seed) {
      await seedAcceptanceConversation(rpc, installation, stable, selected.workspace_id);
    } else {
      await verifyAcceptanceConversation(rpc);
    }
  });
  if (seed) {
    // Seed explicit synthetic offline history after clean shutdown; never invoke an Agent/model.
    const selected = JSON.parse(identity);
    const script = `import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);const at=new Date().toISOString();
      db.prepare("INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'succeeded',?,?)")
      .run('acceptance-turn','acceptance-history','acceptance-turn','fixture','Synthetic saved question','Synthetic saved answer',at,at);db.close();`;
    await execute(path.join(installation, 'runtime/node.exe'), ['--input-type=module', '-e', script, path.join(selected.state_dir, 'catalogue.sqlite')], { windowsHide: true });
  }
  return identity;
}
/** Intentionally refused outside a brand-new GitHub-hosted Windows VM. */
export async function acceptInstalledUpdate() {
  assertDisposableWindowsRunner();
  if (process.env.TAURI_SIGNING_PRIVATE_KEY || process.env.CROSSNODE_UPDATE_PUBKEY)
    throw new Error('Do not pass production signing secrets into installer acceptance.');
  const stable = path.join(process.env.LOCALAPPDATA!, 'CrossnodeWorkstation/installed/stable');
  const control = stable + '.control', marker = path.join(control, '.installing');
  const registrations = await ps("@(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'Crossnode*' -or $_.PSChildName -eq 'Crossnode' }).Count");
  if (Number(registrations.stdout.trim()) !== 0 || await exists(stable) || await exists(control))
    throw new Error('Disposable acceptance requires no existing Crossnode installation or data.');
  const directory = path.join(process.env.RUNNER_TEMP!, 'crossnode-acceptance-' + randomUUID());
  await fs.mkdir(directory);
  const installation = path.join(directory, 'app');
  if (/\s/.test(installation)) throw new Error('NSIS acceptance destination must not contain whitespace.');
  const originalFiles = new Map<string, Buffer>();
  for (const file of ['release.json', 'package.json', 'package-lock.json', 'native/desktop/tauri.conf.json', 'native/desktop/Cargo.toml', 'native/desktop/Cargo.lock'])
    originalFiles.set(file, await fs.readFile(path.join(sourceRoot, file)));
  const version = JSON.parse(originalFiles.get('release.json')!.toString()).version;
  const next = nextAcceptanceVersion(version);
  const key = path.join(directory, 'ephemeral.key');
  const cli = path.join(sourceRoot, 'node_modules/@tauri-apps/cli/tauri.js');
  const result: any = { version, next, disposable_runner: true, model_called: false, phases: [], installers: [],
    interruption_boundary: 'after actual PREINSTALL marker, before payload copy',
    installer_mode: { initial: '/S /D=...', upgrade_interruption_repair: '/S /UPDATE /D=...', automatic_relaunch: false },
    current_user_registry_and_localappdata: true };
  const report = path.join(sourceRoot, '.scratch/installer-acceptance/result.json');
  const install = async (exe: string, update = false) => {
    // Every invocation is inside the positively identified disposable runner.
    assertDisposableWindowsRunner();
    await execute(exe, acceptanceInstallArgs(installation, update), { windowsHide: true, timeout: 300000 });
  };
  try {
    // Capture output; generated private key material must never reach the action log/artifacts.
    await execute(process.execPath, [cli, 'signer', 'generate', '--ci', '--write-keys', key, '--password', ''], { windowsHide: true });
    const env = { ...process.env, CROSSNODE_UPDATE_PUBKEY: (await fs.readFile(key + '.pub', 'utf8')).trim(),
      TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' };
    const build = async (label: string, pause = false) => {
      const runtime = path.join(directory, label, 'runtime'), output = path.join(directory, label, 'installer');
      if (!pause) await run(process.execPath, ['scripts/build-installed-runtime.ts', '--out', runtime], sourceRoot, env);
      await run(process.execPath, ['scripts/build-installer.ts', '--runtime', pause ? path.join(directory, 'next/runtime') : runtime,
        '--out', output, '--acceptance-fixture', ...(pause ? ['--acceptance-pause'] : [])], sourceRoot, env);
      const info = JSON.parse(await fs.readFile(path.join(output, 'build-report.json'), 'utf8'));
      if (!info.signed_for_updater || !info.acceptance_fixture || Boolean(info.acceptance_pause) !== pause) throw new Error('Unexpected acceptance build.');
      result.installers.push({ label, version: info.version, bytes: info.bytes, sha256: info.sha256,
        updater_signature_verified: true, acceptance_pause: pause });
      return path.join(output, info.installer);
    };
    const initial = await build('initial');
    await install(initial);
    if (await exists(marker)) throw new Error('Successful initial install left the repair marker.');
    const identity = await captureHistory(installation, stable, true);
    result.storage_identity_sha256 = createHash('sha256').update(identity).digest('hex');
    result.phases.push('N installed; synthetic history seeded');
    await changeVersion(next);
    const upgrade = await build('next');
    await install(upgrade, true);
    if (await exists(marker) || await captureHistory(installation, stable) !== identity) throw new Error('Upgrade changed storage identity.');
    result.phases.push('N+1 installed; identity and conversation preserved');
    const interrupted = await build('interrupted', true);
    const attempt = spawn(interrupted, acceptanceInstallArgs(installation, true), { windowsHide: true, stdio: 'ignore' });
    await until(() => exists(marker), Boolean, 'interrupted installer PREINSTALL marker', 60000);
    // The fixture has a deterministic 30-second pause AFTER the real PREINSTALL marker.
    // Kill only processes whose executable path is this unique fixture installer.
    const owned = await ps(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq ${psQuote(interrupted)} } | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress`);
    const ids = JSON.parse(owned.stdout || '[]');
    const pids: number[] = Array.isArray(ids) ? ids : [ids];
    if (!pids.length) throw new Error('Interrupted fixture installer ownership was not found.');
    for (const pid of pids) await execute('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
    await delay(500); attempt.unref();
    if (!await exists(marker)) throw new Error('Interrupted install did not retain repair marker.');
    const pointerBefore = await fs.readFile(path.join(stable, 'installed-config.json'));
    const selected = JSON.parse(pointerBefore.toString());
    const catalogue = path.join(selected.state_dir, 'catalogue.sqlite');
    const databaseBefore = (await hashFileStreaming(catalogue)).sha256;
    await assertStartupRefused(installation, stable);
    if (!(await fs.readFile(path.join(stable, 'installed-config.json'))).equals(pointerBefore)) throw new Error('Failed startup changed data selection.');
    if ((await hashFileStreaming(catalogue)).sha256 !== databaseBefore) throw new Error('Marked startup wrote the conversation database.');
    result.interruption = { retained_marker: true, host_rejected: true, database_unchanged: true, owned_installer_processes: pids.length };
    result.phases.push('real installer interrupted; marker retained; Host refused startup');
    await install(upgrade, true);
    if (await exists(marker) || await captureHistory(installation, stable) !== identity) throw new Error('Repair did not retain conversation identity.');
    result.phases.push('same N+1 installer repaired; conversation preserved');
    result.passed = true;
  } catch (error) {
    result.passed = false;
    result.error = error instanceof Error ? error.message : 'Acceptance failed';
    throw new Error('Installer acceptance failed; see .scratch/installer-acceptance/result.json');
  } finally {
    for (const [file, bytes] of originalFiles) await fs.writeFile(path.join(sourceRoot, file), bytes);
    await fs.rm(key, { force: true }); await fs.rm(key + '.pub', { force: true });
    await fs.mkdir(path.dirname(report), { recursive: true });
    await fs.writeFile(report, JSON.stringify(result, null, 2));
  }
  console.log(JSON.stringify({ passed: true, report, phases: result.phases }));
}
async function assertStartupRefused(installation: string, stable: string) {
  const runtime = path.join(installation, 'runtime');
  try {
    await execute(path.join(runtime, 'node.exe'), ['dist/native/workbench-host.mjs', '--desktop'], { cwd: runtime,
      env: { ...process.env, CROSSNODE_PACKAGED: '1', CROSSNODE_INSTALLED_DATA: stable }, windowsHide: true, timeout: 10000 });
  } catch (error) {
    if ((error as any).killed || !(error as any).code || !String((error as any).stderr).includes('UPDATE_INSTALL_INCOMPLETE'))
      throw new Error('Marked Host did not reject startup with UPDATE_INSTALL_INCOMPLETE.');
    return;
  }
  throw new Error('Marked Host unexpectedly started.');
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (!process.argv.includes('--execute')) throw new Error('Use --execute only in a disposable GitHub-hosted Windows acceptance job.');
  await acceptInstalledUpdate();
}
