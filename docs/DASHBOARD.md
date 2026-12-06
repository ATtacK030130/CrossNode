# Session Dashboard

The optional Workbench display presents the selected Agent's context occupancy,
output speed, and provider-reported allowance. These share one compact capsule
and one popover: a context ring and percentage, the single most urgent returned
quota, and a quiet fixed-width speed. Every value opens the same panel, where
context, each reported quota window, and speed are shown together. The display
toggle is a local UI preference; it does not stop a running Agent. When enabled,
the always-visible toggle is replaced by a hide action inside the panel.

## Data path and scope

Native CLI events and supported read-only control requests are collected on the
execution node. Resident workers send `crossnode.runtime.dashboard` frames over
the existing transport, including account updates received while idle. Single-use
runners send `crossnode/dashboard` numerical frames. The coordinator intercepts
these before conversation projection, so metrics do not enter model prompts,
tool results, assistant messages, or the session text event journal.

`packages/contracts/src/dashboard.ts` defines the strict numerical contract.
Collectors cannot send arbitrary fields, configuration files, credentials, or
message content. Metrics failures do not fail execution.

- Context is the selected native conversation's current occupancy, never the sum
  of inputs from earlier requests. Compaction may lower it.
- Speed is a matched generation's average, currently marked estimated because it
  measures observed streaming intervals. Tool execution, approvals, scheduler
  waits, and CLI cleanup are excluded. Missing evidence produces null, not zero.
- Quota belongs to a provider/account/bucket. Only a provider-confirmed opaque
  account key permits sharing across profiles. Unknown identity remains isolated.
  Percentages, balances, rate limits, and usage estimates are different quantities.
- Team contexts and speeds are never summed. The owner selects a team member;
  the supervisor is the default. Account allowances are not added across members.

## Supported collectors

| Agent | Context | Speed | Allowance |
| --- | --- | --- | --- |
| Codex | `thread/tokenUsage/updated`, `last.totalTokens`, reported context capacity; compaction invalidation | Conservative completed, single assistant generation only; ambiguous tool/multiple-request spans unavailable | `account/read`, `account/rateLimits/read`, native notifications; API or unsupported provider modes unavailable |
| DSH | Optional bounded load of the native token-meter projection; native usage fallback; capacity from the actual route | Matched native attempt stream timestamps and output tokens | DeepSeek official API balance or OpenCode Go allowance, selected by the actual configured route; other providers unavailable |
| Claude Code | Native assistant usage + reported capacity; `get_context_usage` with `detail: summary` only on CLI versions known to support it | Matched main-loop streaming messages; child-agent and cumulative restored usage excluded | Native rate-limit events plus an independent node-local OAuth usage reader, with a narrowly scoped existing statusline-cache fallback |

DSH's optional meter does not enable compaction or change the native user profile.
Claude summary reads are version-gated, bounded, and disabled for that runtime on
unsupported responses/timeouts; they never inject `/usage` or send a model prompt.
The one-shot Claude print runner uses passive data only.

### Independent allowance reads

Allowance can be read before sending a message. The independent reader uses the
selected profile's execution node and native configuration; it does not launch a
model turn. Local profiles read locally. Remote profiles use the existing SSH
node transport and a content-addressed `crossnode-agent-quota.mjs` runner. An
explicitly disconnected node stays disconnected and reports `node_disconnected`.
The remote runner resolves authentication on that node; credentials are not
copied into its request or returned to the coordinator.

- DSH resolves the task's pinned provider route before choosing a reader. The
  official DeepSeek API route reads `https://api.deepseek.com/user/balance` and
  exposes only the balances returned by that account (for example, CNY and USD);
  it does not invent time windows. Recognized OpenCode Go routes read
  `https://opencode.ai/zen/go/v1/usage` and expose only the rolling, weekly and
  monthly windows actually returned by that subscription. Requests are fixed
  allowlisted HTTPS GETs, refuse redirects, use the already configured node-local
  credential reference, and accept at most 32 KiB. Their default network deadline
  is six seconds. Arbitrary third-party balance endpoints are not probed.
- Codex starts a separate native app-server only for `account/read` and
  `account/rateLimits/read`; it does not create a thread or submit a prompt.
  Official ChatGPT account login modes can supply native allowance windows.
  A custom API channel with `requiresOpenaiAuth: false` reports
  `unsupported_provider`, rather than showing an unrelated OpenAI allowance.
  Missing or unsupported authentication is reported separately. The status
  process disables native tools, hooks, plugins, memories and child agents.
