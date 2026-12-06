# Local/cloud bridge contract

Crossnode keeps the project, permissions, operation receipts and conversation catalogue at the selected project Host. The Agent can execute on a different SSH node. The remote runtime manages the native Agent and connects its Crossnode MCP tools back to the project Host. Native Agent tools still execute on the Agent node; an SSH bridge does not silently relocate native shell/file operations.

## Independent lifetimes

| Layer | Identity / lifetime | Failure or update behavior |
| --- | --- | --- |
| Node connection | Pinned node identity, execution user and SSH transport | Reconnect under the existing connection policy. A connection failure does not delete native conversation history. |
| Runtime code | Per-file SHA256 plus immutable bundle version | Reuse verified files across chats and Host restarts. Compress and transfer missing files only; verify and atomically publish the new bundle. |
| Resident worker | Conversation, runtime/configuration binding, bundle version and owned process lease | A bundle change replaces only an idle worker. An active turn finishes on its existing worker. |
| Native context | Provider native session ID, runtime directory and compatible account/configuration binding | A new worker resumes the original context. Incompatible account/node changes are not silently treated as equivalent. |
| Turn / operation | Request ID, input digest, per-turn grant and execution receipts | Never replay a possibly published message or operation merely because its reply was lost. |

Closing Crossnode deliberately still closes its owned connections/workers. Applying an update must wait for active work to finish; build and staging operations do not themselves kill the app. Restarting the app preserves persisted conversations and cloud component caches, but does not keep an in-flight model request running through shutdown.

## Delivery and recovery

1. Preparing files and validating authority do not prove message delivery.
2. Atomic inbox publication can become uncertain if its acknowledgement is lost. Do not manufacture a new request ID or automatically resend.
3. `crossnode.command_accepted` confirms that the worker accepted the command. It does **not** confirm the model provider received it.
4. `model_started` is conservative submission evidence. Provider-specific matching native input receipts are stronger evidence; the UI must not promote a worker receipt to provider acknowledgement.
5. A native result and scoped cleanup settle different facts. Preserve both; an incomplete cleanup is not a successful cleanup.
6. On an interrupted turn, retain the original result, native ID, project-operation receipts and unknown outcomes. Explicit continuation checks the old worker has stopped and the original binding is compatible, then sends only the new message in the existing context. Unresolved tool side effects or input delivery require review instead of blind replay.

An auxiliary SFTP channel is not the Agent output channel. Losing SFTP invalidates that file channel and rejects its in-flight file work. A later independent file operation may open a new channel. It neither kills a healthy worker nor retries the failed publication. If the entire SSH/worker stream is lost, the result remains unconfirmed until existing recovery rules can reconcile it. Transparent reattachment to a still-running disconnected worker is not implemented: it would need durable event cursors and a resumable control protocol, rather than just another SSH retry.

## Component preparation

Remote cache contains immutable code only, never prompts, credentials, grants or per-turn files. Missing components are concatenated according to a fixed local manifest, Brotli-compressed with Node's built-in implementation, transferred once, decompressed with an output bound, and checked against their individual hashes. The receiver never extracts archive-supplied paths. Publication happens after every component has passed validation.

Node connection, new conversation creation and opening existing history can prewarm code without launching a CLI or model. Successful preparation is remembered against node binding and bundle content; repeated UI reads do not repeatedly upload or remotely revalidate the same prewarm. Disconnect or changed content invalidates this optimization. Actual new-worker preparation still verifies the remote files.

Real-server measurements are recorded in `.scratch/runtime-preparation-speed-20261103/RESULTS.md`: initial preparation 96.198 s to 19.735 s, 4,889,578 B to 652,350 B; unchanged cache 1.082 s / zero transferred bytes. These are individual component-preparation measurements, not guaranteed end-to-end response times.

## Observability

Persisted `session.activity` and `session.preparation` events distinguish node connection, component preparation, per-turn files, Agent startup, context restore, message submission and model response. Actual acknowledged compressed bytes drive upload percentage. Shared preparation subscriptions are isolated and progress updates are throttled.

Execution details show startup phase durations and cache/process reuse. They read a bounded startup page separately from the recent output tail. Missing records are shown as unknown, not zero; overlapping phase measurements must not be added to produce a fictitious total. Old histories without complete startup events remain readable.

## Acceptance tests

- `remote-runtime-bundles.test.ts`, `runtime-directory-race.test.ts`: cold preparation, compression, same-version and per-file reuse, integrity, concurrent publication and cancellation isolation.
- `runtime-prewarm.test.ts`: unchanged prewarm deduplication, invalidation, and success/failure without affecting active conversations.
- `remote-runtime-preparation.test.ts`, `remote-runtime-files.test.ts`: channel isolation, lazy SFTP reopening and uncertain publication without retry.
- `conversation-runtime-lifecycle.test.ts`: active update finishes naturally on the original process; next turn uses the new runtime with the same native context and one new message.
- `conversation-interruption-recovery.test.ts`, `remote-runtime-recovery.test.ts`: explicit continuation, worker-stop evidence, unresolved effects, identity boundaries and no old-message replay.
- `bridge-startup.test.ts`, `workbench-preparation-activity.test.ts`: phase timing, real transfer progress and missing-evidence behavior.

No model call is required for these tests. Simulated providers verify protocol handling; separately documented cloud probes verify the actual runtime node and transport.
