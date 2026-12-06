import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Include installed media decoders with local desktop builds; never download at runtime. */
export async function stageCharacterMediaTools(
  root = fileURLToPath(new URL('..', import.meta.url)),
) {
  const directory = path.join(root, 'dist/native/media-tools');
  const staged: string[] = [];
  for (const name of ['ffmpeg', 'ffprobe']) {
    const filename = name + (process.platform === 'win32' ? '.exe' : '');
    const destination = path.join(directory, filename);
    const override =
      process.env['CROSSNODE_' + name.toUpperCase() + '_PATH'] ??
      process.env[name.toUpperCase() + '_PATH'];
    const candidates = [
      override,
      destination,
      ...(process.env.PATH ?? '')
        .split(path.delimiter)
        .filter(Boolean)
        .map((entry) => path.join(entry.replace(/^"|"$/g, ''), filename)),
    ].filter((entry): entry is string => !!entry);
    for (const candidate of candidates) {
      if (!(await fs.stat(candidate).catch(() => null))?.isFile()) continue;
      if (path.resolve(candidate) !== path.resolve(destination)) {
        await fs.mkdir(directory, { recursive: true });
        await fs.copyFile(candidate, destination);
      }
      staged.push(name);
      break;
    }
  }
  return staged;
}
