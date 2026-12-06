import { fail } from '../../contracts/src/index.ts';
export function tunnelArguments(host: string, localPort: number, remotePort: number) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/.test(host))
    fail('INVALID_CONFIG', 'Use a simple trusted SSH host alias or user@hostname.');
  for (const port of [localPort, remotePort])
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      fail('INVALID_CONFIG', 'Ports must be integers between 1024 and 65535.');
  return [
    '-N',
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-R',
    `127.0.0.1:${remotePort}:127.0.0.1:${localPort}`,
    host,
  ];
}
