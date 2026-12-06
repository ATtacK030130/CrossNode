import { loadLocalAgent } from './agent-loader.ts';
try {
  const index = process.argv.indexOf('--profile-base64');
  const input = JSON.parse(Buffer.from(process.argv[index + 1], 'base64').toString('utf8'));
  process.stdout.write(JSON.stringify(await loadLocalAgent(input)) + '\n');
} catch (error) {
  const code = (error as { code?: string }).code;
  process.stdout.write(
    JSON.stringify({
      error:
        typeof code === 'string' && /^[A-Z0-9_]{1,100}$/.test(code) ? code : 'AGENT_LOAD_FAILED',
    }) + '\n',
  );
  process.exitCode = 1;
}
