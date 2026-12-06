import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { frontendConnectionBase } from './frontend-connection.ts';
import { secureDirectory } from './fixture.ts';
import { hash } from '../packages/p0-host/src/hash.ts';

const backendPackages = [
  'client',
  'contracts',
  'coordinator',
  'p0-host',
  'agent-host',
  'mcp-bridge',
  'connection-service',
  'extensions',
  'teams',
  'squads',
];

export const freshFrontendBrief = `# Crossnode: independent frontend redesign

The user rejected the previous frontend and wants an entirely new design. This is a fresh conversation and a separate Windows workspace. Do not resume or inspect any prior conversation, frontend source, screenshots, styles, old design documents, historical handoff or previous implementation reports. Do not search the Linux server for them. Nothing from the old frontend is included here.

## Product purpose

A personal development workstation connects AI agents running on this Windows computer or remote Linux servers to local projects. Users delegate work, manage connections and scoped access, review edits and approvals, inspect execution evidence, and recover from interrupted work. A remote model can read and edit permitted local files and run registered commands on the correct execution node. Design the experience around this purpose and the current API capabilities. Choose your own information architecture, interaction model, components, composition, typography, colours and motion from scratch. No layout, page list, palette or component scheme is prescribed.

## Explicit user preferences

Do not use blue and white as the main palette. Do not use restraint or tidiness as design goals, or assume pale grey, low contrast, weak hierarchy or empty layouts are preferred. Use precise alignment, readable hierarchy, careful typography, clear feedback, purposeful motion and theme adaptation. Produce a distinctive, usable Chinese-language product, not a generic administration template. Develop a coherent original direction before coding; do not ask another agent to choose a layout for you.

## Technical inputs (not visual references)

- docs/BACKEND_API.md contains interface semantics only.
- packages/contracts/generated/management-api.schema.json and openapi.json list current methods and schemas.
- packages/client/src/index.ts exports CrossnodeClient; types.ts supplies method results and event types.
- Other backend packages exist only to resolve SDK types. Do not modify them.
- React and TypeScript dependencies are installed; esbuild builds packages/workbench/src/app.tsx and index.html. No frontend components or CSS are supplied.
- Implement all usable backend capabilities. Feature flags marked false must remain visibly unsupported. Distinguish model completion, command exit status, verification and user acceptance. Retain execution-node identity, hash-conditional writes, approval review, idempotency, unknown-result reconciliation and scoped access semantics.
- Management calls use the same-origin owner API; never put an Agent token into frontend JavaScript. Use the SDK for SSE, including cursor reconnect. A pending approval list masks content; explicitly fetch approval content when the user chooses to review it. Do not silently overwrite concurrent edits.
- Only write packages/workbench/src/**. Implement fresh components and styling yourself. Report backend gaps instead of editing backend, dependencies or build/check scripts.
- For visual website research, call visual_capture only for origins listed by workspace_info. The tool returns real PNG image frames and computed typography/colour samples. WebFetch returns extracted text and is not visual evidence. Public reference screenshots are distinct from local frontend browser acceptance.
- Use Crossnode files/changes tools with hashes and previews. Only registered Windows command profiles build_frontend and check are available. Discover actual browser_ids/browser_resources from workspace_info; compilation is not visible-browser acceptance. Record unverified behaviour honestly.
- Deliver the complete new frontend in this workspace; integration into the user's original project follows separately with conflict checks. Do not claim the original project has already been replaced.
`;

