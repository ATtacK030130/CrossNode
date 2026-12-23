import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { SkillDownloadClient, unpackSkillZip } from '../packages/extensions/src/skill-download.ts';
import { MAX_SKILL_FILE_BYTES } from '../packages/extensions/src/contracts.ts';

const markdown =
  '---\nname: example-skill\ndescription: A complete example skill.\n---\n# Example\nRead references/guide.md.\n';
test('Skillry shorthand follows the same local authentication route as the skill page', async () => {
  const client = new SkillDownloadClient({ fetcher: async () => { throw new Error('No request before authorization'); } });
  for (const source of ['skillry:bs-plush-crew-launch-video', 'https://skillry.dev/skills/bs-plush-crew-launch-video/install.md'])
    assert.deepEqual(await client.download(source), { status: 'authentication_required', provider: 'skillry' });
  await assert.rejects(client.download('skillry:../escape'), { code: 'SKILL_SOURCE_INVALID' });
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function zip(files: Array<[string, string | Buffer]>, mode = 8): Buffer {
  const locals: Buffer[] = [],
    centrals: Buffer[] = [];
  let offset = 0;
  for (const [filename, content] of files) {
    const name = Buffer.from(filename),
      data = Buffer.from(content),
      compressed = mode === 0 ? data : deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(mode, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(mode, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, compressed);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const body = Buffer.concat(locals),
    directory = Buffer.concat(centrals),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, directory, end]);
}
const skillrySource = 'https://skillry.dev/skills/example-skill/install.md';
function archiveResponse(archive: Buffer, overrides: Record<string, string> = {}): Response {
  return new Response(new Uint8Array(archive), {
    headers: {
      'content-type': 'application/zip',
      'content-length': String(archive.length),
      'x-archive-sha256': createHash('sha256').update(archive).digest('hex'),
      'x-skill-slug': 'example-skill',
      'x-skill-version': '1.0.1',
      ...overrides,
    },
  });
}

test('Skillry device authorization stays local, respects polling, then imports a complete verified ZIP', async () => {
  let now = 10_000,
    begins = 0,
    polls = 0;
  const archive = zip([
    ['example-skill/SKILL.md', markdown],
    ['example-skill/references/guide.md', 'Details'],
    ['example-skill/assets/icon.bin', Buffer.from([0, 0xff, 0x10])],
    ['example-skill/skill-manifest.json', '{"version":"1.0.1"}'],
  ]);
  const client = new SkillDownloadClient({
    now: () => now,
    fetcher: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/auth/device/code')) {
        begins++;
        assert.deepEqual(JSON.parse(String(init?.body)), {
          client_id: 'skillry-cli',
          scope: 'skills:read',
        });
        return json({
          device_code: 'private-device-secret',
          user_code: 'ABCD-EFGH',
          verification_uri_complete: 'https://skillry.dev/device?code=ABCD-EFGH',
          interval: 5,
          expires_in: 600,
        });
      }
      if (url.endsWith('/api/cli/auth/device/token')) {
        polls++;
        assert.equal(JSON.parse(String(init?.body)).device_code, 'private-device-secret');
        return polls === 1
          ? json({ error: 'slow_down' }, 400)
          : json({ access_token: 'private-access-token' });
      }
      assert.equal(url, 'https://skillry.dev/api/cli/skills/example-skill/download');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer private-access-token');
      return archiveResponse(archive);
    },
  });
  assert.deepEqual(await client.download(skillrySource), {
    status: 'authentication_required',
    provider: 'skillry',
  });
  const connections = await Promise.all([client.connectSkillry(), client.connectSkillry()]);
  assert.equal(begins, 1);
  assert.equal(connections[0].status, 'pending');
  assert.doesNotMatch(JSON.stringify(connections), /private-device-secret|private-access-token/);
  await client.pollSkillry();
  assert.equal(polls, 0);
  now += 5_000;
  const slow = await client.pollSkillry();
  assert.equal(slow.poll_after_seconds, 10);
  now += 9_000;
  await client.pollSkillry();
  assert.equal(polls, 1);
  now += 1_000;
  assert.deepEqual(await client.pollSkillry(), { status: 'connected' });
  const result = await client.download(skillrySource);
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  assert.equal(result.definition.metadata.version, '1.0.1');
  assert.equal(result.definition.files.length, 4);
  assert.deepEqual(
    result.definition.files.find((file) => file.path === 'assets/icon.bin'),
    { path: 'assets/icon.bin', encoding: 'base64', content: 'AP8Q' },
  );
  assert.doesNotMatch(JSON.stringify(result), /private-access-token|private-device-secret/);
  assert.deepEqual(await client.connectSkillry(), { status: 'connected' });
});

