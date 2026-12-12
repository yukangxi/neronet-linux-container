// NeroNet Linux 容器内置网页服务（单实例版）
// 在容器内直接提供：扫码/聊天页面、OneBot 11 转发、QQ 登录代理转发。
// 不依赖 docker 命令，也不读写宿主路径；只连容器内的 127.0.0.1:3000 与登录代理的 unix socket。
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// 监听端口：环境变量给默认值，登录后可在「设置」里改，结果持久化到数据卷，
// 下次启动优先读配置文件。改端口不会改变 docker 的端口映射，需同步调整。
const PORT_FILE = path.join(process.env.QQ_DATA || '/data', 'qq-web-port.json');
function readSavedPort() {
  try {
    const n = Number(JSON.parse(fs.readFileSync(PORT_FILE, 'utf8')).port);
    if (Number.isInteger(n) && n >= 1024 && n <= 65535) return n;
  } catch {}
  const e = Number(process.env.QQ_WEB_PORT || 8080);
  return Number.isInteger(e) && e >= 1024 && e <= 65535 ? e : 8080;
}
let PORT = readSavedPort();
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

// 运行日志统一写容器标准输出，`docker logs` / 面板「日志」可直接看到全部日志。
// 密码一类的敏感值不经过这里：访问密码只在登录页面上显示，不写任何日志通道。
const log = (...a) => {
  try {
    process.stdout.write(new Date().toISOString() + ' [qq-web] ' + a.map(v => String(v)).join(' ') + '\n');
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
// 首次成功登录后写这个标记：登录页面不再显示初始密码提示。
const FIRST_LOGIN_MARK = path.join(DATA, '.webui-first-login-done');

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
  const firstLogin = fs.existsSync(FIRST_LOGIN_MARK);
  return { exists, password, changed, firstLogin, file: INIT_PASS_FILE, dir: DATA };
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
  // 初始访问密码只在登录页面上出示一次：登录成功后写 FIRST_LOGIN_MARK，提示即消失。
  // 密码不进 docker logs、不写任何可被采集的日志通道。
  const init = initialPassInfo();
  const showInit = init.exists && init.password && !init.firstLogin && !init.changed;
  const initHint = showInit
    ? `<div class="hint">首次使用，访问密码：<code>${String(init.password).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}</code><br><span>登录成功后本提示不再显示；可在「设置」里修改密码。</span></div>`
    : '';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>QQ 消息</title>
<style>
  :root {
    --bg:#0f1218; --bg2:#151a23; --panel:#1b2129; --line:#2c333e;
    --text:#e8eef7; --dim:#98a2b3; --accent:#4b8bf5; --accent2:#7c5cff; --err:#ff6b6b;
  }
  @media (prefers-color-scheme: light) {
    :root { --bg:#eef2f8; --bg2:#f8fafc; --panel:#ffffff; --line:#dbe1ea;
      --text:#1f2937; --dim:#667085; --accent:#2f6fe4; --accent2:#6d5cff; --err:#c8353a; }
  }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100dvh; display:grid; place-items:center; padding:24px;
    background:radial-gradient(60% 50% at 20% 0%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 70%),
               radial-gradient(50% 45% at 90% 100%, color-mix(in srgb, var(--accent2) 20%, transparent), transparent 70%),
               linear-gradient(180deg, var(--bg), var(--bg2));
    color:var(--text); font:15px/1.55 -apple-system,"PingFang SC","Microsoft YaHei","Segoe UI",Roboto,sans-serif; }
  form { width:min(100%,380px); background:var(--panel); border:1px solid var(--line);
    border-radius:18px; padding:28px 24px; box-shadow:0 18px 50px rgba(8,12,20,.28); }
  h1 { margin:0 0 6px; font-size:18px; letter-spacing:.2px; }
  p { margin:0 0 20px; color:var(--dim); font-size:13px; }
  .fld { position:relative; display:block; }
  input { width:100%; min-height:46px; padding:0 46px 0 13px; border-radius:11px;
    border:1px solid var(--line); background:transparent; color:inherit; font:inherit; outline:none;
    transition:border-color .16s ease, box-shadow .16s ease; }
  input:focus { border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  /* 浏览器/密码管理器自带的「显示密码」图标会和页面上的按钮叠成两个小眼睛，
     这里把原生装饰一律隐藏，只留页面里的一个 */
  input::-ms-reveal, input::-ms-clear {
    display:none !important; width:0 !important; height:0 !important; margin:0 !important;
  }
  input::-webkit-credentials-auto-fill-button,
  input::-webkit-contacts-auto-fill-button,
  input::-webkit-textfield-decoration-container {
    display:none !important; visibility:hidden !important; pointer-events:none !important;
    width:0 !important; height:0 !important; margin:0 !important;
  }
  .eye { position:absolute; top:50%; right:6px; transform:translateY(-50%); width:36px; height:36px;
    display:grid; place-items:center; border:0; background:transparent; color:var(--dim);
    cursor:pointer; border-radius:8px; margin:0; padding:0; }
  .eye:hover { color:var(--text); }
  .eye svg { width:19px; height:19px; }
  .eye .off { display:none; }
  .fld.reveal .eye .on { display:none; }
  .fld.reveal .eye .off { display:block; }
  button.submit { margin-top:18px; width:100%; min-height:46px; border:0; border-radius:11px;
    background:linear-gradient(135deg,var(--accent),var(--accent2)); color:#fff;
    font-size:15px; font-weight:600; cursor:pointer; }
  button.submit:active { transform:translateY(1px); }
  .e { margin-top:12px; color:var(--err); font-size:13px; min-height:18px; }
  .hint { margin:0 0 16px; padding:10px 12px; border:1px solid var(--line); border-radius:11px;
    background:color-mix(in srgb, var(--accent) 12%, transparent); font-size:13px; color:var(--text); }
  .hint code { font:600 13px/1.4 ui-monospace,Menlo,Consolas,monospace; letter-spacing:.4px; }
  .hint span { display:block; margin-top:4px; color:var(--dim); font-size:12px; }
</style></head><body>
<form method="post" action="./auth">
  <h1>QQ 消息</h1>
  <p>请输入访问密码</p>
  ${initHint}
  <label class="fld" id="fld">
    <input id="pass" type="password" name="pass" autocomplete="current-password" autofocus required>
    <button class="eye" id="eye" type="button" aria-label="显示密码" aria-pressed="false">
      <svg class="on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/></svg>
      <svg class="off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3 3.6"/><path d="M6.3 7.8A17 17 0 0 0 2 12s3.6 6 10 6c1.4 0 2.6-.3 3.7-.7"/></svg>
    </button>
  </label>
  <button class="submit" type="submit">进入</button>
  <div class="e">${err}</div>
</form>
<script>
/* 小眼睛：只切 input.type，不改 DOM 结构，失焦、点击别处、密码管理器自动填充后都不消失 */
(function () {
  var fld = document.getElementById('fld');
  var inp = document.getElementById('pass');
  var btn = document.getElementById('eye');
  if (!fld || !inp || !btn) return;
  function paint() {
    var show = inp.type === 'text';
    fld.classList.toggle('reveal', show);
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
  }
  btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
  btn.addEventListener('click', function () {
    inp.type = inp.type === 'password' ? 'text' : 'password';
    paint();
    try { inp.focus({ preventScroll: true }); } catch (e) { inp.focus(); }
    var n = inp.value.length; try { inp.setSelectionRange(n, n); } catch (e) {}
  });
  inp.addEventListener('input', paint);
  paint();
})();
</script></body></html>`;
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
// 短超时版：只给状态查询用，避免登录代理无响应时页面一直转圈
function agentWithTimeout(agentPath, body, ms) {
  return new Promise(resolve => {
    const payload = body || '';
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } };
    const q = http.request({
      socketPath: AGENT_SOCK, path: agentPath, method: payload ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, r => {
      let out = '';
      r.setEncoding('utf8');
      r.on('data', d => { out += d; if (out.length > 262144) r.destroy(); });
      r.on('end', () => { try { done(JSON.parse(out)); } catch { done({ ok: false, error: 'agent-bad-json' }); } });
    });
    q.on('error', e => done({ ok: false, error: 'agent-unreachable: ' + e.message }));
    q.setTimeout(ms || 2500, () => { q.destroy(); done({ ok: false, error: 'agent-timeout' }); });
    q.end(payload || undefined);
  });
}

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
const staticCache = new Map(); // 静态文件 gzip 结果，按路径缓存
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
    // 直接打开 /auth（收藏、刷新、返回）也要能看见登录框，不能只认 POST
    if (req.method === 'GET' || req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(loginPage());
    }
    if (req.method !== 'POST') { res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('method not allowed'); }
    const pass = new URLSearchParams(await readBody(req, 4096)).get('pass') || '';
    if (!checkPass(pass)) {
      log('登录失败', req.socket.remoteAddress);
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(loginPage('密码不正确'));
    }
    log('登录成功', req.socket.remoteAddress);
    // 首次成功登录后关掉登录页上的初始密码提示（密码本身仍留在数据卷文件里供「设置」查看）
    try { fs.writeFileSync(FIRST_LOGIN_MARK, 'first login done\n', { mode: 0o600 }); } catch {}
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

  // ---- 页面设置：统一状态（QQ 登录态 + OneBot + 端口）----
  // 一处返回全部关键状态，避免前端多个请求各自超时导致「已登录/未登录」判断不一致。
  if (p === '/qq/status') {
    let qq = { reachable: false, state: 'unknown', ready: false, uin: '', message: '', updatedAt: '' };
    const st = await agentWithTimeout('/state', '', 2500);
    const s = st && st.state;
    if (st && st.ok && s && typeof s === 'object') {
      qq = {
        reachable: true,
        state: s.loginState == null ? 'unknown' : String(s.loginState),
        // ready 只认代理给出的内核登录事件，不再靠转发接口是否通来猜
        ready: !!(s.loggedIn || s.userLoggedIn),
        uin: String(s.uin || ''),
        message: String(s.lastError || ''),
        updatedAt: String(s.updatedAt || '')
      };
    } else {
      qq.message = (st && st.error) || '状态服务无响应';
    }
    const ob = obStatus();
    return sendJson(res, 200, {
      ok: true,
      port: PORT,
      loginUrl: (process.env.QQ_WEB_PUBLIC_PORT ? 'http://<宿主机IP>:' + process.env.QQ_WEB_PUBLIC_PORT : 'http://<宿主机IP>:<映射端口>') + '/',
      qq, onebot: ob, at: new Date().toISOString()
    });
  }

  // ---- 页面设置：网页访问端口（登录后可改）----
  if (p === '/qq/port') {
    if (req.method !== 'POST') {
      return sendJson(res, 200, { ok: true, port: PORT, file: PORT_FILE, host: HOST });
    }
    let body = {};
    try { body = JSON.parse((await readBody(req, 4096)) || '{}'); } catch { body = {}; }
    const n = Number(body.port);
    if (!Number.isInteger(n)) return sendJson(res, 400, { ok: false, error: '端口要填整数' });
    if (n < 1024 || n > 65535) return sendJson(res, 400, { ok: false, error: '端口范围是 1024-65535（1024 以下需要 root 权限）' });
    if (n === PORT) return sendJson(res, 200, { ok: true, port: PORT, unchanged: true });

    // 占用检测：先试着单独监听一次目标端口，能听就说明没被别的进程占用
    const busy = await new Promise(resolve => {
      const probe = net.createServer();
      probe.once('error', e => resolve(e.code === 'EADDRINUSE' ? 'in-use' : e.code || 'error'));
      probe.once('listening', () => probe.close(() => resolve('')));
      probe.listen(n, HOST);
    });
    if (busy === 'in-use') return sendJson(res, 409, { ok: false, error: '端口 ' + n + ' 已被占用，换一个' });
    if (busy) return sendJson(res, 400, { ok: false, error: '该端口不可用（' + busy + '）' });

    const prev = PORT;
    // 先把应答发出去，再动监听：server.close() 要等本连接上的请求结束，
    // 若在 close 之后再应答，这条请求会一直等 close，close 又在等它 → 互相卡死。
    sendJson(res, 200, {
      ok: true, port: n, previous: prev, switching: true,
      hint: '容器内已切到 ' + n + '。注意：docker 的 -p 映射不会自动跟着变，'
        + '请把 -p 宿主端口:' + n + ' 对齐（或重建容器）后再访问；'
        + '若切端口过程中出错，服务会自动退回 ' + prev + '。'
    });
    setImmediate(async () => {
      try {
        await new Promise((resolve, reject) => {
          server.close(e => (e ? reject(e) : resolve()));
          // 让 keep-alive 的空闲连接立刻断开，否则 close 会一直等它们
          try { server.closeIdleConnections?.(); } catch {}
        });
        await new Promise((resolve, reject) => {
          const onErr = e => { server.removeListener('listening', onOk); reject(e); };
          const onOk = () => { server.removeListener('error', onErr); resolve(); };
          server.once('error', onErr);
          server.once('listening', onOk);
          server.listen(n, HOST);
        });
        PORT = n;
        try { fs.writeFileSync(PORT_FILE, JSON.stringify({ port: n, at: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 }); }
        catch (e) { log('端口已切换但写入失败', e.message); }
        log('网页端口已改：' + prev + ' -> ' + n);
      } catch (e) {
        // 回滚：切回原端口，避免把页面弄丢
        try {
          await new Promise((resolve, reject) => {
            const onErr = err => { server.removeListener('listening', onOk); reject(err); };
            const onOk = () => { server.removeListener('error', onErr); resolve(); };
            server.once('error', onErr);
            server.once('listening', onOk);
            server.listen(prev, HOST);
          });
          PORT = prev;
        } catch {}
        log('网页端口切换失败，已退回 ' + prev + '：' + (e.message || e));
      }
    });
    return;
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
      const step = Number(q.step);
      if (Number.isFinite(step) && step >= 0 && step <= 9) payload.step = step;
      const sig = String(q.proofWaterSig || '').slice(0, 2048);
      if (sig) {
        payload.proofWaterSig = sig;
        payload.proofWaterRand = String(q.proofWaterRand || '').slice(0, 512);
        payload.proofWaterSid = String(q.proofWaterSid || '').slice(0, 512);
      }
      log('QQ 账密登录 uin=' + maskUin(uin), 'proofSig=' + (sig ? 'Y' : 'N'));
      return sendJson(res, 200, await agent('/login', JSON.stringify(payload)));
    }
    // 人机验证完成后留在浏览器里的那条地址：把它交给登录代理，
    // 由代理用链接里的 sig / uin-token 向腾讯换「设备验证二维码」。
    if (action === 'verify_link') {
      const link = String(q.url || '').trim().slice(0, 4096);
      let u = null;
      try { u = new URL(link); } catch { u = null; }
      if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname) {
        return sendJson(res, 400, { ok: false, error: 'link-invalid' });
      }
      const uin = String(q.uin || '').replace(/\D/g, '');
      // 链接里带验证票据，日志只记长度和 uin，绝不写整条地址
      log('QQ 用链接取验证二维码', 'uin=' + (uin ? maskUin(uin) : '-'), 'len=' + link.length);
      return sendJson(res, 200, await agentWithTimeout('/verify/link', JSON.stringify({ url: link, uin }), 32000));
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
    // 验证方式选择：内核用 o3 桥代腾讯验证页列出这次登录可用的方式。
    // 不传链接时内核用本次登录自己拿到的验证上下文，链接只作为补票手段。
    if (action === 'verify_methods') {
      const link = String(q.url || '').trim().slice(0, 4096);
      let u = null;
      if (link) { try { u = new URL(link); } catch { u = null; } }
      if (link && (!u || (u.protocol !== 'https:' && u.protocol !== 'http:'))) {
        return sendJson(res, 400, { ok: false, error: 'link-invalid' });
      }
      const uin = String(q.uin || '').replace(/\D/g, '');
      // 同样只记长度与 uin，不写整条地址
      log('QQ 读取验证方式', 'uin=' + (uin ? maskUin(uin) : '-'), 'len=' + link.length);
      return sendJson(res, 200, await agentWithTimeout('/verify/methods', JSON.stringify({ url: link, uin }), 20000));
    }
    if (action === 'verify_page_qr') {
      const uin = String(q.uin || '').replace(/\D/g, '');
      const link = String(q.url || '').trim().slice(0, 4096);
      const method = Number(q.method || 10) || 10;
      if (!/^\d{5,12}$/.test(uin) && !link) return sendJson(res, 400, { ok: false, error: 'uin-invalid' });
      log('QQ 验证方式取码', 'uin=' + (uin ? maskUin(uin) : '-'), 'method=' + method);
      return sendJson(res, 200, await agentWithTimeout('/verify/o3', JSON.stringify({ uin, url: link, method }), 20000));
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
  // 单文件页面只有 index.html：内存里缓存一份压缩结果，带 ETag/Last-Modified，
  // 浏览器重复打开只回 304，弱网和手机上快很多。
  let rel = decodeURIComponent(p);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const isHtml = file.endsWith('index.html');
    const etag = 'W/"' + crypto.createHash('sha1').update(data).digest('base64url').slice(0, 22) + '"';
    let mtime = '';
    try { mtime = fs.statSync(file).mtime.toUTCString(); } catch {}
    const inm = String(req.headers['if-none-match'] || '');
    if (inm && inm === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=3600' });
      return res.end();
    }
    const head = {
      'Content-Type': type,
      ETag: etag,
      'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=3600'
    };
    if (mtime) head['Last-Modified'] = mtime;
    const text = type.startsWith('text/') || type.includes('javascript') || type.includes('json');
    const gz = text && String(req.headers['accept-encoding'] || '').includes('gzip') && data.length > 1024;
    if (gz) {
      // 用 etag 作为缓存键，文件一改自动重新压缩
      let hit = staticCache.get(file);
      if (!hit || hit.tag !== etag) {
        hit = { tag: etag, buf: zlib.gzipSync(data, { level: 6 }) };
        staticCache.set(file, hit);
      }
      head['Content-Encoding'] = 'gzip';
      head['Vary'] = 'Accept-Encoding';
      head['Content-Length'] = hit.buf.length;
      res.writeHead(200, head);
      return res.end(hit.buf);
    }
    head['Content-Length'] = data.length;
    res.writeHead(200, head);
    res.end(data);
  });
});

bootstrapAuth();
ensureInitialPassword();
revStart();
server.listen(PORT, HOST, () => {
  log('网页服务已就绪 ' + publicHint() + ' · 初始密码文件 ' + INIT_PASS_FILE + '（登录后在「设置」里改密，改密后自动删除）');
});
