# Conversation startup and execution policy — 2026-10-30

Remote conversations now share immutable runtime code by node identity and content hash. The three runner/MCP/fork components are verified on the server and reused when available. Otherwise they are uploaded through a bounded pipeline into a private staging directory, checked as the configured execution user, and published as a versioned directory. No conversation prompts, tokens or per-turn settings enter this shared cache.

Node connection, empty conversation creation and opening existing history trigger background code preparation when the node is already connected. Successful prewarming is reused until the node binding, bundle version or connection changes. Prewarming does not launch a model, issue a grant or start an Agent CLI. It is cancelled during node/backend shutdown. Simultaneous requests share preparation; cancellation by one waiter does not cancel other waiters. See [the local/cloud bridge contract](LOCAL_CLOUD_BRIDGE.md) for lifecycle, receipt and recovery guarantees.

Each resident remote worker keeps one SFTP subsystem. Per-turn token, bridge and MCP files are prepared concurrently. All three must succeed before the atomic command inbox is published; ownership is set before publication. Per-turn grants stay independent. Unconfirmed publication must never be automatically replayed.

## Frontend event contract

Existing session event stream adds `session.preparation` records with `{stage, elapsed_ms}`:

| stage | Suggested Chinese label | English label | elapsed_ms |
| --- | --- | --- | --- |
| checking_components | 检查运行组件 | Checking runtime components | 0 at start |
| uploading_components | 上传更新组件 | Uploading updated components | Elapsed preparation time; includes acknowledged transferred_bytes and total_bytes |
| verifying_components | 校验并启用组件 | Verifying and activating components | Elapsed preparation time |
| components_reused | 已复用运行组件 | Runtime components reused | Component preparation duration |
| components_uploaded | 运行组件已就绪 | Runtime components ready | Component preparation duration |
| preparing_turn_files | 准备本轮授权 | Preparing turn authorization | 0 at start |
| turn_files_ready | 本轮授权已就绪 | Turn authorization ready | Turn-file preparation duration |

Native existing `session.activity` phases (`starting_cli`, `initializing_agent`, `submitting_message`) continue after dispatch. The frontend distinguishes component preparation from actual turn authorization and shows acknowledged transfer progress. Execution details summarize recorded startup durations, reading initial events independently from the recent output tail. Neither preparation nor a worker command receipt proves model-provider delivery.

Ordinary Claude launches no longer inject `--max-turns`, even when an old profile contains `max_turns`. Codex and DSH do not receive such a default cap either. New adapters must follow docs/AGENT_EXECUTION_TURNS.md. Legacy profile fields remain readable so old snapshots/resume hashes are not migrated or invalidated. The old max-turns editor can be removed by the frontend; it is no longer an effective ordinary-task setting. Isolated connection diagnostics remain separate.

Changes apply to new backend/worker processes after restart. Never stop a running Agent turn solely to upgrade. Validation uses isolated transport, runtime and lifecycle tests; no real model was called and no real-server latency reduction is claimed without measuring it.
