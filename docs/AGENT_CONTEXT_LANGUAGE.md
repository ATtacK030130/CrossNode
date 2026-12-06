# Agent context language

Crossnode-owned Agent instructions use English. This covers Claude's appended system prompt, Codex developer instructions, DSH's generated system prompt, MCP tool descriptions, extension discovery instructions, attachment handling instructions, team coordination prompts, and generated team mailbox notices.

The shared context policy tells Agents to answer in the language of the user's latest conversational message, unless the user explicitly requests another language. The MCP server also advertises this short policy in its initialization instructions for external Agents that only connect through MCP. Internal instructions, tool descriptions, skill text and project files must not determine the reply language. An English greeting should therefore receive an English response; Chinese requests still permit Chinese responses.

User messages, imported skills, third-party MCP descriptions, project rules and historical conversation text are preserved as supplied. Crossnode does not rewrite or automatically translate these resources. They may contain Chinese. The interface also keeps its own display language independently from Agent instructions.

The instruction is a model request, not a guaranteed language detector. No live model call is required to inspect the injected prompt. Automated tests verify real MCP initialization and tool discovery, generated Claude and DSH instructions, and real team mailbox messages. Existing conversation history remains unchanged; updated runtime bundle and tool catalog identities prevent reuse of an idle runtime with the old shared policy. Existing external MCP clients must reconnect to receive updated server initialization instructions.
