# Remote runtime connection and dispatch contract

Updated: 2026-10-29.

This contract applies to remote Claude, Codex and DSH execution. SSH authentication, project-tool connectivity, worker readiness and model completion are different facts. A successful check at one layer must not mark another layer ready or completed.

The October 29 incident exposed a publication race: the coordinator uploaded a command as SSH `root` with mode `0600`, renamed it to a path already watched by a worker running as `dev`, and changed ownership afterward. The worker could observe the published file before it could read it. The original error was then lost behind `INTERNAL_ERROR`. The repair belongs in shared remote dispatch code, rather than a provider-specific retry.

## Required lifecycle evidence

| State or event | What it proves | What it does not prove |
| --- | --- | --- |
| SSH connected | The configured server identity and authentication completed | A project tunnel, MCP server or Agent is usable |
| Tool bridge checked | The round trip reached the expected local project and execution node under the current grant | The Agent CLI started or a model accepted input |
| Runtime prepared | Required code and configuration are installed with the correct ownership and permissions | A running worker has read them |
| Worker ready | This owned worker has started and can listen for a command | The current message was accepted |
| Command publication started | The final publish request may have made the command visible | The worker read it or the model received it |
| Command accepted | The worker parsed and validated this exact message ID | The model received the prompt |
| Provider submission started | The provider adapter crossed the request-submission boundary | The provider completed the reply |
| Provider terminal result | The adapter received a recognizable final outcome for this turn | Project changes passed tests or were accepted by the owner |

Record these stages independently. UI wording and timing must reflect the observed stage. Time spent preparing or uploading the runtime must not be described as model thinking time.

## Publishing files to a running worker

All writes to a live command inbox must use the shared `writeRemoteRuntimeFile` protocol in `packages/coordinator/src/remote-runtime-files.ts`:

1. Serialize publication for the worker's current conversation. Use a unique staging filename in the same owned directory as the final file.
2. Write complete bytes to the staging file with restrictive permissions (`0600`). Do not publish a truncated or partially uploaded file.
3. Finish ownership setup for the configured execution user while the filename is still private staging data. The worker must never need a later `chown` or permission widening to read a published file.
4. Perform the final rename only after preparation succeeds. The callback that marks possible dispatch runs immediately before the publish request, after all pre-publication work.
5. If the transport cannot replace an existing inbox atomically, remove the old inbox before the final rename. An absent inbox is a normal polling state; an incompletely prepared new inbox is not.
6. On failure, clean up only the unique staging file owned by that attempt. Do not delete or overwrite the destination to make an uncertain result look like a clean rejection.

Do not solve an ownership error with world-readable files, a privileged Agent, a polling delay, repeated submission, or a second idempotency key. Those approaches either weaken isolation or leave the race possible.

The helper's non-atomic mode is permitted only for preparation files with no active consumer, or files that are not referenced until preparation resolves. New polling/watch paths must use atomic publication. This requirement applies even when the current implementation happens to run SSH and the worker as the same user.

The resident worker path is shared by all three provider adapters. Provider selection happens inside the worker after the same inbox validation and acceptance boundary; no Claude-only bypass is permitted.

## Failure classification and retry rules

- A failed upload or ownership change before final publication is a preparation failure. The new command has not reached the live inbox.
- A worker's bounded, structured rejection during command read or validation can establish that this command did not reach model execution. Keep the stage, fixed public error code and allowlisted low-level cause.
- Missing acknowledgements after final publication are uncertain. A dropped SSH channel, lost reply, generic worker exit or malformed response does not establish that the model never ran.
- Command acceptance is not model submission. Failure after acceptance must use provider-level evidence to determine whether the model started; it cannot inherit a pre-command `model_started: false` classification.
- Reconnect transport when appropriate, but do not automatically replay a prompt or project operation whose outcome is unknown. Preserve its message ID, idempotency key, runtime identity and evidence.
- When a rejected turn is proven not to have started the model, explicit continuation can follow its recorded same-conversation parent. An old unknown turn is not retroactively made safe merely because the software has been updated.

