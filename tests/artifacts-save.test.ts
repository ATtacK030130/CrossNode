import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { testPng, testPngFrame } from './fixtures/png.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-artifacts-save-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    allowQuotaReads: false,
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(real, path.resolve(directory));
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-artifacts-save-'));
    await fs.rm(real, { recursive: true });
  });
  const call = async (
    method: string,
    params: Record<string, unknown> = {},
    requestId: string = randomUUID(),
  ) =>
    (
      (await backend.invoke({ api_version: '1', request_id: requestId, method, params })) as {
        data: any;
      }
    ).data;
  const projectId = fixture.config.workspace.id;
  const issue = (session_id: string, extra: Record<string, unknown> = {}) =>
    call('grants.issue', {
      project_id: projectId,
      session_id,
      permission_mode: 'full_access',
      modes: ['read', 'edit', 'execute'],
      approval_tools: [],
      ...extra,
    });
  const bridge = async (grant: { bridge_config_file: string }) =>
    new BridgeClient(JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8')));
  return { directory, fixture, host, backend, call, projectId, issue, bridge };
}

test('artifacts_save writes verified original bytes into workspace with overwrite control, idempotency, and large binary support', async (t) => {
  const f = await setup(t);
  const pngA = testPng(24_000);
  const pngB = testPng(32_000);
  const largeBinary = Buffer.alloc(2_600_000, 0x5a);
  largeBinary.write('LARGE_BINARY_HEADER', 0, 'utf8');

  const artA = await f.call('artifacts.import_image', {
    project_id: f.projectId,
    label: 'wechat-card-bg.png',
    mime_type: 'image/png',
    image_base64: pngA.toString('base64'),
  });
  const artB = await f.call('artifacts.import_image', {
    project_id: f.projectId,
    label: 'replacement.png',
    mime_type: 'image/png',
    image_base64: pngB.toString('base64'),
  });
  const artLarge = await f.call('artifacts.import_file', {
    project_id: f.projectId,
    name: 'dataset.bin',
    mime_type: 'application/octet-stream',
    data_base64: largeBinary.toString('base64'),
  });
  const ungranted = await f.call('artifacts.import_image', {
    project_id: f.projectId,
    label: 'secret.png',
    mime_type: 'image/png',
    image_base64: testPng(4096).toString('base64'),
  });

  const grant = await f.issue('save-session', {
    artifact_ids: [artA.id, artB.id, artLarge.id],
  });
  const client = await f.bridge(grant);

  // 1. Nested workspace-relative path creates parent directories and writes lossless bytes.
  const firstKey = 'save_bg_v1';
  const saved = (await client.call('artifacts_save', {
    artifact_id: artA.id,
    path: 'assets/cards/anthropic-bg.png',
    idempotency_key: firstKey,
  })) as any;
  assert.equal(saved.data.status, 'succeeded');
  assert.equal(saved.data.result.artifact_id, artA.id);
  assert.equal(saved.data.result.path, 'assets/cards/anthropic-bg.png');
  assert.equal(saved.data.result.bytes, pngA.length);
  assert.equal(saved.data.result.sha256, testPngFrame(pngA).sha256);
  assert.equal(saved.data.result.created, true);
  assert.equal(saved.data.result.overwritten, false);

  const onDisk = await fs.readFile(path.join(f.host.files.root, 'assets', 'cards', 'anthropic-bg.png'));
  assert.deepEqual(onDisk, pngA);

  // Raw binary / base64 payload must never be stored in Host operation records.
  const persistedOps = JSON.stringify(f.host.store.db.prepare('SELECT result_json FROM operations').all());
  assert.equal(persistedOps.includes(pngA.toString('base64').slice(0, 64)), false);

  // 2. Idempotent replay with same key returns same operation receipt.
  const replayed = (await client.call('artifacts_save', {
    artifact_id: artA.id,
    path: 'assets/cards/anthropic-bg.png',
    idempotency_key: firstKey,
  })) as any;
  assert.equal(replayed.data.id, saved.data.id);
  assert.equal(replayed.data.status, 'succeeded');

  // 3. New key targeting existing file without overwrite: true fails with VERSION_CONFLICT.
  const conflict = (await client.call('artifacts_save', {
    artifact_id: artB.id,
    path: 'assets/cards/anthropic-bg.png',
    idempotency_key: 'save_bg_conflict',
  })) as any;
  assert.equal(conflict.data.status, 'failed');
  assert.equal(conflict.data.result.error.code, 'VERSION_CONFLICT');
  assert.deepEqual(
    await fs.readFile(path.join(f.host.files.root, 'assets', 'cards', 'anthropic-bg.png')),
    pngA,
  );

  // 4. overwrite: true atomically replaces existing file with exact new bytes.
  const replaced = (await client.call('artifacts_save', {
    artifact_id: artB.id,
    path: 'assets/cards/anthropic-bg.png',
    overwrite: true,
    idempotency_key: 'save_bg_overwrite',
  })) as any;
  assert.equal(replaced.data.status, 'succeeded');
  assert.equal(replaced.data.result.created, false);
  assert.equal(replaced.data.result.overwritten, true);
  assert.equal(replaced.data.result.bytes, pngB.length);
  assert.deepEqual(
    await fs.readFile(path.join(f.host.files.root, 'assets', 'cards', 'anthropic-bg.png')),
    pngB,
  );

  // 5. In-workspace absolute path is accepted and normalized to workspace-relative path.
  const inWorkspaceAbs = path.join(f.host.files.root, 'abs-dir', 'bg-copy.png');
  const absSaved = (await client.call('artifacts_save', {
    artifact_id: artA.id,
    path: inWorkspaceAbs,
    idempotency_key: 'save_bg_abs_in_ws',
  })) as any;
  assert.equal(absSaved.data.status, 'succeeded');
  assert.equal(absSaved.data.result.path, 'abs-dir/bg-copy.png');
  assert.deepEqual(await fs.readFile(inWorkspaceAbs), pngA);

  // 6. Large binary (> 2 MiB text MAX_FILE) saves without hitting text read limits.
  const largeSaved = (await client.call('artifacts_save', {
    artifact_id: artLarge.id,
    path: 'blobs/dataset.bin',
    idempotency_key: 'save_large_bin',
  })) as any;
  assert.equal(largeSaved.data.status, 'succeeded');
  assert.equal(largeSaved.data.result.bytes, largeBinary.length);
  assert.deepEqual(await fs.readFile(path.join(f.host.files.root, 'blobs', 'dataset.bin')), largeBinary);

  // 7. Ungranted artifact is strictly rejected with SCOPE_DENIED.
  await assert.rejects(
    client.call('artifacts_save', {
      artifact_id: ungranted.id,
      path: 'assets/stolen.png',
      idempotency_key: 'save_ungranted',
    }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(fs.stat(path.join(f.host.files.root, 'assets', 'stolen.png')), { code: 'ENOENT' });

  // 8. Traversal, external absolute path, and sensitive paths (.git / .env / .crossnode) are denied.
  const outsidePath = path.join(f.directory, 'escaped.png');
  for (const [idx, badPath] of [
    '../escaped.png',
    outsidePath,
    '.git/hooks/pre-commit',
    '.env',
    '.crossnode/pwn.png',
  ].entries()) {
    const failed = (await client.call('artifacts_save', {
      artifact_id: artA.id,
      path: badPath,
      idempotency_key: `save_bad_${idx}`,
    })) as any;
    assert.equal(failed.data.status, 'failed', `expected failure for path=${badPath}`);
    assert.ok(
      ['SCOPE_DENIED', 'INVALID_REQUEST', 'PATH_UNSUPPORTED'].includes(failed.data.result.error.code),
      `unexpected error code for ${badPath}: ${failed.data.result.error.code}`,
    );
  }
  await assert.rejects(fs.stat(outsidePath), { code: 'ENOENT' });

  // 9. Read-only grant cannot call artifacts_save even for a granted artifact.
  const readOnlyGrant = await f.issue('readonly-session', {
    permission_mode: 'read_only',
    modes: ['read'],
    artifact_ids: [artA.id],
  });
  const readOnlyClient = await f.bridge(readOnlyGrant);
  await assert.rejects(
    readOnlyClient.call('artifacts_save', {
      artifact_id: artA.id,
      path: 'assets/readonly-fail.png',
      idempotency_key: 'save_readonly_denied',
    }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(fs.stat(path.join(f.host.files.root, 'assets', 'readonly-fail.png')), { code: 'ENOENT' });
});