test('Skillry rejects foreign authorization URLs and reports denial/expiry without credentials', async () => {
  const malicious = new SkillDownloadClient({
    fetcher: async () =>
      json({
        device_code: 'secret',
        user_code: 'CODE',
        verification_uri: 'https://evil.example/auth',
      }),
  });
  await assert.rejects(malicious.connectSkillry(), { code: 'SKILL_AUTH_INVALID' });
  for (const reason of ['access_denied', 'expired_token']) {
    let now = 0;
    const client = new SkillDownloadClient({
      now: () => now,
      fetcher: async (input) =>
        String(input).endsWith('/code')
          ? json({
              device_code: 'secret',
              user_code: 'CODE',
              verification_uri: 'https://skillry.dev/device',
              interval: 1,
            })
          : json({ error: reason }, 400),
    });
    await client.connectSkillry();
    now = 1001;
    assert.deepEqual(await client.pollSkillry(), {
      status: reason === 'access_denied' ? 'denied' : 'expired',
    });
  }
});

test('Skillry checks release identity and checksum, and does not auto-purchase access', async () => {
  const archive = zip([['SKILL.md', markdown]]);
  for (const failure of ['checksum', 'slug', 'version', 'purchase', 'quota', 'expired']) {
    let now = 0;
    const client = new SkillDownloadClient({
      now: () => now,
      fetcher: async (input) => {
        const url = String(input);
        if (url.endsWith('/code'))
          return json({
            device_code: 'secret',
            user_code: 'CODE',
            verification_uri: 'https://skillry.dev/device',
            interval: 1,
          });
        if (url.endsWith('/token')) return json({ access_token: 'private-token' });
        if (failure === 'purchase') return json({}, 402);
        if (failure === 'quota') return json({}, 429);
        if (failure === 'expired') return json({}, 401);
        return archiveResponse(
          archive,
          failure === 'checksum'
            ? { 'x-archive-sha256': '0'.repeat(64) }
            : failure === 'slug'
              ? { 'x-skill-slug': 'other-skill' }
              : { 'x-skill-version': '' },
        );
      },
    });
    await client.connectSkillry();
    now = 1001;
    await client.pollSkillry();
    if (failure === 'expired')
      assert.deepEqual(await client.download(skillrySource), {
        status: 'authentication_required',
        provider: 'skillry',
      });
    else
      await assert.rejects(client.download(skillrySource), {
        code:
          failure === 'purchase'
            ? 'SKILL_ACCESS_REQUIRED'
            : failure === 'quota'
              ? 'SKILL_DOWNLOAD_LIMIT'
              : 'SKILL_INTEGRITY_FAILED',
      });
  }
});

test('GitHub imports all companion resources from the same pinned commit, including raw SKILL.md URLs', async () => {
  const commit = 'a'.repeat(40),
    requests: string[] = [];
  const docs = {
    'skills/example/SKILL.md': markdown,
    'skills/example/scripts/run.mjs': 'console.log("fixture");',
    'skills/example/references/guide.md': 'Use run.mjs.',
  };
  const blob = (path: keyof typeof docs) => ({
    type: 'file',
    path,
    name: path.split('/').at(-1),
    size: Buffer.byteLength(docs[path]),
    sha: createHash('sha1')
      .update(`blob ${Buffer.byteLength(docs[path])}\0${docs[path]}`)
      .digest('hex'),
  });
  const client = new SkillDownloadClient({
    fetcher: async (input) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith('/commits/main')) return json({ sha: commit });
      if (url.includes('/contents/skills/example?'))
        return json([
          blob('skills/example/SKILL.md'),
          { type: 'dir', name: 'scripts', path: 'skills/example/scripts' },
          { type: 'dir', name: 'references', path: 'skills/example/references' },
        ]);
      if (url.includes('/contents/skills/example/scripts?'))
        return json([blob('skills/example/scripts/run.mjs')]);
      if (url.includes('/contents/skills/example/references?'))
        return json([blob('skills/example/references/guide.md')]);
      const path = url.split(`/${commit}/`)[1] as keyof typeof docs;
      assert.ok(path in docs, url);
      return new Response(docs[path]);
    },
  });
  const result = await client.download(
    'https://raw.githubusercontent.com/owner/repo/main/skills/example/SKILL.md',
  );
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  assert.equal(result.definition.files.length, 3);
  assert.equal(
    result.definition.files.find((file) => file.path === 'scripts/run.mjs')?.content,
    docs['skills/example/scripts/run.mjs'],
  );
  assert.ok(result.source_url.includes(commit));
  assert.ok(
    requests
      .filter((url) => url.includes('/contents/'))
      .every((url) => url.endsWith(`?ref=${commit}`)),
  );
});

