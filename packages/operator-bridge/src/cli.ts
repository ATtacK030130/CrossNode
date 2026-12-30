import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationDataDirectory } from '../../platform/src/paths.ts';
import { LazyOperatorClient, type OperatorExecutor } from './client.ts';
import {
  resolveOperatorConnection,
  type OperatorDiscoveryOptions,
} from './discovery.ts';
import { executeOperatorTool, listOperatorTools, type OperatorToolResult } from './tools.ts';

export interface OperatorCliIo {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
  executor?: OperatorExecutor;
}

interface ParsedCliArgs {
  positionals: string[];
  flags: Map<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set([
  'json',
  'help',
  'h',
  'wait',
  'no-wait',
  'worktree',
  'refresh',
  'refresh-quota',
  'include-archived',
  'include-closed',
  'preview-only',
  'cancel',
  'overwrite',
  'force',
  'staged',
  'plan',
  'stage-only',
]);

function parseArgv(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-h') {
      flags.set('help', true);
      continue;
    }
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const eqIndex = token.indexOf('=');
    if (eqIndex > 2) {
      const key = token.slice(2, eqIndex);
      const val = token.slice(eqIndex + 1);
      flags.set(key, val);
      continue;
    }
    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags.set(key, true);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(key, next);
      i++;
    } else {
      flags.set(key, true);
    }
  }

  return { positionals, flags };
}

