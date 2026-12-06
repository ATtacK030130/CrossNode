import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import type { HostConfig } from '../packages/contracts/src/index.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { shellQuote } from '../packages/coordinator/src/nodes.ts';
import { contextPolicy } from '../packages/contracts/src/context-policy.ts';
import { nodeSchema } from '../packages/coordinator/src/nodes.ts';

/** Public launcher has no personal server defaults. Local checks never use these placeholders to connect. */
export function frontendRemoteOptions(argv: string[]) {
  const option = (name: string) => {
    const index = argv.indexOf('--' + name);
    if (index < 0) return undefined;
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error('--' + name + ' requires a value.');
    return value;
  };
  const localOnly = argv.includes('--check') || argv.includes('--prepare');
  const required = (name: string, local: string) => {
    const value = option(name);
    if (!value && !localOnly) throw new Error('Pass explicit --host, --user, --remote-root and --remote-claude before connecting or planning a remote connection.');
    return value ?? local;
  };
  const node = nodeSchema.parse({ id: 'frontend', name: 'Frontend interactive Claude',
    host: required('host', 'localhost'), username: required('user', 'local-check'),
    port: Number(option('port') ?? 22), execution_user: option('execution-user'),
    remote_root: required('remote-root', '/crossnode-local-check'),
    remote_claude: required('remote-claude', '/usr/bin/claude'),
    remote_node: option('remote-node') ?? '/usr/bin/node', host_key_sha256: 'SHA256:' + 'A'.repeat(43) });
  const settings = option('claude-settings');
  if (settings && (!/^\/[a-zA-Z0-9_./-]+$/.test(settings) || settings.split('/').includes('..')))
    throw new Error('--claude-settings requires an absolute remote file path.');
  return { ...node, execution_user: node.execution_user ?? node.username, settings, localOnly };
}

export function frontendConnectionBase(connectionId: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(connectionId)) throw new Error('Invalid connection ID.');
  // Host state must never be a child of the project it serves.
  return path.join(
    process.env.LOCALAPPDATA ?? os.homedir(),
    'CrossnodeWorkstation',
    'connections',
    connectionId,
  );
}

export function trustedFingerprint(known: string, host: string) {
  const entry = known
    .split(/\r?\n/)
    .map((s) => s.trim().split(/\s+/))
    .find((p) => p[0]?.split(',').includes(host) && p[1] === 'ssh-ed25519' && p[2]);
  if (!entry)
    throw new Error(
      'No previously trusted ed25519 key in known_hosts. Stop and verify the host key first.',
    );
  return (
    'SHA256:' +
    createHash('sha256').update(Buffer.from(entry[2], 'base64')).digest('base64').replace(/=+$/, '')
  );
}

export function frontendHostConfig(
  root: string,
  state: string,
  token: string,
  expires: string,
  visualOrigins: string[] = [],
  browserPreview?: { desktop_id: string; narrow_id: string },
): HostConfig {
  return {
    protocol_version: '0.1',
    node_id: 'windows-frontend',
    workspace: { id: 'crossnode-frontend', root },
    state_dir: state,
    port: 0,
    acknowledge_p0_limits: true,
    command_slots: 2,
    grants: [
      {
        id: 'frontend',
        token_hash: tokenHash(token),
        session_id: 'frontend',
        workspace_id: 'crossnode-frontend',
        modes: ['read', 'edit', 'execute'],
        expires_at: expires,
        command_profiles: ['build_frontend', 'check'],
        visual_origins: visualOrigins,
        ...(browserPreview
          ? { browser_ids: [browserPreview.desktop_id, browserPreview.narrow_id] }
          : {}),
        approval_tools: [],
      },
    ],
    command_profiles: [
      {
        id: 'build_frontend',
        executable: process.execPath,
        args: [path.join(root, 'scripts/build-workbench.ts')],
        timeout_ms: 120000,
        max_output_bytes: 262144,
      },
      {
        id: 'check',
        executable: process.execPath,
        args: [path.join(root, 'node_modules/typescript/bin/tsc'), '--noEmit'],
        timeout_ms: 120000,
        max_output_bytes: 262144,
      },
    ],
    ...(browserPreview
      ? { frontend_preview: { ...browserPreview, channel: 'msedge' as const } }
      : {}),
  };
}

