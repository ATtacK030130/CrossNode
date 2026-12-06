import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { discoverLocalAgents } from './agent-discovery.ts';
export const filePickerSchema = z
  .object({ kind: z.enum(['agent', 'script', 'configuration', 'directory']).default('agent') })
  .strict();
let busy = false;
type PickerKind = z.infer<typeof filePickerSchema>['kind'];
// Fixed AppleScript source: the only argv is a validated enum, never a path,
// prompt, shell command, or user-supplied fragment of script.
const macPickerScript = `on run argv
  set pickerKind to item 1 of argv
  try
    if pickerKind is "directory" then
      set selectedPath to choose folder with prompt "Select a project or Agent installation folder"
    else if pickerKind is "script" then
      set selectedPath to choose file with prompt "Select the Node entry script" of type {"js", "mjs", "cjs"}
    else if pickerKind is "configuration" then
      set selectedPath to choose file with prompt "Select the Agent configuration" of type {"json", "toml"}
    else if pickerKind is "agent" then
      set selectedPath to choose file with prompt "Select an Agent CLI executable or Node entry script"
    else
      error "Invalid file picker kind" number 1000
    end if
    return POSIX path of selectedPath
  on error errorText number errorNumber
    if errorNumber is -128 then return ""
    error errorText number errorNumber
  end try
end run`;

export function localFilePickerCommand(kind: PickerKind, platform: NodeJS.Platform = process.platform) {
  filePickerSchema.parse({ kind });
  if (platform === 'darwin') return { executable: '/usr/bin/osascript', args: ['-e', macPickerScript, kind] };
  if (platform === 'win32') return {
    executable: fileURLToPath(new URL('../../../dist/native/crossnode-file-picker.exe', import.meta.url)), args: [kind],
  };
  fail('UNSUPPORTED', 'The native file picker requires Windows or macOS.');
}

export function localFilePickerPath(output: string, platform: NodeJS.Platform = process.platform) {
  // osascript appends one newline. Do not trim selected names containing spaces.
  const selected = platform === 'darwin' ? output.replace(/\r?\n$/, '') : output;
  if (!selected) return null;
  const flavor = platform === 'win32' ? path.win32 : path.posix;
  if (Buffer.byteLength(selected) > 32768 || selected.includes('\0') || !flavor.isAbsolute(selected))
    throw new Error('FILE_PICKER_FAILED');
  return selected;
}
export async function selectLocalFile(input: unknown, signal?: AbortSignal) {
  const { kind } = filePickerSchema.parse(input);
  const command = localFilePickerCommand(kind);
  if (signal?.aborted) throw new CrossnodeError('CANCELLED', 'File selection was cancelled.');
  if (busy) fail('BUSY', 'A file picker is already open.');
  busy = true;
  try {
    const result = await new Promise<{
      cancelled: boolean;
      path: string | null;
      node_executable: string;
    }>((resolve, reject) => {
      const child = spawn(
        command.executable,
        command.args,
        // This helper is a GUI-subsystem executable: no console is created.
        // Its explicit file/folder dialog must be visible to the user.
        { windowsHide: false, stdio: ['ignore', 'pipe', 'ignore'] },
      );
      let text = '', outputBytes = 0, settled = false;
      const finish = (error?: Error, selected?: string | null) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve({cancelled: selected === null, path: selected ?? null, node_executable: process.execPath});
      };
      const onAbort = () => {
        child.kill();
        finish(new CrossnodeError('CANCELLED', 'File selection was cancelled.'));
      };
      const timer = setTimeout(() => { child.kill(); finish(new Error('FILE_PICKER_TIMED_OUT')); }, 300000);
      timer.unref();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        outputBytes += Buffer.byteLength(chunk);
        if (outputBytes > 65536) { child.kill(); finish(new Error('FILE_PICKER_FAILED')); }
        else text += chunk;
      });
      child.once('error', () => finish(new Error('FILE_PICKER_UNAVAILABLE')));
      child.once('close', (code) => {
        try {
          if (code !== 0) throw new Error();
          finish(undefined, localFilePickerPath(text));
        } catch {
          finish(new Error('FILE_PICKER_FAILED'));
        }
      });
    });
    if (!result.path) return { ...result, executable: null, executable_args: [] as string[] };
    if (kind === 'directory') return { ...result, executable: null, executable_args: [] as string[] };
    if (/\.(?:js|mjs|cjs)$/i.test(result.path))
      return { ...result, executable: process.execPath, executable_args: [result.path] };
    if (/\.(?:cmd|bat)$/i.test(result.path)) {
      const discovered = await discoverLocalAgents({
        additional_directories: [path.dirname(result.path)],
      });
      const selected = discovered.candidates.find(
        (c) =>
          c.profile_draft &&
          c.detected_paths.some(
            (p) => path.resolve(p).toLowerCase() === path.resolve(result.path!).toLowerCase(),
          ),
      );
      if (!selected?.profile_draft)
        fail('UNSUPPORTED_AGENT_WRAPPER', 'Select the Agent executable or its Node entry script.');
      return {
        ...result,
        executable: selected.profile_draft.executable,
        executable_args: selected.profile_draft.executable_args,
      };
    }
    return { ...result, executable: result.path, executable_args: [] as string[] };
  } finally {
    busy = false;
  }
}