function flagString(flags: Map<string, string | boolean>, ...names: string[]): string | undefined {
  for (const name of names) {
    const v = flags.get(name);
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

function flagNumber(flags: Map<string, string | boolean>, ...names: string[]): number | undefined {
  const raw = flagString(flags, ...names);
  if (raw === undefined) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function flagBool(flags: Map<string, string | boolean>, ...names: string[]): boolean {
  for (const name of names) {
    if (flags.get(name) === true || flags.get(name) === 'true' || flags.get(name) === '1') {
      return true;
    }
  }
  return false;
}

function parseJsonObjectInput(raw: string, contextLabel: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON for ${contextLabel}: ${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${contextLabel} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/');
}

function resolveOperatorArtifactPaths(): {
  root: string;
  bundledMcpPath: string;
  sourceMcpPath: string;
  effectiveMcpPath: string;
  bundledCliPath: string;
  sourceCliPath: string;
  effectiveCliPath: string;
  skillPath: string;
} {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const siblingMcp = path.join(currentDir, 'crossnode-operator-mcp.mjs');
  const siblingCli = path.join(currentDir, 'crossnode-operator-cli.mjs');

  // Support both source tree (`packages/operator-bridge/src/cli.ts`) and bundled (`dist/remote/crossnode-operator-cli.mjs`).
  const candidateRoots = [
    path.resolve(currentDir, '..', '..', '..'),
    path.resolve(currentDir, '..', '..'),
    path.resolve(currentDir, '..'),
    process.cwd(),
  ];
  const detectedRoot =
    candidateRoots.find(
      (dir) =>
        existsSync(path.join(dir, 'skills', 'crossnode-operator', 'SKILL.md')) ||
        existsSync(path.join(dir, 'scripts', 'cn.ts')) ||
        existsSync(path.join(dir, 'packages', 'operator-bridge', 'src', 'mcp-stdio.ts')),
    ) ?? candidateRoots[0]!;

  const bundledMcpCandidate = existsSync(siblingMcp)
    ? siblingMcp
    : path.join(detectedRoot, 'dist', 'remote', 'crossnode-operator-mcp.mjs');
  const sourceMcpCandidate = path.join(
    detectedRoot,
    'packages',
    'operator-bridge',
    'src',
    'mcp-stdio.ts',
  );
  const effectiveMcpCandidate = existsSync(bundledMcpCandidate)
    ? bundledMcpCandidate
    : existsSync(sourceMcpCandidate)
      ? sourceMcpCandidate
      : bundledMcpCandidate;

  const bundledCliCandidate = existsSync(siblingCli)
    ? siblingCli
    : path.join(detectedRoot, 'dist', 'remote', 'crossnode-operator-cli.mjs');
  const sourceCliCandidate = path.join(detectedRoot, 'scripts', 'cn.ts');
  const effectiveCliCandidate = existsSync(bundledCliCandidate)
    ? bundledCliCandidate
    : existsSync(sourceCliCandidate)
      ? sourceCliCandidate
      : bundledCliCandidate;

  const skillCandidate = path.join(detectedRoot, 'skills', 'crossnode-operator', 'SKILL.md');

  return {
    root: toPosixPath(detectedRoot),
    bundledMcpPath: toPosixPath(bundledMcpCandidate),
    sourceMcpPath: toPosixPath(sourceMcpCandidate),
    effectiveMcpPath: toPosixPath(effectiveMcpCandidate),
    bundledCliPath: toPosixPath(bundledCliCandidate),
    sourceCliPath: toPosixPath(sourceCliCandidate),
    effectiveCliPath: toPosixPath(effectiveCliCandidate),
    skillPath: toPosixPath(skillCandidate),
  };
}

function buildHelpText(): string {
  return [
    'Crossnode Operator CLI (cn)',
    '',
    'Usage: node <crossnode-operator-cli.mjs | scripts/cn.ts> <command> [subcommand] [options]',
    '',
    'Global flags:',
    '  --json                      Output structured JSON',
    '  --endpoint <url>            Explicit Crossnode endpoint URL',
    '  --token <token>             Explicit Operator Bearer token',
    '  --state-dir <dir>           Explicit Crossnode state directory',
    '  --endpoint-file <file>      Explicit operator-endpoint.json path',
    '  --credentials-file <file>   Explicit credentials.operator.json path',
    '  --json-input <json>         Pass full JSON object input to subcommand',
    '',
    'Commands:',
    '  overview | status           Global overview (projects, profiles, 5h/weekly quotas, active sessions/swarms)',
    '  inbox [--project <id>]      Pending questions, approvals, unknown ops, and attention swarms',
    '  decide <kind> [...]         Resolve question | approval | operation_reconcile | swarm_landing | swarm_budget | swarm_unknown_member',
    '  projects [action] [...]     list | open | register | worktrees | worktree-create | worktree-changes | worktree-integrate | worktree-remove',
    '  profiles [action] [...]     list | get | models | controls | account | quota | discover',
    '  chat [action] [...]         list | get | send | create | wait | messages | interject | cancel | fork | rewind | compact | archive | changes',
    '  swarm [action] [...]        list | status | start | send | board | pause | resume | refill | land | shutdown',
    '  verify <action> [...]       git_status | git_diff | changes_detail | node_tool | browser_* | terminal_preview',
    '  memory <action> [...]       memory_list | memory_get | memory_upsert | history_search | history_get ...',
    '  schema [prefixOrMethod]     Browse or search all 250+ Owner RPC JSON Schemas',
    '  rpc <method> [jsonParams]   Invoke any Owner RPC method directly (100% escape hatch)',
    '  tool <toolName> [jsonArgs]  Invoke any high-level MCP tool (cn_overview, cn_chat_drive, etc.)',
    '  grokbot-setup               Print complete local Grok Bot MCP + CLI + SKILL.md integration guide',
  ].join('\n');
}

async function buildGrokBotSetupReport(
  discoveryOptions: OperatorDiscoveryOptions,
): Promise<Record<string, unknown>> {
  const paths = resolveOperatorArtifactPaths();
  const appDataDir = toPosixPath(
    applicationDataDirectory({
      environment: discoveryOptions.env,
      platform: discoveryOptions.platform,
      home: discoveryOptions.home,
    }),
  );

  const resolved = await resolveOperatorConnection(discoveryOptions).catch(() => null);
  const endpointFile = toPosixPath(
    resolved?.endpointFile ??
      discoveryOptions.endpointFile ??
      (discoveryOptions.stateDir
        ? path.join(discoveryOptions.stateDir, 'operator-endpoint.json')
        : `${appDataDir}/operator-endpoint.json`),
  );
  const credentialsFile = toPosixPath(
    resolved?.credentialsFile ??
      discoveryOptions.credentialsFile ??
      (discoveryOptions.stateDir
        ? path.join(discoveryOptions.stateDir, 'operator', 'credentials.operator.json')
        : `${appDataDir}/operator/credentials.operator.json`),
  );

  return {
    status: resolved ? 'connected_ready' : 'awaiting_crossnode_startup',
    live_connection: resolved
      ? {
          endpoint: resolved.endpoint,
          mcp_http_url: resolved.mcpHttpUrl,
          endpoint_source: resolved.endpointSource,
          token_source: resolved.tokenSource,
          endpoint_file: resolved.endpointFile ? toPosixPath(resolved.endpointFile) : endpointFile,
          credentials_file: resolved.credentialsFile
            ? toPosixPath(resolved.credentialsFile)
            : credentialsFile,
          token_preview: `${resolved.token.slice(0, 10)}...`,
        }
      : {
          note: 'Crossnode is not currently advertising operator-endpoint.json. Stdio MCP supports lazy auto-discovery and will connect automatically as soon as Crossnode starts.',
          expected_endpoint_file: endpointFile,
          expected_credentials_file: credentialsFile,
        },
    grokbot_mcp_stdio_config: {
      mcpServers: {
        'crossnode-operator': {
          command: 'node',
          args: [paths.effectiveMcpPath, '--endpoint-file', endpointFile],
        },
      },
      bundled_mcp_script: paths.bundledMcpPath,
      dev_source_fallback_args: [paths.sourceMcpPath, '--endpoint-file', endpointFile],
    },
    grokbot_mcp_http_config: resolved
      ? {
          url: resolved.mcpHttpUrl,
          discovery_file: endpointFile,
          credentials_file: resolved.credentialsFile
            ? toPosixPath(resolved.credentialsFile)
            : credentialsFile,
          headers: {
            Authorization: 'Bearer <token from credentials_file in operator-endpoint.json>',
          },
        }
      : {
          url_pattern: 'http://127.0.0.1:<port>/api/v1/operator/mcp',
          discovery_file: endpointFile,
          credentials_file_note:
            'Read credentials_file from operator-endpoint.json to obtain the active local token.',
        },
    cli_paths: {
      active_cli_script: paths.effectiveCliPath,
      bundled_cli_script: paths.bundledCliPath,
      source_cli_script: paths.sourceCliPath,
    },
    cli_examples: [
      `node "${paths.effectiveCliPath}" overview --endpoint-file "${endpointFile}" --json`,
      `node "${paths.effectiveCliPath}" inbox --endpoint-file "${endpointFile}" --json`,
      `node "${paths.effectiveCliPath}" chat create --project "<project_id>" --text "Fix failing test and verify" --worktree --wait --endpoint-file "${endpointFile}" --json`,
      `node "${paths.effectiveCliPath}" chat send "<conversation_id>" --text "Follow up" --wait --endpoint-file "${endpointFile}" --json`,
      `node "${paths.effectiveCliPath}" chat wait "<conversation_id>" --endpoint-file "${endpointFile}" --json`,
    ],
    skill_path: paths.skillPath,
    available_mcp_tools: listOperatorTools().map((t) => t.name),
  };
}

function formatToolOutput(result: OperatorToolResult, asJson: boolean): string {
  const firstText = result.content.find((b) => b.type === 'text');
  const images = result.content.filter((b) => b.type === 'image');

  if (asJson) {
    if (firstText && firstText.type === 'text') {
      try {
        const parsed = JSON.parse(firstText.text);
        if (images.length > 0 && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return JSON.stringify(
            {
              ...(parsed as Record<string, unknown>),
              _mcp_images: images.map((img) => ({
                mimeType: img.mimeType,
                base64_length: img.data.length,
              })),
            },
            null,
            2,
          );
        }
        return JSON.stringify(parsed, null, 2);
      } catch {
        return firstText.text;
      }
    }
    return JSON.stringify(result, null, 2);
  }

  const parts: string[] = [];
  if (firstText && firstText.type === 'text') {
    parts.push(firstText.text);
  }
  if (images.length > 0) {
    parts.push(
      `[Attached ${images.length} MCP image block(s): ${images.map((i) => `${i.mimeType} (${i.data.length} base64 chars)`).join(', ')}]`,
    );
  }
  return parts.join('\n');
}

export async function runOperatorCli(
  argv: readonly string[],
  io: OperatorCliIo = {},
): Promise<number> {
  const writeOut = io.stdout ?? ((s: string) => process.stdout.write(s + '\n'));
  const writeErr = io.stderr ?? ((s: string) => process.stderr.write(s + '\n'));

  const { positionals, flags } = parseArgv(argv);
  const asJson = flagBool(flags, 'json');

  if (flagBool(flags, 'help', 'h') || positionals.length === 0) {
    writeOut(buildHelpText());
    return 0;
  }

  const discoveryOptions: OperatorDiscoveryOptions = {
    endpoint: flagString(flags, 'endpoint'),
    token: flagString(flags, 'token'),
    stateDir: flagString(flags, 'state-dir'),
    endpointFile: flagString(flags, 'endpoint-file'),
    credentialsFile: flagString(flags, 'credentials-file'),
    env: io.env ?? process.env,
  };

  const cmd = positionals[0]!.toLowerCase();

  try {
    if (cmd === 'grokbot-setup' || cmd === 'setup') {
      const report = await buildGrokBotSetupReport(discoveryOptions);
      if (asJson) {
        writeOut(JSON.stringify(report, null, 2));
      } else {
        writeOut('=== Crossnode Operator Bridge -> Local Grok Bot Setup ===\n');
        writeOut(JSON.stringify(report, null, 2));
      }
      return 0;
    }

    const executor = io.executor ?? new LazyOperatorClient(discoveryOptions);
    const jsonInputRaw = flagString(flags, 'json-input');
    const baseInput = jsonInputRaw ? parseJsonObjectInput(jsonInputRaw, '--json-input') : {};

    let toolName: string;
    let toolArgs: Record<string, unknown> = { ...baseInput };

    switch (cmd) {
      case 'overview':
      case 'status': {
        toolName = 'cn_overview';
        const projectId = flagString(flags, 'project', 'project-id');
        if (projectId) toolArgs.project_id = projectId;
        if (flagBool(flags, 'refresh-quota', 'refresh')) toolArgs.refresh_quota = true;
        break;
      }

      case 'inbox': {
        toolName = 'cn_inbox';
        const projectId = flagString(flags, 'project', 'project-id');
        const convId = flagString(flags, 'conversation', 'conversation-id');
        if (projectId) toolArgs.project_id = projectId;
        if (convId) toolArgs.conversation_id = convId;
        break;
      }

      case 'decide': {
        toolName = 'cn_decide';
        const kind = positionals[1] ?? (typeof toolArgs.kind === 'string' ? toolArgs.kind : undefined);
        if (kind) toolArgs.kind = kind;
        const projectId = flagString(flags, 'project', 'project-id');
        const questionId = flagString(flags, 'question', 'question-id');
        const operationId = flagString(flags, 'operation', 'operation-id');
        const decision = flagString(flags, 'decision') ?? positionals[2];
        const answer = flagString(flags, 'answer');
        const note = flagString(flags, 'note');
        const swarmId = flagString(flags, 'swarm', 'swarm-id');
        const landingId = flagString(flags, 'landing', 'landing-id');
        const memberName = flagString(flags, 'member', 'member-name');
        const resolution = flagString(flags, 'resolution');
        const extraWakes = flagNumber(flags, 'extra-wakes');
        if (projectId) toolArgs.project_id = projectId;
        if (questionId) toolArgs.question_id = questionId;
        if (operationId) toolArgs.operation_id = operationId;
        if (decision && toolArgs.decision === undefined) toolArgs.decision = decision;
        if (answer !== undefined) toolArgs.answer = answer;
        if (note) toolArgs.note = note;
        if (swarmId) toolArgs.swarm_id = swarmId;
        if (landingId) toolArgs.landing_id = landingId;
        if (memberName) toolArgs.member_name = memberName;
        if (resolution) toolArgs.resolution = resolution;
        if (extraWakes !== undefined) toolArgs.extra_wakes = extraWakes;
        if (flagBool(flags, 'preview-only')) toolArgs.preview_only = true;
        if (flagBool(flags, 'cancel')) toolArgs.cancel = true;
        if (flagBool(flags, 'overwrite')) toolArgs.overwrite_primary_conflicts = true;
        break;
      }

      case 'projects': {
        toolName = 'cn_projects';
        const rawSub = (positionals[1] ?? 'list').replace(/-/g, '_');
        const action = rawSub === 'worktrees' ? 'worktrees_list' : rawSub;
        toolArgs.action = toolArgs.action ?? action;
        const explicitProj = flagString(flags, 'project', 'project-id', 'id');
        const projectId =
          explicitProj ??
          (action !== 'register' && action !== 'list' && action !== 'ensure_scratch'
            ? positionals[2]
            : undefined);
        if (projectId) toolArgs.project_id = projectId;
        if (action === 'register' && positionals[2]) toolArgs.root = positionals[2];
        if (flagString(flags, 'root')) toolArgs.root = flagString(flags, 'root');
        if (flagString(flags, 'name')) toolArgs.name = flagString(flags, 'name');
        const positionalWs = explicitProj ? positionals[2] : positionals[3];
        const workspaceId =
          flagString(flags, 'workspace', 'workspace-id') ??
          (['worktree_changes', 'worktree_integrate', 'worktree_remove'].includes(action)
            ? positionalWs
            : undefined);
        if (workspaceId) toolArgs.workspace_id = workspaceId;
        if (flagString(flags, 'branch')) toolArgs.branch = flagString(flags, 'branch');
        if (flagString(flags, 'ref')) toolArgs.ref = flagString(flags, 'ref');
        if (flagString(flags, 'merge')) toolArgs.merge_mode = flagString(flags, 'merge');
        if (flagBool(flags, 'overwrite')) toolArgs.overwrite_conflicts = true;
        if (flagBool(flags, 'force')) toolArgs.force = true;
        break;
      }

      case 'profiles': {
        toolName = 'cn_profiles';
        const rawSub = (positionals[1] ?? 'list').replace(/-/g, '_');
        const action = rawSub === 'quota' ? 'quota_refresh' : rawSub;
        toolArgs.action = toolArgs.action ?? action;
        const profileId = flagString(flags, 'profile', 'agent-profile-id') ?? positionals[2];
        if (profileId) toolArgs.agent_profile_id = profileId;
        if (flagString(flags, 'project', 'project-id')) {
          toolArgs.project_id = flagString(flags, 'project', 'project-id');
        }
        if (flagBool(flags, 'refresh')) toolArgs.refresh = true;
        if (flagBool(flags, 'include-archived')) toolArgs.include_archived = true;
        if (flagString(flags, 'permission')) {
          toolArgs.permission_id = flagString(flags, 'permission');
        }
        break;
      }

      case 'chat': {
        toolName = 'cn_chat_drive';
        const sub = (positionals[1] ?? 'list').replace(/-/g, '_');
        const projectId = flagString(flags, 'project', 'project-id');
        const explicitConvId = flagString(flags, 'conversation', 'conversation-id');
        const explicitText = flagString(flags, 'text', 'prompt');

        if (sub === 'create') {
          toolArgs.action = 'create_and_send';
          if (projectId) {
            toolArgs.project_id = projectId;
            if (explicitText !== undefined) {
              toolArgs.text = explicitText;
            } else if (positionals[2] !== undefined) {
              toolArgs.text = positionals.slice(2).join(' ');
            }
          } else if (explicitText !== undefined) {
            if (positionals[2] !== undefined) toolArgs.project_id = positionals[2];
            toolArgs.text = explicitText;
          } else if (positionals[2] !== undefined && positionals[3] !== undefined) {
            toolArgs.project_id = positionals[2];
            toolArgs.text = positionals.slice(3).join(' ');
          } else if (positionals[2] !== undefined) {
            toolArgs.text = positionals.slice(2).join(' ');
          }
        } else if (sub === 'send') {
          if (explicitConvId) {
            toolArgs.action = 'send';
            toolArgs.conversation_id = explicitConvId;
            if (projectId) toolArgs.project_id = projectId;
            if (explicitText !== undefined) {
              toolArgs.text = explicitText;
            } else if (positionals[2] !== undefined) {
              toolArgs.text = positionals.slice(2).join(' ');
            }
          } else if (explicitText !== undefined) {
            if (positionals[2] !== undefined) {
              toolArgs.action = 'send';
              toolArgs.conversation_id = positionals[2];
              if (projectId) toolArgs.project_id = projectId;
              toolArgs.text = explicitText;
            } else {
              toolArgs.action = 'create_and_send';
              if (projectId) toolArgs.project_id = projectId;
              toolArgs.text = explicitText;
            }
          } else if (positionals[2] !== undefined && positionals[3] !== undefined) {
            toolArgs.action = 'send';
            toolArgs.conversation_id = positionals[2];
            if (projectId) toolArgs.project_id = projectId;
            toolArgs.text = positionals.slice(3).join(' ');
          } else if (projectId && positionals[2] !== undefined) {
            toolArgs.action = 'create_and_send';
            toolArgs.project_id = projectId;
            toolArgs.text = positionals[2];
          } else {
            toolArgs.action = 'create_and_send';
            if (positionals[2] !== undefined) toolArgs.text = positionals[2];
          }
        } else if (sub === 'wait') {
          toolArgs.action = 'wait';
          if (projectId) toolArgs.project_id = projectId;
          const convId = explicitConvId ?? positionals[2];
          if (convId) toolArgs.conversation_id = convId;
          if (positionals[3] !== undefined && !flagString(flags, 'turn', 'turn-id')) {
            toolArgs.turn_id = positionals[3];
          }
        } else {
          toolArgs.action = toolArgs.action ?? sub;
          if (projectId) toolArgs.project_id = projectId;
          const convId = explicitConvId ?? positionals[2];
          if (convId && sub !== 'list') toolArgs.conversation_id = convId;
          if (sub === 'interject') {
            if (explicitText !== undefined) {
              toolArgs.text = explicitText;
            } else {
              const textStart = explicitConvId ? 2 : 3;
              if (positionals[textStart] !== undefined) {
                toolArgs.text = positionals.slice(textStart).join(' ');
              }
            }
          }
        }

        if (explicitText !== undefined) toolArgs.text = explicitText;
        if (flagString(flags, 'profile', 'agent-profile-id')) {
          toolArgs.agent_profile_id = flagString(flags, 'profile', 'agent-profile-id');
        }
        if (flagString(flags, 'provider')) toolArgs.provider = flagString(flags, 'provider');
        if (flagString(flags, 'model')) toolArgs.model = flagString(flags, 'model');
        if (flagString(flags, 'effort', 'reasoning-effort')) {
          toolArgs.reasoning_effort = flagString(flags, 'effort', 'reasoning-effort');
        }
        if (flagString(flags, 'permission')) {
          toolArgs.permission_mode = flagString(flags, 'permission');
        }
        if (flagBool(flags, 'worktree')) toolArgs.use_new_worktree = true;
        if (flagString(flags, 'branch')) toolArgs.branch_name = flagString(flags, 'branch');
        if (flagBool(flags, 'no-wait')) toolArgs.wait_mode = 'none';
        else if (flagBool(flags, 'wait')) toolArgs.wait_mode = 'until_attention_or_done';
        if (flagNumber(flags, 'timeout')) toolArgs.wait_timeout_ms = flagNumber(flags, 'timeout');
        if (flagNumber(flags, 'limit')) toolArgs.limit = flagNumber(flags, 'limit');
        if (flagString(flags, 'file', 'file-id')) {
          toolArgs.file_id = flagString(flags, 'file', 'file-id');
        }
        if (flagString(flags, 'turn', 'turn-id')) {
          toolArgs.turn_id = flagString(flags, 'turn', 'turn-id');
        }
        if (flagString(flags, 'mode')) toolArgs.mode = flagString(flags, 'mode');
        break;
      }

      case 'swarm': {
        toolName = 'cn_swarm_drive';
        const rawSub = (positionals[1] ?? 'list').replace(/-/g, '_');
        const action =
          rawSub === 'board'
            ? 'board_read'
            : rawSub === 'refill'
              ? 'refill_budget'
              : rawSub === 'land'
                ? flagBool(flags, 'plan')
                  ? 'land_plan'
                  : 'land_execute'
                : rawSub;
        toolArgs.action = toolArgs.action ?? action;

        const projectId = flagString(flags, 'project', 'project-id');
        const explicitSwarmId = flagString(flags, 'swarm', 'swarm-id');
        const explicitPrompt = flagString(flags, 'prompt');
        const explicitText = flagString(flags, 'text');
        if (projectId) toolArgs.project_id = projectId;

        if (action === 'start') {
          if (projectId) {
            if ((explicitPrompt ?? explicitText) !== undefined) {
              toolArgs.prompt = explicitPrompt ?? explicitText;
            } else if (!toolArgs.prompt && positionals[2] !== undefined) {
              toolArgs.prompt = positionals.slice(2).join(' ');
            }
          } else {
            if (!toolArgs.project_id && positionals[2] !== undefined) {
              toolArgs.project_id = positionals[2];
            }
            if ((explicitPrompt ?? explicitText) !== undefined) {
              toolArgs.prompt = explicitPrompt ?? explicitText;
            } else if (!toolArgs.prompt && positionals[3] !== undefined) {
              toolArgs.prompt = positionals.slice(3).join(' ');
            }
          }
        } else if (action !== 'list') {
          const swarmId = explicitSwarmId ?? positionals[2];
          if (swarmId) toolArgs.swarm_id = swarmId;
          const restIndex = explicitSwarmId ? 2 : 3;
          if (action === 'send' && positionals[restIndex] !== undefined && !explicitText) {
            toolArgs.text = positionals.slice(restIndex).join(' ');
          }
          if (
            (action === 'land_plan' || action === 'land_execute') &&
            positionals[restIndex] !== undefined
          ) {
            toolArgs.member_names = positionals[restIndex]!
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
          }
        }

        if (explicitPrompt !== undefined) toolArgs.prompt = explicitPrompt;
        if (explicitText !== undefined) toolArgs.text = explicitText;
        if (flagString(flags, 'title')) toolArgs.title = flagString(flags, 'title');
        if (flagString(flags, 'profile')) toolArgs.agent_profile_id = flagString(flags, 'profile');
        if (flagString(flags, 'member')) toolArgs.member_name = flagString(flags, 'member');
        if (flagString(flags, 'reason')) toolArgs.reason = flagString(flags, 'reason');
        if (flagBool(flags, 'wait')) toolArgs.wait_mode = 'until_attention_or_settled';
        if (flagBool(flags, 'no-wait')) toolArgs.wait_mode = 'none';
        if (flagNumber(flags, 'timeout')) toolArgs.wait_timeout_ms = flagNumber(flags, 'timeout');
        if (flagNumber(flags, 'after')) toolArgs.after_seq = flagNumber(flags, 'after');
        if (flagNumber(flags, 'limit')) toolArgs.limit = flagNumber(flags, 'limit');
        if (flagBool(flags, 'include-closed')) toolArgs.include_closed = true;
        if (flagBool(flags, 'stage-only')) toolArgs.stage_only = true;
        if (flagBool(flags, 'force')) toolArgs.force = true;
        break;
      }

      case 'verify': {
        toolName = 'cn_verify';
        const action = (positionals[1] ?? 'git_status').replace(/-/g, '_');
        toolArgs.action = toolArgs.action ?? action;
        const explicitProj = flagString(flags, 'project', 'project-id');
        const projectId = explicitProj ?? positionals[2];
        if (projectId && action !== 'changes_detail') toolArgs.project_id = projectId;
        if (action === 'changes_detail') {
          const explicitConv = flagString(flags, 'conversation', 'conversation-id');
          const convId = explicitConv ?? positionals[2];
          if (convId) toolArgs.conversation_id = convId;
          const filePos = explicitConv ? positionals[2] : positionals[3];
          if (filePos) toolArgs.file_id = filePos;
        }
        if (action === 'node_tool') {
          const toolPos = explicitProj ? positionals[2] : positionals[3];
          const argsPos = explicitProj ? positionals[3] : positionals[4];
          if (toolPos && !flagString(flags, 'tool')) toolArgs.tool = toolPos;
          if (argsPos) {
            toolArgs.arguments = parseJsonObjectInput(argsPos, 'node_tool arguments');
          }
        }
        if (flagString(flags, 'workspace', 'workspace-id')) {
          toolArgs.workspace_id = flagString(flags, 'workspace', 'workspace-id');
        }
        if (flagString(flags, 'conversation', 'conversation-id')) {
          toolArgs.conversation_id = flagString(flags, 'conversation', 'conversation-id');
        }
        if (flagString(flags, 'browser', 'browser-id')) {
          toolArgs.browser_id = flagString(flags, 'browser', 'browser-id');
        }
        if (flagString(flags, 'url')) toolArgs.url = flagString(flags, 'url');
        if (flagString(flags, 'path')) toolArgs.path = flagString(flags, 'path');
        if (flagString(flags, 'tool')) toolArgs.tool = flagString(flags, 'tool');
        if (flagBool(flags, 'staged')) toolArgs.staged = true;
        break;
      }

      case 'memory':
      case 'history': {
        toolName = 'cn_memory_history';
        const rawSub = (
          positionals[1] ?? (cmd === 'history' ? 'history_search' : 'memory_list')
        ).replace(/-/g, '_');
        const action =
          rawSub.startsWith('memory_') || rawSub.startsWith('history_')
            ? rawSub
            : `${cmd}_${rawSub}`;
        toolArgs.action = toolArgs.action ?? action;
        if (flagString(flags, 'project', 'project-id')) {
          toolArgs.project_id = flagString(flags, 'project', 'project-id');
        }
        if (flagString(flags, 'query') ?? (action === 'history_search' ? positionals[2] : undefined)) {
          toolArgs.query = flagString(flags, 'query') ?? positionals[2];
        }
        if (flagString(flags, 'doc', 'doc-id') ?? (action === 'history_get' ? positionals[2] : undefined)) {
          toolArgs.doc_id = flagString(flags, 'doc', 'doc-id') ?? positionals[2];
        }
        if (flagString(flags, 'scope')) toolArgs.scope_kind = flagString(flags, 'scope');
        if (flagString(flags, 'scope-id')) toolArgs.scope_id = flagString(flags, 'scope-id');
        if (flagString(flags, 'slug')) toolArgs.slug = flagString(flags, 'slug');
        if (flagString(flags, 'entry-id')) toolArgs.entry_id = flagString(flags, 'entry-id');
        break;
      }

      case 'schema': {
        toolName = 'cn_rpc_schema';
        const target = positionals[1];
        if (flagString(flags, 'method')) {
          toolArgs.method = flagString(flags, 'method');
        } else if (flagString(flags, 'prefix')) {
          toolArgs.prefix = flagString(flags, 'prefix');
        } else if (target) {
          if (target.includes('.') && !target.endsWith('.')) {
            toolArgs.method = target;
          } else {
            toolArgs.prefix = target;
          }
        }
        break;
      }

      case 'rpc': {
        toolName = 'cn_rpc_call';
        const method = positionals[1] ?? (typeof toolArgs.method === 'string' ? toolArgs.method : undefined);
        if (!method) {
          throw new Error('Usage: cn rpc <method> [jsonParams]');
        }
        toolArgs.method = method;
        if (positionals[2]) {
          toolArgs.params = parseJsonObjectInput(positionals[2], 'RPC params');
        }
        if (flagString(flags, 'request-id')) {
          toolArgs.request_id = flagString(flags, 'request-id');
        }
        break;
      }

      case 'tool': {
        const mcpTool = positionals[1];
        if (!mcpTool) {
          throw new Error(
            `Usage: cn tool <mcpToolName> [jsonArgs]\nAvailable tools: ${listOperatorTools().map((t) => t.name).join(', ')}`,
          );
        }
        toolName = mcpTool;
        if (positionals[2]) {
          toolArgs = {
            ...toolArgs,
            ...parseJsonObjectInput(positionals[2], `${mcpTool} arguments`),
          };
        }
        break;
      }

      default: {
        throw new Error(`Unknown command "${cmd}". Run with --help to see available commands.`);
      }
    }

    const result = await executeOperatorTool(toolName, toolArgs, executor);
    const formatted = formatToolOutput(result, asJson);
    if (result.isError) {
      writeErr(formatted);
      return 1;
    }
    writeOut(formatted);
    return 0;
  } catch (error) {
    const payload = {
      ok: false,
      error: {
        code: (error as { code?: string })?.code ?? 'CLI_ERROR',
        message: error instanceof Error ? error.message : String(error),
      },
    };
    writeErr(asJson ? JSON.stringify(payload, null, 2) : `Error: ${payload.error.message}`);
    return 1;
  }
}
