// Synthetic CLI peer only. Never contacts a model or provider.
import assert from 'node:assert/strict';
const args = process.argv.slice(2);
assert.equal(args[args.indexOf('--tools') + 1], '');
assert.equal(args[args.indexOf('--allowedTools') + 1], '');
assert.equal(args[args.indexOf('--max-turns') + 1], '1');
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const nonce = prompt.match(/CROSSNODE_CONNECTION_TEST_NONCE=([a-f0-9]{32,128})$/m)?.[1];
assert.ok(nonce);
const mode = process.env.AGENT_TEST_FIXTURE_MODE ?? 'success';
const assistantText =
  mode === 'wrong'
    ? 'not-the-requested-token'
    : mode === 'empty_response'
      ? ''
      : mode === 'wrapped_response'
        ? '```text\n' + nonce + '\n```'
        : mode === 'labeled_response'
          ? 'CROSSNODE_CONNECTION_TEST_NONCE=' + nonce
          : mode === 'quoted_response'
            ? '"' + nonce + '"'
            : mode === 'single_quoted_response'
              ? "'" + nonce + "'"
              : mode === 'explained_response'
                ? 'Here is the requested value: ' + nonce
                : mode === 'multiple_response'
                  ? nonce + '\n' + nonce
                  : mode === 'wrong_labeled_response'
                    ? 'CROSSNODE_CONNECTION_TEST_NONCE=' + '0'.repeat(nonce.length)
                    : nonce;
const resultText =
  mode === 'empty_result'
    ? ''
    : mode === 'whitespace_result'
      ? ' \n\t '
      : mode === 'wrong_result'
        ? 'not-the-requested-token'
        : assistantText;
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const errors = {
  auth_error: 'API Error 401: authentication required; token=PRIVATE_TEST_SECRET_MUST_NOT_LEAK',
  rate_error: 'HTTP 429 rate_limit_error; account=PRIVATE_TEST_SECRET_MUST_NOT_LEAK',
  model_error: 'model_not_found: requested model does not exist; PRIVATE_TEST_SECRET_MUST_NOT_LEAK',
  network_error: 'fetch failed ECONNREFUSED proxy=PRIVATE_TEST_SECRET_MUST_NOT_LEAK',
  args_error: 'unknown option --private-flag PRIVATE_TEST_SECRET_MUST_NOT_LEAK',
  unknown_error: 'Opaque provider diagnostic PRIVATE_TEST_SECRET_MUST_NOT_LEAK',
};
if (mode === 'hang') setInterval(() => {}, 1000);
else if (errors[mode]) {
  process.stderr.write(errors[mode] + '\n');
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: errors[mode] });
  process.exitCode = 1;
} else {
  process.stderr.write('PRIVATE_TEST_SECRET_MUST_NOT_LEAK\n');
  if (mode === 'success_stderr401')
    process.stderr.write(
      'Example log contains 401 authentication required PRIVATE_TEST_SECRET_MUST_NOT_LEAK\n',
    );
  if (mode === 'malformed') process.stdout.write('PRIVATE_RAW_PROTOCOL_DETAIL\n');
  if (mode === 'echo') emit({ type: 'user', message: { content: prompt } });
  else
    emit({
      type: 'assistant',
      message: {
        content: [
          ...(mode === 'tools'
            ? [
                {
                  type: 'tool_use',
                  id: 'denied-tool',
                  name: 'Read',
                  input: { file_path: 'never-read' },
                },
              ]
            : []),
          { type: 'text', text: assistantText },
        ],
      },
    });
  if (mode !== 'partial')
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      ...(mode === 'echo' ? {} : { result: resultText }),
    });
  if (mode === 'nonzero') process.exitCode = 7;
}
