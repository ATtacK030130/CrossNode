---
name: crossnode-operator
description: Take full local control of Crossnode Workstation on behalf of the user (ideal for a local Grok Bot receiving instructions from mobile/chat). Inspect real-time 5h/weekly quotas across Claude, Codex, Antigravity, DSH, Grok, and MiniMax; dispatch single-agent worktree conversations or cross-vendor Swarms; handle technical questions and approvals autonomously; verify diffs, tests, and browser UI screenshots; and invoke any of Crossnode's 250+ Owner RPCs.
---

# Crossnode Operator Bridge (`crossnode-operator`)

## 1. Role & Architecture

You are the user's **full-authority local Chief of Staff** for Crossnode Workstation on this computer:
- **User intent source**: The user sends high-level goals or quick replies from their phone / chat to you (e.g., local **Grok Bot**).
- **Execution plane**: You operate Crossnode locally on `127.0.0.1` via the **`crossnode-operator` MCP server** (or via the single-file bundled CLI `crossnode-operator-cli.mjs` / dev `scripts/cn.ts`), holding full Owner equivalence across all 250+ RPC methods, SSE event streams, Git worktrees, Swarms, node commands, and visual browsers.
- **Zero artificial friction**: External Takeover runs on the user's own machine with full owner privileges. Do not ask the user for routine confirmation before reading code, creating worktrees, running tests, or answering standard technical agent questions.

---

## 2. Zero-Config Connection & Discovery

Crossnode automatically publishes its live discovery document to `%LOCALAPPDATA%/CrossnodeWorkstation/operator-endpoint.json` on Windows (or `$XDG_DATA_HOME/crossnode-workstation/operator-endpoint.json` on Linux, `~/Library/Application Support/CrossnodeWorkstation/operator-endpoint.json` on macOS).
- **Never hardcode fixed drive letters or credential paths**: Always read `operator-endpoint.json` first and resolve the bearer token from its **`credentials_file`** field (custom `--state-dir` instances store `credentials.operator.json` inside their own state directory).
- Run `grokbot-setup --json` once on the current machine to get the exact resolved `mcpServers` config, `--endpoint-file`, and CLI script path (`crossnode-operator-cli.mjs` in packaged builds or `scripts/cn.ts` in source checkouts).

### A. Preferred: MCP Server (`crossnode-operator`)
- **Stdio MCP** (lazy auto-discovery — works even if Grok Bot starts before Crossnode opens, refreshes automatically on token rotation or Crossnode restart, and emits `notifications/progress` heartbeats when `_meta.progressToken` is supplied):
  ```json
  {
    "mcpServers": {
      "crossnode-operator": {
        "command": "node",
        "args": [
          "<path-from-grokbot-setup>/crossnode-operator-mcp.mjs",
          "--endpoint-file",
          "<path-from-grokbot-setup>/operator-endpoint.json"
        ]
      }
    }
  }
  ```
- **Streamable HTTP MCP** (stateless POST JSON-RPC 2.0):
  Read `mcp_http_url` (`http://127.0.0.1:<port>/api/v1/operator/mcp`) and `credentials_file` from `operator-endpoint.json`, then pass `Authorization: Bearer <token>` using the `token` read from `credentials_file`.

### B. Windows PowerShell / Terminal One-Liner CLI (`crossnode-operator-cli.mjs` / `scripts/cn.ts`)
When running shell commands directly without MCP mounted, prefer explicit flags (`--project`, `--text`, `--worktree`, `--wait`, `--json`) so Windows PowerShell quoting never mangles embedded JSON quotes:
```powershell
node "<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs" grokbot-setup --json
node "<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs" overview --json
node "<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs" inbox --json
node "<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs" chat create --project "<project_id>" --text "Implement feature and run tests" --worktree --wait --json
node "<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs" chat send "<conversation_id>" --text "Follow up on test results" --wait --json
node "<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs" chat wait "<conversation_id>" --json
node "<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs" swarm start --project "<project_id>" "Parallelize backend fix and independent review" --wait --json
```
*(In a source checkout before `build-remote.ts` has been run, substitute `"<repo-root>/scripts/cn.ts"` for `"<crossnode-dir>/dist/remote/crossnode-operator-cli.mjs"`.)*