test('direct SKILL.md is explicit about missing companion files and rejects HTML', async () => {
  const client = new SkillDownloadClient({ fetcher: async () => new Response(markdown) });
  const result = await client.download('https://example.com/a/SKILL.md');
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  assert.match(result.warnings.join(' '), /only SKILL.md/);
  const html = new SkillDownloadClient({
    fetcher: async () => new Response('<!DOCTYPE html><html>Sign in</html>'),
  });
  await assert.rejects(html.download('https://example.com/a/SKILL.md'), {
    code: 'SKILL_SOURCE_INVALID',
  });
});

test('source transport refuses local addresses, embedded credentials and private redirects', async () => {
  let requests = 0;
  const client = new SkillDownloadClient({
    fetcher: async () => {
      requests++;
      return new Response(null, {
        status: 302,
        headers: { location: 'https://127.0.0.1/SKILL.md' },
      });
    },
  });
  for (const source of [
    'http://example.com/SKILL.md',
    'https://user:secret@example.com/SKILL.md',
    'https://localhost/SKILL.md',
    'https://10.0.0.1/SKILL.md',
    'https://[::1]/SKILL.md',
    'file:///SKILL.md',
  ])
    await assert.rejects(client.download(source), { code: 'SKILL_SOURCE_INVALID' });
  assert.equal(requests, 0);
  await assert.rejects(client.download('https://example.com/SKILL.md'), {
    code: 'SKILL_SOURCE_INVALID',
  });
  assert.equal(requests, 1);
});

test('ZIP rejects traversal, credentials, symlinks, duplicates, CRC mismatch and oversized compressed resources', () => {
  for (const filename of [
    '../SKILL.md',
    '.env',
    '.env.local',
    '.env.production',
    'auth.json',
    'token.json',
    'credentials.json',
    'secrets.yaml',
    'credentials',
    'token',
    'tls.key',
    'id_rsa',
    '.ssh/config',
    'C:/SKILL.md',
    'a\\SKILL.md',
  ])
    assert.throws(() => unpackSkillZip(zip([[filename, markdown]])), {
      code: 'SKILL_RESOURCE_PATH_INVALID',
    });
  assert.throws(
    () =>
      unpackSkillZip(
        zip([
          ['SKILL.md', markdown],
          ['skill.md', markdown],
        ]),
      ),
    { code: 'SKILL_ARCHIVE_INVALID' },
  );
  assert.throws(
    () =>
      unpackSkillZip(
        zip([
          ['SKILL.md', markdown],
          ['scripts', 'file'],
          ['scripts/run.mjs', 'file'],
        ]),
      ),
    { code: 'SKILL_ARCHIVE_INVALID' },
  );
  assert.throws(() => unpackSkillZip(zip([['SKILL.md', 'a'.repeat(MAX_SKILL_FILE_BYTES + 1)]])), {
    code: 'SKILL_PACKAGE_TOO_LARGE',
  });
  const symlink = zip([['SKILL.md', markdown]]),
    central = symlink.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  symlink.writeUInt32LE((0xa1ff << 16) >>> 0, central + 38);
  assert.throws(() => unpackSkillZip(symlink), { code: 'SKILL_ARCHIVE_INVALID' });
  const corrupt = zip([['SKILL.md', markdown]], 0);
  corrupt[30 + 'SKILL.md'.length] ^= 1;
  assert.throws(() => unpackSkillZip(corrupt), { code: 'SKILL_ARCHIVE_INVALID' });
});

test('ZIP imports executable resources as inert text and preserves binary companions', async () => {
  const archive = zip([
    ['example/SKILL.md', markdown],
    ['example/scripts/run.mjs', 'throw new Error("must not execute");'],
    ['example/assets/pixel.bin', Buffer.from([0x00, 0xfe])],
  ]);
  const client = new SkillDownloadClient({
    fetcher: async () =>
      new Response(new Uint8Array(archive), { headers: { 'content-type': 'application/zip' } }),
  });
  const result = await client.download('https://example.com/example.zip');
  assert.equal(result.status, 'ready');
  if (result.status !== 'ready') return;
  assert.equal(result.definition.files.length, 3);
  assert.equal(result.definition.files[2].encoding, 'base64');
});

