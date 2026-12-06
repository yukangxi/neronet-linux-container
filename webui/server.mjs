// NeroNet Linux 容器内置网页服务（单实例版）
// 在容器内直接提供：扫码/聊天页面、OneBot 11 转发、QQ 登录代理转发。
// 不依赖 docker 命令，也不读写宿主路径；只连容器内的 127.0.0.1:3000 与登录代理的 unix socket。
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.QQ_WEB_PORT || 8080);
const HOST = process.env.QQ_WEB_HOST || '0.0.0.0';
const ROOT = process.env.QQ_WEB_ROOT || '/opt/neronet-web';
const DATA = process.env.QQ_DATA || '/data';
const AUTH_CFG = process.env.QQ_WEB_AUTH || path.join(DATA, 'qq-web-auth.json');
const OB_PORT = Number(process.env.QQ_OB_PORT || 3000);
const AGENT_SOCK = process.env.QQ_AGENT_SOCK || path.join(DATA, '.neronet-login', 'agent.sock');
const AGENT_QR = process.env.QQ_AGENT_QR || path.join(DATA, '.neronet-login', 'qr.json');
const OB_CFG_FILE = process.env.QQ_OB_CONFIG || path.join(DATA, 'qq-web-onebot.json');
const COOKIE = 'qqweb';
const SESSION_TTL = 7 * 24 * 3600 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'
};

// 运行日志只写数据卷里的文件，不写容器标准输出：
// 容器日志（面板里看的那份）只保留首次启动时打印的网页访问密码。
const LOG_FILE = path.join(DATA, 'qq-web.log');
const log = (...a) => {
  try {
    fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + a.map(v => String(v)).join(' ') + '\n');
  } catch {}
};
const maskUin = uin => { const s = String(uin || ''); return s.length <= 4 ? '***' : s.slice(0, 3) + '***' + s.slice(-2); };

/* ---------------- 访问密码 ---------------- */
let authCache;
function authCfg() {
  if (authCache !== undefined) return authCache;
  try { authCache = JSON.parse(fs.readFileSync(AUTH_CFG, 'utf8')); }
  catch { authCache = null; }
  return authCache;
}

// 宿主访问提示：容器看不到 docker 的端口映射，所以只能给出占位说明，
// 想写死宿主端口就设置 QQ_WEB_PUBLIC_PORT。
function publicHint() {
  const p = String(process.env.QQ_WEB_PUBLIC_PORT || '').trim();
  return p ? 'http://<宿主机IP>:' + p + '/' : 'http://<宿主机IP>:<你 docker run -p 时写的宿主端口>/';
}

// 初始密码文件：首次启动时写下访问密码，用户改过密码后就删掉，
// 页面的「设置」里能看到它在不在、以及内容。
const INIT_PASS_FILE = path.join(DATA, 'webui-initial-password.txt');
const PASS_CHANGED_MARK = path.join(DATA, '.webui-password-changed');

function writeInfoFile(pass) {
  const lines = [
    'NeroNet 网页初始访问密码（在页面「设置」里改过密码后，本文件会自动删除）',
    '',
    '访问密码：' + pass,
    '访问地址：' + publicHint()
  ];
  try {
    fs.writeFileSync(INIT_PASS_FILE, lines.join('\n') + '\n', { mode: 0o600 });
    fs.chmodSync(INIT_PASS_FILE, 0o600);
  } catch (e) { log('写初始密码文件失败', e.message); }
}

function initialPassInfo() {
  let exists = false, password = '';
  try {
    exists = fs.existsSync(INIT_PASS_FILE);
    if (exists) {
      const m = fs.readFileSync(INIT_PASS_FILE, 'utf8').match(/^访问密码：(.*)$/m);
      password = m ? m[1].trim() : '';
    }
  } catch {}
  const changed = fs.existsSync(PASS_CHANGED_MARK);
  return { exists, password, changed, file: INIT_PASS_FILE, dir: DATA };
}

// 老数据卷升级上来的情况：没有初始密码文件，但环境变量里的密码仍然是当前密码，
// 说明用户没改过密码，就补写一份；环境变量对不上，说明早就改过密码了。
function ensureInitialPassword() {
  if (!authCfg() || fs.existsSync(INIT_PASS_FILE)) return;
  const env = String(process.env.QQ_WEB_PASSWORD || '');
  if (env && checkPass(env)) { writeInfoFile(env); return; }
  try { fs.writeFileSync(PASS_CHANGED_MARK, 'password changed\n', { mode: 0o600 }); } catch {}
}

