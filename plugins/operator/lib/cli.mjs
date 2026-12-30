import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applicationDataDirectory } from "./paths.mjs";
import { LazyOperatorClient } from "./client.mjs";
import {
  resolveOperatorConnection
} from "./discovery.mjs";
import { executeOperatorTool, listOperatorTools } from "./tools.mjs";
const BOOLEAN_FLAGS = /* @__PURE__ */ new Set([
  "json",
  "help",
  "h",
  "wait",
  "no-wait",
  "worktree",
  "refresh",
  "refresh-quota",
  "include-archived",
  "include-closed",
  "preview-only",
  "cancel",
  "overwrite",
  "force",
  "staged",
  "plan",
  "stage-only"
]);
function parseArgv(argv) {
  const positionals = [];
  const flags = /* @__PURE__ */ new Map();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") {
      flags.set("help", true);
      continue;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eqIndex = token.indexOf("=");
    if (eqIndex > 2) {
      const key2 = token.slice(2, eqIndex);
      const val = token.slice(eqIndex + 1);
      flags.set(key2, val);
      continue;
    }
    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags.set(key, true);
      continue;
    }
    const next = argv[i + 1];
    if (next !== void 0 && !next.startsWith("--")) {
      flags.set(key, next);
      i++;
    } else {
      flags.set(key, true);
    }
  }
  return { positionals, flags };
}
function flagString(flags, ...names) {
  for (const name of names) {
    const v = flags.get(name);
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  return void 0;
}
function flagNumber(flags, ...names) {
  const raw = flagString(flags, ...names);
  if (raw === void 0) return void 0;
  const num = Number(raw);
  return Number.isFinite(num) ? num : void 0;
}
function flagBool(flags, ...names) {
  for (const name of names) {
    if (flags.get(name) === true || flags.get(name) === "true" || flags.get(name) === "1") {
      return true;
    }
  }
  return false;
}
function parseJsonObjectInput(raw, contextLabel) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON for ${contextLabel}: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${contextLabel} must be a JSON object.`);
  }
  return parsed;
}
function toPosixPath(p) {
  return p.replace(/\\/g, "/");
}
function resolvePluginArtifactPaths(overridePluginDir) {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const localPluginDir =
    path.basename(currentDir) === 'lib' ? path.resolve(currentDir, '..') : currentDir;
  const pluginDir =
    overridePluginDir && existsSync(path.join(overridePluginDir, 'mcp-stdio.mjs'))
      ? overridePluginDir
      : localPluginDir;

  return {
    pluginDir: toPosixPath(pluginDir),
    mcpStdioPath: toPosixPath(path.join(pluginDir, 'mcp-stdio.mjs')),
    cliPath: toPosixPath(path.join(pluginDir, 'cn.mjs')),
    skillPath: toPosixPath(path.join(pluginDir, 'SKILL.md')),
  };
}

function buildHelpText() {
  return [
    'Crossnode Operator Plugin CLI (cn.mjs)',
    '',
    'Usage: node <pluginDir>/cn.mjs <command> [subcommand] [options]',
    '',
    'Global flags:',
    '  --json                      Output structured JSON',
    '  --endpoint <url>            Explicit Crossnode Operator bridge endpoint URL',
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
    '  schema [prefixOrMethod]     Browse or search all 388 Owner RPC JSON Schemas',
    '  rpc <method> [jsonParams]   Invoke any Owner RPC method directly (100% escape hatch)',
    '  tool <toolName> [jsonArgs]  Invoke any high-level MCP tool (cn_overview, cn_chat_drive, etc.)',
    '  grokbot-setup               Print complete local Grok Bot MCP + CLI + SKILL.md integration guide',
  ].join('\n');
}

async function buildGrokBotSetupReport(discoveryOptions) {
  const appDataDir = toPosixPath(
    applicationDataDirectory({
      environment: discoveryOptions.env,
      platform: discoveryOptions.platform,
      home: discoveryOptions.home,
    }),
  );

  const resolved = await resolveOperatorConnection(discoveryOptions).catch(() => null);
  const paths = resolvePluginArtifactPaths(resolved?.pluginDir);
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
        ? path.join(
            discoveryOptions.stateDir,
            'plugin-data',
            'operator',
            'credentials.operator.json',
          )
        : `${appDataDir}/plugin-data/operator/credentials.operator.json`),
  );

  return {
    status: resolved ? 'connected_ready' : 'awaiting_crossnode_startup',
    plugin_dir: paths.pluginDir,
    live_connection: resolved
      ? {
          endpoint: resolved.endpoint,
          mcp_http_url: resolved.mcpHttpUrl,
          rpc_url: resolved.rpcUrl,
          endpoint_source: resolved.endpointSource,
          token_source: resolved.tokenSource,
          endpoint_file: resolved.endpointFile ? toPosixPath(resolved.endpointFile) : endpointFile,
          credentials_file: resolved.credentialsFile
            ? toPosixPath(resolved.credentialsFile)
            : credentialsFile,
          token_preview: `${resolved.token.slice(0, 10)}...`,
        }
      : {
          note: 'Crossnode Operator plugin is not currently advertising operator-endpoint.json. Stdio MCP supports lazy auto-discovery and connects automatically as soon as Crossnode starts.',
          expected_endpoint_file: endpointFile,
          expected_credentials_file: credentialsFile,
        },
    grokbot_mcp_stdio_config: (() => {
      const nodeExec =
        resolved?.nodeCommand ??
        (path.basename(process.execPath).toLowerCase().startsWith('node')
          ? toPosixPath(process.execPath)
          : 'node');
      return {
        mcpServers: {
          'crossnode-operator': {
            command: nodeExec,
            args: [paths.mcpStdioPath, '--endpoint-file', endpointFile],
          },
        },
        mcp_stdio_script: paths.mcpStdioPath,
      };
    })(),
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
      active_cli_script: paths.cliPath,
    },
    cli_examples: (() => {
      const nodeExec =
        resolved?.nodeCommand ??
        (path.basename(process.execPath).toLowerCase().startsWith('node')
          ? toPosixPath(process.execPath)
          : 'node');
      const isWinPath =
        process.platform === 'win32' && /[\\/\s]/.test(nodeExec) && nodeExec !== 'node';
      const prefix = isWinPath
        ? `& '${nodeExec.replace(/'/g, "''")}' '${paths.cliPath.replace(/'/g, "''")}'`
        : `${nodeExec === 'node' ? 'node' : `"${nodeExec}"`} "${paths.cliPath}"`;
      const epArg = isWinPath
        ? `--endpoint-file '${endpointFile.replace(/'/g, "''")}'`
        : `--endpoint-file "${endpointFile}"`;
      return [
        `${prefix} overview ${epArg} --json`,
        `${prefix} inbox ${epArg} --json`,
        `${prefix} chat create --project "<project_id>" --text "Fix failing test and verify" --worktree --wait ${epArg} --json`,
        `${prefix} chat send "<conversation_id>" --text "Follow up" --wait ${epArg} --json`,
        `${prefix} chat wait "<conversation_id>" ${epArg} --json`,
      ];
    })(),
    skill_path: paths.skillPath,
    available_mcp_tools: listOperatorTools().map((t) => t.name),
  };
}