export async function prepareFreshFrontend(source: string) {
  let base = frontendConnectionBase('redesign-' + randomUUID());
  await fs.mkdir(base, { recursive: true });
  await secureDirectory(base);
  base = await fs.realpath(base);
  const project = path.join(base, 'project');
  await fs.mkdir(project);
  const write = async (name: string, text: string) => {
    const filename = path.join(project, name);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, text, { flag: 'wx' });
  };
  // Explicit allowlist: no workbench files, dist, screenshots, plans or Git history.
  for (const name of backendPackages) {
    await fs.mkdir(path.join(project, 'packages', name), { recursive: true });
    await fs.cp(
      path.join(source, 'packages', name, 'src'),
      path.join(project, 'packages', name, 'src'),
      { recursive: true },
    );
  }
  await fs.cp(
    path.join(source, 'packages/contracts/generated'),
    path.join(project, 'packages/contracts/generated'),
    { recursive: true },
  );
  const pkg = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
  await write(
    'package.json',
    JSON.stringify(
      {
        name: 'crossnode-fresh-frontend',
        private: true,
        type: 'module',
        scripts: { check: 'tsc --noEmit', 'build:workbench': 'node scripts/build-workbench.ts' },
        dependencies: pkg.dependencies,
        devDependencies: pkg.devDependencies,
      },
      null,
      2,
    ),
  );
  await write('tsconfig.json', await fs.readFile(path.join(source, 'tsconfig.json'), 'utf8'));
  // Server transport modules are backend dependencies, not the previous frontend UI.
  for (const name of ['server.ts', 'browser-stream.ts', 'terminal-stream.ts', 'project-image-previews.ts'])
    await write('packages/workbench/' + name,
      await fs.readFile(path.join(source, 'packages/workbench', name), 'utf8'));
  // Keep shared backend script dependencies, including the installed service startup gate.
  for (const name of ['fixture.ts', 'installed-update-state.ts'])
    await write('scripts/' + name, await fs.readFile(path.join(source, 'scripts', name), 'utf8'));
  const build = await fs.readFile(path.join(source, 'scripts/build-workbench.ts'), 'utf8');
  const freshBuild = build.replace("['index.html', 'mark.svg']", "['index.html']");
  if (!freshBuild.includes("for (const name of ['index.html'])"))
    throw new Error('Build script changed; review the fresh workspace entrypoints.');
  await write('scripts/build-workbench.ts', freshBuild);
  await write(
    'packages/workbench/src/app.tsx',
    '// Blank entry. Implement the new frontend independently.\nexport {};\n',
  );
  await write(
    'packages/workbench/src/index.html',
    '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crossnode</title><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>\n',
  );
  // Reuse installed dependencies for builds; file tools reject link traversal.
  await fs.symlink(
    path.join(source, 'node_modules'),
    path.join(project, 'node_modules'),
    'junction',
  );
  await write('FRONTEND_HANDOFF.md', freshFrontendBrief);
  // These are interface contracts only, not the previous frontend's design/history.
  for (const document of [
    'NATIVE_AGENT_CONFIGURATION.md',
    'EXTENSION_BACKEND.md',
    'TASK_TEAMS_BACKEND.md',
    'TEAM_PRESENTATION.md',
    'BACKEND_FEEDBACK_FIXES.md',
    'FRONTEND_BROWSER_SESSION.md',
    'CONTEXT_EFFICIENCY.md',
    'AGENT_DISCOVERY_AND_SSH_AUTH.md',
    'AGENT_CONNECTION_TESTS.md',
    'NODE_TELEMETRY.md',
    'NODE_ONBOARDING.md',
  ])
    await write('docs/' + document, await fs.readFile(path.join(source, 'docs', document), 'utf8'));
  await write(
    'docs/BACKEND_API.md',
    `# Backend integration contract\n\nUse packages/client/src/index.ts and types.ts. Parameter validation is defined by packages/contracts/generated/management-api.schema.json; openapi.json also documents endpoints. These inputs describe capabilities and do not prescribe frontend design.\n\n` +
      `Owner API: POST /api/v1/rpc with same-origin credentials, Origin, Content-Type: application/json and X-Crossnode-Control: 1. Envelope: {api_version:"1", request_id, method, params}. Launch authentication is provided by the desktop shell through a one-use URL and HttpOnly cookie. Never expose capability tokens.\n\n` +
      `Native Agent configuration references and non-inference diagnostics: docs/NATIVE_AGENT_CONFIGURATION.md. Skill/MCP registration, binding scopes, effective preview hashes, tool approvals and lifecycle: docs/EXTENSION_BACKEND.md. These features manage capabilities, not model accounts; read the stated implementation and verification limits.\n\n` +
      `Project events: GET /api/v1/events?project_id=ID&after=N; session events: GET /api/v1/session-events?session_id=ID&after=N. The SDK handles the fetch stream and AbortSignal; persist the last processed sequence when reconnecting.\n\n` +
      `projects.list/get return the project identity, folder and open state. projects.open activates a registered project. projects.remove removes its entry while preserving files and history; selecting the same folder with projects.register restores it. There is no separate project-close action. Runtime queries for unopened projects return PROJECT_CLOSED. projects.inspect returns a bounded snapshot and omits bulk stdout/stderr. Use operations.get for full details, operations.page with before/next_cursor for history, and tools.invoke commands_output with stdout_offset/stderr_offset/limit for output.\n\n` +
      `approvals.list masks file content/browser values and provides session and node context. approvals.get with reveal_content:true reveals the exact request for user review. Preview writes with changes_preview; changes_apply requires expected hashes and an idempotency_key. Preserve original intent IDs after transport uncertainty. unknown/partial operations must be inspected and explicitly reconciled before new writes.\n\n` +
      `Grants define modes, command_profiles, approval_tools, browser_ids, artifact_ids and expiry. nodes.remove only deregisters a disconnected node without active sessions; it preserves remote files/history and retires the ID. SSH credentials are ephemeral.\n\n` +
      `system.capabilities is authoritative: mtls and native_safe_file_replace are false; codex_tool_scope_live_verified is false. Do not present unavailable features as implemented. Browser tests use isolated scopes and registered same-origin services. Worktree integration is conditional, not automatic three-way merging. Backups contain state/artifacts rather than project source and may contain sensitive request/preimage content; restored grants are revoked.\n\n` +
      `Distinguish runtime node from tool execution node, model completion from test/command evidence and user review. Read DTO and schema fields directly for available functionality. Backend sources are type dependencies only; preserve their contents.\n`,
  );
  await write(
    'FRESH_WORKSPACE.json',
    JSON.stringify(
      { version: 1, kind: 'independent-frontend', old_frontend_included: false },
      null,
      2,
    ),
  );
  const baseline: Record<string, string> = {};
  for (const entry of await fs.readdir(path.join(source, 'packages/workbench/src'), {
    withFileTypes: true,
  })) {
    if (entry.isFile())
      baseline[entry.name] = hash(
        await fs.readFile(path.join(source, 'packages/workbench/src', entry.name)),
      );
  }
  // Outside the served root: only local integration tooling can see source location/baseline.
  await fs.writeFile(
    path.join(base, 'integration.json'),
    JSON.stringify({ source, project, created_at: new Date().toISOString(), baseline }, null, 2),
  );
  return { base, project };
}

export async function validateFreshFrontend(project: string) {
  const marker = JSON.parse(await fs.readFile(path.join(project, 'FRESH_WORKSPACE.json'), 'utf8'));
  if (marker.kind !== 'independent-frontend' || marker.old_frontend_included !== false)
    throw new Error('Expected a prepared independent frontend workspace.');
  const integration = JSON.parse(
    await fs.readFile(path.join(project, '..', 'integration.json'), 'utf8'),
  );
  if (path.resolve(integration.project) !== path.resolve(project))
    throw new Error('Fresh workspace binding mismatch.');
}
