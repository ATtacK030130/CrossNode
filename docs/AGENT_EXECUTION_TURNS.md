# Agent execution-turn policy

Ordinary Agent conversations must not receive a Crossnode-generated execution-turn cap. This applies to Claude Code, Codex, DeepSeek Harness, and future adapters. Do not add hidden `max_turns`, `max_steps`, or an equivalent native loop budget when adapting another Agent.

Claude previously received `--max-turns 12` when its profile omitted a value. Normal launches now omit that flag entirely, including launches with a historical `max_turns` value. Persistent conversation workers and one-shot session runners no longer forward the legacy field. Existing profiles, historical snapshots, and compatibility hashes are preserved; no user data migration is needed to stop applying the cap to a newly launched process.

The legacy schema field remains readable for backwards compatibility. It must not be interpreted as an active ordinary-conversation cap, and future frontend cleanup should remove its editable control. Claude's isolated connection-test nonce diagnostic deliberately remains a one-turn test; it is not a conversation or development task.

This policy concerns Agent execution-turn budgets. Explicit user-configured session deadlines, command timeouts, tool authorization, cancellation, output transport bounds, and the model provider's own quotas are separate. It does not assert that native providers have no intrinsic limits.

Already-running native processes retain the arguments they were started with. Do not kill an active model turn merely to apply this change. Rebuild the remote runtime bundles and desktop host; subsequent worker processes use the new policy.

Validation: `tests/claude-test-prompt.test.ts` covers absent and historical values, resumed sessions, and preservation of isolated diagnostic behavior. Native persistent runtime and Claude session-control tests check continued conversation behavior without real model calls.
