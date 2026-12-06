import type { SFTPWrapper } from 'ssh2';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';

/** One SFTP channel for the fixed bridge files; unrelated files are never read. */
export async function readBridgeMetadata(sftp: SFTPWrapper, directory: string) {
  const read = (name: string, max: number) => new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = sftp.createReadStream(directory + '/' + name);
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) stream.destroy(new Error('OUTPUT_LIMIT'));
      else chunks.push(chunk);
    });
    const unavailable = () => reject(new CrossnodeError('REMOTE_CONFIG_UNAVAILABLE', 'Remote bridge configuration unavailable.'));
    stream.once('error', unavailable);
    stream.once('close', unavailable);
    stream.once('end', () => resolve(Buffer.concat(chunks)));
  });
  return readBridgeMetadataFiles(directory, read);
}

/** Also accepts the older broker's fixed-file reader; validation is identical. */
export async function readBridgeMetadataFiles(directory: string, read: (name: string, max: number) => Promise<Buffer>) {
  const boundedRead = async (name: string, max: number) => {
    const bytes = await read(name, max);
    if (bytes.length > max) {
      bytes.fill(0);
      fail('REMOTE_CONFIG_UNAVAILABLE', 'Remote bridge configuration unavailable.');
    }
    return bytes;
  };
  // Both paths are fixed by the reviewed profile. Read these independent files
  // together rather than spending one SSH/SFTP handshake per metadata file.
  const [bridgeRead, tokenRead] = await Promise.allSettled([
    boundedRead('bridge.json', 16384), boundedRead('capability.token', 4096),
  ]);
  const token = tokenRead.status === 'fulfilled' ? tokenRead.value : undefined;
  try {
    if (bridgeRead.status === 'rejected') throw bridgeRead.reason;
    if (tokenRead.status === 'rejected') throw tokenRead.reason;
    const bridge = JSON.parse(bridgeRead.value.toString('utf8'));
    if (bridge.endpoint_file && (bridge.endpoint || bridge.endpoint_file !== directory + '/endpoint.json'))
      fail('INVALID_CONFIG', 'Unexpected bridge endpoint file.');
    const endpoint = new URL(bridge.endpoint_file
      ? JSON.parse((await boundedRead('endpoint.json', 16384)).toString('utf8')).endpoint
      : bridge.endpoint);
    if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port ||
        endpoint.pathname !== '/' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        bridge.token_file !== directory + '/capability.token')
      fail('INVALID_CONFIG', 'Unexpected bridge endpoint.');
    return { port: Number(endpoint.port), capability: tokenRead.value.toString('utf8').trim() };
  } finally {
    token?.fill(0);
  }
}
