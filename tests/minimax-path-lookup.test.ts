import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findExecutableOnPath } from '../packages/agent-host/src/minimax-runtime.ts';

test(
  'MiniMax bare `mcode` PATH lookup skips a same-named file without execute permission',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mcode-path-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    await fs.mkdir(first);
    await fs.mkdir(second);
    await fs.writeFile(path.join(first, 'mcode'), '#!/bin/sh\n', { mode: 0o644 });
    await fs.writeFile(path.join(second, 'mcode'), '#!/bin/sh\n', { mode: 0o755 });

    assert.equal(
      await findExecutableOnPath('mcode', { PATH: [first, second].join(path.delimiter) }),
      path.join(second, 'mcode'),
    );
    assert.equal(await findExecutableOnPath('mcode', { PATH: first }), null);
  },
);