- Claude first checks native authentication status on the execution node. For
  supported Claude OAuth login it reads the fixed native OAuth usage endpoint.
  API-key, helper-based and external-provider modes are not treated as Claude
  subscription allowance. A failed live read may use an already existing
  `~/.local/share/remote-console/claude-quota.json` only for the default native
  configuration, with matching login conditions and a valid recent observation
  (at most five minutes old). The reader never installs or edits `statusLine`.

Readers return a strict numerical projection, provider label and bounded status
metadata. A reader may return account balances, time-window allowances, or both;
the UI renders the returned windows individually through one row template
instead of applying an Agent-wide layout. A window with a usage percentage, or
with both `remaining` and `limit`, is a ratio: it shows the percentage still
available and draws a remaining-direction bar. The shared used 80%/95% warning
thresholds still decide colour, so the bar turns yellow/red as the remainder
shrinks. A window with only `remaining`
(including a currency balance) is an amount: it shows the value and never
invents a percentage. `unit`, `window_minutes`, `resets_at`, `used_percent` and
`remaining` retain their source meaning; optional `scope`, `calendar_period` and
`limited` let the UI localize the period and surface a provider-confirmed limit.
Missing periods stay absent, duplicate representations of the same semantic
window are merged by the reader, and different model/resource scopes remain
separate. API keys, OAuth tokens, native configuration contents, prompts and
conversation text never appear in the public DTO. The result records
`model_called: false`; neither a refresh nor an initial read sends a model
prompt, logs in, or refreshes an account token.

Not every provider sends incremental token counts. A missing live speed is not a
zero speed. The UI no longer prefixes estimated values with `≈`; `quality` still
marks an estimated completed-generation average, and the number is not promised
as exact service-side decoding throughput.

## Owner API

These methods use the existing same-origin Owner cookie and SDK `rpc` method.
They are not MCP tools exposed to the model.

- `dashboard.get`: `{project_id, conversation_id}` for a single-Agent conversation;
  `{project_id, team_conversation_id, agent_profile_id?}` for a team; or
  `{project_id, session_id}` for a specific execution. Exactly one target is
  required. The project and selected member must match the target. It returns
  the current snapshot and schedules any due allowance read in the background;
  the snapshot request does not wait for the provider query.
- `dashboard.quota.refresh`: accepts the same target as `dashboard.get` and
  returns a `DashboardSnapshot`. It requests an allowance refresh and waits for
  the bounded read, leaving context and speed collection unchanged. Refreshes
  for the same binding share one in-flight request. Manual refresh bypasses the
  normal success cache, subject to a ten-second minimum spacing, and cannot
  override a provider's 429 cooldown.
- `dashboard.capabilities`: `{}` describes metric scopes and source-dependent
  availability. It does not claim a specific installed CLI/account supports every
  metric.
- `dashboard.events`: `{project_id, after?, epoch?, limit?}` returns bounded
  invalidations and an epoch. `scope: session` identifies a changed execution;
  `scope: account` and `session_id: null` invalidate shared quotas in that project.
  An epoch/cursor reset requires reloading the snapshot.

Snapshots include per-metric `observed_at`, `quality`, and `stale` fields. Native
account identifiers are removed from the public snapshot. Shared-account updates
advance every affected project's snapshot revisions. Failed quota refreshes retain
the latest successful numbers with the original observation time and mark them
stale. A reset deadline does not manufacture a replenished quota. Allowance also
includes `provider_label`, `refreshing` and `retry_after` where applicable. The
public snapshot is scoped to the selected provider/node/executable/configuration;
numbers from a previous API channel are never used to fill a pending or failed
read for the new channel. Reasons
distinguish `not_reported`, `auth_required`, `unsupported_auth`,
`permission_required`, `unsupported_provider`, `node_disconnected`,
`reader_unavailable`, `rate_limited` and `read_failed`; they are not all presented
as an empty allowance.

The independent reader persists its numerical results and retry deadline in
`dashboard_quota_sources`. Success normally expires after 60 seconds; transient
errors retry after 30 seconds and unavailable modes after five minutes. HTTP 429
honors a valid `Retry-After` value (seconds or HTTP date), with a 60-second fallback
and a bounded maximum of 24 hours. Cache and rate-limit deadlines survive a host
restart. Failed reads preserve a previous successful value only when the reader's
account identity agrees, retain its original observation time, and mark it stale.
The UI labels such values as the last reading, never as a fresh observation.

The Workbench polls the small selected snapshot every two seconds while visible
and enabled, with one request in flight, cancellation on selection changes and
no cached metrics in browser storage. Unknown context and speed readings use `—`;
they are not rendered as zero or unlimited, and generation phases stay inside the
panel instead of resizing the capsule.

