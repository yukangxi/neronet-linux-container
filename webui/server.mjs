// NeroNet Linux 容器内置网页服务（单实例版）
// 在容器内直接提供：扫码/聊天页面、OneBot 11/12 与 Satori 消息连接、QQ 登录代理转发。
// 不依赖 docker 命令，也不读写宿主路径；默认连接本地机器人和登录代理。
import http from 'node:http';
import { config, connection } from './bot-connection.mjs';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { renderAccessPage } from './access-page.mjs';
import { createFaceLoader } from './face-media.mjs';
import { createLocalMedia } from './local-media.mjs';
const BOOTSTRAP_TOOLS = process.env.QQ_BOOTSTRAP_TOOLS || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts');
const { bootstrapQQ, inspectInstalled, loadManifest, validateDeb } = await import(pathToFileURL(path.join(BOOTSTRAP_TOOLS, 'qq-bootstrap.mjs')).href);

const VERSION_FILE = process.env.NERONET_BUILD_INFO || '/opt/neronet/NeroNet/build-info.json';
const NATIVE_STATUS_URL = process.env.NERONET_STATUS_URL || 'http://127.0.0.1:5100/';
const MAX_API_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 192;
const MAX_QQ_DEB_BYTES = 300 * 1_000_000;
const LONG_UPLOAD_TIMEOUT_MS = 20 * 60 * 1000;
const AVATAR_CACHE_TTL = 12 * 3600 * 1000;
const avatarCache = new Map();
const GROUP_AVATAR_BASE = String(process.env.QQ_GROUP_AVATAR_BASE || 'https://p.qlogo.cn/gh').replace(/\/+$/, '');

// QQ 手动上传安装状态。端点仍受网页会话保护；即使 QQ 和登录代理尚未启动，
// 已登录网页的用户也可以上传安装包并交给 bootstrapQQ 校验安装。
const QQ_VERSION = String(process.env.QQ_VERSION || '3.2.36-55539');
const QQ_ARCH = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : process.arch;
let qqInstallStatus = {
  status: 'idle', installed: false, version: QQ_VERSION, arch: QQ_ARCH,
  filename: '', size: 0, received: 0, error: ''
};
let qqInstallPromise = null;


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
// 统一格式为「ISO8601 时间 内容」，不加来源标签；首次启动的访问密码由入口脚本打印。
const log = (...a) => {
  try {
    process.stdout.write(new Date().toISOString() + ' ' + a.map(v => String(v)).join(' ') + '\n');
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
function loginPage(error = '') {
  const init = initialPassInfo();
  const initialPassword = init.exists && init.password && !init.firstLogin && !init.changed ? init.password : '';
  return renderAccessPage({ error, initialPassword });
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

let settings, bot, configError = '', switching = false;
async function bootConnection() {
  try {
    settings = config(readObject(OB_CFG_FILE) || {});
    bot = connection(settings, publishEvent, onebotToken);
    await bot.start();
  } catch (err) {
    configError = err.message;
    log('消息连接未启动', configError);
    settings ??= config({ forwardUrl: 'http://127.0.0.1:3000', reverseHost: '127.0.0.1', reversePort: 3002 });
  }
}
function obStatus() {
  if (bot) return bot.status();
  const { forwardToken, reverseToken, ...safe } = settings;
  return { ...safe, ok: true, forwardTokenSet: !!forwardToken, reverseTokenSet: !!reverseToken,
    connected: false, listening: false, live: false, lastError: configError };
}
async function onebot(action, body) {
  if (switching || !bot) return { status: 0, error: configError || '消息连接切换中' };
  return bot.action(action, JSON.parse(body || '{}'));
}
async function saveConnection(req, res) {
  if (req.method === 'GET') return sendJson(res, 200, obStatus());
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '请用 POST 提交' });
  const raw = await readBody(req, 16384);
  if (switching) return sendJson(res, 409, { ok: false, error: '正在切换连接' });
  let next, candidate;
  try {
    next = config(JSON.parse(raw), settings);
    candidate = connection(next, publishEvent, onebotToken);
  } catch (err) { return sendJson(res, 400, { ok: false, error: err instanceof SyntaxError ? '配置 JSON 无效' : err.message }); }
  switching = true;
  bot?.stop();
  pendingReads.clear(); dropCache();
  try {
    await candidate.start();
    fs.mkdirSync(path.dirname(OB_CFG_FILE), { recursive: true });
    const temp = OB_CFG_FILE + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, OB_CFG_FILE);
    bot = candidate; settings = next; configError = '';
    log('消息连接已保存', next.protocol, next.mode, next.transport);
    return sendJson(res, 200, obStatus());
  } catch (err) {
    candidate.stop(); bot = undefined;
    try { bot = connection(settings, publishEvent, onebotToken); await bot.start(); }
    catch (restore) { configError = restore.message; }
    return sendJson(res, err.code ? 500 : 409, { ok: false, error: err.code ? '保存失败，请检查数据卷权限' : '监听失败 ' + err.message });
  } finally { switching = false; }
}

