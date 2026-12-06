import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

test(
  'command status long polling survives the old 15s transport deadline without retries',
  { timeout: 25000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-status-wait-'));
    const token = path.join(dir, 'token');
    await fs.writeFile(token, 'x'.repeat(48));
    let calls = 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      assert.equal(request.tool, 'commands_status');
      assert.equal(request.arguments.wait_ms, 30000);
      calls++;
      const timer = setTimeout(() => {
        timers.delete(timer);
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ok: true,
            result: { data: { id: 'op-long', status: 'succeeded', result: { exit_code: 0 } } },
          }),
        );
      }, 16050);
      timers.add(timer);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      for (const timer of timers) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const real = await fs.realpath(dir);
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-status-wait-'));
      await fs.rm(real, { recursive: true });
    });
    const bridge = new BridgeClient({
      endpoint: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
      token_file: token,
    });
    const result = (await bridge.call('commands_status', {
      operation_id: 'op-long',
      wait_ms: 30000,
    })) as { data: { status: string } };
    assert.equal(result.data.status, 'succeeded');
    assert.equal(calls, 1);
    const controller = new AbortController();
    const cancelled = bridge.call(
      'commands_status',
      { operation_id: 'op-long', wait_ms: 30000 },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(cancelled, { code: 'CANCELLED' });
  },
);
