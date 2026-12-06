// Optional installed-runtime diagnostic. All inference traffic targets this loopback SSE fixture.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { createFixture } from '../../scripts/fixture.ts';
import { Host } from '../../packages/p0-host/src/host.ts';
import { nativeContentHash } from '../../packages/agent-host/src/native-config.ts';
import { runDsh, normalizeDshEvent } from '../../packages/agent-host/src/dsh.ts';
import { agentEnvironment } from '../../packages/agent-host/src/runtime-settings.ts';
import { projectConversationOutput } from '../../packages/coordinator/src/conversation-output.ts';
import type { ConversationOutputProjection } from '../../packages/coordinator/src/conversation-output.ts';

const bin = process.argv[2];
assert.ok(bin && path.isAbsolute(bin), 'Pass the absolute installed DSH bin.js path.');
const bridge = path.resolve('dist/remote/crossnode-mcp.mjs');
const parent = await fs.mkdtemp(path.resolve('.crossnode/dsh-latency-native-'));
const fixture = await createFixture(path.join(parent, 'fixture'));
const host = await Host.open(fixture.config);
const requests: Array<{ tool_count: number; tool_schema_bytes: number; message_count: number }> =
  [];
const server = createServer(async (request, response) => {
  assert.equal(request.url, '/v1/chat/completions');
  let bytes = '';
  for await (const chunk of request) bytes += chunk;
  const input = JSON.parse(bytes);
  // Only sizes are retained; request messages and authorization are never logged.
  requests.push({
    tool_count: input.tools?.length ?? 0,
    tool_schema_bytes: Buffer.byteLength(JSON.stringify(input.tools ?? [])),
    message_count: input.messages?.length ?? 0,
  });
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (delta: Record<string, unknown>, finish_reason: string | null = null) => {
    response.write(
      'data: ' +
        JSON.stringify({
          id: 'keyless-fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'crossnode-fixture-model',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n',
    );
  };
  send({ role: 'assistant', content: 'Early native ' });
  setTimeout(() => {
    send({ content: 'text' });
    send({}, 'stop');
    response.end('data: [DONE]\n\n');
  }, 350);
});
try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = await host.listen();
  await fs.writeFile(path.join(fixture.state, 'ready.json'), JSON.stringify({ endpoint }));
  const mcpConfig = path.join(fixture.state, 'mcp.json');
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: [bridge],
          env: { CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile },
        },
      },
    }),
  );
  const providerFile = path.join(parent, 'provider.json');
  const provider = JSON.stringify({
    providers: {
      'loopback-fixture': {
        api: 'openai-completions',
        apiKeyEnv: 'DSH_LATENCY_FIXTURE_KEY',
        baseURL: `http://127.0.0.1:${address.port}/v1`,
        models: [
          {
            id: 'crossnode-fixture-model',
            input: ['text'],
            reasoningEfforts: false,
            maxTokens: 256,
          },
        ],
      },
    },
  });
  await fs.writeFile(providerFile, provider);
  const reports = [];
  let resume: string | undefined;
  for (let index = 0; index < 2; index++) {
    const started = performance.now();
    let state: ConversationOutputProjection | undefined;
    let configuredMs: number | undefined;
    let firstTextMs: number | undefined;
    let durableMs: number | undefined;
    let streamFrames = 0;
    const result = await runDsh({
      executable: process.execPath,
      executableArgs: [bin],
      cwd: fixture.state,
      mcpConfig,
      prompt: 'Return the fixture response.',
      model: 'crossnode-fixture-model',
      resume,
      dsh: {
        home: path.join(parent, 'controlled-home'),
        profile: 'crossnode',
        provider: 'loopback-fixture',
        patches: [],
      },
      nativeConfig: {
        kind: 'dsh',
        provider: 'loopback-fixture',
        provider_file: providerFile,
        provider_sha256: nativeContentHash(provider),
      },
      environment: { ...agentEnvironment([]), DSH_LATENCY_FIXTURE_KEY: 'keyless-loopback-fixture' },
      signal: AbortSignal.timeout(45000),
      emit(native) {
        if (native.method === 'crossnode/sessionConfigured')
          configuredMs = performance.now() - started;
        if (native.method === 'crossnode/assistantStream') streamFrames++;
        if (native.params?.event?.type === 'assistant/message')
          durableMs = performance.now() - started;
        const normalized = normalizeDshEvent(native);
        state = projectConversationOutput('dsh', state, { ...normalized, native });
        if (state.text && firstTextMs === undefined) firstTextMs = performance.now() - started;
      },
      stderr() {},
    });
    assert.equal(result.status, 'completed');
    assert.equal(state?.text, 'Early native text');
    assert.ok(firstTextMs !== undefined && durableMs !== undefined && firstTextMs < durableMs);
    if (resume) assert.equal(result.sessionId, resume);
    resume = result.sessionId!;
    reports.push({
      resume: index > 0,
      configured_ms: configuredMs,
      first_text_ms: firstTextMs,
      durable_message_ms: durableMs,
      total_ms: performance.now() - started,
      stream_frames: streamFrames,
      output: state?.text,
    });
  }
  assert.equal(requests.length, 2, 'one loopback inference per turn, no title generation call');
  const report = {
    keyless: true,
    external_model_called: false,
    requests,
    turns: reports,
    exact_resume_verified: true,
    report_directory: parent,
  };
  await fs.writeFile(path.join(parent, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await host.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
