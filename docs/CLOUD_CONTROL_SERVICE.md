# Cloud control service

Crossnode's Linux durable conversation transport can use a per-execution-user
control service. The service replaces repeated SSH execution channels for
preparation and observation. It does not replace the per-conversation worker,
Claude's native session, the local Host, or the operation ledger.

## Ownership and entry

SSH login and execution identities are distinct. A root login may prepare the
exact Crossnode-owned directory while the controller, configured Node runtime,
Claude process and component verification run as the selected execution user.
The installation root may belong to root or the execution UID, must be a real
canonical directory, and must not be writable by group or others. It is not the
private runtime directory. A new Linux session uses
`<remote_root>/runtime-<execution_user>/session-...`; this private namespace is
prepared once with the execution UID/GID and mode 0700. Existing private
directories owned by that UID retain historical group metadata.

Administrator directory preparation uses fixed system tools and held directory
descriptors. It never executes a user-writable configured Node binary as root,
recursively changes ownership, or takes over an existing incorrectly owned
directory. The execution account then proves its UID, GID, HOME and file
create/rename/read/delete access. Component-cache directory creation uses the
same privilege boundary; cache preparation, unpacking and hashing run after
switching to the execution user.

Guided registration, installation reuse, updates and registration commit use
the same preparation entry. A production read-only controller hello must pass
before guided onboarding publishes readiness. SSH connection state and runtime
readiness are reported separately. Background prewarming also verifies the
actual production root and controller UID, without starting a Claude session.

Saved session directories are retained exactly. A resume keeps its original
worker directory and native context rather than moving into the new namespace;
read-only recovery does not require creating that namespace. A controller
upgrade may select a new observation script without rewriting the saved worker,
lease, node binding, cursor or grants. Existing noncanonical POSIX root spellings
and Windows nodes retain their legacy paths. `remote_root` and its persisted
configuration hash are not changed by this layout preparation.

`crossnode-control-service.mjs --connect <root> <version> <binding>` runs through
the existing pinned SSH connection as the selected execution user. It connects
to, or starts, the matching detached `--serve` process. There is no public TCP
listener. The Unix socket and owner record live in a private, UID-owned directory
under the remote temporary directory.

Service identity includes the normalized root, controller file SHA-256, node
runtime binding, actual Node executable/version, and a stable environment digest.
Only the environment digest is persisted. Connection-specific SSH noise and
PAM's per-login `XDG_SESSION_ID` are excluded; credential endpoints such as
`SSH_AUTH_SOCK` remain significant.
`hello` is checked before mutating requests. A changed configuration can select
a new control service without terminating workers owned by an older service.
The single-file proxy initializes only identity and socket/bootstrap helpers;
runtime schemas and service handlers initialize only in `--serve`. Both entry
modes still verify the complete controller file hash before connecting or serving.
The daemon confirms initialization to its launcher over a private parent/child
IPC channel only after listening and publishing ownership. It then detaches the
IPC channel. Fixed, bounded startup diagnostics preserve known permission,
directory and identity errors; arbitrary stderr is not shown as a trusted error.
Startup failure does not become evidence that an existing worker stopped.

The complete exclusive owner record is published before listening. Failed
startup closes any listener and removes only that attempt's ownership record.
A crash during owner publication can recover only the exact temporary hard link
whose inode, UID, epoch and stopped process identity all match; arbitrary
multiply linked records and ownerless sockets are not silently trusted.

The control process keeps its own working directory outside every conversation
directory. Process-stop verification must not confuse a shared daemon with a
conversation worker. A service with no connections or pending work exits after
five idle minutes; that does not stop any conversation worker.

## Fixed protocol

Frames have two unsigned 32-bit big-endian lengths, JSON metadata, then optional
raw bytes. Metadata is bounded to 64 KiB, and payloads to the existing durable
frame limit plus framing allowance. Large commands use 64 KiB raw chunks, or 256 KiB when the current service advertises `stage_chunk_256k`.

Only fixed methods are supported: `hello`, `inspect`, `start`, `start_checked`, `attach`,
`verify_bundle`, `unsubscribe`, `stage`, `commit`, `publish_turn`, `discard`, `request_stop`, `owner`, `write`,
and `remove`. There is no caller-supplied program or generic shell execution RPC.
`write` is restricted to the existing lease-bound runtime control inbox.

The client shares connection establishment, but never automatically resends an
RPC after a missing response. A staged command is bound to its original proxy
connection; commit cannot silently reconnect with a stage ID from a lost
connection. A provably unsent commit is a preparation failure, not a task waiting
indefinitely for a result that cannot exist. Cancelling one request or subscription leaves
other conversations on the connection intact. Transport inactivity is measured
at the raw-byte level so a large, partially received event is not mistaken for
a dead connection.
An internal handshake deadline is reported as a transport disconnection rather
than user cancellation, allowing the existing observer to reconnect. Explicit
caller cancellation remains distinct; neither case resubmits a worker start or
model command.

## Subsequent conversations on the same server

Component preparation can use `verify_bundle` on an already connected,
identity-checked controller advertising that capability. It does not open a
proxy just to attempt this optimization. The RPC accepts only the four fixed
component names and bounded local SHA-256/size manifests, and only the root or
known version/repair directory shapes below `runtime-bundles`. It checks path
ancestors, ownership, permissions and file identity, and hashes complete bounded
contents on every request. There is no time-based integrity cache. Concurrent
callers still share the existing verification flight with independent cancellation.

An unavailable controller retains the original SSH verification path. A
definitive controller miss goes directly to repair instead of repeating the
weaker legacy locate check. An existing rejected destination is preserved and
the replacement is published separately; before execution the result must pass
the controller's same stronger verification. If that confirmation is unavailable
or rejected, preparation fails rather than silently downgrading validation.

