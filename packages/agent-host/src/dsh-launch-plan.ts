import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runtimeDiagnosticSchema, type RuntimeCompatibilityStatus, type RuntimeDiagnostic } from './runtime-diagnostic.ts';

export const DSH_SUPPORTED_RANGE = '0.2.2 - 0.3.0-rc.4';
export const DSH_ADAPTER_RECIPE_REVISION = 2;

export type DshAdapterRecipe = 'dsh-0.3' | 'dsh-0.2' | 'incompatible' | 'unknown';

export interface DshLaunchPlan {
  recipe: DshAdapterRecipe;
  compatibility: RuntimeCompatibilityStatus;
  dshVersion?: string;
  nodeVersion?: string;
  requiredNodeRange?: string;
  nodeCompatible?: boolean;
  supportedRange: string;
  launchMode: 'embedded_sdk' | 'controlled_cli';
  installAnchor?: string;
  cliEntry?: string;
  toolRegistryNative?: string;
  toolExecutorNative?: string;
  toolTodo?: string;
  sessionStore?: string;
  sessionDataPersisted?: string;
  sessionLegacy?: string;
  sdkServer?: string;
  missingModules: string[];
  stampFingerprint: string;
}

type Semver = { major: number; minor: number; patch: number; pre?: string };

function parseSemver(raw: string): Semver | null {
  const m = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z0-9.-]+))?/.exec(raw);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] };
}

function cmpSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre === b.pre) return 0;
  if (!a.pre) return 1;
  if (!b.pre) return -1;
  return a.pre < b.pre ? -1 : 1;
}

/** Minimal semver evaluator supporting ||, >=, ^, and exact X.Y.Z constraints for engines.node. */
export function satisfiesNodeRange(version: string, range: string): boolean {
  const actual = parseSemver(version);
  if (!actual) return true;
  const branches = range.split('||').map(s => s.trim()).filter(Boolean);
  if (branches.length === 0) return true;
  return branches.some(branch => {
    const tokens = branch.split(/\s+/).filter(Boolean);
    return tokens.every(token => {
      if (token.startsWith('>=')) {
        const target = parseSemver(token.slice(2));
        return !target || cmpSemver(actual, target) >= 0;
      }
      if (token.startsWith('^')) {
        const target = parseSemver(token.slice(1));
        if (!target) return true;
        if (cmpSemver(actual, target) < 0) return false;
        if (target.major > 0) return actual.major === target.major;
        if (target.minor > 0) return actual.major === 0 && actual.minor === target.minor;
        return actual.major === 0 && actual.minor === 0 && actual.patch === target.patch;
      }
      if (token.startsWith('<')) {
        const inclusive = token.startsWith('<=');
        const target = parseSemver(token.slice(inclusive ? 2 : 1));
        if (!target) return true;
        const c = cmpSemver(actual, target);
        return inclusive ? c <= 0 : c < 0;
      }
      const target = parseSemver(token);
      return !target || cmpSemver(actual, target) === 0;
    });
  });
}

function findOfficialInstall(executable: string, args: readonly string[]): {
  cliEntry?: string;
  installAnchor?: string;
  dshVersion?: string;
  requiredNodeRange?: string;
} {
  const candidates = [...args.filter(a => path.isAbsolute(a) && /\.[cm]?js$/i.test(a)), executable];
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    try {
      const anchor = path.resolve(path.dirname(candidate), '..', 'package.json');
      const manifest = JSON.parse(readFileSync(anchor, 'utf8'));
      if (manifest?.name === '@deepseek-ai/dsh') {
        return {
          cliEntry: candidate,
          installAnchor: anchor,
          dshVersion: runtimeDiagnosticSchema.shape.dsh_version.parse(manifest.version),
          requiredNodeRange: runtimeDiagnosticSchema.shape.required_node_range.parse(manifest.engines?.node),
        };
      }
    } catch { /* Not an official npm @deepseek-ai/dsh package layout. */ }
  }
  return {};
}

function resolveOptional(resolvers: Array<NodeRequire | undefined>, id: string): string | undefined {
  for (const r of resolvers) {
    if (!r) continue;
    try { return r.resolve(id); } catch { /* Try next resolver. */ }
  }
  return undefined;
}

/**
 * Single launch-plan resolver for DSH: inspects the selected installation's actual
 * modules and engines without spawning a model call or mutating user state.
 */
