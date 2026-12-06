import { spawn } from 'node:child_process';
import { tunnelArguments } from '../packages/agent-host/src/ssh.ts';
function option(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const host = option('--host'),
  local = Number(option('--local-port')),
  remote = Number(option('--remote-port'));
if (!host || !local || !remote) {
  console.error(
    'Usage: npm run ssh:tunnel -- --host <alias> --local-port <port> --remote-port <port> [--connect]',
  );
  process.exitCode = 1;
} else {
  const args = tunnelArguments(host, local, remote);
  if (!process.argv.includes('--connect'))
    console.log(
      JSON.stringify(
        {
          mode: 'plan_only',
          executable: 'ssh',
          args,
          notes:
            'Only opens a reverse loopback tunnel. Does not install a server or start an Agent.',
        },
        null,
        2,
      ),
    );
  else {
    const child = spawn('ssh', args, { stdio: 'inherit', shell: false, windowsHide: true });
    child.once('error', () => {
      console.error('SSH could not be started.');
      process.exitCode = 1;
    });
    child.once('exit', (code) => {
      process.exitCode = code ?? 1;
    });
    process.once('SIGINT', () => child.kill());
    process.once('SIGTERM', () => child.kill());
  }
}
