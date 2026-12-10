import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { readBoundedRegularText } from './bounded-regular-text.ts';
import { DSH_DESKTOP_RESULT } from './dsh-desktop.ts';
import { readDshNativeProfile } from './dsh-native.ts';
import { resolveDshControlModules } from './dsh-session-controls.ts';

function emit(result: object) {
  process.stdout.write('\n' + DSH_DESKTOP_RESULT + JSON.stringify(result) + '\n');
}

try {
  const { kind, home, profile, installAnchor } = JSON.parse(process.argv[2] ?? '');
  if (typeof installAnchor !== 'string' || !path.isAbsolute(installAnchor))
    fail('INVALID_CONFIG', 'The desktop runtime requires an absolute DSH package path.');
  if (kind === 'profile') {
    const data = await readDshNativeProfile(home, profile, { installAnchor });
    emit({ ok: true, data });
  } else if (kind === 'controls') {
    const source = await readBoundedRegularText(installAnchor, 262144, { rejectSymlinks: true });
    const manifest = JSON.parse(source ?? 'null');
    const entry = manifest?.bin?.dsh;
    const directory = path.dirname(installAnchor);
    const bin = typeof entry === 'string' ? path.resolve(directory, entry) : '';
    if (
      manifest?.name !== '@deepseek-ai/dsh' ||
      !bin.startsWith(directory + path.sep) ||
      path.isAbsolute(entry) ||
      !/\.[cm]?js$/i.test(bin)
    )
      fail(
        'NATIVE_CONFIG_UNSUPPORTED',
        'The desktop DSH package does not declare a supported CLI entry.',
      );
    const modules = resolveDshControlModules(process.execPath, [bin]);
    if (modules?.nativeState) {
      const sdk = await import(pathToFileURL(modules.server).href);
      if (typeof sdk.HarnessSdkJsonRpcServer?.prototype?.query !== 'function')
        modules.nativeState = undefined;
      modules.nativeStateVerified = true;
    }
    emit({ ok: true, data: modules ?? null });
  } else {
    fail('INVALID_CONFIG', 'Invalid desktop runtime request.');
  }
} catch (error) {
  if (error instanceof CrossnodeError)
    emit({ ok: false, code: error.code, message: error.message });
  else
    emit({
      ok: false,
      code: 'NATIVE_CONFIG_UNAVAILABLE',
      message: 'The DeepSeek Harness Desktop metadata reader could not load its runtime.',
    });
}
