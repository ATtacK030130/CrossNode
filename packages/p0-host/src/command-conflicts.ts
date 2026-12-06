import path from 'node:path';

export interface CommandEffect {
  kind: 'read_only' | 'dependency_install' | 'unknown';
  reason: string;
  lifecycle_scripts: boolean;
  scope_unknown: boolean;
}

const unknown = (reason: string): CommandEffect => ({
  kind: 'unknown',
  reason,
  lifecycle_scripts: false,
  scope_unknown: true,
});

/** Parse only a literal, single shell invocation. Expressions and shell control flow stay unknown. */
function literalShellWords(source: string): string[] | null {
  if (/[\r\n|&;<>()$`{}#*?[\]~]/.test(source)) return null;
  const words: string[] = [];
  let word = '',
    quote = '',
    started = false;
  for (const char of source) {
    if (quote) {
      if (char === quote) quote = '';
      else word += char;
      started = true;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      // Escapes have different meanings across shells; do not guess their argv.
      if (char === '\\') return null;
      word += char;
      started = true;
    }
  }
  if (quote) return null;
  if (started) words.push(word);
  return words.length ? words : null;
}

const executableName = (value: string) =>
  path.win32
    .basename(path.posix.basename(value))
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|ps1)$/, '');

const nodeCliWrappers: Record<string, string> = {
  'npm-cli.js': 'npm',
  'npx-cli.js': 'npx',
  'pnpm.cjs': 'pnpm',
  'pnpm.js': 'pnpm',
  'yarn.js': 'yarn',
  'corepack.js': 'corepack',
};

function unwrapNodeCli(command: {
  executable: string;
  args: readonly string[];
  scope_unknown?: boolean;
}): { executable: string; args: readonly string[]; scope_unknown?: boolean } {
  if (executableName(command.executable) === 'node' && command.args.length > 0) {
    const scriptName = path.win32.basename(path.posix.basename(command.args[0])).toLowerCase();
    const mapped = nodeCliWrappers[scriptName];
    if (mapped) {
      return {
        executable: mapped,
        args: command.args.slice(1),
        scope_unknown: command.scope_unknown,
      };
    }
  }
  return command;
}

function unwrap(
  executable: string,
  args: readonly string[],
): { executable: string; args: readonly string[]; scope_unknown?: boolean } | null {
  const name = executableName(executable);
  let source: string | undefined;
  let startupUnknown = false;
  if (['powershell', 'pwsh'].includes(name)) {
    const prefix = args.slice(0, -1).map((arg) => arg.toLowerCase());
    if (
      !prefix.includes('-noprofile') ||
      !prefix.includes('-noninteractive') ||
      prefix.at(-1) !== '-command' ||
      prefix.some((arg) => !['-noprofile', '-noninteractive', '-command'].includes(arg))
    )
      return null;
    source = args.at(-1);
  } else if (['sh', 'bash', 'dash'].includes(name)) {
    if (args.length !== 2 || !['-c', '-lc'].includes(args[0])) return null;
    // Still protect a recognizable install's dependency files, but never infer
    // that a login shell or its startup scripts have bounded/read-only effects.
    startupUnknown = args[0] === '-lc';
    source = args[1];
  } else return unwrapNodeCli({ executable, args });
  const words = source === undefined ? null : literalShellWords(source);
  return words
    ? unwrapNodeCli({ executable: words[0], args: words.slice(1), scope_unknown: startupUnknown })
    : null;
}

const rgFlags = new Set([
  '--files',
  '--hidden',
  '--no-ignore',
  '--no-ignore-vcs',
  '--no-heading',
  '--heading',
  '--line-number',
  '-n',
  '--column',
  '--count',
  '-c',
  '--count-matches',
  '--files-with-matches',
  '-l',
  '--files-without-match',
  '--ignore-case',
  '-i',
  '--smart-case',
  '-S',
  '--fixed-strings',
  '-F',
  '--word-regexp',
  '-w',
  '--line-regexp',
  '-x',
  '--invert-match',
  '-v',
  '--quiet',
  '-q',
  '--json',
  '--stats',
  '--text',
  '-a',
  '--follow',
  '-L',
  '--no-config',
  '--no-messages',
  '--with-filename',
  '-H',
  '--no-filename',
  '-I',
]);
const rgValues = new Set([
  '--glob',
  '-g',
  '--iglob',
  '--type',
  '-t',
  '--type-not',
  '-T',
  '--regexp',
  '-e',
  '--file',
  '-f',
  '--max-count',
  '-m',
  '--max-depth',
  '--context',
  '-C',
  '--before-context',
  '-B',
  '--after-context',
  '-A',
  '--encoding',
  '-E',
  '--color',
  '--colors',
  '--sort',
  '--sortr',
  '--ignore-file',
]);
function safeRg(args: readonly string[]) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return true;
    if (!arg.startsWith('-') || arg === '-') continue;
    if (rgFlags.has(arg)) continue;
    const equal = arg.indexOf('=');
    if (equal > 0 && rgValues.has(arg.slice(0, equal))) continue;
    if (rgValues.has(arg) && i + 1 < args.length) {
      i++;
      continue;
    }
    return false;
  }
  return true;
}

const installFlags = new Set([
  '--ignore-scripts',
  '--frozen-lockfile',
  '--immutable',
  '--immutable-cache',
  '--offline',
  '--prefer-offline',
  '--no-audit',
  '--no-fund',
  '--production',
  '--save',
  '--save-dev',
  '-D',
  '--save-exact',
  '-E',
  '--no-save',
  '--package-lock-only',
  '--ignore-optional',
  '--non-interactive',
  '--check-files',
]);

/** Classification uses executable/argv only; no model-provided safety declaration is accepted. */
export function commandEffect(executable: string, args: readonly string[]): CommandEffect {
  const command = unwrap(executable, args);
  if (!command)
    return unknown(
      'Shell startup, expressions, escapes, or control flow make command effects unknown.',
    );
  const name = executableName(command.executable);
  if (!command.scope_unknown && ['rg', 'ripgrep'].includes(name) && safeRg(command.args))
    return {
      kind: 'read_only',
      reason: 'A literal ripgrep invocation with read-only arguments.',
      lifecycle_scripts: false,
      scope_unknown: false,
    };
  if (
    ['npm', 'pnpm', 'yarn', 'bun'].includes(name) &&
    ['install', 'i', 'ci', 'add'].includes(command.args[0] ?? '')
  ) {
    const options = command.args.slice(1);
    // Target/config overrides and unknown options may change roots or invoke arbitrary tools.
    const scopeUnknown =
      command.scope_unknown === true ||
      options.some((arg) => arg.startsWith('-') && !installFlags.has(arg));
    const scripts = !options.includes('--ignore-scripts');
    return {
      kind: 'dependency_install',
      lifecycle_scripts: scripts,
      scope_unknown: scopeUnknown,
      reason: scopeUnknown
        ? 'Dependency installation includes shell startup, an unrecognized option, or a target/config override; additional effects are unknown.'
        : scripts
          ? 'Dependency installation protects package metadata and dependencies; lifecycle scripts may also write other files.'
          : 'Dependency installation with lifecycle scripts disabled protects package metadata and dependencies.',
    };
  }
  return unknown('The executable and arguments do not establish a bounded write scope.');
}

/** All workspace packages are protected because workspace managers can update sibling packages. */
export function isDependencyPath(filename: string): boolean {
  const parts = filename.replaceAll('\\', '/').toLowerCase().split('/');
  return (
    parts.includes('node_modules') ||
    parts.includes('.yarn') ||
    parts.some((part) =>
      [
        'package.json',
        'package-lock.json',
        'npm-shrinkwrap.json',
        'yarn.lock',
        'pnpm-lock.yaml',
        'pnpm-workspace.yaml',
        'bun.lock',
        'bun.lockb',
        '.pnp.cjs',
        '.pnp.loader.mjs',
      ].includes(part),
    )
  );
}

export function commandWriteConflict(
  effect: CommandEffect,
  files: readonly string[],
  fullAccess: boolean,
) {
  if (effect.kind === 'read_only')
    return { blocked: false, optimistic: false, reason: effect.reason };
  if (effect.kind === 'dependency_install' && files.some(isDependencyPath))
    return {
      blocked: true,
      optimistic: false,
      reason:
        'Dependency installation occupies package manifests, lockfiles, and dependency paths.',
    };
  if (effect.kind === 'dependency_install' && !effect.lifecycle_scripts && !effect.scope_unknown)
    return { blocked: false, optimistic: false, reason: effect.reason };
  void fullAccess;
  return { blocked: false, optimistic: true, reason: effect.reason };
}
