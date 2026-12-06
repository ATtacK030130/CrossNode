import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  diagnoseLocalAgent,
  nativeDiagnosticResultSchema,
  readClaudeNativeAccount,
  redactClaudeAuthStatus,
} from '../packages/agent-host/src/native-diagnostics.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-auth-'));
  t.after(async () => {
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-claude-auth-'));
    await fs.rm(resolved, { recursive: true });
  });
  const cli = path.join(directory, 'cli.mjs');
  const config = path.join(directory, 'custom-config');
  const log = path.join(directory, 'calls.jsonl');
  await fs.mkdir(config);
  await fs.writeFile(
    cli,
    `
import fs from 'node:fs';
const args = process.argv.slice(2);
if(process.env.CLAUDE_AUTH_TEST_LOG) fs.appendFileSync(process.env.CLAUDE_AUTH_TEST_LOG, JSON.stringify({args, config:process.env.CLAUDE_CONFIG_DIR, home:process.env.HOME})+'\\n');
if(args.join(' ')==='--version') { console.log('2.1.311 (Claude Code)'); process.exit(0); }
if(args.join(' ')!=='auth status') throw Error('Unexpected command; model calls forbidden');
const mode=process.env.CLAUDE_AUTH_TEST_MODE||'claude.ai';
process.stderr.write('fixture-private@example.invalid synthetic-secret-token\\n');
if(mode==='hang') setInterval(()=>{},1000);
else if(mode==='malformed') { console.log('private-invalid-json'); process.exitCode=1; }
else if(mode==='overflow') console.log('x'.repeat(100000));
else if(mode==='old') { process.stderr.write("error: unknown command 'auth'\\n"); process.exitCode=1; }
else if(mode==='crash') process.exitCode=2;
else {
 const loggedIn=mode!=='none';
 console.log(JSON.stringify({ loggedIn, authMethod:mode, apiProvider:mode==='third_party'?'bedrock':'firstParty',
 configDirectory: process.env.CLAUDE_CONFIG_DIR, email:'fixture-private@example.invalid', token:'synthetic-secret-token', orgId:'private-org'}));
 process.exitCode=loggedIn?0:1;
}
`,
  );
  const environment = { ...process.env, CLAUDE_CONFIG_DIR: config };
  return { directory, cli, config, log, environment };
}

test('Claude auth status recognizes all documented mechanisms and redacts private fields', async (t) => {
  const f = await fixture(t);
  for (const [method, mechanism] of [
    ['claude.ai', 'claude_ai'],
    ['oauth_token', 'oauth_token'],
    ['api_key', 'api_key'],
    ['api_key_helper', 'api_key_helper'],
    ['third_party', 'third_party'],
    ['none', 'unknown'],
  ]) {
    const result = await readClaudeNativeAccount({
      executable: process.execPath,
      executableArgs: [f.cli],
      environment: { ...f.environment, CLAUDE_AUTH_TEST_MODE: method, CLAUDE_AUTH_TEST_LOG: f.log },
    });
    assert.equal(
      result.state,
      method === 'none'
        ? 'native_account_absent'
        : method === 'third_party'
          ? 'external_provider'
          : 'native_account_present',
    );
    assert.equal(result.source, 'claude_auth_status');
    assert.equal(result.mechanism, mechanism);
    assert.equal(result.credential_usability_verified, false);
    assert.equal(result.requires_openai_auth, null);
    assert.doesNotMatch(JSON.stringify(result), /private|secret|orgId|@/);
  }
  const calls = (await fs.readFile(f.log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(calls.length, 6);
  assert.ok(
    calls.every((call) => call.args.join(' ') === 'auth status' && call.config === f.config),
  );
});

test('Claude auth handles timeout, old CLI, malformed/large output and process failure without leaking output', async (t) => {
  const f = await fixture(t);
  for (const [mode, reason] of [
    ['hang', 'CLAUDE_AUTH_CHECK_TIMEOUT'],
    ['old', 'AUTH_STATUS_UNSUPPORTED'],
    ['malformed', 'CLAUDE_AUTH_STATUS_UNRECOGNIZED'],
    ['overflow', 'CLAUDE_AUTH_CHECK_LIMIT'],
    ['crash', 'CLAUDE_AUTH_CHECK_FAILED'],
  ]) {
    const result = await readClaudeNativeAccount({
      executable: process.execPath,
      executableArgs: [f.cli],
      environment: { ...f.environment, CLAUDE_AUTH_TEST_MODE: mode },
      timeoutMs: mode === 'hang' ? 150 : 3000,
    });
    assert.equal(result.state, 'unknown');
    assert.equal(result.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /private|secret|@/);
  }
});

test('Claude auth checks the selected configuration and handles legacy status without configDirectory', () => {
  const config = path.join(os.tmpdir(), 'crossnode-selected-config');
  const environment = { CLAUDE_CONFIG_DIR: config };
  const value = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' };
  assert.equal(redactClaudeAuthStatus(value, environment).state, 'native_account_present');
  assert.equal(
    redactClaudeAuthStatus({ ...value, configDirectory: config }, environment).state,
    'native_account_present',
  );
  assert.equal(
    redactClaudeAuthStatus({ ...value, configDirectory: path.join(config, 'other') }, environment)
      .reason,
    'CLAUDE_AUTH_CONFIG_MISMATCH',
  );
  for (const invalid of [
    null,
    [],
    {},
    { ...value, authMethod: 'future' },
    { ...value, loggedIn: false },
    { ...value, configDirectory: 42 },
  ])
    assert.equal(
      redactClaudeAuthStatus(invalid, environment).reason,
      'CLAUDE_AUTH_STATUS_UNRECOGNIZED',
    );
  assert.equal(
    redactClaudeAuthStatus({ ...value, authMethod: 'api_key', apiProvider: 'custom' }, environment)
      .state,
    'external_provider',
  );
});

test('explicit diagnostics use the native config and actual OS identity without claiming model verification', async (t) => {
  const f = await fixture(t);
  const previous = process.env.CLAUDE_AUTH_TEST_LOG;
  process.env.CLAUDE_AUTH_TEST_LOG = f.log;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_AUTH_TEST_LOG;
    else process.env.CLAUDE_AUTH_TEST_LOG = previous;
  });
  const profile = agentProfileSchema.parse({
    id: 'claude-auth-fixture',
    name: 'Claude auth fixture',
    node_id: 'local',
    provider: 'claude',
    executable: process.execPath,
    executable_args: [f.cli],
    environment_keys: ['CLAUDE_AUTH_TEST_LOG'],
    native_config: { kind: 'claude', config_dir: f.config },
  });
  const before = JSON.stringify(profile);
  const report = nativeDiagnosticResultSchema.parse(await diagnoseLocalAgent(profile));
  assert.equal(report.authentication.state, 'native_account_present');
  assert.equal(report.authentication.source, 'claude_auth_status');
  assert.equal(report.native_configuration.reference, f.config);
  assert.equal(report.execution.actual_user, os.userInfo().username);
  assert.equal(report.model_called, false);
  assert.equal(report.model_verified, false);
  assert.equal(report.tool_roundtrip_verified, false);
  assert.equal(JSON.stringify(profile), before);
  const calls = (await fs.readFile(f.log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    calls.map((call) => call.args),
    [['--version'], ['auth', 'status']],
  );
  assert.equal(calls[1].config, f.config);
});