export function interactiveClaudeScript(
  directory: string,
  executable: string,
  fresh = false,
  browserAttached = false,
  runtime: { node?: string; settings?: string } = {},
) {
  const instruction =
    'Project files are on the Windows Crossnode execution node, not in this Linux directory. First call mcp__crossnode__workspace_info, then mcp__crossnode__files_read with paths FRONTEND_HANDOFF.md and docs/BACKEND_API.md. If those tools are unavailable, STOP and report the connection failure; do not search the server or request a project upload. Use Crossnode tools for all project file and command work. WebSearch and WebFetch are available for public web research. The visual_capture tool renders only the public HTTPS origins explicitly listed by workspace_info and returns actual image frames; it cannot inspect the user browser or local development service. Preserve file hashes, preview changes before applying, and stop on unknown or partial operations. Work on the frontend and client integration; report backend contract gaps instead of changing the contract. Available Windows command profiles: build_frontend and check. No development browser resource is attached by this launcher; do not claim frontend browser acceptance.';
  const args = [
    executable,
    '--permission-mode',
    'bypassPermissions',
    ...(runtime.settings ? ['--settings', runtime.settings] : []),
    '--strict-mcp-config',
    '--mcp-config',
    directory + '/mcp.json',
    '--tools',
    'WebSearch,WebFetch',
    '--allowedTools',
    'mcp__crossnode__*',
    'WebSearch',
    'WebFetch',
    '--setting-sources',
    '',
    '--append-system-prompt',
    (browserAttached
      ? instruction.replace(
          'No development browser resource is attached by this launcher; do not claim frontend browser acceptance.',
          'Local desktop and narrow-screen browsers are attached. Discover browser_ids and browser_resources in workspace_info; use browser_snapshot, browser_action, browser_navigate and browser_screenshot for real local frontend acceptance. The browsers use isolated fixture data and restricted control APIs, not the user production Owner session. Do not claim a task passed from compilation alone. Public visual_capture is allowed only for explicitly listed visual_origins; an empty public list does not prevent local browser screenshots.',
        )
      : instruction) +
      (fresh
        ? " This is an independent frontend redesign workspace. Start from its own handoff and current files. Do not inspect unrelated frontend versions, old design plans, server project copies, or conversations from other projects. You may resume this workspace's own conversations and continue its existing implementation across bridge reconnects."
        : '') +
      ' ' +
      contextPolicy,
  ];
  return (
    '#!/bin/sh\nset -eu\ncd ' +
    shellQuote(directory) +
    '\nprintf "%s\\n" "Crossnode: checking the Windows project connection before starting Claude..."\n' +
    [
      runtime.node ?? '/usr/bin/node',
      directory + '/probe-frontend-mcp.mjs',
      directory + '/crossnode-mcp.mjs',
      directory + '/bridge.json',
    ]
      .map(shellQuote)
      .join(' ') +
    '\nprintf "%s\\n" "Crossnode: check passed. Starting Claude with Crossnode project tools and WebSearch/WebFetch."\n' +
    '\nexec ' +
    args.map(shellQuote).join(' ') +
    ' "$@"' +
    '\n'
  );
}

/** Narrow upgrade for an existing remote launcher without changing its project prompt or session directory. */
export function enableClaudeWebTools(existing: string) {
  const oldTools = "'--tools' ''";
  const newTools = "'--tools' 'WebSearch,WebFetch'";
  const oldAllowed = "'--allowedTools' 'mcp__crossnode__*' '--setting-sources'";
  const newAllowed =
    "'--allowedTools' 'mcp__crossnode__*' 'WebSearch' 'WebFetch' '--setting-sources'";
  if (existing.includes(newTools) && existing.includes(newAllowed))
    return { changed: false, script: existing };
  if (
    existing.split(oldTools).length !== 2 ||
    existing.split(oldAllowed).length !== 2 ||
    !existing.includes("'--strict-mcp-config'") ||
    !existing.includes("'--mcp-config'") ||
    !existing.includes('crossnode-mcp.mjs')
  )
    throw new Error(
      'Remote launcher differs from the known Crossnode version; review it manually.',
    );
  return {
    changed: true,
    script: existing.replace(oldTools, newTools).replace(oldAllowed, newAllowed),
  };
}
