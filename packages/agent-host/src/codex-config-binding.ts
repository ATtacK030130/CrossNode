import { createHash } from 'node:crypto';
import { parse, type TomlTable } from 'smol-toml';

const digest = (data: string | Buffer) =>
  'sha256:' + createHash('sha256').update(data).digest('hex');

// Keep TOML types and array order distinct. Sorting only table keys makes
// comments, whitespace and key ordering irrelevant to the binding.
function stable(value: unknown): unknown {
  if (value instanceof Date) return ['date', value.toISOString()];
  if (Array.isArray(value)) return ['array', value.map(stable)];
  if (value && typeof value === 'object')
    return [
      'table',
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, stable(item)]),
    ];
  return [typeof value, Object.is(value, -0) ? '-0' : String(value)];
}

function table(value: unknown): value is TomlTable {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function layer(bytes: Buffer | null, named: boolean) {
  const config: TomlTable = bytes
    ? parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { integersAsBigInt: true })
    : {};
  // Codex owns project trust and applies it when resolving project layers.
  // Keep unknown settings, commands, provider definitions and permissions bound.
  if (table(config.projects)) {
    for (const [name, project] of Object.entries(config.projects)) {
      if (
        table(project) &&
        Object.keys(project).length === 1 &&
        (project.trust_level === 'trusted' || project.trust_level === 'untrusted')
      )
        delete config.projects[name];
    }
    if (!Object.keys(config.projects).length) delete config.projects;
  }
  for (const key of [
    'model_reasoning_effort',
    'model_reasoning_summary',
    'service_tier',
    'model_verbosity',
    'personality',
    'model_context_window',
    'model_auto_compact_token_limit',
  ])
    delete config[key];
  for (const [section, keys] of [
    ['tui', ['status_line', 'terminal_title', 'theme', 'show_tooltips', 'show_server_version_notice', 'raw_output_mode', 'vim_mode_default']],
    ['notice', ['hide_rate_limit_model_nudge', 'model_migrations', 'hide_gpt5_1_migration_prompt',
      'hide_gpt-5.1-codex-max_migration_prompt', 'hide_full_access_warning', 'hide_world_writable_warning']],
  ] as const) {
    const settings = config[section];
    if (!table(settings)) continue;
    for (const key of keys) delete settings[key];
    if (!Object.keys(settings).length) delete config[section];
  }
  // A named overlay can deliberately select a specific model.
  if (!named && typeof config.model === 'string') delete config.model;
  return digest(JSON.stringify(stable(config)));
}

export function codexConfigBinding(
  base: Buffer | null,
  profile: string | undefined,
  overlay: Buffer | null,
  expected?: string,
) {
  const composite = (version: number, baseHash: string | null, overlayHash: string | null) =>
    digest(
      JSON.stringify({
        format: 'codex-native-config-v' + version,
        base: baseHash,
        profile: profile ?? null,
        overlay: overlayHash,
      }),
    );
  const oldOverlay = overlay && digest(overlay);
  const legacy = (bytes: Buffer | null) => composite(1, bytes && digest(bytes), oldOverlay);
  const original = legacy(base);
  let baseHash: string;
  let contentHash: string;
  try {
    baseHash = layer(base, false);
    contentHash = composite(2, baseHash, overlay && layer(overlay, true));
  } catch {
    // If the CLI supports syntax we cannot parse, preserve the exact binding.
    // Never propagate a parser error containing the user's configuration.
    return { contentHash: original, matches: expected === original };
  }
  const matchesPriorBase = (previous: Buffer | null) => {
    if (legacy(previous) !== expected) return false;
    try {
      return layer(previous, false) === baseHash;
    } catch {
      return false;
    }
  };
  let matches = expected === contentHash || expected === original;
  if (expected && !matches && base) {
    // Multiple trust records can be appended between launches. Hash prefixes
    // incrementally and reparse only the one proven by the saved v1 digest.
    const marker = Buffer.from('[projects.');
    const prefix = createHash('sha256');
    let offset = 0;
    for (let start = base.indexOf(marker); start >= 0 && !matches; start = base.indexOf(marker, start + marker.length)) {
      if (start && base[start - 1] !== 10) continue;
      let end = start;
      while (end > offset && start - end < 4 && (base[end - 1] === 10 || base[end - 1] === 13)) end--;
      prefix.update(base.subarray(offset, end));
      offset = end;
      for (; offset <= start; offset++) {
        const candidate = 'sha256:' + prefix.copy().digest('hex');
        if (composite(1, candidate, oldOverlay) === expected) {
          matches = matchesPriorBase(base.subarray(0, offset));
          break;
        }
        prefix.update(base.subarray(offset, offset + 1));
      }
    }
    if (!matches) matches = matchesPriorBase(null);
  }
  return { contentHash, matches, matchesPriorBase };
}
