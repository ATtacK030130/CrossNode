// A synthetic CLI protocol peer, never a model or provider connection.
import fs from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n');
if (args.includes('--version')) {
  console.log('Synthetic extension Agent 1.0.0');
} else {
  const lines = createInterface({ input: process.stdin });
  let executing = false;
  lines.on('line', async line => {
    const frame = JSON.parse(line);
    if (frame.type === 'control_request') {
      emit({ type:'control_response', response:{subtype:'success',request_id:frame.request_id,response:{}} });
      return;
    }
    if (frame.type !== 'user' || executing) return;
    executing = true;
    emit({ type: 'system', subtype: 'init', session_id: 'synthetic-extension-thread' });
    emit({...frame,session_id:'synthetic-extension-thread'});
    const content=frame.message?.content;
    const prompt=typeof content==='string'?content:(content??[]).filter(block=>block.type==='text').map(block=>block.text).join('\n');
  if (prompt.startsWith('exercise')) {
    const config = JSON.parse(await fs.readFile(args[args.indexOf('--mcp-config') + 1], 'utf8'));
    const spec = config.mcpServers.crossnode;
    const client = new Client({ name: 'synthetic-extension-agent', version: '1.0.0' });
    try {
      await client.connect(
        new StdioClientTransport({
          ...spec,
          env: { ...process.env, ...spec.env },
          stderr: 'ignore',
        }),
      );
      const inventory = await client.callTool({ name: 'extensions_list', arguments: {} });
      const data = inventory.structuredContent.data;
      const skill = data.extensions.find((entry) => entry.kind === 'skill');
      const resource = await client.callTool({
        name: 'skills_read',
        arguments: { extension_id: skill.id },
      });
      const mcp = data.extensions.find((entry) => entry.kind === 'mcp');
      const operation = await client.callTool({
        name: 'mcp_call',
        arguments: {
          extension_id: mcp.id,
          tool: 'echo',
          arguments: { text: 'SYNTHETIC_MCP_ROUNDTRIP' },
          idempotency_key: 'synthetic-agent-tool',
        },
      });
      emit({
        type: 'result',
        subtype: 'success',
        session_id: 'synthetic-extension-thread',
        is_error: false,
        result: JSON.stringify({
          resource: resource.structuredContent.data,
          operation: operation.structuredContent.data,
          prompt_had_extension_guidance: prompt.includes('[Workstation-assigned extensions]'),
          model_called: false,
        }),
      });
    } catch {
      emit({
        type: 'result',
        subtype: 'error',
        session_id: 'synthetic-extension-thread',
        is_error: true,
        result: 'Synthetic tool workflow failed.',
      });
    } finally {
      await client.close();
    }
  } else if (prompt.startsWith('finish')) {
    emit({
      type: 'result',
      subtype: 'success',
      session_id: 'synthetic-extension-thread',
      is_error: false,
      result: 'Synthetic completion only.',
    });
  } else {
    setInterval(() => {}, 1000);
    return;
  }
  // These synthetic tasks finish their CLI, exercising detached MCP cleanup.
  // Merely closing readline does not release the still-open stream-json stdin.
  lines.close();process.stdin.destroy();
  });
}