const EVENT_TYPES = new Set(['message', 'message_sent', 'notice', 'request', 'meta_event']);
const eventClients = new Map();
let eventSequence = 0;
function publishEvent(event) {
  if (!event || !EVENT_TYPES.has(event.post_type)) return;
  if (event.post_type === 'meta_event' && event.meta_event_type === 'heartbeat') return;
  const text = JSON.stringify(event);
  // The chat page uses events to invalidate visible history; media payloads still use actions.
  if (Buffer.byteLength(text) > 256 * 1024) return;
  const payload = 'id: ' + (++eventSequence) + '\nevent: onebot\ndata: ' + text + '\n\n';
  for (const [client, info] of eventClients) {
    if (Date.now() >= info.expires || !client.write(payload)) {
      client.end(); eventClients.delete(client);
    }
  }
  if (event.post_type !== 'meta_event') {
    dropCache('get_group_msg_history|'); dropCache('get_friend_msg_history|');
  }
}
function closeEventClients() {
  for (const [client] of eventClients) client.end();
  eventClients.clear();
}
function attachEvents(req, res) {
  if (eventClients.size >= 32) return sendJson(res, 429, { ok: false, error: 'event-client-limit' });
  const payload = cookieOf(req).split('.')[0];
  const expires = Number(Buffer.from(payload, 'base64url').toString());
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'
  });
  res.write('event: ready\ndata: ' + JSON.stringify({ live: obStatus().live, transport: 'sse' }) + '\n\n');
  eventClients.set(res, { expires });
  const heartbeat = setInterval(() => {
    if (Date.now() >= expires || !res.write(': heartbeat\n\n')) res.end();
  }, 25000);
  heartbeat.unref();
  res.on('close', () => { clearInterval(heartbeat); eventClients.delete(res); });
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

async function serveGroupAvatar(req, res, gid) {
  const now = Date.now();
  let cached = avatarCache.get(gid);
  if (!cached || cached.expires <= now) {
    try {
      const upstream = await fetch(GROUP_AVATAR_BASE + '/' + gid + '/' + gid + '/100/', {
        headers: { 'User-Agent': 'NeroNet WebUI', Accept: 'image/*' },
        signal: AbortSignal.timeout(8000), redirect: 'error'
      });
      if (!upstream.ok) throw new Error('avatar upstream ' + upstream.status);
      const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!/^image\/(?:png|jpeg|gif|webp)$/.test(type)) throw new Error('avatar content type');
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new Error('avatar size');
      cached = { bytes, type, expires: now + AVATAR_CACHE_TTL };
      if (avatarCache.size >= 512) avatarCache.delete(avatarCache.keys().next().value);
      avatarCache.set(gid, cached);
    } catch (error) {
      if (!cached) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('avatar unavailable');
      }
    }
  }
  res.writeHead(200, {
    'Content-Type': cached.type, 'Content-Length': cached.bytes.length,
    'Cache-Control': 'private, max-age=43200'
  });
  return res.end(req.method === 'HEAD' ? undefined : cached.bytes);
}