Controlled conversations share a tool forward only within the same local Nodes
instance, node configuration identity, project ID, and local Host port. Opening
is shared; cancelling or closing one conversation releases only its reference.
The last reference closes the route. Unexpected SSH loss retires that generation
and notifies its borrowers; their existing reconnect loops acquire one new
shared route. Late callbacks or releases cannot close the replacement route.
Different projects and Hosts keep independent forwards. Worker processes,
native contexts, per-turn tokens/grants, endpoint files, subscriptions and
durable cursors remain independent. Read-only recovery still grants no tool
endpoint. The Host authenticates every tool request at the shared entry point.

## Submission and recovery

1. On a service advertising `start_checked`, inspect and start a fresh runtime
   under one service lock and one RPC. If an earlier bootstrap exists, return
   its hash without replacing it; the Host must obtain the existing independent
   process-stop proof before calling `start`. Older services retain the separate
   `inspect`/`start` sequence. An unknown response never triggers a fallback start.
2. Publish the private bootstrap and start with the existing exclusive launch
   claim. A missing launch response permits observation or explicit stopping,
   never a second launch of that lease.
3. Attach the tool endpoint and journal cursor. Read-only restart recovery omits
   the endpoint and cannot refresh tool authority. Attachment confirmation is
   processed before buffered output is exposed.
4. Stage the token, bridge config, MCP config and command. Staging is serialized
   per runtime across clients. It does not admit model work.
5. After the local preparation and authority callbacks succeed, commit the
   stage. The bootstrap is rechecked, side files are renamed first, and the
   command is renamed last. The existing worker command claim prevents replay.
6. A lost commit reply remains publication-unknown. The coordinator observes
   the original journal; it does not restage or resend the message.

A peer advertising `publish_turn` can replace steps 4–5 for ordinary messages
whose four raw files total at most 256 KiB. The client verifies authority and
cancellation immediately before sending the complete frame on the negotiated
channel. From this point publication is possible. The service holds the same
directory lock through staging, sync and commit. A stop during sync can fence
the final rename. Losing the reply channel during sync does not revoke an
already admitted command. The client must never retry a missing or malformed
receipt through the two-step path. Larger inputs, control operations, forks and
legacy peers retain the staging protocol.

The controlled path creates and validates its private runtime directory as the
execution user, so it does not also run a separate SSH mkdir/chown command.
Legacy transport retains its original directory preparation.

When replacing a confirmed stopped worker in the same directory, `start`
rechecks the exact old owner bytes after the process-stop scan and records their
hash in the existing exclusive launch claim. Before the first new journal frame,
the observer can wait for this exact predecessor to be replaced by the new owner;
it neither removes the old record nor treats it as the new worker's output.
Missing claims, changed hashes, changed bootstrap leases, and owner changes after
the first frame still fail. This initial handoff is limited to 15 seconds of the
observer's monotonic time; expiry reports `RUNTIME_READY_TIMEOUT` and leaves
ownership evidence for the existing stop/recovery path. It is not a timeout on
an active model response or a general limit on disconnection recovery.

The local event, projection and cursor transaction is unchanged. The cursor
advances only after the consumer commits the event. Failed projection,
cancellation, or a completed subscription fences later frames in the same
network packet. Explicit stopping publishes the original lease request and
retains independent owner/process confirmation. If stopping remains unconfirmed,
the retained transport stays retryable after the node is explicitly reconnected;
a manual node disconnect still prevents automatic reconnection.

A proxy disconnect removes only its subscriptions and uncommitted stages.
A daemon restart reconstructs observation from existing bootstraps and journals;
it does not restart workers or issue model messages. Control-service PID changes
are not evidence that a worker stopped.

## Versions and old sessions

New deployment bundles include the control service alongside the original three
worker/MCP/fork components. Old three-file bundles remain supported. Worker
runtime identity still hashes only those original three components; controller
identity is separate, so a controller-only update does not invalidate a healthy
Claude process. Background deployment includes both identities.

Durable records optionally carry `control_script` and `control_version`. Existing
records without them continue through the legacy transport, without migration
or bootstrap rewriting. Existing supported POSIX spellings containing `//` or
`/./` also retain the legacy path, because their literal bootstrap paths are part
of the saved identity. Windows remote and local execution paths are unchanged.

## Verification

Scoped timing callbacks separate proxy-channel opening, hello, inspect,
start/start_checked, attach, stage, commit and publish_turn. Each RPC reports client elapsed
time, optional server handler time, and optional server queue time. Old services
without timing metadata remain compatible; timing listeners cannot alter request
outcomes. `connect` is an aggregate and overlaps proxy/hello measurements. Client
time minus handler/queue time also includes process startup and scheduling, so
that difference is not a measurement of physical network latency.

The relevant suites include `remote-control-client`, `remote-control-server`,
`remote-controlled-runtime`, `remote-control-slow-frame`,
`durable-runtime-observer`, `backend-durable-turns`, `session-durable-turns`,
`durable-tool-transport`, `runtime-bridge-gate`, and bundle/prewarm tests.
Real-server before/after evidence for this implementation is recorded separately
in `.scratch/cloud-control-20261109/`; synthetic CLI timings must not be described
as real-model response-time acceptance.
The subsequent measured round-trip optimization and same-directory handoff
acceptance are in `.scratch/control-roundtrip-20261109/`.
Same-server A/B/C startup, shared-forward recovery, and Linux verification
evidence are in `.scratch/multi-session-startup-20261109/`.
Root-login/dev-execution compatibility and production-root acceptance evidence
are in `.scratch/root-dev-compat-20261109/`.