export function resolveDshLaunchPlan(
  executable: string,
  args: readonly string[] = [],
  options: { nodeVersion?: string; hasEmbeddedBootstrap?: boolean } = {},
): DshLaunchPlan {
  const official = findOfficialInstall(executable, args);
  const isNodeExe = /^node(?:\.exe)?$/i.test(path.basename(executable));
  const nodeVersion = options.nodeVersion
    ?? (isNodeExe && path.resolve(executable).toLowerCase() === path.resolve(process.execPath).toLowerCase()
      ? process.versions.node
      : undefined);

  const nodeCompatible = nodeVersion && official.requiredNodeRange
    ? satisfiesNodeRange(nodeVersion, official.requiredNodeRange)
    : undefined;

  const anchor = official.cliEntry ?? (path.isAbsolute(executable) ? executable : undefined);
  let toolRegistryNative: string | undefined;
  let toolExecutorNative: string | undefined;
  let toolTodo: string | undefined;
  let sessionStore: string | undefined;
  let sessionDataPersisted: string | undefined;
  let sessionLegacy: string | undefined;
  let sdkServer: string | undefined;

  if (anchor) {
    try {
      const req = createRequire(anchor);
      const sdk = (() => {
        try { return createRequire(req.resolve('@deepseek-ai/dsh-sdk-minimal')); }
        catch { return undefined; }
      })();
      const base = (() => {
        try { return createRequire(req.resolve('@deepseek-ai/dsh-base')); }
        catch { return undefined; }
      })();
      const resolvers = [req, sdk, base];
      sdkServer = resolveOptional(resolvers, '@deepseek-ai/dsh-sdk-jsonrpc-server');
      toolRegistryNative = resolveOptional(resolvers, '@deepseek-ai/dsh-tool-registry-native');
      toolExecutorNative = resolveOptional(resolvers, '@deepseek-ai/dsh-tool-executor-native');
      toolTodo = resolveOptional(resolvers, '@deepseek-ai/dsh-tool-todo');
      sessionStore = resolveOptional(resolvers, '@deepseek-ai/dsh-session-store');
      sessionDataPersisted = resolveOptional(resolvers, '@deepseek-ai/dsh-session-data-persisted');
      sessionLegacy = resolveOptional(resolvers, '@deepseek-ai/dsh-session');
    } catch { /* Custom/standalone binary without JS package resolution. */ }
  }

  let recipe: DshAdapterRecipe = 'unknown';
  let compatibility: RuntimeCompatibilityStatus = 'unverified';
  const missingModules: string[] = [];

  if (toolRegistryNative || sessionStore || sessionDataPersisted) {
    if (!toolRegistryNative) missingModules.push('@deepseek-ai/dsh-tool-registry-native');
    if (!sessionStore) missingModules.push('@deepseek-ai/dsh-session-store');
    if (!sessionDataPersisted) missingModules.push('@deepseek-ai/dsh-session-data-persisted');
    if (missingModules.length === 0) {
      recipe = 'dsh-0.3';
      compatibility = 'compatible';
    } else {
      recipe = 'incompatible';
      compatibility = 'incompatible';
    }
  } else if (sessionLegacy && (toolExecutorNative || sdkServer)) {
    recipe = 'dsh-0.2';
    compatibility = 'compatible';
  } else if (official.installAnchor) {
    recipe = 'incompatible';
    compatibility = 'incompatible';
    missingModules.push('@deepseek-ai/dsh-sdk-jsonrpc-server');
  }

  const launchMode = options.hasEmbeddedBootstrap ? 'embedded_sdk' : 'controlled_cli';
  const stampFingerprint = JSON.stringify({
    rev: DSH_ADAPTER_RECIPE_REVISION,
    version: official.dshVersion ?? null,
    node: nodeVersion ?? null,
    recipe,
    launchMode,
    toolRegistryNative: toolRegistryNative ?? null,
    toolExecutorNative: toolExecutorNative ?? null,
    toolTodo: toolTodo ?? null,
    sessionStore: sessionStore ?? null,
    sessionDataPersisted: sessionDataPersisted ?? null,
  });

  return {
    recipe,
    compatibility,
    dshVersion: official.dshVersion,
    nodeVersion,
    requiredNodeRange: official.requiredNodeRange,
    nodeCompatible,
    supportedRange: DSH_SUPPORTED_RANGE,
    launchMode,
    installAnchor: official.installAnchor,
    cliEntry: official.cliEntry,
    toolRegistryNative,
    toolExecutorNative,
    toolTodo,
    sessionStore,
    sessionDataPersisted,
    sessionLegacy,
    sdkServer,
    missingModules,
    stampFingerprint,
  };
}

