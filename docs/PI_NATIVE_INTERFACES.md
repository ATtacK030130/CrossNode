# Pi Native Interfaces Archive

> Scope: Phase 1 integration of official Pi Coding Agent (`@earendil-works/pi-coding-agent`) into Crossnode via `--mode rpc`.
> Verification boundary: separates **(A) Upstream official source/docs**, **(B) Local `D:\PiCLI` CLI 1.10.0 live probe**, **(C) Mock RPC unit tests**, and **(D) Items pending live API-key / GUI verification**.

---

## A. Upstream Official Reference (`earendil-works/pi`)

- Package: `@earendil-works/pi-coding-agent` (migrated from `@mariozechner/pi-coding-agent`; `bin.pi = dist/bundle/cli.js`; Node `>=22.19`, native Windows/macOS/Linux).
- Wire protocol: `--mode rpc` over stdio, **strict LF-delimited JSONL** (do NOT use Node `readline` because `U+2028` / `U+2029` split frames). Crossnode reuses `NativeLineBuffer`.
- Native MCP registration (`docs/mcp.md`, "Extensions and SDK"): `pi.registerMcpServer(name, config)` with built-in `builtin:mcp` extension (`-ne -e builtin:mcp -e <managed-bridge.mjs>`), supporting `exposure: 'direct'` and stdio/streamable-http transports.
- Prompt lifecycle:
  - `prompt` response returns `data.disposition`: `'handled' | 'queued' | 'started'`.
  - `'handled'` completes immediately without waiting for `agent_settled`.
  - Normal turns complete on `agent_settled` (`{ type: 'agent_settled', aborted: boolean }`), not `agent_end` (auto-retry / auto-compaction / queued follow-ups may run after `agent_end`).
- Steering & abort:
  - Active turn interjection: `{ type: 'steer', message }`.
  - Clean cancel: `{ type: 'clear_queue' }` followed by `{ type: 'abort' }`.
- Subagents: none. The packaged README states Pi skips sub-agents and leaves them to extensions; Crossnode launches with `--no-extensions --no-builtin-tools`, so extension-provided ones are unavailable too. Swarm coordinators are told to spawn one Pi worker per independent part instead.
- Native task list / checklist tools: none (verified 2026-12-26 against local `@earendil-works/pi-coding-agent@1.10.0` `dist/bundle/cli.js`). Pi only ships core file/shell tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `powershell`, `codemode`) with no built-in todo/checklist tool or RPC plan event; Crossnode intentionally does not fabricate a synthetic checklist tool for Pi.
- Settings persistence boundary (`src/modes/rpc/rpc-mode.ts`, `src/core/agent-session.ts`):
  - `set_model` and `set_thinking_level` do **not** write `settings.json` (`persist` not passed); thinking level may be clamped by the active model, so callers must read back `get_state`.
  - `set_steering_mode`, `set_follow_up_mode`, and `set_auto_compaction` **do** persist to `settings.json` — Crossnode never calls them in RPC sessions.

---

## B. Local Live CLI Verification (`D:\PiCLI\pi.cmd`, v1.10.0)

Verified directly against `@earendil-works/pi-coding-agent@1.10.0` installed under `D:\PiCLI` on Windows (`Node v26.13.1`):

1. **Controlled RPC + Builtin MCP launch**:
   - Flags: `--mode rpc --no-approve --no-extensions -e builtin:mcp -e <temp-bridge-ext.mjs> --no-builtin-tools --tools "mcp__crossnode__*" --session-dir <managed-dir>` (and optional `--agent-dir <dir>`).
   - Confirmed `pi.registerMcpServer('crossnode', { command, args, env, exposure: 'direct' })` connects to stdio MCP server (`initialize` -> `notifications/initialized` -> `tools/list`).
