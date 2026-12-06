# Persistent conversation runtimes

Crossnode keeps one controlled Agent runtime alive for an active ordinary conversation. The first message starts the CLI and creates the native context. Later messages in the same conversation send a new turn to that process and native session instead of starting another CLI.

The process lifetime and permission lifetime are deliberately separate:

- every turn still gets its own grant, execution record, event budget and cancellation signal;
- the turn bridge is frozen to that grant, then drained and revoked before the next turn;
- an idle runtime has no project capability;
- another conversation never shares the runtime or native context;
- changing the effective model, reasoning effort, Agent configuration, executable or native configuration restarts the process and resumes the saved native session;
- cancellation, a protocol failure, an explicitly disconnected node or normal Crossnode shutdown closes the owned process and never replays an uncertain prompt. Unexpected SSH loss on Linux uses the durable observation path below.

The resident runtime has a bounded idle pool. Idle processes are reclaimed oldest first when the pool is full. Native history remains available for an explicit resume after reclamation or a Crossnode restart.

## Linux SSH conversations: reconnect without restarting work (2026-11-08)

Ordinary conversation workers on a Linux node run independently of the SSH
reader. Each worker has an exclusive lease and each accepted command has a
durable claim. An unexpected disconnect replaces the reader and project-tool
tunnel; it does not publish the command again or start another CLI. Explicit
stop still uses the worker's lease and requires owned-process stop evidence.
If delivery cannot be confirmed, the UI retains a pending stop.

The worker persists ordered events before exposing them to the reader. The
coordinator commits each event, its conversation projection and its sequence
and byte cursor together. Reconnect seeks directly to that cursor and streams
only missing events. A Host restart attaches read-only to this existing work;
it cannot restore revoked project authority. Unknown outcomes stay unknown.

The stable cloud tool gate keeps a disconnected local tool call pending. Each
HTTP request retains its original grant and a fixed request identity. The Host
persists the response before replying, so losing the reply retrieves the same
response. A surviving incomplete receipt after a Host crash is reported as
unconfirmed instead of invoking the operation again. Permission and business
errors are returned immediately; they do not enter the network retry loop.

Latency comes from several distinct stages. The normal path reuses the CLI,
SSH pool and file channel, and publishes prepared turn files as one ordered
commit. It adds no retry sleep to healthy requests. File notifications drive
output delivery; there is no polling SSH command for every delta. Two-second
reader heartbeats allow an eight-second silence check to replace an unresponsive
reader without treating model silence as failure. Suspect SSH sockets stop
accepting new work and drain existing channels within the configured pool
ceiling. Recovery may still wait for network reachability or occupied capacity.

Retries start immediately, then use 250 ms, 1 s, 2 s and at most 5 s between
attempts. These are transport retry intervals, not a promise about model reply
time. Cloud processing, account routing and provider limits remain separate
from connection and synchronization latency. MCP progress keeps supported
clients informed during a long tool wait; a client's own waiting policy still
applies.

Local workers, remote Windows workers and team jobs keep their existing
lifecycle. Compaction retains its separate, receipt-verified job path.

### Retained idle workers after a Host restart

A settled turn can still own an idle resident CLI. Before a new ordinary turn
or a compact opens that same runtime directory after restart, the coordinator
checks its latest persisted owner, including settled records. A pending,
cancel-requested, unknown or foreign owner cannot be skipped in favor of an
older completed record.

The remote retirement guard binds the private bootstrap and process identity
to the saved lease and terminal journal cursor. It refuses later commands,
unconfirmed output and changed inbox ownership. Only a confirmed idle instance
receives the lease-bound shutdown request; independent process-absence evidence
is required before recording it as retired. The subsequent turn retains the
native context and sends only the newly accepted message. Healthy in-memory
resident reuse keeps its existing fast path.

Startup inspection failures preserve fixed ownership/recovery error codes.
A nonzero inspection exit is not labelled as an SSH disconnect; raw remote
stderr is not exposed as a user-facing diagnostic.

## Restart recovery and failure diagnostics (2026-10-29)

### Interrupted conversations retain their context (2026-11-02)

An unconfirmed final result does not by itself mean the native context is lost.
Ordinary conversations expose `context_recovery` for infrastructure interruptions.
Reading a conversation neither restarts its Agent nor replays a prompt. On the
next explicit user message, the coordinator verifies the prior worker has stopped,
checks Host operations, approvals, native tool outcomes and input-delivery records,
then records the old turn as interrupted/failed while preserving its original
unknown evidence. The new message resumes the same native session with a fresh
grant; it does not reset context or repeat the interrupted message. Existing
provider/configuration compatibility checks still apply.