function formatToolOutput(result, asJson) {
  const firstText = result.content.find((b) => b.type === "text");
  const images = result.content.filter((b) => b.type === "image");
  if (asJson) {
    if (firstText && firstText.type === "text") {
      try {
        const parsed = JSON.parse(firstText.text);
        if (images.length > 0 && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return JSON.stringify(
            {
              ...parsed,
              _mcp_images: images.map((img) => ({
                mimeType: img.mimeType,
                base64_length: img.data.length
              }))
            },
            null,
            2
          );
        }
        return JSON.stringify(parsed, null, 2);
      } catch {
        return firstText.text;
      }
    }
    return JSON.stringify(result, null, 2);
  }
  const parts = [];
  if (firstText && firstText.type === "text") {
    parts.push(firstText.text);
  }
  if (images.length > 0) {
    parts.push(
      `[Attached ${images.length} MCP image block(s): ${images.map((i) => `${i.mimeType} (${i.data.length} base64 chars)`).join(", ")}]`
    );
  }
  return parts.join("\n");
}
async function runOperatorCli(argv, io = {}) {
  const writeOut = io.stdout ?? ((s) => process.stdout.write(s + "\n"));
  const writeErr = io.stderr ?? ((s) => process.stderr.write(s + "\n"));
  const { positionals, flags } = parseArgv(argv);
  const asJson = flagBool(flags, "json");
  if (flagBool(flags, "help", "h") || positionals.length === 0) {
    writeOut(buildHelpText());
    return 0;
  }
  const discoveryOptions = {
    endpoint: flagString(flags, "endpoint"),
    token: flagString(flags, "token"),
    stateDir: flagString(flags, "state-dir"),
    endpointFile: flagString(flags, "endpoint-file"),
    credentialsFile: flagString(flags, "credentials-file"),
    env: io.env ?? process.env
  };
  const cmd = positionals[0].toLowerCase();
  try {
    if (cmd === "grokbot-setup" || cmd === "setup") {
      const report = await buildGrokBotSetupReport(discoveryOptions);
      if (asJson) {
        writeOut(JSON.stringify(report, null, 2));
      } else {
        writeOut("=== Crossnode Operator Bridge -> Local Grok Bot Setup ===\n");
        writeOut(JSON.stringify(report, null, 2));
      }
      return 0;
    }
    const executor = io.executor ?? new LazyOperatorClient(discoveryOptions);
    const jsonInputRaw = flagString(flags, "json-input");
    const baseInput = jsonInputRaw ? parseJsonObjectInput(jsonInputRaw, "--json-input") : {};
    let toolName;
    let toolArgs = { ...baseInput };
    switch (cmd) {
      case "overview":
      case "status": {
        toolName = "cn_overview";
        const projectId = flagString(flags, "project", "project-id");
        if (projectId) toolArgs.project_id = projectId;
        if (flagBool(flags, "refresh-quota", "refresh")) toolArgs.refresh_quota = true;
        break;
      }
      case "inbox": {
        toolName = "cn_inbox";
        const projectId = flagString(flags, "project", "project-id");
        const convId = flagString(flags, "conversation", "conversation-id");
        if (projectId) toolArgs.project_id = projectId;
        if (convId) toolArgs.conversation_id = convId;
        break;
      }
      case "decide": {
        toolName = "cn_decide";
        const kind = positionals[1] ?? (typeof toolArgs.kind === "string" ? toolArgs.kind : void 0);
        if (kind) toolArgs.kind = kind;
        const projectId = flagString(flags, "project", "project-id");
        const questionId = flagString(flags, "question", "question-id");
        const operationId = flagString(flags, "operation", "operation-id");
        const decision = flagString(flags, "decision") ?? positionals[2];
        const answer = flagString(flags, "answer");
        const note = flagString(flags, "note");
        const swarmId = flagString(flags, "swarm", "swarm-id");
        const landingId = flagString(flags, "landing", "landing-id");
        const memberName = flagString(flags, "member", "member-name");
        const resolution = flagString(flags, "resolution");
        const extraWakes = flagNumber(flags, "extra-wakes");
        if (projectId) toolArgs.project_id = projectId;
        if (questionId) toolArgs.question_id = questionId;
        if (operationId) toolArgs.operation_id = operationId;
        if (decision && toolArgs.decision === void 0) toolArgs.decision = decision;
        if (answer !== void 0) toolArgs.answer = answer;
        if (note) toolArgs.note = note;
        if (swarmId) toolArgs.swarm_id = swarmId;
        if (landingId) toolArgs.landing_id = landingId;
        if (memberName) toolArgs.member_name = memberName;
        if (resolution) toolArgs.resolution = resolution;
        if (extraWakes !== void 0) toolArgs.extra_wakes = extraWakes;
        if (flagBool(flags, "preview-only")) toolArgs.preview_only = true;
        if (flagBool(flags, "cancel")) toolArgs.cancel = true;
        if (flagBool(flags, "overwrite")) toolArgs.overwrite_primary_conflicts = true;
        break;
      }
      case "projects": {
        toolName = "cn_projects";
        const rawSub = (positionals[1] ?? "list").replace(/-/g, "_");
        const action = rawSub === "worktrees" ? "worktrees_list" : rawSub;
        toolArgs.action = toolArgs.action ?? action;
        const explicitProj = flagString(flags, "project", "project-id", "id");
        const projectId = explicitProj ?? (action !== "register" && action !== "list" && action !== "ensure_scratch" ? positionals[2] : void 0);
        if (projectId) toolArgs.project_id = projectId;
        if (action === "register" && positionals[2]) toolArgs.root = positionals[2];
        if (flagString(flags, "root")) toolArgs.root = flagString(flags, "root");
        if (flagString(flags, "name")) toolArgs.name = flagString(flags, "name");
        const positionalWs = explicitProj ? positionals[2] : positionals[3];
        const workspaceId = flagString(flags, "workspace", "workspace-id") ?? (["worktree_changes", "worktree_integrate", "worktree_remove"].includes(action) ? positionalWs : void 0);
        if (workspaceId) toolArgs.workspace_id = workspaceId;
        if (flagString(flags, "branch")) toolArgs.branch = flagString(flags, "branch");
        if (flagString(flags, "ref")) toolArgs.ref = flagString(flags, "ref");
        if (flagString(flags, "merge")) toolArgs.merge_mode = flagString(flags, "merge");
        if (flagBool(flags, "overwrite")) toolArgs.overwrite_conflicts = true;
        if (flagBool(flags, "force")) toolArgs.force = true;
        break;
      }
      case "profiles": {
        toolName = "cn_profiles";
        const rawSub = (positionals[1] ?? "list").replace(/-/g, "_");
        const action = rawSub === "quota" ? "quota_refresh" : rawSub;
        toolArgs.action = toolArgs.action ?? action;
        const profileId = flagString(flags, "profile", "agent-profile-id") ?? positionals[2];
        if (profileId) toolArgs.agent_profile_id = profileId;
        if (flagString(flags, "project", "project-id")) {
          toolArgs.project_id = flagString(flags, "project", "project-id");
        }
        if (flagBool(flags, "refresh")) toolArgs.refresh = true;
        if (flagBool(flags, "include-archived")) toolArgs.include_archived = true;
        if (flagString(flags, "permission")) {
          toolArgs.permission_id = flagString(flags, "permission");
        }
        break;
      }
      case "chat": {
        toolName = "cn_chat_drive";
        const sub = (positionals[1] ?? "list").replace(/-/g, "_");
        const projectId = flagString(flags, "project", "project-id");
        const explicitConvId = flagString(flags, "conversation", "conversation-id");
        const explicitText = flagString(flags, "text", "prompt");
        if (sub === "create") {
          toolArgs.action = "create_and_send";
          if (projectId) {
            toolArgs.project_id = projectId;
            if (explicitText !== void 0) {
              toolArgs.text = explicitText;
            } else if (positionals[2] !== void 0) {
              toolArgs.text = positionals.slice(2).join(" ");
            }
          } else if (explicitText !== void 0) {
            if (positionals[2] !== void 0) toolArgs.project_id = positionals[2];
            toolArgs.text = explicitText;
          } else if (positionals[2] !== void 0 && positionals[3] !== void 0) {
            toolArgs.project_id = positionals[2];
            toolArgs.text = positionals.slice(3).join(" ");
          } else if (positionals[2] !== void 0) {
            toolArgs.text = positionals.slice(2).join(" ");
          }
        } else if (sub === "send") {
          if (explicitConvId) {
            toolArgs.action = "send";
            toolArgs.conversation_id = explicitConvId;
            if (projectId) toolArgs.project_id = projectId;
            if (explicitText !== void 0) {
              toolArgs.text = explicitText;
            } else if (positionals[2] !== void 0) {
              toolArgs.text = positionals.slice(2).join(" ");
            }
          } else if (explicitText !== void 0) {
            if (positionals[2] !== void 0) {
              toolArgs.action = "send";
              toolArgs.conversation_id = positionals[2];
              if (projectId) toolArgs.project_id = projectId;
              toolArgs.text = explicitText;
            } else {
              toolArgs.action = "create_and_send";
              if (projectId) toolArgs.project_id = projectId;
              toolArgs.text = explicitText;
            }
          } else if (positionals[2] !== void 0 && positionals[3] !== void 0) {
            toolArgs.action = "send";
            toolArgs.conversation_id = positionals[2];
            if (projectId) toolArgs.project_id = projectId;
            toolArgs.text = positionals.slice(3).join(" ");
          } else if (projectId && positionals[2] !== void 0) {
            toolArgs.action = "create_and_send";
            toolArgs.project_id = projectId;
            toolArgs.text = positionals[2];
          } else {
            toolArgs.action = "create_and_send";
            if (positionals[2] !== void 0) toolArgs.text = positionals[2];
          }
        } else if (sub === "wait") {
          toolArgs.action = "wait";
          if (projectId) toolArgs.project_id = projectId;
          const convId = explicitConvId ?? positionals[2];
          if (convId) toolArgs.conversation_id = convId;
          if (positionals[3] !== void 0 && !flagString(flags, "turn", "turn-id")) {
            toolArgs.turn_id = positionals[3];
          }
        } else {
          toolArgs.action = toolArgs.action ?? sub;
          if (projectId) toolArgs.project_id = projectId;
          const convId = explicitConvId ?? positionals[2];
          if (convId && sub !== "list") toolArgs.conversation_id = convId;
          if (sub === "interject") {
            if (explicitText !== void 0) {
              toolArgs.text = explicitText;
            } else {
              const textStart = explicitConvId ? 2 : 3;
              if (positionals[textStart] !== void 0) {
                toolArgs.text = positionals.slice(textStart).join(" ");
              }
            }
          }
        }
        if (explicitText !== void 0) toolArgs.text = explicitText;
        if (flagString(flags, "profile", "agent-profile-id")) {
          toolArgs.agent_profile_id = flagString(flags, "profile", "agent-profile-id");
        }
        if (flagString(flags, "provider")) toolArgs.provider = flagString(flags, "provider");
        if (flagString(flags, "model")) toolArgs.model = flagString(flags, "model");
        if (flagString(flags, "effort", "reasoning-effort")) {
          toolArgs.reasoning_effort = flagString(flags, "effort", "reasoning-effort");
        }
        if (flagString(flags, "permission")) {
          toolArgs.permission_mode = flagString(flags, "permission");
        }
        if (flagBool(flags, "worktree")) toolArgs.use_new_worktree = true;
        if (flagString(flags, "branch")) toolArgs.branch_name = flagString(flags, "branch");
        if (flagBool(flags, "no-wait")) toolArgs.wait_mode = "none";
        else if (flagBool(flags, "wait")) toolArgs.wait_mode = "until_attention_or_done";
        if (flagNumber(flags, "timeout")) toolArgs.wait_timeout_ms = flagNumber(flags, "timeout");
        if (flagNumber(flags, "limit")) toolArgs.limit = flagNumber(flags, "limit");
        if (flagString(flags, "file", "file-id")) {
          toolArgs.file_id = flagString(flags, "file", "file-id");
        }
        if (flagString(flags, "turn", "turn-id")) {
          toolArgs.turn_id = flagString(flags, "turn", "turn-id");
        }
        if (flagString(flags, "mode")) toolArgs.mode = flagString(flags, "mode");
        break;
      }
      case "swarm": {
        toolName = "cn_swarm_drive";
        const rawSub = (positionals[1] ?? "list").replace(/-/g, "_");
        const action = rawSub === "board" ? "board_read" : rawSub === "refill" ? "refill_budget" : rawSub === "land" ? flagBool(flags, "plan") ? "land_plan" : "land_execute" : rawSub;
        toolArgs.action = toolArgs.action ?? action;
        const projectId = flagString(flags, "project", "project-id");
        const explicitSwarmId = flagString(flags, "swarm", "swarm-id");
        const explicitPrompt = flagString(flags, "prompt");
        const explicitText = flagString(flags, "text");
        if (projectId) toolArgs.project_id = projectId;
        if (action === "start") {
          if (projectId) {
            if ((explicitPrompt ?? explicitText) !== void 0) {
              toolArgs.prompt = explicitPrompt ?? explicitText;
            } else if (!toolArgs.prompt && positionals[2] !== void 0) {
              toolArgs.prompt = positionals.slice(2).join(" ");
            }
          } else {
            if (!toolArgs.project_id && positionals[2] !== void 0) {
              toolArgs.project_id = positionals[2];
            }
            if ((explicitPrompt ?? explicitText) !== void 0) {
              toolArgs.prompt = explicitPrompt ?? explicitText;
            } else if (!toolArgs.prompt && positionals[3] !== void 0) {
              toolArgs.prompt = positionals.slice(3).join(" ");
            }
          }
        } else if (action !== "list") {
          const swarmId = explicitSwarmId ?? positionals[2];
          if (swarmId) toolArgs.swarm_id = swarmId;
          const restIndex = explicitSwarmId ? 2 : 3;
          if (action === "send" && positionals[restIndex] !== void 0 && !explicitText) {
            toolArgs.text = positionals.slice(restIndex).join(" ");
          }
          if ((action === "land_plan" || action === "land_execute") && positionals[restIndex] !== void 0) {
            toolArgs.member_names = positionals[restIndex].split(",").map((s) => s.trim()).filter(Boolean);
          }
        }
        if (explicitPrompt !== void 0) toolArgs.prompt = explicitPrompt;
        if (explicitText !== void 0) toolArgs.text = explicitText;
        if (flagString(flags, "title")) toolArgs.title = flagString(flags, "title");
        if (flagString(flags, "profile")) toolArgs.agent_profile_id = flagString(flags, "profile");
        if (flagString(flags, "member")) toolArgs.member_name = flagString(flags, "member");
        if (flagString(flags, "reason")) toolArgs.reason = flagString(flags, "reason");
        if (flagBool(flags, "wait")) toolArgs.wait_mode = "until_attention_or_settled";
        if (flagBool(flags, "no-wait")) toolArgs.wait_mode = "none";
        if (flagNumber(flags, "timeout")) toolArgs.wait_timeout_ms = flagNumber(flags, "timeout");
        if (flagNumber(flags, "after")) toolArgs.after_seq = flagNumber(flags, "after");
        if (flagNumber(flags, "limit")) toolArgs.limit = flagNumber(flags, "limit");
        if (flagBool(flags, "include-closed")) toolArgs.include_closed = true;
        if (flagBool(flags, "stage-only")) toolArgs.stage_only = true;
        if (flagBool(flags, "force")) toolArgs.force = true;
        break;
      }
      case "verify": {
        toolName = "cn_verify";
        const action = (positionals[1] ?? "git_status").replace(/-/g, "_");
        toolArgs.action = toolArgs.action ?? action;
        const explicitProj = flagString(flags, "project", "project-id");
        const projectId = explicitProj ?? positionals[2];
        if (projectId && action !== "changes_detail") toolArgs.project_id = projectId;
        if (action === "changes_detail") {
          const explicitConv = flagString(flags, "conversation", "conversation-id");
          const convId = explicitConv ?? positionals[2];
          if (convId) toolArgs.conversation_id = convId;
          const filePos = explicitConv ? positionals[2] : positionals[3];
          if (filePos) toolArgs.file_id = filePos;
        }
        if (action === "node_tool") {
          const toolPos = explicitProj ? positionals[2] : positionals[3];
          const argsPos = explicitProj ? positionals[3] : positionals[4];
          if (toolPos && !flagString(flags, "tool")) toolArgs.tool = toolPos;
          if (argsPos) {
            toolArgs.arguments = parseJsonObjectInput(argsPos, "node_tool arguments");
          }
        }
        if (flagString(flags, "workspace", "workspace-id")) {
          toolArgs.workspace_id = flagString(flags, "workspace", "workspace-id");
        }
        if (flagString(flags, "conversation", "conversation-id")) {
          toolArgs.conversation_id = flagString(flags, "conversation", "conversation-id");
        }
        if (flagString(flags, "browser", "browser-id")) {
          toolArgs.browser_id = flagString(flags, "browser", "browser-id");
        }
        if (flagString(flags, "url")) toolArgs.url = flagString(flags, "url");
        if (flagString(flags, "path")) toolArgs.path = flagString(flags, "path");
        if (flagString(flags, "tool")) toolArgs.tool = flagString(flags, "tool");
        if (flagBool(flags, "staged")) toolArgs.staged = true;
        break;
      }
      case "memory":
      case "history": {
        toolName = "cn_memory_history";
        const rawSub = (positionals[1] ?? (cmd === "history" ? "history_search" : "memory_list")).replace(/-/g, "_");
        const action = rawSub.startsWith("memory_") || rawSub.startsWith("history_") ? rawSub : `${cmd}_${rawSub}`;
        toolArgs.action = toolArgs.action ?? action;
        if (flagString(flags, "project", "project-id")) {
          toolArgs.project_id = flagString(flags, "project", "project-id");
        }
        if (flagString(flags, "query") ?? (action === "history_search" ? positionals[2] : void 0)) {
          toolArgs.query = flagString(flags, "query") ?? positionals[2];
        }
        if (flagString(flags, "doc", "doc-id") ?? (action === "history_get" ? positionals[2] : void 0)) {
          toolArgs.doc_id = flagString(flags, "doc", "doc-id") ?? positionals[2];
        }
        if (flagString(flags, "scope")) toolArgs.scope_kind = flagString(flags, "scope");
        if (flagString(flags, "scope-id")) toolArgs.scope_id = flagString(flags, "scope-id");
        if (flagString(flags, "slug")) toolArgs.slug = flagString(flags, "slug");
        if (flagString(flags, "entry-id")) toolArgs.entry_id = flagString(flags, "entry-id");
        break;
      }
      case "schema": {
        toolName = "cn_rpc_schema";
        const target = positionals[1];
        if (flagString(flags, "method")) {
          toolArgs.method = flagString(flags, "method");
        } else if (flagString(flags, "prefix")) {
          toolArgs.prefix = flagString(flags, "prefix");
        } else if (target) {
          if (target.includes(".") && !target.endsWith(".")) {
            toolArgs.method = target;
          } else {
            toolArgs.prefix = target;
          }
        }
        break;
      }
      case "rpc": {
        toolName = "cn_rpc_call";
        const method = positionals[1] ?? (typeof toolArgs.method === "string" ? toolArgs.method : void 0);
        if (!method) {
          throw new Error("Usage: cn rpc <method> [jsonParams]");
        }
        toolArgs.method = method;
        if (positionals[2]) {
          toolArgs.params = parseJsonObjectInput(positionals[2], "RPC params");
        }
        if (flagString(flags, "request-id")) {
          toolArgs.request_id = flagString(flags, "request-id");
        }
        break;
      }
      case "tool": {
        const mcpTool = positionals[1];
        if (!mcpTool) {
          throw new Error(
            `Usage: cn tool <mcpToolName> [jsonArgs]
Available tools: ${listOperatorTools().map((t) => t.name).join(", ")}`
          );
        }
        toolName = mcpTool;
        if (positionals[2]) {
          toolArgs = {
            ...toolArgs,
            ...parseJsonObjectInput(positionals[2], `${mcpTool} arguments`)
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
        code: error?.code ?? "CLI_ERROR",
        message: error instanceof Error ? error.message : String(error)
      }
    };
    writeErr(asJson ? JSON.stringify(payload, null, 2) : `Error: ${payload.error.message}`);
    return 1;
  }
}
export {
  runOperatorCli
};