2. **Offline model catalog & hot-switch without config mutation**:
   - `get_available_models` returns 42 OpenAI models when `OPENAI_API_KEY` is provided in an isolated temp `--agent-dir`.
   - `set_model` and `set_thinking_level` succeed and leave `<agent-dir>/settings.json` absent/unmodified.
   - Closing stdin exits cleanly with code `0`.
3. **Empirical isolation finding (`mcp.json`)**:
   - Even with `--tools "mcp__crossnode__*"`, `builtin:mcp` still auto-connects enabled third-party servers defined in `<agent-dir>/mcp.json` (`--tools` filters visibility, not server startup). Users requiring strict zero-external-MCP isolation should configure a dedicated `native_config.agent_dir`.

---

## C. Crossnode Implementation & Test Coverage

| Layer | Files | Key Contracts |
|---|---|---|
| Contracts & Profile | `packages/contracts/src/*`, `packages/agent-host/src/profile.ts` | `'pi'` provider, `native_config: { kind: 'pi', agent_dir?, session_dir? }`, `web_search` locked to `'disabled'`, Pi-only `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR` restriction in `environment_keys` (preserving legacy profiles of other providers), `PI_RATE_LIMITED` in `usage-limit.ts` |
| Agent-Host Runtime | `packages/agent-host/src/pi-{launch,runtime,events,model-catalog,diagnostics}.ts`, `dashboard-pi.ts` | Synchronous `turn_accepted` + single `crossnode/promptAnchor` (emitted only when `disposition === 'started'`, never for `'handled'`/`'queued'`); `fresh_prewarm: false` / `resume_prewarm: false`; exact `<agent-dir>/mcp.json` name-collision check (project `.pi/mcp.json` skipped by `--no-approve`); non-fatal timeouts for `steer`/`get_session_stats`/optional catalog; 7-step gate + fail-closed generated extension; `NativeLineBuffer` framing; `clear_queue` + `abort` back-to-back; `auto_retry_end` error reset; status receipts on `crossnode/pi`: `compaction_started` / `compaction_finished` (from `compaction_start` / `compaction_end`; the dashboard resets only when a result is present), `retry_scheduled` followed by a `runtimeProgress` `api_retry` count, and one `message_usage` per model request; `get_state` readback with strict cold-start model check |
| Silent-Fallback Elimination | `persistent-runner.ts`, `agent-test-runner.ts`, `native-diagnostics-runner.ts`, `agent-account-contracts.ts`, `agent-account.ts`, `quota-reader.ts`, `team-service.ts`, `swarm-controls.ts`, `runtime-recovery-probe.ts` | Explicit dispatch and fail-closed errors — `'pi'` never silently falls through to Claude, DSH, Antigravity, or Team; `readAgentAccount` returns neutral `source: 'unsupported'` |
| Unit & Mock RPC Tests | `tests/pi-runtime.test.ts`, `tests/pi-profile-contracts.test.ts`, `tests/step1-minimax-grok-zcode-gates.test.ts` | Full RPC lifecycle, `disposition: 'handled'` (0 anchors), rejected prompt (0 anchors), same-chunk ACK+`agent_settled` ordering, `auto_retry_end` recovery, `U+2028`/`U+2029` framing, `steer` + delayed `steer` non-fatal timeout (`unknown`/`PI_STEER_TIMEOUT`), `clear_queue`+`abort`, `configureTurn` clamp readback + strict cold-start model check, `compact`, `extension_ui_request`/`extension_ui_response`, actual generated extension execution + fail-closed missing policy, PV-8 `<agent-dir>/mcp.json` collision vs project `.pi/mcp.json`, image RPC payload + sha256 rejection, 7-step gate matrix, Swarm clamp, remote recovery probe, neutral `readAgentAccount`, Team allowlist |

---

## D. Pending Live-Model & GUI Verification

- Real upstream LLM turn streaming + image vision attachment with a live provider API key / OAuth token.
- Real Desktop Workbench UI flow (Profile form `pi_agent_dir`/`pi_session_dir`, official block mark rendering, live Swarm worker turns) after Workbench bundle rebuild.