The worker must not catch execution or cleanup failures in the same branch used for inbox read/parse errors. A false claim that the model never started is worse than an honest unknown result.

## Diagnostic data

Preserve a bounded structured diagnostic with the failure stage and a recognized cause such as `EACCES`, `EPERM`, `EIO`, `INVALID_JSON` or `INVALID_SCHEMA`. Use fixed user-facing descriptions. Do not publish raw exception messages, stacks, prompt text, credentials, authentication files or arbitrary process output in these diagnostics.

Before a valid command ID is available, errors belong to the owned worker instance. The coordinator may associate them with its one pending dispatch only when protocol state makes that association unambiguous. A late error from a prior worker or a different message must not complete the current turn.

Preserve a known worker error through cleanup. Transport closure during intentional cleanup must not replace it with a generic internal error. Conversely, malformed or inconsistent error frames must not be accepted as proof of non-execution.

## Scope, cancellation and cleanup

Each turn retains its own grant and execution record even when it reuses a resident CLI. Idle workers have no continuing authority from the preceding turn. Runtime reuse is conditional on the project, server identity, provider configuration, native context and runtime bundle identity remaining compatible.

Cancel pending preparation without publishing a command. Once publication may have occurred, close and join owned resources before claiming cancellation is confirmed. Never terminate an unrelated process or replay an old inbox during recovery. Remove only the attempt's known temporary resources and credentials.

## Other remote paths audited

The following paths use different readiness boundaries and must preserve them:

| Path | Existing ownership/readiness ordering | Requirement for future changes |
| --- | --- | --- |
| Non-resident remote sessions in `sessions.ts` | Uploads into the execution directory, completes `chown`, then launches the runner; active reuse of the same runtime directory is rejected | Keep the consumer start after preparation. If a live watcher is introduced, move publication to the shared atomic protocol |
| Agent call tests in `agent-connection-tests.ts` | Creates a unique test directory, uploads, changes ownership, then executes as the target user | Never expose an incomplete test command to an already-running consumer |
| Model and quota readers in `remote-model-reader.ts` and `remote-quota-reader.ts` | The execution user writes a unique staging file in its own private cache, validates ownership/mode/hash, then renames before import | Keep code caches content-addressed; do not cache account credentials or grant-bearing inputs |
| Node onboarding in `node-onboarding.ts` | Verifies uploaded bytes and ownership; checks the installed runtime as the target user before publishing the ready marker | A ready marker must never precede target-user readability and runtime checks |
| Managed connection transport and SSH broker | Reads bounded bridge metadata, checks project capability binding and performs a real MCP round trip | Connection health must not be represented as model/session success |
| Legacy frontend deployment | Stages files, assigns and verifies ownership before rename, then checks MCP as the execution user | Keep the post-deployment check and rollback evidence; preserve existing active-session boundaries |

This audit did not identify another instance of the same active-reader permission race in these paths. It is not a claim that all remote I/O or connection failures are impossible.

## Regression requirements

Future changes to this boundary must retain focused checks for:

- A reader observing the destination immediately at rename: bytes, owner and permissions must already be valid.
- Delayed or failed ownership setup: no new command becomes visible and the model is not started.
- Lost publish acknowledgement: preserve uncertainty and do not resubmit automatically.
- Read denial, malformed JSON and invalid schema: retain sanitized causes without running a model or leaking input text.
- Provider failure after command acceptance: do not misclassify it as an inbox rejection.
- Explicit continuation after a confirmed pre-model failure: preserve the known parent context without duplicating the failed prompt.
- Disconnect, cancellation, runtime replacement and stale frames: no cross-turn settlement or capability reuse.

Use synthetic providers for deterministic lifecycle regressions and a controlled real execution-user check for platform permissions. A successful synthetic run does not prove a billed model service is available. Record the exact verification performed in the release report.