// 上游控制台（5099）的初始密码：首次启动时由 entrypoint 生成并写到数据目录。
// 上游把它自己的密码写进 config/webui.json 后，若 updatedAt 晚于我们记录的时间，
// 说明用户已经改过控制台密码，这时删掉文件、页面不再显示。
const CONSOLE_PASS_FILE = path.join(DATA, 'neronet-console-initial-password.txt');
const CONSOLE_CFG = path.join(DATA, 'bot', 'config', 'webui.json');

function consolePassInfo() {
  let password = '', at = '';
  try {
    if (!fs.existsSync(CONSOLE_PASS_FILE)) return { exists: false, password: '', file: CONSOLE_PASS_FILE };
    const txt = fs.readFileSync(CONSOLE_PASS_FILE, 'utf8');
    const p = txt.match(/^密码：(.*)$/m), t = txt.match(/^生成时间：(.*)$/m);
    password = p ? p[1].trim() : '';
    at = t ? t[1].trim() : '';
  } catch { return { exists: false, password: '', file: CONSOLE_PASS_FILE }; }
  if (!password) return { exists: false, password: '', file: CONSOLE_PASS_FILE };
  // 用上游同样的算法核对：控制台密码已经改了（哈希对不上）就不再显示
  try {
    const cfg = JSON.parse(fs.readFileSync(CONSOLE_CFG, 'utf8'));
    if (cfg && cfg.passwordSalt && cfg.passwordHash) {
      const got = crypto.scryptSync(password, Buffer.from(cfg.passwordSalt, 'hex'), 64,
        { N: 16384, r: 8, p: 1 }).toString('hex');
      if (got !== String(cfg.passwordHash).toLowerCase()) {
        try { fs.rmSync(CONSOLE_PASS_FILE, { force: true }); } catch {}
        return { exists: false, password: '', file: CONSOLE_PASS_FILE };
      }
    }
  } catch {}
  return { exists: true, password, file: CONSOLE_PASS_FILE };
}

// 首次启动：没有配置文件就按环境变量生成一份。
// 无论密码来自环境变量还是随机生成，都明确打到日志里，方便在面板的容器日志中查看。
function bootstrapAuth() {
  if (authCfg()) return;
  const given = String(process.env.QQ_WEB_PASSWORD || '');
  const pass = given || crypto.randomBytes(6).toString('base64url');
  const salt = crypto.randomBytes(16).toString('base64');
  const hash = crypto.scryptSync(pass, salt, 32).toString('base64');
  try {
    fs.mkdirSync(path.dirname(AUTH_CFG), { recursive: true });
    fs.writeFileSync(AUTH_CFG, JSON.stringify({ salt, hash, secret: crypto.randomBytes(32).toString('base64url') }), { mode: 0o600 });
    authCache = undefined;   // 丢掉之前读失败的缓存，否则新密码校验永远不通过
    // 明文密码由启动脚本打印到容器日志（仅首次），这里不重复输出
    log('网页访问密码已生成，配置写入 ' + AUTH_CFG);
    writeInfoFile(pass);
  } catch (e) { log('写访问密码配置失败', e.message); }
}