test('GitHub download and ZIP allow auth docs/dirs/styles and .env.example while rejecting real credentials', async () => {
  const commit = 'b'.repeat(40);
  const docs = {
    'skills/auth-kit/SKILL.md': markdown,
    'skills/auth-kit/references/auth.md': '# Auth guide',
    'skills/auth-kit/tokens.css': ':root { --brand: #111; }',
    'skills/auth-kit/auth/oauth.ts': 'export const ok = true;',
    'skills/auth-kit/.env.example': 'API_URL=https://example.test\n',
  };
  const blob = (p: keyof typeof docs) => ({
    type: 'file',
    path: p,
    name: p.split('/').at(-1),
    size: Buffer.byteLength(docs[p]),
    sha: createHash('sha1')
      .update(`blob ${Buffer.byteLength(docs[p])}\0${docs[p]}`)
      .digest('hex'),
  });
  const client = new SkillDownloadClient({
    fetcher: async (input) => {
      const url = String(input);
      if (url.endsWith('/commits/main')) return json({ sha: commit });
      if (url.includes('/contents/skills/auth-kit?'))
        return json([
          blob('skills/auth-kit/SKILL.md'),
          blob('skills/auth-kit/tokens.css'),
          blob('skills/auth-kit/.env.example'),
          { type: 'dir', name: 'references', path: 'skills/auth-kit/references' },
          { type: 'dir', name: 'auth', path: 'skills/auth-kit/auth' },
        ]);
      if (url.includes('/contents/skills/auth-kit/references?'))
        return json([blob('skills/auth-kit/references/auth.md')]);
      if (url.includes('/contents/skills/auth-kit/auth?'))
        return json([blob('skills/auth-kit/auth/oauth.ts')]);
      const p = url.split(`/${commit}/`)[1] as keyof typeof docs;
      return new Response(docs[p]);
    },
  });
  const gh = await client.download('https://github.com/owner/repo/tree/main/skills/auth-kit');
  assert.equal(gh.status, 'ready');
  if (gh.status !== 'ready') return;
  assert.deepEqual(
    gh.definition.files.map((f) => f.path).sort(),
    ['.env.example', 'SKILL.md', 'auth/oauth.ts', 'references/auth.md', 'tokens.css'],
  );

  // ZIP containing the exact same files + auth/ directory entry succeeds.
  const unpacked = unpackSkillZip(
    zip([
      ['auth-kit/SKILL.md', markdown],
      ['auth-kit/auth/', ''],
      ['auth-kit/auth/oauth.ts', 'export const ok = true;'],
      ['auth-kit/references/auth.md', '# Auth guide'],
      ['auth-kit/tokens.css', ':root {}'],
      ['auth-kit/.env.example', 'API_URL=https://example.test\n'],
    ]),
  );
  assert.deepEqual(
    unpacked.map((f) => f.path).sort(),
    ['.env.example', 'SKILL.md', 'auth/oauth.ts', 'references/auth.md', 'tokens.css'],
  );

  // GitHub folder containing a real credential file is still rejected.
  const badClient = new SkillDownloadClient({
    fetcher: async (input) => {
      const url = String(input);
      if (url.endsWith('/commits/main')) return json({ sha: commit });
      if (url.includes('/contents/skills/bad?'))
        return json([
          {
            type: 'file',
            path: 'skills/bad/SKILL.md',
            name: 'SKILL.md',
            size: Buffer.byteLength(markdown),
            sha: createHash('sha1')
              .update(`blob ${Buffer.byteLength(markdown)}\0${markdown}`)
              .digest('hex'),
          },
          {
            type: 'file',
            path: 'skills/bad/secrets.yaml',
            name: 'secrets.yaml',
            size: 12,
            sha: createHash('sha1').update('blob 12\0api: secret\n').digest('hex'),
          },
        ]);
      return new Response(markdown);
    },
  });
  await assert.rejects(
    badClient.download('https://github.com/owner/repo/tree/main/skills/bad'),
    { code: 'SKILL_RESOURCE_PATH_INVALID' },
  );
});
