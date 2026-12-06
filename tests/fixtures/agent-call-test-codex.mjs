// Synthetic app-server peer only. Never contacts a model or provider.
import { createInterface } from 'node:readline';
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') emit({ id: m.id, result: {} });
  else if (m.method === 'config/read') emit({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start')
    emit({ id: m.id, result: { thread: { id: 'fixture-thread' }, model: 'synthetic' } });
  else if (m.method === 'turn/start') {
    if (process.env.AGENT_TEST_FIXTURE_MODE === 'auth_error') {
      emit({
        id: m.id,
        error: { code: 401, message: '401 unauthorized PRIVATE_TEST_SECRET_MUST_NOT_LEAK' },
      });
      return;
    }
    const prompt = m.params.input[0].text;
    const nonce = prompt.match(/CROSSNODE_CONNECTION_TEST_NONCE=([a-f0-9]{32,128})$/m)?.[1];
    const text = process.env.AGENT_TEST_FIXTURE_MODE === 'wrong' ? 'wrong-response' : nonce;
    emit({ id: m.id, result: { turn: { id: 'fixture-turn' } } });
    emit({
      method: 'turn/started',
      params: { threadId: 'fixture-thread', turn: { id: 'fixture-turn' } },
    });
    emit({
      method: 'item/agentMessage/delta',
      params: { threadId: 'fixture-thread', delta: text },
    });
    emit({
      method: 'item/completed',
      params: { threadId: 'fixture-thread', item: { type: 'agentMessage', text } },
    });
    emit({
      method: 'turn/completed',
      params: { threadId: 'fixture-thread', turn: { id: 'fixture-turn', status: 'completed' } },
    });
  } else if (m.id !== undefined) emit({ id: m.id, result: {} });
});
