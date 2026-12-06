import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// This builtin-only harness can also run on the remote execution node against
// the deployed bundle, without installing test dependencies or calling a model.
const runner = process.env.CROSSNODE_MODEL_READER_BUNDLE ??
  fileURLToPath(new URL('../packages/agent-host/src/model-catalog-runner.ts', import.meta.url));
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-update-'));
  t.after(async () => {
    const real = await fs.realpath(root);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-model-update-'));
    await fs.rm(real, { recursive: true });
  });
  const log = path.join(root, 'requests.jsonl');
  const script = model => `import fs from 'node:fs';
import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line',line=>{
  fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
  const request=JSON.parse(line);
  if(request.type!=='control_request'||request.request?.subtype!=='initialize')process.exit(91);
  process.stdout.write(JSON.stringify({type:'control_response',response:{request_id:request.request_id,subtype:'success',response:{models:[{value:${JSON.stringify(model)},displayName:'Fixture only'}]}}})+'\\n');
});
// ${'fixture '.repeat(180)}
`;
  const write = async (file, model) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const source = script(model);
    // Real installer filenames end in a version such as .311, not .mjs.
    // Node 18 rejects that ESM extension even under a type:module package.
    // Execute explicit module source so this fixture tests the reader resolver,
    // rather than Node's filename-based module format detection.
    const contents = file.endsWith('.mjs') ? source
      : `#!/bin/sh\nexec ${quote(process.execPath)} --input-type=module -e ${quote(source)} -- "$@"\n`;
    await fs.writeFile(file, contents, { mode: 0o700 });
  };
  const read = (executable, executable_args = []) => {
    const profile = { provider: 'claude', node_id: 'remote-fixture', executable, executable_args };
    const before = JSON.stringify(profile);
    const result = spawnSync(process.execPath, [runner, '--profile-base64', Buffer.from(before).toString('base64')],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.stringify(profile), before, 'reader cannot mutate caller profile');
    return JSON.parse(result.stdout.trim());
  };
  const metadataOnly = async () => {
    const requests = (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(requests.length);
    assert.ok(requests.every(request => request.type === 'control_request' && request.request?.subtype === 'initialize'));
  };
  return { root, write, read, metadataOnly };
}

test('remote catalog runner preserves explicit custom runtime and wrapper arguments', async t => {
  const f = await fixture(t), custom = path.join(f.root, 'custom.mjs');
  await f.write(custom, 'custom-model');
  const result = f.read(process.execPath, [custom]);
  assert.equal(result.reason, null); assert.equal(result.models[0].id, 'custom-model');
  assert.equal(result.model_called, false); await f.metadataOnly();
});

test('remote catalog follows same-installation stable Claude entry when pinned version was removed',
  { skip: process.platform === 'win32' }, async t => {
    const f = await fixture(t), versions = path.join(f.root, '.local/share/claude/versions');
    const old = path.join(versions, '2.1.308'), current = path.join(versions, '2.1.311');
    const stable = path.join(f.root, '.local/bin/claude');
    await f.write(current, 'updated-model');
    await fs.mkdir(path.dirname(stable), { recursive: true }); await fs.symlink(current, stable);
    await assert.rejects(fs.stat(old), { code: 'ENOENT' });
    const result = f.read(old);
    assert.equal(result.reason, null); assert.equal(result.models[0].id, 'updated-model');
    assert.equal(result.model_called, false); await f.metadataOnly();
    // An explicitly parameterized old executable must not switch installations.
    await f.write(old, 'explicit-old-model');
    const wrapper = path.join(f.root, 'explicit-wrapper.mjs');
    await f.write(wrapper, 'wrapper-model');
    assert.equal(f.read(old, [wrapper]).models[0].id, 'explicit-old-model');
  });

test('remote catalog cannot redirect a removed Claude version through another installation',
  { skip: process.platform === 'win32' }, async t => {
    const f = await fixture(t);
    const old = path.join(f.root, 'first/.local/share/claude/versions/2.1.308');
    const other = path.join(f.root, 'other/.local/share/claude/versions/2.1.311');
    const stable = path.join(f.root, 'first/.local/bin/claude');
    await f.write(other, 'wrong-installation');
    await fs.mkdir(path.dirname(stable), { recursive: true }); await fs.symlink(other, stable);
    assert.equal(f.read(old).reason, 'EXECUTABLE_UNAVAILABLE');
    await assert.rejects(fs.readFile(path.join(f.root, 'requests.jsonl')), { code: 'ENOENT' });
  });