export function launchPlanToDiagnostic(
  plan: DshLaunchPlan,
  extra: Partial<Omit<RuntimeDiagnostic, 'version' | 'provider' | 'submission_state'>> & {
    submission_state?: RuntimeDiagnostic['submission_state'];
  } = {},
): RuntimeDiagnostic {
  const { submission_state, ...rest } = extra;
  return {
    version: 1,
    provider: 'dsh',
    ...(plan.dshVersion ? { dsh_version: plan.dshVersion } : {}),
    ...(plan.nodeVersion ? { node_version: plan.nodeVersion } : {}),
    ...(plan.requiredNodeRange ? { required_node_range: plan.requiredNodeRange } : {}),
    supported_range: plan.supportedRange,
    compatibility: plan.compatibility,
    ...(plan.recipe !== 'unknown' ? { adapter_recipe: plan.recipe } : {}),
    launch_mode: plan.launchMode,
    ...(plan.missingModules[0] ? { module_id: plan.missingModules[0] } : {}),
    submission_state: submission_state ?? 'not_submitted',
    ...rest,
  };
}

export interface DshStderrClassification {
  code?: 'DSH_PROFILE_INCOMPATIBLE' | 'DSH_NODE_VERSION_UNSUPPORTED' | 'DSH_VERSION_UNSUPPORTED';
  reason?: string;
  module_id?: string;
}

const OFFICIAL_PACKAGE_RE = /@deepseek-ai\/[a-z0-9-]{2,64}/;

/**
 * Bounded, allowlist-only stderr classifier executed exclusively inside Agent host.
 * Extracts fixed reason codes and official @deepseek-ai/* package identifiers; never forwards raw stderr.
 */
export function classifyDshStderr(text: string): DshStderrClassification {
  if (!text) return {};
  if (/This DSH version has no compatible Crossnode executor guard/i.test(text)) {
    return {
      code: 'DSH_PROFILE_INCOMPATIBLE',
      reason: 'executor_guard_incompatible',
      module_id: 'crossnode-tool-guard',
    };
  }
  if (/Removed\.\s*Mount a native or PTC root tool registry instead/i.test(text)) {
    return {
      code: 'DSH_PROFILE_INCOMPATIBLE',
      reason: 'plugin_interface_incompatible',
      module_id: '@deepseek-ai/dsh-tools',
    };
  }
  if (/sessionData|dsh-session-data-persisted|dsh-session-store/i.test(text) && /(inject|missing|service|StartupError|plugin)/i.test(text)) {
    const pkg = OFFICIAL_PACKAGE_RE.exec(text)?.[0] ?? '@deepseek-ai/dsh-session-store';
    return {
      code: 'DSH_PROFILE_INCOMPATIBLE',
      reason: 'plugin_interface_incompatible',
      module_id: pkg,
    };
  }
  if (/agent-loop\.agents|dsh-agent-loop/i.test(text) && /(ValidationError|StartupError|invalid|unknown|unexpected)/i.test(text)) {
    return {
      code: 'DSH_PROFILE_INCOMPATIBLE',
      reason: 'plugin_interface_incompatible',
      module_id: '@deepseek-ai/dsh-agent-loop',
    };
  }
  if (/(EntryValidationError|StartupError|plugin tree failed to load|Unable to resolve DSH module|ERR_MODULE_NOT_FOUND|cannot find package|does not provide an export)/i.test(text)) {
    const pkg = OFFICIAL_PACKAGE_RE.exec(text)?.[0];
    return {
      code: 'DSH_PROFILE_INCOMPATIBLE',
      reason: 'plugin_interface_incompatible',
      ...(pkg ? { module_id: pkg } : {}),
    };
  }
  if (/(requires Node\.js|Unsupported Node\.js|ERR_REQUIRE_ESM|SyntaxError: Unexpected token)/i.test(text)) {
    return {
      code: 'DSH_NODE_VERSION_UNSUPPORTED',
      reason: 'node_version_unsupported',
    };
  }
  return {};
}
