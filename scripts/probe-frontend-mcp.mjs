// Node 18-compatible MCP stdio probe. No model calls, no project writes.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
const [entry, config] = process.argv.slice(2);
if (!entry || !config) throw new Error('Expected absolute bridge entry and configuration paths.');
const child = spawn(process.execPath, [entry], {
  cwd: path.dirname(config),
  env: { ...process.env, CROSSNODE_BRIDGE_CONFIG: config },
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});
child.stderr.resume();
child.stdin.on('error', () => {});
const pending = new Map();
let nextId = 0;
const fail = () => {
  for (const { reject } of pending.values()) reject(new Error('MCP bridge stopped or failed.'));
  pending.clear();
};
child.on('error', fail);
child.on('close', fail);
const lines = createInterface({ input: child.stdout });
lines.on('line', (line) => {
  try {
    const message = JSON.parse(line);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error('MCP protocol request was rejected.'));
    else request.resolve(message.result);
  } catch {
    fail();
  }
});
function request(method, params) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
const deadline = setTimeout(() => {
  fail();
  child.kill();
}, 30000);
try {
  await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'crossnode-frontend-connection-check', version: '1' },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const tools = await request('tools/list', {});
  for (const name of ['workspace_info', 'files_read', 'commands_start'])
    if (!tools.tools.some((tool) => tool.name === name))
      throw new Error('Required Crossnode tool missing.');
  const workspace = await request('tools/call', { name: 'workspace_info', arguments: {} });
  if (workspace.isError) throw new Error('Local project access was denied or expired.');
  const files = await request('tools/call', {
    name: 'files_read',
    arguments: {
      paths: ['FRONTEND_HANDOFF.md', 'docs/BACKEND_API.md'],
    },
  });
  if (files.isError) throw new Error('Local handoff documents could not be read.');
  const info =
    workspace.structuredContent ??
    JSON.parse(workspace.content.find((x) => x.type === 'text').text);
  const browsers=info.data?.browser_resources ?? [];
  if((info.data?.browser_ids?.length ?? 0)>0 && browsers.length===0)throw new Error('Granted local browser resources are missing.');
  for(const browser of browsers) {
    const snapshot=await request('tools/call',{name:'browser_snapshot',arguments:{browser_id:browser.browser_id}});
    if(snapshot.isError)throw new Error('Local browser snapshot failed.');
    const capture=await request('tools/call',{name:'browser_screenshot',arguments:{browser_id:browser.browser_id}});
    const image=capture.content?.find(item=>item.type==='image');
    if(capture.isError || !image || image.mimeType!=='image/png' || !Buffer.from(image.data,'base64').subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw new Error('Local browser did not return a real PNG image.');
  }
  console.log(
    JSON.stringify({
      status: 'CROSSNODE_MCP_CHECK_PASSED',
      tool_count: tools.tools.length,
      workspace_id: info.workspace_id,
      execution_node: info.execution_node_id,
      platform: info.data.platform,
      handoff_documents_read: true,
      model_called: false,
      browser_count:browsers.length,
      browser_images_checked:browsers.length>0,
    }),
  );
} catch (error) {
  // These errors are fixed probe messages, never bridge stderr or tool response content.
  console.error(error.message);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  lines.close();
  child.stdin.end();
  child.kill();
}