Local Windows runtimes record their supervisor's OS process identity before
publishing a command. Recovery distinguishes a still-running instance from PID
reuse, and releases only that stopped runtime's exact DSH lease. Legacy DSH
runtime records are checked against their owned bootstrap, command, home and
process evidence. Unknown operations or a live/unverified worker remain pending
for review; the error explains that the original history is retained.

For remote Linux runtimes, the coordinator first reconnects the original node
and checks its saved identity/runtime binding. A Node 18 helper sent over SSH
stdin verifies the owned bootstrap and checks the execution user's processes,
including orphaned provider children. It returns only the recovery decision;
process arguments and credentials are not returned. A disconnected node or
insufficient process evidence stays pending rather than clearing a live lease.

Queued inputs, old approvals and background continuations are not automatically
reactivated by interruption recovery. A missing native context is still distinct
from a recoverable application interruption.

Validation for this change: 150 targeted tests passed with no skips, including
synthetic provider/SSH recovery, real Windows process ownership, browser rendering,
streaming/table continuation, refresh and raw-copy behavior. Type checking and
the workbench, desktop Host and remote helper builds passed. No real model turn
or user-server recovery was launched for this validation.

DSH's controlled home uses the same lease implementation for ordinary conversation
runtimes and individual Agent jobs. New lease records include a version, the exact
lease token and the execution machine's verified OS boot identity. The adapter can
reclaim a record from a prior boot only after verifying ownership of the controlled
home and proving that the old runtime cannot still belong to this boot. Legacy
plain-token records are supported; recovery also requires their filesystem creation
and modification evidence to predate the verified boot. A timeout or a dead PID
alone never authorizes recovery. Unknown owners and active or unverifiable leases
remain busy. Recovery contenders are serialized and recheck the file identity
before replacing a record. Exact-token release remains compatible with both formats.

Boot evidence is collected on the execution node. Windows uses the OS boot record;
Linux uses its kernel boot identity. Records from other machines and shared storage
cannot authorize automatic reclamation. Missing or unsupported evidence is reported
as an unverified owner. Neither reclamation nor restarting Crossnode resubmits a
previous message; a fresh user message uses its normal independent grant and runtime.

Persistent runtime error events for DSH, Codex and Claude retain their original
outer error code and add `diagnostic_version: 1`, `provider`, `phase`, `reason`, a
fixed readable `message`, and an optional allowlisted `underlying_code`. DSH and
Codex individual-job runners use the same diagnostic mapping. Known occupancy,
missing-program, configuration and permission errors are distinguished from stage
failures. Arbitrary exception text, credentials, prompts and stacks are not exported.
Cancellation and the existing `model_started`/unknown-result boundary are preserved.

The optimization applies to ordinary Agent conversations. Team member jobs continue to use their existing per-job execution lifecycle because each job has separate supervisor authority, responsibilities and evidence. They do not share a native context implicitly.

## Visible startup progress

Conversation activity now distinguishes `queued`, `connecting_node`, `preparing_runtime`,
`starting_cli`, `initializing_agent`, `restoring_session`, `reusing_runtime` and
`submitting_message`. These are observed lifecycle transitions, not estimated progress.
The native adapter reports `waiting_model` after its input acknowledgement; subsequent
thinking, response, tool, approval and completion activity keeps its existing meaning.

Read the current stage and its timestamp from `session.runtime.activity`. Transitions
are durable `session.activity` events available through existing session SSE. Team
supervisor chat items expose optional `activity`, and team roster/presence responses
expose each linked session's current activity. No separate polling endpoint is needed.
Cancellation, approval and terminal state take precedence over stale startup messages.
The frontend displays these stages inline in ordinary and team conversations, and keeps
the member avatar in its starting state until initialization is over.

The persistent worker uses an inbox named with a runtime lease. A replacement worker therefore cannot consume an old worker's command file. Remote runtime files are written with the selected execution-user ownership before the worker can read them. Configuration stamps inspect metadata only; credentials and native session history are never read into the stamp.

Automated coverage uses synthetic CLIs and SDKs. Real DSH, Codex and Claude latency and remote CLI protocol behavior still require a live Agent-node acceptance run. Claude's persistent adapter uses the CLI stream input protocol and requires its per-message replay acknowledgement before accepting a result.
