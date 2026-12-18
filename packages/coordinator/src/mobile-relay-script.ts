/** Deployed as relay.cjs. Only the local tunnel port changes on reconnect. */
export const mobileRelayScript = String.raw`
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
process.chdir(__dirname);
const config = JSON.parse(fs.readFileSync('config.json', 'utf8'));
const tls = config.mode === 'relay_https';
const external = config.mode === 'relay_reverse_proxy';
const base = '/' + config.prefix + '/';
let cached, modified;
function upstreamPort() {
  const stamp = fs.statSync('upstream', { bigint: true });
  if (stamp.mtimeNs !== modified || stamp.ino !== cached?.inode) {
    const port = Number(fs.readFileSync('upstream', 'utf8'));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw Error('offline');
    cached = { port, inode: stamp.ino };
    modified = stamp.mtimeNs;
  }
  return cached.port;
}
function hint(res, code, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store' });
  res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Crossnode</title><body style="font:18px/1.65 system-ui;padding:9%;background:#281e35;color:#fff6e7">' +
    '<h2 style="color:#68e5c8">Crossnode</h2>' + message);
}
function handle(req, res) {
  const query = req.url.indexOf('?');
  if ((query < 0 ? req.url : req.url.slice(0,query)) === base.slice(0,-1)) {
    res.writeHead(302, { Location:base + (query < 0 ? '' : req.url.slice(query)) });
    return res.end();
  }
  if (!req.url.startsWith(base)) return hint(res, 404, '请在电脑端 Crossnode › 手机访问 扫码打开');
  const offline = () => hint(res, 502, '电脑端 Crossnode 当前未连接，请启动电脑端并检查手机访问状态后刷新。');
  const headers = { ...req.headers };
  delete headers['x-forwarded-proto'];
  headers['x-forwarded-proto'] = external ? req.headers['x-forwarded-proto'] || 'http' : tls ? 'https' : 'http';
  headers['x-forwarded-for'] = [external && req.headers['x-forwarded-for'], req.socket.remoteAddress].filter(Boolean).join(', ');
  delete headers.upgrade;
  headers.connection = 'close';
  let proxy;
  try {
    proxy = http.request({ host:'127.0.0.1', port:upstreamPort(), path:req.url,
      method:req.method, headers, agent:false }, upstream => {
      res.writeHead(upstream.statusCode, { ...upstream.headers, 'X-Accel-Buffering':'no' });
      res.flushHeaders();
      upstream.on('error', () => res.destroy());
      upstream.pipe(res);
    });
  } catch { return offline(); }
  proxy.on('error', offline);
  res.on('close', () => proxy.destroy());
  req.on('error', () => proxy.destroy());
  req.pipe(proxy);
}
const server = tls ? https.createServer({
  cert: fs.readFileSync(config.tls_cert_path),
  key: fs.readFileSync(config.tls_key_path),
}, handle) : http.createServer(handle);
server.listen(config.listen_port, external ? '127.0.0.1' : '0.0.0.0', () => {
  fs.writeFileSync('relay.pid', String(process.pid));
  fs.writeFileSync('relay.hash', process.argv[2]);
});
`;
