# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers using Windows (primary) and macOS (preview) who supervise local and SSH-connected coding agents across local project directories, inspect command and file operations, review diffs, and manage agent configurations and collaborative squads.

## Product Purpose

Crossnode Workstation connects registered project workspaces, AI coding agent sessions (Claude Code, Codex, DeepSeek Harness, Antigravity), local or SSH execution hosts, embedded terminals, isolated development browsers, and multi-agent squads into a single workstation console.

## Positioning

A local workstation workbench backed by an MCP bridge and durable SQLite state: agents work inside explicit project and execution-node boundaries while every tool call leaves an auditable operation receipt, separating model output, exit codes, unconfirmed (`unknown`) outcomes, and reconciliation without fabricated success.

## Operating Context

- Delivered through a desktop WebView shell (Edge WebView2 on Windows, WKWebView preview on macOS) or local browser workbench on `127.0.0.1`.
- Supports Light, Dark, and System (`auto`) color themes and live switching between Simplified Chinese (`zh`) and English (`en`).
- Built and deployed from a single source tree (`D:/PythonCode/Agent/work`, frontend in `packages/workbench/src`, bundle in `dist/workbench`).

## Capabilities and Constraints

- **Execution boundaries**: Commands and writes run under the host OS user's permissions; project scopes and capability checks are workstation guardrails rather than an OS sandbox.
- **Outcome integrity**: Unconfirmed (`unknown` / `CONVERSATION_BUSY`) operations surface explicitly and support request-id replay or file-state reconciliation rather than silent retries or manual-approval blocking flows.
- **Surface coverage**: Chats, Executions, Records, Environment (dev services, isolated browsers, Git worktrees, artifacts), Squads, Agent Profiles, Nodes, Connections & Scheduling, Extensions (Skills & MCP), Settings (preferences, characters & animations, archive & trash, backups, diagnostics, updates), and Projects.
- **Preserved media assets**: Shipped character animations, avatars, and provider identity emblems (`packages/workbench/src/assets/`) must not be deleted, re-encoded, or modified during UI iteration.

## Brand Commitments

- **Claude Code Editorial Restraint**: Neutral graphite-and-warm-paper surfaces, 1px hairline separation, zero promotional hero fluff, and disciplined semantic accent colors.
- **Native Provider Character**: Agent badges and character portraits remain recognizable per provider alongside clean operational chrome.

## Evidence on Hand

- Live React/TypeScript workbench implementation under `packages/workbench/src/`.
- Bundled production output under `dist/workbench/`.
- Project architecture and build workflows documented in `README.md` and `AGENTS.md`.
- Automated browser and RPC tests under `tests/`.

## Product Principles

1. **Honest State Over False Reassurance**: Distinguish active, completed, failed, and unconfirmed outcomes cleanly without guessing missing exit codes or rewriting history.
2. **One Control Grammar Across Views**: Form fields, custom dropdowns, buttons, tabs, and list-detail split views share predictable sizing, state indicators, and keyboard affordances.
3. **Calm Information Density**: Expose metadata and actions at the moment they serve the task; push rare technical caveats or diagnostics into progressive disclosures.

## Accessibility & Inclusion

- Meet WCAG AA text contrast (`>= 4.5:1`) for body copy and tertiary metadata labels in both light and dark themes.
- Full keyboard navigation and predictable `Escape` handling across modals, custom select popovers, context menus, and tab bars.
- Status indicators always combine glyph/icon shape cues with semantic color, and respect `prefers-reduced-motion: reduce`.