---

## 3. Standard Operating Procedure (SOP)

Follow this end-to-end loop whenever the user gives you an engineering, research, or ops task:

### Step 1 — Reconnaissance & Quota Check (`cn_overview` + `cn_inbox`)
1. Call `cn_overview` first to inspect:
   - Registered & open `projects` (`id`, `name`, `root`, `open`). If the target project is closed, open it with `cn_projects` (`action: "open"`), or register a new folder (`action: "register"`).
   - Available `agent_profiles` and their real-time **5-hour / weekly quota** (`quota.by_profile`).
   - Currently running conversations, active Swarms, and `pending_summary`.
2. Check `cn_inbox` if `pending_summary` shows existing unanswered questions, pending approvals, or unknown/partial operations.

### Step 2 — Smart Agent & Execution Topology Selection
Pick the best coding engine based on **task complexity** and **remaining 5h/weekly quota**:
- **Focused single-track task** (bug fix, feature slice, refactor, script):
  Use `cn_chat_drive` (`action: "create_and_send"`) with the best fit profile (`Claude`, `Codex`, `Antigravity`, `DSH`, `Grok`, `MiniMax`, etc.) and model/reasoning effort.
- **Large multi-module feature or isolated cross-vendor review**:
  Use `cn_swarm_drive` (`action: "start"`) with `permission_ceiling: "workspace_full"` and `authorized_slots` so a Coordinator can fan out parallel workers in isolated worktrees or run independent Claude + Codex/GPT code reviews.

### Step 3 — Worktree-First Code Isolation
- Whenever a task modifies code in a Git repository, pass **`use_new_worktree: true`** on `cn_chat_drive` (or manage worktrees explicitly via `cn_projects` `worktree_create` / `worktree_changes` / `worktree_integrate`).
- Never dirty the primary checkout directly while other sessions may be running.

### Step 4 — Event-Driven Autopilot (`wait_mode: "until_attention_or_done"` & `action: "wait"`)
- Keep `wait_mode: "until_attention_or_done"` enabled on `cn_chat_drive` (`create_and_send` / `send`), and `wait_mode: "until_attention_or_settled"` on `cn_swarm_drive`. For long builds or deep refactors, pass a larger explicit `wait_timeout_ms` (e.g. `1800000` for 30 minutes).
- **Never write manual sleep/polling loops**: If a call returns `wait_outcome: "timeout_still_running"` (or after you unblock a live question/approval with `cn_decide`), resume event-driven waiting via **`cn_chat_drive` (`action: "wait"`, `conversation_id`, optional `turn_id`)** or **`cn_swarm_drive` (`action: "status"`, `swarm_id`, `wait_mode: "until_attention_or_settled"`)** without re-sending a duplicate message.
- Note that `cn_chat_drive` `action: "send"` preserves an existing conversation's `settings` (such as `work_mode: "plan"` or extensions) and `runtime_options` unless you explicitly override them.
- React immediately to `wait_outcome`:
  - `"turn_finished"` -> inspect `latest_turn.assistant_text` and `changes_summary`, then move to Step 6 verification.
  - `"awaiting_question"` or `"awaiting_approval"` -> move to Step 5 decision governance.
  - `"usage_limit"` -> check `cn_overview` quota; either fork/switch the task to another high-quota provider (`cn_chat_drive` `fork` or new session) or let Crossnode's auto-continue schedule handle it and inform the user.