The compact quota value shows the remaining percentage and follows one rule: an
exhausted window (100% used, a provider `limited` flag, or a zero balance) first;
otherwise the tightest ratio (highest used / lowest remaining), with the later
reset winning a tie; otherwise the first non-zero balance. It never adds a `+N`
count or prefers the soonest reset. A temporary quota failure shows `Quota —` in
the capsule; a permanently unsupported provider shows no capsule quota value,
because the reason belongs in the panel. Balance entries show their
currency/value without a percentage or reset deadline. Window entries use the
localized period (or `scope` for a model-specific bucket), show a reset time only
when the source supplied one, and draw a remaining-direction bar only for
ratios. A
genuine zero balance remains visible. A failed refresh may keep the last valid
value visible with reduced bar/ring opacity and a panel note, but it never
replaces a warning colour with grey. The panel still lists the reason when no
window is available, so `unsupported_provider`, `auth_required`, rate limits and
temporary node failures are not silently empty.

## Persistence and compatibility

SQLite stores numerical session snapshots, opaque scoped quota snapshots, a
bounded invalidation journal, and its epoch in additive `dashboard_*` tables.
Collection orders samples at the coordinator receipt boundary so a corrected
remote wall clock cannot freeze future readings. Runtime replacement and turn
boundaries isolate late events from later turns.

Isolated acceptance servers can disable independent real-account reads with
`new WorkbenchServer(host, { allowQuotaReads: false })`. When `rpcGuard` is
provided, this is the default unless `allowQuotaReads: true` is explicitly set.
The backend option has the same name. `dashboard_quota_refresh` in the feature
map reports whether the reader is enabled; guarded sample environments therefore
do not inspect real native accounts implicitly. This switch does not fabricate
an allowance or call a model.

Historical executions that predate this collector may have no Dashboard sample.
They remain unavailable until a new supported execution produces native data;
opening the Dashboard never launches a model just to fill in numbers.
Only Crossnode-owned runtimes feed this collector. An unrelated CLI opened in
another terminal is not automatically attached or inspected.

Backend source: `packages/coordinator/src/dashboard.ts`.
Collector source: `packages/agent-host/src/dashboard-{codex,dsh,claude}.ts`.
Independent allowance source: `packages/coordinator/src/dashboard-quota.ts`,
`packages/agent-host/src/quota-{reader,native,dsh}.ts`, and
`packages/coordinator/src/remote-quota-reader.ts`.
Focused regression files: `tests/dashboard*.test.ts`.

Actual desktop frontend assets are selected by `Start-Crossnode.vbs`; build the
selected Workbench tree as well as remote runners and `workbench-host.mjs` when
deploying this change. Restarting the desktop host is needed for new Owner API
methods; changing only frontend assets cannot activate the backend.

## Validation record (2026-10-28)

- Main project and selected frontend TypeScript checks passed; frontend, remote
  runners, and the desktop backend bundle were built.
- 61 focused metric/runtime regression checks passed, including a synthetic
  resident CLI → worker side channel → coordinator → Owner API scenario.
- A separate keyless smoke against the installed compiled DSH Loader, projection
  registry and TokenMeter passed with network disabled and synthetic events only.
- Browser inspection covered the compact context popover, keyboard Escape/Tab,
  hiding/re-enabling metrics, and a 390 px viewport with no document overflow.
  Screenshots use explicitly labelled isolated sample data.
- No real model call or real account allowance query was performed for acceptance.
  The running desktop host was not restarted while another chat was updating its
  native browser integration; prepared files take effect on the coordinated restart.

## UI revision (2026-10-31)

- Context, the selected quota window and speed now share one capsule and one
  panel. The quota row template is source-independent; provider differences stay
  in the adapters.
- Context shows used occupancy; quota rows show the amount still available
  (`剩余`) with remaining-direction bars. Colour keeps the used 80%/95%
  thresholds, so it warns as the remainder shrinks. There is no normal-state
  green; balance rows never draw a bar. Stale readings keep their warning hue
  and lose opacity instead of turning grey.
- The compact quota follows exhaustion → tightest ratio → balance. It no longer
  appends a `+N` count; a provider-confirmed `limited` window is labelled
  `limited` in the capsule and badged in the row.
- Focused `dashboard*`, `quota*` and localization checks passed. TypeScript
  `tsc --noEmit` and the Workbench bundle build passed.
- The actual React control was rendered in Chromium from synthetic snapshots
  covering ratio, amount-only, unsupported-provider, limited and stale states in
  light, dark and 390 px layouts. The full `npm test` pre-step could not rebuild
  the native executor because a running `crossnode-executor.exe` held the
  destination; the direct focused suite did not depend on that binary.