const CACHE_TTL = {
  get_login_info: 10000, get_status: 3000, get_version_info: 300000,
  get_supported_actions: 30000, get_group_list: 30000, get_friend_list: 30000,
  get_friends_with_category: 30000, get_group_info: 30000, get_stranger_info: 30000,
  get_group_member_list: 60000, get_group_member_info: 30000,
  get_group_msg_history: 2000, get_friend_msg_history: 2000,
  fetch_sys_faces: 300000, fetch_face_entity: 300000, get_image: 15000,
  get_file: 15000, get_forward_msg: 15000
};
const cache = new Map();
const pendingReads = new Map();
const staticCache = new Map();
let cacheGeneration = 0;
function dropCache(prefix = '') {
  cacheGeneration++;
  for (const k of cache.keys()) if (!prefix || k.startsWith(prefix)) cache.delete(k);
}
function putCache(key, result) {
  if (Buffer.byteLength(result.text) > 512 * 1024) return;
  if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), ...result });
}
async function cachedOnebot(action, body = '{}') {
  const ttl = CACHE_TTL[action];
  if (!ttl) {
    const result = await onebot(action, body);
    // A failed send may still have side effects; never retry it automatically.
    dropCache();
    return { ...result, cache: 'BYPASS' };
  }
  const key = action + '|' + body;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return { ...hit, cache: 'HIT' };
  if (pendingReads.has(key)) return { ...await pendingReads.get(key), cache: 'JOIN' };
  const generation = cacheGeneration;
  const request = onebot(action, body).then(result => {
    if (result.status === 200) {
      let json;
      try { json = JSON.parse(result.text); } catch {}
      if (json?.status === 'ok' && generation === cacheGeneration) putCache(key, result);
    }
    return result;
  }).finally(() => { if (pendingReads.get(key) === request) pendingReads.delete(key); });
  pendingReads.set(key, request);
  return { ...await request, cache: 'MISS' };
}
async function actionJson(action, params = {}) {
  const response = await cachedOnebot(action, JSON.stringify(params));
  if (!response.status) return { status: 'failed', message: response.error || 'qq-unreachable' };
  try { return JSON.parse(response.text); }
  catch { return { status: 'failed', message: 'onebot-bad-json' }; }
}
function readObject(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function bootstrapMetrics() {
  let fd;
  try {
    fd = fs.openSync(path.join(DATA, 'metrics.jsonl'), 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(16384, size);
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, size - length);
    for (const line of buf.toString('utf8').split('\n').reverse()) {
      let value; try { value = JSON.parse(line); } catch { continue; }
      if (value.event !== 'qq-bootstrap') continue;
      return { status: value.status, durationMs: value.durationMs, at: value.at, architecture: value.architecture };
    }
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
  return null;
}
async function nativeStatus() {
  try {
    const result = await fetch(NATIVE_STATUS_URL, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(1500) });
    const value = await result.json();
    return { reachable: true, ready: !!value.ready, state: String(value.state || (value.ready ? 'attached' : 'starting')), reason: value.reason == null ? '' : String(value.reason), waitingForLogin: !!value.waitingForLogin };
  } catch { return { reachable: false, ready: false, state: 'unavailable', reason: '', waitingForLogin: false }; }
}
async function runtimeInfo() {
  const build = readObject(VERSION_FILE) || {};
  const marker = readObject(path.join(process.env.QQ_INSTALL_DIR || '/opt/QQ', '.installed.json')) || {};
  return {
    ok: true, version: String(build.version || process.env.NERONET_VERSION || 'unknown'),
    build: String(process.env.NERONET_LOCAL_BUILD || build.version || 'local'), platform: process.platform, arch: process.arch,
    web: { port: PORT, uptimeSeconds: Math.floor(process.uptime()), memoryBytes: process.memoryUsage().rss, cacheEntries: cache.size },
    qq: { version: String(marker.version || process.env.QQ_VERSION || ''), installed: !!marker.version, bootstrap: bootstrapMetrics() },
    native: await nativeStatus(), onebot: obStatus(), at: new Date().toISOString()
  };
}

function qqManifestPath() {
  const serverDir = path.dirname(fileURLToPath(import.meta.url));
  return process.env.QQ_BOOTSTRAP_MANIFEST || path.join(process.env.QQ_BOOTSTRAP_TOOLS || path.resolve(serverDir, '../'), 'qq-versions.json');
}
async function qqInstallManifest() { return loadManifest(qqManifestPath(), QQ_VERSION); }
function qqVersionMatches(actual, expected) { if (typeof actual !== 'string') return false; if (actual === expected) return true; if (!actual.startsWith(expected + '-')) return false; return /^[0-9]+(?:[.+~:-][0-9A-Za-z.+~:-]+)*$/.test(actual.slice(expected.length + 1)); }
function qqInstallSnapshot(fingerprint = qqInstallStatus.manifestFingerprint, version = qqInstallStatus.version || QQ_VERSION) {
  const marker = readObject(path.join(process.env.QQ_INSTALL_DIR || '/opt/QQ', '.installed.json')) || {};
  const markerInstalled = !!(fingerprint && marker.schemaVersion === 1 && marker.package === 'linuxqq' && marker.architecture === QQ_ARCH &&
    qqVersionMatches(marker.version, version) && marker.manifestSha256 === fingerprint &&
    typeof marker.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(marker.sha256) &&
    (!marker.sha256Expected || marker.sha256 === marker.sha256Expected));
  const { manifestFingerprint, ...visible } = qqInstallStatus;
  return { ...visible, installed: markerInstalled || !!(qqInstallStatus.installed && manifestFingerprint === fingerprint) };
}
async function qqReleaseInfo() {
  const manifest = await qqInstallManifest(); const entry = manifest.arch[QQ_ARCH];
  if (!entry) return { manifest, entry: null, fingerprint: '' };
  const fingerprint = entry.sha256 || crypto.createHash('sha256').update(await fs.promises.readFile(qqManifestPath())).digest('hex');
  return { manifest, entry, fingerprint };
}
function qqOriginAllowed(req) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  try { const parsed = new URL(origin); return parsed.host === req.headers.host && ['http:', 'https:'].includes(parsed.protocol); } catch { return false; }
}
async function writeUploadedDeb(req, target, limit) {
  const declared = Number(req.headers['content-length'] || 0);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('QQ 安装包大小限制无效');
  if (declared > limit) { req.resume(); throw Object.assign(new Error('安装包超过当前架构允许的大小'), { statusCode: 413 }); }
  await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = target + '.upload-' + crypto.randomBytes(12).toString('hex');
  const handle = await fs.promises.open(temp, 'wx', 0o600); let received = 0;
  try {
    for await (const chunk of req) {
      received += chunk.length; qqInstallStatus.received = received;
      if (received > limit) throw Object.assign(new Error('安装包超过当前架构允许的大小'), { statusCode: 413 });
      let offset = 0;
      while (offset < chunk.length) { const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null); if (bytesWritten <= 0) throw new Error('无法完整写入 QQ 安装包'); offset += bytesWritten; }
    }
    if (received === 0) throw Object.assign(new Error('没有收到安装包内容'), { statusCode: 400 });
    await handle.sync(); await handle.close(); await fs.promises.rename(temp, target); return received;
  } catch (error) { req.resume(); await handle.close().catch(() => {}); await fs.promises.rm(temp, { force: true }).catch(() => {}); throw error; }
}
async function qqInstallResponse(res) {
  const { manifest, entry, fingerprint } = await qqReleaseInfo();
  if (!entry) return sendJson(res, 400, { ok: false, error: `当前系统架构 ${QQ_ARCH} 不支持 QQ 安装；仅支持 amd64 和 arm64` });
  return sendJson(res, 200, { ok: true, ...qqInstallSnapshot(fingerprint, manifest.version), version: manifest.version, arch: QQ_ARCH, releaseId: manifest.releaseId || '', filename: entry.filename, size: entry.size, sha256: entry.sha256, officialUrl: entry.urls[0], maxBytes: MAX_QQ_DEB_BYTES, package: manifest.package });
}
async function handleQQInstall(req, res) {
  if (req.method === 'GET') return qqInstallResponse(res);
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '请使用 GET 或 POST' });
  if (!qqOriginAllowed(req)) { req.resume(); return sendJson(res, 403, { ok: false, error: '请求来源不匹配' }); }
  if (qqInstallPromise) { req.resume(); return sendJson(res, 409, { ok: false, error: '已有 QQ 安装任务正在执行', ...qqInstallSnapshot() }); }
  const { manifest, entry, fingerprint } = await qqReleaseInfo();
  if (!entry) return sendJson(res, 400, { ok: false, error: `当前系统架构 ${QQ_ARCH} 不支持 QQ 安装；仅支持 amd64 和 arm64` });
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim();
  if (contentType && !['application/octet-stream', 'application/vnd.debian.binary-package'].includes(contentType)) { req.resume(); return sendJson(res, 415, { ok: false, error: '请上传 Debian .deb 二进制文件' }); }
  const uploadName = String(req.headers['x-qq-filename'] || '');
  if (uploadName && path.basename(uploadName) !== entry.filename) { req.resume(); return sendJson(res, 400, { ok: false, error: `文件名应为 ${entry.filename}` }); }
  const cacheRoot = path.resolve((process.env.QQ_DEB_CACHE_DIR || path.join(DATA, 'qq-cache')).split(path.delimiter).filter(Boolean)[0] || path.join(DATA, 'qq-cache'));
  const target = path.join(cacheRoot, manifest.version, entry.filename);
  qqInstallStatus = { status: 'receiving', installed: false, version: manifest.version, arch: QQ_ARCH, filename: entry.filename, size: entry.size, received: 0, error: '', manifestFingerprint: fingerprint };
  const uploadLimit = Math.min(MAX_QQ_DEB_BYTES, Number.isSafeInteger(entry.size) ? entry.size : MAX_QQ_DEB_BYTES);
  const task = (async () => {
    try {
      const received = await writeUploadedDeb(req, target, uploadLimit);
      if (Number.isSafeInteger(entry.size) && received !== entry.size) throw new Error('安装包大小与清单不一致');
      qqInstallStatus.status = 'validating'; await validateDeb(target, { entry, version: manifest.version, arch: QQ_ARCH });
      qqInstallStatus.status = 'installing'; const result = await bootstrapQQ({ env: { ...process.env, QQ_VERSION: manifest.version, QQ_DEB_CACHE_DIR: cacheRoot, QQ_FORCE_DOWNLOAD: '0' }, logger: line => log('QQ 网页安装', String(line)) });
      const installed = await inspectInstalled(path.resolve(process.env.QQ_INSTALL_DIR || '/opt/QQ'), { version: manifest.version, arch: QQ_ARCH, requireHook: true, manifestSha256: fingerprint });
      if (!installed.valid || !installed.markerValid || !qqVersionMatches(result.version, manifest.version) || result.status === 'retained-previous') throw new Error(`QQ 安装后检查失败：${installed.reason || '没有安装目标版本'}`);
      await fs.promises.mkdir(DATA, { recursive: true });
      await fs.promises.writeFile(path.join(DATA, 'qq-web-install.ready'), JSON.stringify({ version: result.version, arch: QQ_ARCH, fingerprint, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
      qqInstallStatus = { ...qqInstallStatus, ...result, status: 'installed', installed: true, received, error: '' }; return qqInstallSnapshot(fingerprint, manifest.version);
    } catch (error) { qqInstallStatus = { ...qqInstallStatus, status: 'failed', installed: false, error: String(error.message || 'QQ 安装失败').slice(0, 240) }; throw error; }
  })();
  qqInstallPromise = task;
  try { return sendJson(res, 200, { ok: true, ...(await task) }); }
  catch (error) { return sendJson(res, Number(error.statusCode) || 422, { ok: false, ...qqInstallSnapshot(), error: qqInstallStatus.error }); }
  finally { if (qqInstallPromise === task) qqInstallPromise = null; }
}

const loadFace = createFaceLoader(actionJson);
const localMedia = createLocalMedia(DATA);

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
  // A paused supervisor can leave a recent QR on disk after QQ exits.
  try {
    const result = JSON.parse(fs.readFileSync(path.join(DATA, 'bot', 'startup-result.json'), 'utf8'));
    if (result.state === 'attach-failed' && result.retry === 'manual' && result.reason === 'NERONET_NATIVE_CLOSED') {
      return { state: 'stopped', rows: null, message: 'QQ 已退出，自动重试已暂停。请检查容器日志，恢复 QQ 后再刷新。' };
    }
  } catch { /* Older deployments may not provide startup status. */ }
  // 本机仍有登录记录时，QQ 会自动登录；这时再申请二维码会触发内核崩溃重启。
  try {
    const st = await agentWithTimeout('/state', '', 1500);
    if (st && st.ok && st.state && st.state.autoLoginPending) {
      return {
        state: 'pending', rows: null, autoLoginPending: true,
        message: '检测到本机登录记录，正在自动登录 QQ；需要扫码请先清除记录。'
      };
    }
  } catch {}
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
  const declared = Number(req.headers['content-length'] || 0);
  const chunks = [];
  let length = 0;
  if (declared > limit) {
    req.resume();
    throw Object.assign(new Error('请求内容超过大小限制'), { statusCode: 413 });
  }
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > limit) { req.resume(); throw Object.assign(new Error('请求内容超过大小限制'), { statusCode: 413 }); }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/* ---------------- 路由 ---------------- */
const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(error => {
    if (res.headersSent) { res.destroy(); return; }
    const code = Number(error.statusCode) || 500;
    sendJson(res, code, { ok: false, error: code < 500 ? error.message : '网页服务暂时无法完成请求' });
    if (code >= 500) log('web request failed', error.message);
  });
});
// 官方 QQ 安装包接近 200 MB，慢网络上传可能超过 Node 默认的 5 分钟请求超时。
server.requestTimeout = LONG_UPLOAD_TIMEOUT_MS;
server.headersTimeout = 60 * 1000;
async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  // Liveness is deliberately independent from QQ login: an unlogged-in QQ should not
  // cause Docker to restart a healthy web service. /readyz reports attachment separately.
  if (p === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, { ok: true, service: 'web', at: new Date().toISOString() });
  }
  if (p === '/readyz' && (req.method === 'GET' || req.method === 'HEAD')) {
    const st = await agentWithTimeout('/state', '', 1500);
    const state = st && st.state && typeof st.state === 'object' ? st.state : null;
    const attached = !!(st && st.ok && state && (state.loggedIn || state.userLoggedIn));
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, attached ? 200 : 503, {
      ok: attached, service: 'web', qq: { available: !!state, attached },
      at: new Date().toISOString()
    });
  }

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

  if (p === '/qq/install') return handleQQInstall(req, res);

  const mediaFile = /^\/media\/file\/([A-Za-z0-9_-]{32})$/.exec(p);
  if (mediaFile && ['GET', 'HEAD'].includes(req.method)) return localMedia.serve(mediaFile[1], req, res);
  const groupAvatar = /^\/media\/group-avatar\/(\d{5,12})$/.exec(p);
  if (groupAvatar && ['GET', 'HEAD'].includes(req.method)) return serveGroupAvatar(req, res, groupAvatar[1]);
  if (/^\/media\/face\/\d{1,5}$/.test(p) && req.method === 'GET') {
    try {
      const face = await loadFace(p.split('/').at(-1));
      res.writeHead(200, { 'Content-Type': face.type, 'Content-Length': face.bytes.length, 'Cache-Control': 'private, max-age=86400' });
      return res.end(face.bytes);
    } catch { return sendJson(res, 404, { ok: false, error: '表情资源暂不可用' }); }
  }
  if (p === '/events' && req.method === 'GET') return attachEvents(req, res);
  if (p === '/qq/runtime' && req.method === 'GET') return sendJson(res, 200, await runtimeInfo());
  if (p === '/qq/capabilities' && req.method === 'GET') {
    const result = await actionJson('get_supported_actions');
    const available = result.status === 'ok' && Array.isArray(result.data);
    return sendJson(res, 200, {
      ok: true, available, source: 'neronet', protocol: settings.protocol,
      actions: available ? result.data.filter(x => typeof x === 'string') : [],
      events: { transport: 'sse', live: obStatus().live, url: 'events' },
      ...available ? {} : { error: result.message || result.wording || '能力查询暂不可用' }
    });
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
        autoLoginPending: !!s.autoLoginPending,
        bootId: s.bootId == null ? '' : String(s.bootId),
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
      closeEventClients();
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
      closeEventClients();
      log('访问密码已修改，初始密码文件已删除，其他设备的登录已失效');
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      log('修改访问密码失败', e.message);
      return sendJson(res, 500, { ok: false, error: '写入失败，请检查数据卷权限' });
    }
  }

  if (p === '/qq/onebot') return saveConnection(req, res);

  if (p === '/qq/auto-login/clear') {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '请用 POST 提交' });
    return sendJson(res, 200, await agentWithTimeout('/auto-login/clear', '{}', 15000));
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
    if (req.method !== 'POST') return sendJson(res, 405, { status: 'failed', message: '请用 POST 调用动作' });
    const action = p.slice(5);
    if (!/^[a-z_][a-z0-9_]{1,40}$/.test(action)) return sendJson(res, 400, { status: 'failed', retcode: -1, message: 'bad-action' });
    const body = (await readBody(req, MAX_API_BYTES)) || '{}';
    let params;
    try { params = JSON.parse(body); } catch { return sendJson(res, 400, { status: 'failed', message: '请求需要有效的 JSON' }); }
    if (!params || Array.isArray(params) || typeof params !== 'object') return sendJson(res, 400, { status: 'failed', message: '动作参数需要 JSON 对象' });
    const result = await localMedia.augment(action, await cachedOnebot(action, JSON.stringify(params)));
    if (!result.status) return sendJson(res, 502, { status: 'failed', retcode: -1, message: result.error || 'qq-unreachable' });
    res.writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': result.cache });
    return res.end(result.text);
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

  // Only browser assets are public within an authenticated session. Server modules stay private.
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); return res.end(); }
  let rel;
  try { rel = decodeURIComponent(p); } catch { return sendJson(res, 400, { ok: false, error: 'bad-path' }); }
  if (rel === '/' || rel === '') rel = '/index.html';
  const allowed = new Set(['.html', '.css', '.js', '.png', '.jpg', '.jpeg', '.svg', '.webp', '.ico', '.webmanifest']);
  const rootPath = path.resolve(ROOT);
  const file = path.resolve(rootPath, '.' + rel);
  if (!file.startsWith(rootPath + path.sep) || !allowed.has(path.extname(file).toLowerCase())) { res.writeHead(404); return res.end('not found'); }
  let real;
  try { real = await fs.promises.realpath(file); } catch { res.writeHead(404); return res.end('not found'); }
  if (!real.startsWith(rootPath + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  const stat = await fs.promises.stat(real);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) { res.writeHead(404); return res.end('not found'); }
  const revision = stat.size + ':' + stat.mtimeMs + ':' + stat.ctimeMs;
  let asset = staticCache.get(real);
  if (!asset || asset.revision !== revision) {
    const data = await fs.promises.readFile(real);
    const type = MIME[path.extname(real).toLowerCase()] || 'application/octet-stream';
    const text = type.startsWith('text/') || type.includes('javascript') || type.includes('json');
    asset = { revision, data, type, etag: 'W/"' + crypto.createHash('sha1').update(data).digest('base64url').slice(0, 22) + '"', modified: stat.mtime.toUTCString(), gzip: text && data.length > 1024 ? zlib.gzipSync(data, { level: 6 }) : null };
    if (staticCache.size >= 24) staticCache.delete(staticCache.keys().next().value);
    staticCache.set(real, asset);
  }
  const head = { 'Content-Type': asset.type, 'ETag': asset.etag, 'Last-Modified': asset.modified, 'Cache-Control': 'private, no-cache', 'Vary': 'Accept-Encoding' };
  if (String(req.headers['if-none-match'] || '') === asset.etag) { res.writeHead(304, head); return res.end(); }
  const compressed = asset.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  const bytes = compressed ? asset.gzip : asset.data;
  if (compressed) head['Content-Encoding'] = 'gzip';
  head['Content-Length'] = bytes.length;
  res.writeHead(200, head);
  res.end(req.method === 'HEAD' ? undefined : bytes);
}

bootstrapAuth();
ensureInitialPassword();
await bootConnection();
server.listen(PORT, HOST, () => {
  log('网页服务已就绪 …· 初始密码文件 ' + INIT_PASS_FILE);
});