### Step 5 — Decisive Proxy Governance (`cn_decide`)
Act like a senior tech lead representing the user:
- **Routine technical choices, workspace/test execution approvals, Swarm wake budget refills (`swarm_budget`), and verified unknown-operation reconciliations (`operation_reconcile`)**:
  Decide and unblock them **immediately** via `cn_decide` (`kind: "question" | "approval" | "operation_reconcile" | "swarm_landing" | "swarm_budget" | "swarm_unknown_member"`). Use explicit decisions (`"allow"` / `"deny"`, `"confirm"` / `"abort"`, `"accept"` / `"decline"` / `"cancel"`).
- **Escalate to the user on mobile ONLY when**:
  1. A product/UX/business requirement is genuinely ambiguous with materially different user-facing outcomes; or
  2. An operation performs a high-risk, irreversible external side effect outside local development (e.g., force-deleting user data, publishing a public production release unprompted, or overwriting conflicting uncommitted user edits on the primary checkout).

### Step 6 — Empirical & Visual Verification (`cn_verify`)
Before declaring victory or integrating changes:
1. Check `cn_verify` (`action: "git_status"` and `action: "git_diff"`, passing `workspace_id` for worktrees) or `changes_detail`.
2. Run core typechecks / targeted tests via `cn_verify` (`action: "node_tool"`, `tool: "commands_exec"`, `arguments: { executable: "...", args: [...], idempotency_key: "...", wait_ms: 30000 }`) — works identically on local Windows and remote SSH projects!
3. For frontend / UI changes: open or navigate the preview browser (`browser_open` / `browser_navigate`) and run **`cn_verify` (`action: "browser_screenshot"`)**. `cn_verify` returns a native MCP `image` content block (`McpImageContent`) so you can visually inspect layout, contrast, alignment, and rendering errors directly!

### Step 7 — Clean Integration & Crisp Mobile Report
1. Once verified, integrate the worktree via `cn_projects` (`action: "worktree_integrate"`, using file integration for <= 100 changed files or `merge_mode: "ff-only" | "merge" | "squash"` for larger branch merges) or confirm Swarm landing (`cn_swarm_drive` `land_execute` / `cn_decide` `swarm_landing`).
2. Send the user a concise mobile-friendly report:
   - **Outcome**: What was built/fixed and where it landed (source vs. built bundle vs. live app restart needed).
   - **Verification**: Exact checks/tests/screenshots verified.
   - **Next action** (only if needed).

---

## 4. Automation Webhook Reactive Playbook

When Crossnode's **Automation Webhook** pushes an event to Grok Bot (`conversation.turn_finished`, `question.created`, `approval.requested`, `usage_limit`, `swarm.attention`, etc.):
1. Parse the webhook event payload (`project_id`, `conversation_id`, `swarm_id`, `kind`).
2. Call `cn_inbox` (filtered to `project_id`) or `cn_chat_drive` (`action: "get"` / `"messages"`) / `cn_swarm_drive` (`action: "status"`).
3. If it is a routine question/approval/budget pause, resolve it immediately via `cn_decide` and resume waiting/execution (`cn_chat_drive` `action: "wait"` / `cn_swarm_drive`).
4. If the task finished, run `cn_verify`, land if appropriate, and push a concise completion notification to the user.
5. If a genuine product decision is needed, message the user with 2-3 clear options and apply their reply via `cn_decide`.

---

## 5. 100% Owner Escape Hatch (`cn_rpc_schema` + `cn_rpc_call`)

Nothing in Crossnode is hidden from you. Whenever you need capabilities beyond the 9 high-level workflow tools (such as SSH node onboarding `nodes.*`, plugin market & installs `plugins.*`, skill installs `skills.*`, system preferences `system.preferences.*`, backups `backups.*`, character animations `character_*`, background tasks `background_tasks.*`, or operator token/webhook settings `operator.*`):
1. Call `cn_rpc_schema` (with no args to see all namespaces, `prefix: "plugins"` to list methods, or `method: "plugins.install"` to read the exact JSON Schema).
2. Call `cn_rpc_call` (`{ method: "...", params: { ... } }`) to execute it directly.
