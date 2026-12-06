// Node 18-compatible, model-free remote-to-local visual protocol probe.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
const [entry, config, url = 'https://belay.coldsmirk.com/'] = process.argv.slice(2);
if (!entry || !config) throw new Error('MCP entry and bridge configuration are required.');
const child = spawn(process.execPath, [entry], {
  env: { ...process.env, CROSSNODE_BRIDGE_CONFIG: config },
  stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
});
child.stderr.resume();
child.stdin.on('error', () => {});
const pending = new Map();
let next = 0;
const fail = () => { for (const p of pending.values()) p.reject(new Error('MCP process failed')); pending.clear(); };
child.on('error', fail); child.on('close', fail);
const lines = createInterface({ input: child.stdout });
lines.on('line', (line) => {
  try {
    if (line.length > 6 * 1024 * 1024) throw new Error('MCP output exceeds bound');
    const value = JSON.parse(line), p = pending.get(value.id);
    if (!p) return;
    pending.delete(value.id);
    if (value.error) p.reject(new Error('MCP protocol rejected the request')); else p.resolve(value.result);
  } catch { fail(); }
});
function request(method, params) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
const deadline = setTimeout(() => { fail(); child.kill(); }, 65000);
try {
  await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'crossnode-visual-probe', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await request('tools/list', {});
  if (!list.tools.some((tool) => tool.name === 'visual_capture')) throw new Error('Visual tool is missing');
  const scope = await request('tools/call', { name: 'workspace_info', arguments: {} });
  if (scope.isError) throw new Error('Workspace tool failed');
  const info = scope.structuredContent ?? JSON.parse(scope.content.find((b) => b.type === 'text').text);
  if (!info.data.visual_origins?.includes(new URL(url).origin)) throw new Error('Website is not granted');
  const result = await request('tools/call', { name: 'visual_capture', arguments: {
    url, width: 1280, height: 800, color_scheme: 'light', frame_offsets_ms: [0, 500],
  } });
  if (result.isError) throw new Error('Visual capture failed: ' + result.content.find((b) => b.type === 'text')?.text.slice(0, 300));
  const meta = result.structuredContent;
  const images = result.content.filter((b) => b.type === 'image');
  if (images.length !== 2 || meta.data.frames.length !== 2) throw new Error('Missing image frames');
  const frames = images.map((image, index) => {
    const bytes = Buffer.from(image.data, 'base64'), frame = meta.data.frames[index];
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    if (image.mimeType !== 'image/png' || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        bytes.length !== frame.bytes || digest !== frame.sha256 || bytes.length > 1048576)
      throw new Error('Frame integrity check failed');
    if (JSON.stringify(meta).includes(image.data) || result.content.filter((b) => b.type === 'text').some((b) => b.text.includes(image.data)))
      throw new Error('Image duplicated in text output');
    return { ...frame, image_base64: image.data };
  });
  const denied = await request('tools/call', { name: 'visual_capture', arguments: { url: 'https://127.0.0.1/' } });
  if (!denied.isError) throw new Error('Private address was not rejected');
  console.log(JSON.stringify({ status: 'CROSSNODE_VISUAL_CHECK_PASSED', execution_node_id: info.execution_node_id,
    workspace_id: info.workspace_id, visual_origins: info.data.visual_origins,
    url: meta.data.url, title: meta.data.title, styles: meta.data.styles,
    frames, private_target_rejected: true, model_called: false }));
} finally {
  clearTimeout(deadline); lines.close(); child.stdin.end(); child.kill();
}