function checkPass(pass) {
  const a = authCfg();
  if (!a || !a.salt || !a.hash) return false;
  const got = crypto.scryptSync(String(pass), a.salt, 32);
  const want = Buffer.from(a.hash, 'base64');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const signed = payload => crypto.createHmac('sha256', (authCfg() || {}).secret || '').update(payload).digest('base64url');
function cookieOf(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}
function sessionOk(req) {
  const a = authCfg();
  if (!a || !a.secret) return false;
  const v = cookieOf(req);
  const dot = v.lastIndexOf('.');
  if (dot <= 0) return false;
  const payload = v.slice(0, dot), sig = v.slice(dot + 1);
  const exp = Number(Buffer.from(payload, 'base64url').toString());
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const want = signed(payload);
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
function newSession() {
  const payload = Buffer.from(String(Date.now() + SESSION_TTL)).toString('base64url');
  return payload + '.' + signed(payload);
}
function setCookie(req, res, value, maxAge, path) {
  const secure = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const p = path || (String(req.headers['x-forwarded-prefix'] || '').trim() || '/');
  res.setHeader('Set-Cookie', COOKIE + '=' + value + '; Path=' + p + '; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : ''));
}
function loginPage(err = '') {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>QQ 消息</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100dvh; display:grid; place-items:center; background:#141414; color:#e5eaf3;
    font:15px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif; }
  form { width:min(100% - 40px, 320px); background:#1d1e1f; border:1px solid #363637;
    border-radius:16px; padding:26px 22px; }
  h1 { margin:0 0 4px; font-size:17px; }
  p { margin:0 0 18px; color:#a3a6ad; font-size:13px; }
  input { width:100%; box-sizing:border-box; min-height:44px; padding:0 12px; border-radius:10px;
    border:1px solid #363637; background:#262727; color:inherit; font:inherit; outline:none; }
  input:focus { border-color:#409eff; box-shadow:0 0 0 3px rgba(64,158,255,.18); }
  button { margin-top:14px; width:100%; min-height:44px; border:0; border-radius:10px;
    background:#409eff; color:#fff; font-size:15px; font-weight:600; cursor:pointer; }
  .e { margin-top:12px; color:#ff7b72; font-size:13px; min-height:18px; }
</style></head><body>
<form method="post" action="./auth">
  <h1>QQ 消息</h1>
  <p>请输入访问密码</p>
  <input type="password" name="pass" autocomplete="current-password" autofocus required>
  <button type="submit">进入</button>
  <div class="e">${err}</div>
</form></body></html>`;
}

/* ---------------- OneBot ---------------- */
let tokenCache = { at: 0, tok: '' };
function onebotToken() {
  if (Date.now() - tokenCache.at < 30000) return tokenCache.tok;
  let tok = String(process.env.QQ_TOKEN || '');
  try {
    for (const f of fs.readdirSync(path.join(DATA, 'bot', 'config'))) {
      if (!/^onebot_.*\.json$/.test(f)) continue;
      const j = JSON.parse(fs.readFileSync(path.join(DATA, 'bot', 'config', f), 'utf8'));
      for (const s of ((j.networks && j.networks.httpServers) || [])) {
        if (s && Number(s.port) === OB_PORT && s.accessToken) tok = String(s.accessToken);
      }
    }
  } catch {}
  tokenCache = { at: Date.now(), tok };
  return tok;
}

function onebot(action, body) {
  return obCfg().mode === 'reverse' ? onebotReverse(action, body) : onebotForward(action, body);
}

/* ---------------- OneBot 连接方式（正向 HTTP / 反向 WebSocket） ----------------
 * 正向：网页服务主动调用 QQ 侧 OneBot 的 HTTP 接口（默认 127.0.0.1:3000）。
 * 反向：网页服务自己开一个 WebSocket 服务端，等 QQ 侧 OneBot 以「反向 WS」连进来，
 *       动作请求与结果都走这条连接，适合 QQ 与服务不在同一网络的情况。
 * 配置写在数据目录，页面「设置」里可切换，改完立即生效（监听端口会跟着重建）。
 */
const obDefaults = () => ({
  mode: 'forward',
  forwardUrl: String(process.env.QQ_OB_URL || 'http://127.0.0.1:3000'),
  forwardToken: '',
  reverseHost: String(process.env.QQ_OB_REVERSE_HOST || '127.0.0.1'),
  reversePort: Number(process.env.QQ_OB_REVERSE_PORT || 3002),
  reverseToken: ''
});

let obCache;
function obCfg() {
  if (obCache) return obCache;
  let c = obDefaults();
  try {
    const j = JSON.parse(fs.readFileSync(OB_CFG_FILE, 'utf8'));
    if (j && typeof j === 'object') c = Object.assign(c, j);
  } catch {}
  if (c.mode !== 'forward' && c.mode !== 'reverse') c.mode = 'forward';
  c.reversePort = Number(c.reversePort) || 3002;
  obCache = c;
  return c;
}

function obSave(next) {
  fs.mkdirSync(path.dirname(OB_CFG_FILE), { recursive: true });
  fs.writeFileSync(OB_CFG_FILE, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  obCache = next;
}

function onebotForward(action, body) {
  const cfg = obCfg();
  return new Promise(resolve => {
    let u;
    try { u = new URL(cfg.forwardUrl); } catch { return resolve({ status: 0, error: 'forward-url-invalid' }); }
    const payload = body || '{}';
    const tok = String(cfg.forwardToken || '') || onebotToken();
    const base = String(u.pathname || '/').replace(/\/+$/, '');
    const mod = u.protocol === 'https:' ? https : http;
    const q = mod.request({
      host: u.hostname,
      port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
      path: base + '/' + action,
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload)
      }, tok ? { Authorization: 'Bearer ' + tok } : {})
    }, r => {
      let out = '';
      r.setEncoding('utf8');
      r.on('data', d => { out += d; if (out.length > 4194304) r.destroy(); });
      r.on('end', () => resolve({ status: r.statusCode || 0, text: out }));
    });
    q.on('error', e => resolve({ status: 0, error: e.message }));
    q.setTimeout(20000, () => { q.destroy(); resolve({ status: 0, error: 'onebot-timeout' }); });
    q.end(payload);
  });
}

/* ---- 反向 WebSocket：最小可用的服务端实现（只处理文本帧，够 OneBot 用） ---- */
const rev = { server: null, sock: null, client: '', since: 0, listening: false, lastError: '', seq: 0, pending: new Map() };

const wsAccept = key => crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');

function wsEncode(payload, opcode) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const n = buf.length, op = opcode || 0x1;
  let head;
  if (n < 126) head = Buffer.from([0x80 | op, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, buf]);
}

function wsAttach(sock, onText) {
  let buf = Buffer.alloc(0);
  let frag = [];
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const b0 = buf[0], b1 = buf[1];
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (!Number.isFinite(len) || len > 8 * 1024 * 1024) { sock.destroy(); return; }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let mask = null;
      if (masked) { mask = buf.slice(off, off + 4); off += 4; }
      const payload = Buffer.from(buf.slice(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buf = buf.slice(off + len);
      if (op === 0x8) { try { sock.write(wsEncode(Buffer.alloc(0), 0x8)); } catch {} sock.destroy(); return; }
      if (op === 0x9) { try { sock.write(wsEncode(payload, 0xA)); } catch {} continue; }
      if (op === 0xA) continue;
      if (op === 0x0) { frag.push(payload); if (!fin) continue; const all = Buffer.concat(frag); frag = []; onText(all.toString('utf8')); continue; }
      if (op !== 0x1 && op !== 0x2) continue;
      if (!fin) { frag = [payload]; continue; }
      onText(payload.toString('utf8'));
    }
  });
}

function revOnText(text) {
  let j;
  try { j = JSON.parse(text); } catch { return; }
  if (!j || typeof j !== 'object') return;
  if (j.echo === undefined || j.echo === null) return;   // 事件推送，页面不缓存
  const p = rev.pending.get(String(j.echo));
  if (!p) return;
  rev.pending.delete(String(j.echo));
  clearTimeout(p.timer);
  p.resolve({ status: 200, text: JSON.stringify(j) });
}

function onebotReverse(action, body) {
  return new Promise(resolve => {
    const sock = rev.sock;
    if (!sock || sock.destroyed) return resolve({ status: 0, error: 'reverse-offline' });
    let params = {};
    try { params = JSON.parse(body || '{}'); } catch { params = {}; }
    const echo = 'w' + (++rev.seq);
    const timer = setTimeout(() => {
      rev.pending.delete(echo);
      resolve({ status: 0, error: 'reverse-timeout' });
    }, 20000);
    rev.pending.set(echo, { resolve, timer });
    try { sock.write(wsEncode(JSON.stringify({ action, params, echo }), 0x1)); }
    catch (e) {
      clearTimeout(timer);
      rev.pending.delete(echo);
      resolve({ status: 0, error: 'reverse-write: ' + e.message });
    }
  });
}

function revStop() {
  for (const [, p] of rev.pending) { clearTimeout(p.timer); p.resolve({ status: 0, error: 'reverse-restarted' }); }
  rev.pending.clear();
  if (rev.sock) { try { rev.sock.destroy(); } catch {} rev.sock = null; }
  rev.client = ''; rev.since = 0;
  if (rev.server) { try { rev.server.close(); } catch {} rev.server = null; }
  rev.listening = false;
}

function revStart() {
  const cfg = obCfg();
  revStop();
  if (cfg.mode !== 'reverse') return Promise.resolve();
  const srv = http.createServer((req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('这里只接受 OneBot 反向 WebSocket 连接');
  });
  srv.on('upgrade', (req, sock) => {
    const key = String(req.headers['sec-websocket-key'] || '');
    if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') { sock.destroy(); return; }
    const want = String(obCfg().reverseToken || '');
    if (want) {
      const auth = String(req.headers.authorization || '');
      let tok = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
      if (!tok) { try { tok = new URL(req.url, 'http://x').searchParams.get('access_token') || ''; } catch {} }
      if (tok !== want) {
        rev.lastError = '访问令牌不匹配';
        sock.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
        sock.destroy();
        return;
      }
    }
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + 'Sec-WebSocket-Accept: ' + wsAccept(key) + '\r\n\r\n');
    if (rev.sock && rev.sock !== sock) { try { rev.sock.destroy(); } catch {} }
    rev.sock = sock;
    rev.client = (req.socket && req.socket.remoteAddress) || '';
    rev.since = Date.now();
    rev.lastError = '';
    log('OneBot 反向连接已建立', rev.client);
    sock.on('close', () => {
      if (rev.sock === sock) { rev.sock = null; rev.client = ''; rev.since = 0; log('OneBot 反向连接已断开'); }
    });
    sock.on('error', e => { rev.lastError = e.message; });
    wsAttach(sock, revOnText);
  });
  let done;
  const ready = new Promise(resolve => { done = resolve; });
  srv.on('error', e => {
    rev.lastError = e.message;
    rev.listening = false;
    log('反向监听失败', cfg.reverseHost + ':' + cfg.reversePort, e.message);
    if (done) { const d = done; done = null; d(); }
  });
  srv.listen(cfg.reversePort, cfg.reverseHost, () => {
    rev.listening = true;
    log('OneBot 反向监听 ws://' + cfg.reverseHost + ':' + cfg.reversePort + '/');
    if (done) { const d = done; done = null; d(); }
  });
  rev.server = srv;
  return ready;
}

function obStatus() {
  const cfg = obCfg();
  const host = cfg.reverseHost === '0.0.0.0' ? '<容器IP>' : cfg.reverseHost;
  return {
    ok: true,
    mode: cfg.mode,
    forwardUrl: cfg.forwardUrl,
    forwardTokenSet: !!cfg.forwardToken,
    reverseHost: cfg.reverseHost,
    reversePort: cfg.reversePort,
    reverseTokenSet: !!cfg.reverseToken,
    reverseUrl: 'ws://' + host + ':' + cfg.reversePort + '/',
    listening: rev.listening,
    connected: !!(rev.sock && !rev.sock.destroyed),
    client: rev.client,
    since: rev.since ? new Date(rev.since).toISOString() : '',
    lastError: rev.lastError || ''
  };
}


/* ---------------- 登录代理（unix socket） ---------------- */
function agent(agentPath, body) {
  return new Promise(resolve => {
    const payload = body || '';
    const q = http.request({
      socketPath: AGENT_SOCK, path: agentPath, method: payload ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, r => {
      let out = '';
      r.setEncoding('utf8');
      r.on('data', d => { out += d; if (out.length > 262144) r.destroy(); });
      r.on('end', () => {
        try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, error: out.slice(0, 300) || 'agent-empty' }); }
      });
    });
    q.on('error', e => resolve({ ok: false, error: 'agent-unreachable: ' + e.message }));
    q.setTimeout(10000, () => { q.destroy(); resolve({ ok: false, error: 'agent-timeout' }); });
    q.end(payload || undefined);
  });
}

/* ---------------- 小工具 ---------------- */
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

const CACHE_TTL = {
  get_login_info: 10000,
  get_group_list: 30000,
  get_friend_list: 30000,
  get_group_msg_history: 3000,
  get_friend_msg_history: 3000
};
const cache = new Map();
function dropCache(prefix) {
  for (const k of cache.keys()) if (!prefix || k.startsWith(prefix)) cache.delete(k);
}

function readQrFile() {
  try { return JSON.parse(fs.readFileSync(AGENT_QR, 'utf8')); } catch { return null; }
}

function shapeQr(j) {
  if (!j || !Array.isArray(j.matrix) || !j.matrix.length) return { state: 'none', rows: null };
  const at = Number(j.at) || 0;
  const ttl = Number(j.expireTime) || 120;
  const left = Math.round((at + ttl * 1000 - Date.now()) / 1000);
  if (left <= 0) return { state: 'expired', message: '二维码已过期，点刷新重新出码', at: new Date(at).toISOString(), age: -left, rows: null };
  return {
    state: 'ok', at: new Date(at).toISOString(), age: Math.round((Date.now() - at) / 1000),
    left, size: j.size, rows: j.matrix.map(row => row.map(v => (v ? '1' : '0')).join(''))
  };
}

// 让登录代理去要一张新码。内核是异步事件回图，容器刚启动要十几秒才接入 QQ，
// 所以这里只踢一脚、最多等两秒，剩下的交给前端轮询，页面不会一直转圈。
let qrKickAt = 0;
let qrWantAfter = 0;   // 用户点了「换一张」后，不能把点击之前的旧码再发给他

function qrKick() {
  if (Date.now() - qrKickAt < 2000) return;
  qrKickAt = Date.now();
  agent('/qr/refresh', '{}').then(r => {
    if (!r || !r.ok) log('取二维码 内核尚未就绪，稍后重试');
  }).catch(() => {});
}

function takeQr() {
  if (qrWantAfter && Date.now() - qrWantAfter > 30000) qrWantAfter = 0;
  const j = readQrFile();
  const s = shapeQr(j);
  if (s.state !== 'ok') return null;
  if (qrWantAfter && (Number(j.at) || 0) < qrWantAfter - 1500) return null;
  return s;
}

async function qrJson(fresh) {
  if (fresh) qrWantAfter = Date.now();
  if (!fresh) {
    const cur = takeQr();
    if (cur) return cur;
  }
  qrKick();
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    await new Promise(res => setTimeout(res, 300));
    const s = takeQr();
    if (s) { qrWantAfter = 0; return s; }
    qrKick();
  }
  const s = takeQr();
  if (s) { qrWantAfter = 0; return s; }
  const prev = shapeQr(readQrFile()).state;
  return {
    state: 'pending', rows: null, prev,
    message: prev === 'expired' ? '上一张二维码已过期，正在换新的…' : '正在向 QQ 申请二维码，请稍候…'
  };
}

async function readBody(req, limit = 8192) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > limit) break; }
  return body;
}

/* ---------------- 路由 ---------------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

  if (p === '/auth') {
    if (req.method !== 'POST') { res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('method not allowed'); }
    const pass = new URLSearchParams(await readBody(req, 4096)).get('pass') || '';
    if (!checkPass(pass)) {
      log('登录失败', req.socket.remoteAddress);
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(loginPage('密码不正确'));
    }
    log('登录成功', req.socket.remoteAddress);
    setCookie(req, res, newSession(), Math.floor(SESSION_TTL / 1000));
    res.writeHead(302, { Location: './', 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (p === '/logout') {
    setCookie(req, res, '', 0);
    res.writeHead(302, { Location: './', 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (!sessionOk(req)) {
    if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(loginPage());
    }
    return sendJson(res, 401, { state: 'unauthorized', message: '请先登录' });
  }

  // ---- 页面设置：访问地址信息 ----
  if (p === '/qq/info') {
    const init = initialPassInfo();
    const con = consolePassInfo();
    return sendJson(res, 200, {
      ok: true,
      initialPassword: { exists: init.exists, changed: init.changed, file: init.file, dir: init.dir },
      consolePassword: { exists: con.exists, file: con.file }
    });
  }

  // ---- 页面设置：查看 NeroNet 控制台初始密码（只在上游首次登录、密码未改过时存在）----
  if (p === '/qq/console-initial') {
    const con = consolePassInfo();
    if (!con.exists) return sendJson(res, 200, { ok: false, error: '控制台密码不是初始密码（已改过或不是首次登录）' });
    return sendJson(res, 200, { ok: true, password: con.password, file: con.file });
  }

  // ---- 页面设置：查看初始密码（改过密码后文件已删除，就返回不存在）----
  if (p === '/qq/initial') {
    const init = initialPassInfo();
    if (!init.exists) return sendJson(res, 200, { ok: false, error: '初始密码文件已删除（改过密码后不再保留）' });
    return sendJson(res, 200, { ok: true, password: init.password, file: init.file });
  }

  // ---- 页面设置：修改访问密码（校验旧密码，成功后轮换会话密钥）----
  if (p === '/qq/passwd') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '请用 POST 提交' });
    let body = {};
    try { body = JSON.parse((await readBody(req, 4096)) || '{}'); } catch { body = {}; }
    const oldPass = String(body.old || '');
    const newPass = String(body.new || '');
    if (!checkPass(oldPass)) return sendJson(res, 400, { ok: false, error: '当前密码不正确' });
    if (newPass.length < 6) return sendJson(res, 400, { ok: false, error: '新密码至少 6 位' });
    if (newPass.length > 128) return sendJson(res, 400, { ok: false, error: '新密码太长了' });
    const salt = crypto.randomBytes(16).toString('base64');
    const hash = crypto.scryptSync(newPass, salt, 32).toString('base64');
    const secret = crypto.randomBytes(32).toString('base64url');
    try {
      fs.writeFileSync(AUTH_CFG, JSON.stringify({ salt, hash, secret }), { mode: 0o600 });
      authCache = undefined;
      // 已经改过密码，初始密码文件不再保留
      try { fs.rmSync(INIT_PASS_FILE, { force: true }); } catch {}
      try { fs.writeFileSync(PASS_CHANGED_MARK, 'password changed\n', { mode: 0o600 }); } catch {}
      // 换了密钥，其它设备上的登录全部失效；当前这台重新签一个，避免自己被踢下线
      setCookie(req, res, newSession(), Math.floor(SESSION_TTL / 1000));
      log('访问密码已修改，初始密码文件已删除，其他设备的登录已失效');
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      log('修改访问密码失败', e.message);
      return sendJson(res, 500, { ok: false, error: '写入失败，请检查数据卷权限' });
    }
  }

  // ---- 页面设置：OneBot 连接方式（正向 HTTP / 反向 WS）----
  if (p === '/qq/onebot') {
    if (req.method !== 'POST') return sendJson(res, 200, obStatus());
    let body = {};
    try { body = JSON.parse((await readBody(req, 4096)) || '{}'); } catch { body = {}; }
    const next = Object.assign({}, obCfg());
    if (body.mode !== undefined) {
      if (body.mode !== 'forward' && body.mode !== 'reverse') {
        return sendJson(res, 400, { ok: false, error: '连接方式只能是正向或反向' });
      }
      next.mode = body.mode;
    }
    if (body.forwardUrl !== undefined) {
      const v = String(body.forwardUrl || '').trim();
      if (v) {
        let u = null;
        try { u = new URL(v); } catch { u = null; }
        if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
          return sendJson(res, 400, { ok: false, error: '正向地址要写成 http://IP:端口 的形式' });
        }
        next.forwardUrl = v;
      }
    }
    if (body.forwardToken !== undefined) next.forwardToken = String(body.forwardToken || '').slice(0, 256);
    if (body.reverseHost !== undefined) {
      const v = String(body.reverseHost || '').trim() || '127.0.0.1';
      if (!/^[0-9a-zA-Z.:[\]_-]{1,64}$/.test(v)) {
        return sendJson(res, 400, { ok: false, error: '监听地址不合法（写 IP 或 0.0.0.0）' });
      }
      next.reverseHost = v;
    }
    if (body.reversePort !== undefined) {
      const n = Number(body.reversePort);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        return sendJson(res, 400, { ok: false, error: '端口要填 1-65535 的数字' });
      }
      next.reversePort = n;
    }
    if (body.reverseToken !== undefined) next.reverseToken = String(body.reverseToken || '').slice(0, 256);
    try { obSave(next); }
    catch (e) { return sendJson(res, 500, { ok: false, error: '保存失败，请检查数据卷权限' }); }
    await revStart();
    dropCache('');
    log('OneBot 连接方式已保存：' + next.mode);
    return sendJson(res, 200, obStatus());
  }

  // ---- QQ 登录 ----
  if (p.startsWith('/qq/')) {
    const action = p.slice(4);
    const raw = await readBody(req);
    let q = {};
    try { q = JSON.parse(raw || '{}'); } catch { q = null; }
    if (!q || typeof q !== 'object') return sendJson(res, 400, { ok: false, error: 'bad-request' });

    if (action === 'login') {
      const uin = String(q.uin || '').replace(/\D/g, '');
      const md5 = String(q.passwordMd5 || '').toLowerCase();
      if (!/^\d{5,12}$/.test(uin)) return sendJson(res, 400, { ok: false, error: '请填写正确的 QQ 号' });
      if (!/^[0-9a-f]{32}$/.test(md5)) return sendJson(res, 400, { ok: false, error: '请填写密码' });
      const payload = { uin, passwordMd5: md5 };
      const sig = String(q.proofWaterSig || '').slice(0, 2048);
      if (sig) {
        payload.proofWaterSig = sig;
        payload.proofWaterRand = String(q.proofWaterRand || '').slice(0, 512);
        payload.proofWaterSid = String(q.proofWaterSid || '').slice(0, 512);
      }
      log('QQ 账密登录 uin=' + maskUin(uin), 'proofSig=' + (sig ? 'Y' : 'N'));
      return sendJson(res, 200, await agent('/login', JSON.stringify(payload)));
    }
    if (action === 'state') return sendJson(res, 200, await agent('/state', ''));
    if (action === 'quick_list') return sendJson(res, 200, await agent('/quick/list', '{}'));
    if (action === 'quick_login') {
      const uin = String(q.uin || '').replace(/\D/g, '');
      if (!/^\d{5,12}$/.test(uin)) return sendJson(res, 400, { ok: false, error: 'uin-invalid' });
      log('QQ 快捷登录 uin=' + maskUin(uin));
      return sendJson(res, 200, await agent('/quick/login', JSON.stringify({ uin })));
    }
    if (action === 'verify_qr') {
      const uin = String(q.uin || '').replace(/\D/g, '');
      if (!/^\d{5,12}$/.test(uin)) return sendJson(res, 400, { ok: false, error: 'uin-invalid' });
      log('QQ 取验证二维码 uin=' + maskUin(uin) + (q.fresh ? ' fresh' : ''));
      return sendJson(res, 200, await agent('/verify/qr', JSON.stringify({ uin, fresh: !!q.fresh })));
    }
    if (action === 'verify_page_qr') {
      const uin = String(q.uin || '').replace(/\D/g, '');
      if (!/^\d{5,12}$/.test(uin)) return sendJson(res, 400, { ok: false, error: 'uin-invalid' });
      return sendJson(res, 200, await agent('/verify/o3', JSON.stringify({ uin })));
    }
    if (action === 'verify_guarantee') {
      const restart = !!q.restart;
      return sendJson(res, 200, await agent('/verify/guarantee', JSON.stringify({ restart })));
    }
    return sendJson(res, 404, { ok: false, error: 'not-found' });
  }

  // ---- OneBot 转发 ----
  if (p.startsWith('/api/')) {
    const action = p.slice(5);
    if (!/^[a-z_][a-z0-9_]{1,40}$/.test(action)) return sendJson(res, 400, { status: 'failed', retcode: -1, message: 'bad-action' });
    const body = (await readBody(req, 262144)) || '{}';
    const ttl = CACHE_TTL[action];
    const key = action + '|' + body;
    if (ttl) {
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < ttl) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'HIT' });
        return res.end(hit.text);
      }
    }
    const r = await onebot(action, body);
    if (!r.status) {
      log('api fail', action, r.error);
      return sendJson(res, 502, { status: 'failed', retcode: -1, message: 'qq-unreachable' });
    }
    const okJson = r.status === 200 && r.text.indexOf('"status":"failed"') < 0;
    if (okJson && ttl) cache.set(key, { at: Date.now(), text: r.text });
    if (action.startsWith('send_')) dropCache('');
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': 'MISS' });
    return res.end(r.text);
  }

  // ---- 登录二维码（登录代理直出矩阵）----
  if (p === '/qr.json' || p === '/shot.png') {
    const fresh = url.searchParams.get('fresh') === '1';
    const j = await qrJson(fresh);
    if (p === '/qr.json') {
      if (fresh && j.state !== 'ok') log('取二维码', j.state);
      return sendJson(res, 200, j);
    }
    if (!j.rows) {
      res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(j.message || '还没有二维码，请点刷新二维码');
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-QR-State': j.state });
    return res.end(j.rows.join('\n') + '\n');
  }

  // ---- 静态页面 ----
  let rel = decodeURIComponent(p);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': file.endsWith('index.html') ? 'no-store' : 'public, max-age=3600'
    });
    res.end(data);
  });
});

bootstrapAuth();
ensureInitialPassword();
revStart();
server.listen(PORT, HOST, () => {
  log('[qq-web] 已启动 ' + publicHint() + ' · 初始密码 ' + INIT_PASS_FILE + '（登录后在「设置」里改密，改密后自动删除）');
});
