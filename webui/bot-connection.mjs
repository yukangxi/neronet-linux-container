import fs from 'node:fs';
import tls from 'node:tls';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { dial, upgrade, websocket } from './bot-websocket.mjs';
import { adapter } from './bot-protocols.mjs';

export function config(patch = {}, previous = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('配置应为 JSON 对象');
  const c = {
    protocol: 'onebot11', mode: 'forward', transport: 'http',
    forwardUrl: process.env.QQ_OB_URL || 'http://127.0.0.1:3000', forwardToken: '',
    reverseHost: process.env.QQ_OB_REVERSE_HOST || '127.0.0.1', reversePort: Number(process.env.QQ_OB_REVERSE_PORT || 3002),
    reverseToken: '', reversePath: '/', reverseTls: false, tlsCert: '', tlsKey: '', tlsCa: '', platform: 'qq', selfId: ''
  };
  for (const key of Object.keys(c)) {
    if (Object.hasOwn(previous, key)) c[key] = previous[key];
    if (Object.hasOwn(patch, key)) c[key] = patch[key];
    if (key === 'reversePort') c[key] = Number(c[key]);
    else if (key === 'reverseTls') {
      if (typeof c[key] !== 'boolean') throw Error('reverseTls 应为布尔值');
    } else if (typeof c[key] !== 'string' || c[key].length > 2048 || /[\x00-\x1f\x7f]/.test(c[key])) throw Error(key + ' 无效');
    else if (!key.endsWith('Token')) c[key] = c[key].trim();
  }
  // Old stored files and old settings forms only supplied mode.
  if (!Object.hasOwn(patch, 'transport') && patch.mode && (patch.mode !== previous.mode || !previous.transport)) c.transport = c.mode === 'reverse' ? 'ws' : 'http';
  if (!['onebot11', 'onebot12', 'satori'].includes(c.protocol) || !['forward', 'reverse'].includes(c.mode) || !['http', 'ws'].includes(c.transport)) throw Error('协议或连接方式无效');
  if (c.protocol === 'satori' && c.mode === 'reverse' && c.transport === 'ws') throw Error('Satori 仅支持正向 WebSocket 或 Webhook');
  if (!Number.isInteger(c.reversePort) || c.reversePort < 1 || c.reversePort > 65535) throw Error('监听端口范围为 1-65535');
  c.reverseHost = c.reverseHost.replace(/^\[(.+)\]$/, '$1');
  if (!/^[a-z0-9.:-]{1,253}$/i.test(c.reverseHost)) throw Error('监听地址无效');
  if (!/^\/[\w./~-]*$/.test(c.reversePath) || c.reversePath.startsWith('//') || c.reversePath.split('/').some(x => ['.', '..'].includes(x))) throw Error('监听路径无效');
  for (const key of ['platform', 'selfId', 'forwardToken', 'reverseToken']) {
    if (/[^\x20-\x7e]/.test(c[key])) throw Error(key + ' 需要可打印 ASCII 字符');
  }
  let url;
  try { url = new URL(c.forwardUrl); } catch { throw Error('正向地址无效'); }
  if (url.username || url.password || url.search || url.hash || !['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) throw Error('地址不能包含凭据、查询参数或片段，请单独填写令牌');
  if (c.mode === 'forward' || c.transport === 'http') {
    const ws = c.transport === 'ws';
    if (ws !== url.protocol.startsWith('ws')) throw Error(ws ? '正向 WS 需要 ws:// 或 wss://' : 'HTTP 动作需要 http:// 或 https://');
  }
  return c;
}

function pem(file) {
  if (!file.startsWith('/')) throw Error();
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw Error();
  return fs.readFileSync(file);
}
function tlsOptions(c) {
  try {
    const ca = c.tlsCa && /^(https|wss):/.test(c.forwardUrl) && !(c.mode === 'reverse' && c.transport === 'ws') ? pem(c.tlsCa) : undefined;
    if (ca) new crypto.X509Certificate(ca);
    let server;
    if (c.mode === 'reverse' && c.reverseTls) {
      server = { cert: pem(c.tlsCert), key: pem(c.tlsKey), minVersion: 'TLSv1.2' };
      tls.createSecureContext(server);
    }
    return { ca, server };
  } catch { throw Error('TLS 配置无效，请检查 PEM 文件绝对路径、权限和证书密钥匹配情况'); }
}
function same(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b || '');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function authorized(req, c, raw) {
  if (!c.reverseToken) return true;
  if (c.protocol === 'onebot11' && c.transport === 'http') {
    const signature = crypto.createHmac('sha1', c.reverseToken).update(raw).digest('hex');
    return same('sha1=' + signature, req.headers['x-signature']);
  }
  if (req.headers.authorization != null || c.protocol === 'satori') return same('Bearer ' + c.reverseToken, req.headers.authorization);
  return same(c.reverseToken, new URLSearchParams(req.url.split('?')[1]).get('access_token'));
}

export function connection(c, publish, localToken = () => '') {
  const tlsConfig = tlsOptions(c);
  const satori = c.protocol === 'satori', v12 = c.protocol === 'onebot12';
  const incoming = c.mode === 'reverse', ws = c.transport === 'ws';
  const base = new URL(c.forwardUrl);
  base.protocol = base.protocol.replace('ws', 'http');
  if (satori && !base.pathname.replace(/\/+$/, '').endsWith('/v1')) base.pathname = base.pathname.replace(/\/+$/, '') + '/v1';
  const auth = () => {
    const token = c.forwardToken || (c.protocol === 'onebot11' && !ws && base.origin === new URL(process.env.QQ_OB_URL || 'http://127.0.0.1:3000').origin ? localToken() : '');
    return token ? { Authorization: 'Bearer ' + token } : {};
  };
  const abort = new AbortController();
  const { signal } = abort;
  const pending = new Map();
  let server, socket, write, heartbeat, retry, pollTimer, sn, ready = false, since = '', lastError = '', lastEvent = '', client = '', delay = 1000, polling = false;
  const host = c.reverseHost.includes(':') ? `[${c.reverseHost}]` : c.reverseHost;
  const reverseUrl = `${c.transport}${c.reverseTls ? 's' : ''}://${host}:${c.reversePort}${c.reversePath}`;
  function status() {
    const { forwardToken, reverseToken, ...settings } = c;
    return { ...settings, ok: true, forwardTokenSet: !!forwardToken, reverseTokenSet: !!reverseToken,
      reverseUrl, listening: !!server?.listening, connected: ready, client, since, lastError, lastEvent,
      live: ws ? ready : incoming ? !!server?.listening : polling };
  }
  function post(route, params, headers = {}) {
    const url = new URL(base);
    if (route) url.pathname = url.pathname.replace(/\/+$/, '') + '/' + route;
    const body = JSON.stringify(params);
    return new Promise((resolve, reject) => {
      const req = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'POST', ca: tlsConfig.ca, signal,
        headers: { ...auth(), ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      }, res => {
        let size = 0;
        const chunks = [];
        res.on('data', chunk => {
          size += chunk.length;
          if (size > 12 * 1024 * 1024) return res.destroy(Error('响应过大'));
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) return reject(Error('HTTP ' + res.statusCode));
          try { resolve(size ? JSON.parse(Buffer.concat(chunks).toString()) : null); }
          catch { reject(Error('上游返回无效 JSON')); }
        });
      });
      const timer = setTimeout(() => req.destroy(Error('HTTP 请求超时')), 20000);
      req.on('close', () => clearTimeout(timer));
      req.on('error', reject);
      req.end(body);
    });
  }
  function rpc(action, params, headers) {
    if (satori || (!v12 && !ws)) return post(action, params, headers);
    const packet = { action, params };
    if (v12 && c.selfId && !['get_latest_events','get_supported_actions','get_status','get_version'].includes(action)) packet.self = { platform: c.platform, user_id: c.selfId };
    if (!ws) return post('', packet);
    return new Promise((resolve, reject) => {
      if (!ready || socket?.destroyed) return reject(Error('WebSocket 未连接'));
      if (pending.size >= 128) return reject(Error('等待响应的动作过多'));
      const echo = crypto.randomUUID();
      if (!write(JSON.stringify({ ...packet, echo }))) return reject(Error('WS 写入失败'));
      const timer = setTimeout(() => { pending.delete(echo); reject(Error('WS 响应超时')); }, 20000);
      pending.set(echo, { resolve, reject, timer });
    });
  }
  const protocol = adapter(c, rpc, event => {
    if (signal.aborted) return;
    lastEvent = new Date().toISOString();
    publish(event);
  });
  async function action(name, params) {
    try {
      const result = await protocol.action(name, params);
      if (!result || typeof result !== 'object') throw Error('动作响应无效');
      if (!ws) lastError = '';
      return { status: 200, text: JSON.stringify(result) };
    } catch (err) {
      const error = err.code || err.message;
      lastError = error;
      return { status: 0, error };
    }
  }
  function disconnect() {
    clearInterval(heartbeat);
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Error('WS 连接已关闭')); }
    pending.clear();
    socket?.destroy(); socket = undefined;
    client = ''; since = ''; ready = false;
  }
  function reconnect(error) {
    if (incoming || signal.aborted || retry) return;
    lastError = error || 'WS 连接中断';
    retry = setTimeout(() => { retry = null; connect(); }, delay);
    delay = Math.min(30000, delay * 2);
  }
  function connect() {
    const url = new URL(base);
    if (satori) url.pathname = url.pathname.replace(/\/+$/, '') + '/events';
    dial(url, satori ? {} : auth(), tlsConfig.ca, signal, attach, reconnect);
  }
  function attach(sock, head) {
    if (signal.aborted) return sock.destroy();
    disconnect();
    socket = sock;
    sock.setTimeout(0);
    sock.on('error', e => { if (socket === sock) lastError = e.code || 'WS 连接异常'; });
    sock.on('close', () => {
      if (socket !== sock) return;
      disconnect(); reconnect(lastError);
    });
    function markReady() {
      ready = true; delay = 1000; lastError = '';
      client = sock.remoteAddress; since = new Date().toISOString();
    }
    let pong = Date.now();
    write = websocket(sock, !incoming, text => {
      if (socket !== sock) return;
      try {
        const msg = JSON.parse(text);
        if (satori) {
          if (msg.op === 4) { protocol.logins(msg.body.logins); markReady(); }
          if (msg.op === 2) pong = Date.now();
          if (msg.op === 0 && ready) { protocol.event(msg.body); sn = msg.body.sn; }
        } else if (msg.echo != null) {
          const p = pending.get(msg.echo);
          if (p) { clearTimeout(p.timer); pending.delete(msg.echo); p.resolve(msg); }
        } else protocol.event(msg);
      } catch { lastError = 'WS 消息格式错误'; }
    }, () => { if (!satori) pong = Date.now(); });
    if (satori) write(JSON.stringify({ op: 3, body: { token: c.forwardToken || undefined, sn } }));
    else markReady();
    heartbeat = setInterval(() => {
      if (!ready || Date.now() - pong > 25000) return sock.destroy();
      if (!write(satori ? '{"op":1}' : '', satori ? 1 : 9)) sock.destroy();
    }, 10000);
    if (head.length) sock.emit('data', head);
  }
  async function webhook(req, res) {
    const end = status => { res.writeHead(status); res.end(); };
    if (req.url.split('?')[0] !== c.reversePath) return end(404);
    if (ws) return end(426);
    if (req.method !== 'POST') return end(405);
    if (v12 && req.headers['x-onebot-version'] && req.headers['x-onebot-version'] !== '12') return end(400);
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 1024 * 1024) { req.resume(); return end(413); }
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      if (!authorized(req, c, raw)) return end(401);
      const body = JSON.parse(raw.toString());
      if (satori && req.headers['satori-opcode'] === '5') return end(204);
      if (satori && req.headers['satori-opcode'] !== '0') return end(400);
      if (!protocol.event(body)) return end(400);
      end(204);
    } catch { end(400); }
  }
  async function poll() {
    try {
      const response = await rpc('get_latest_events', { limit: 50, timeout: 5 });
      polling = response?.status === 'ok' && Array.isArray(response.data);
      if (polling) for (const event of response.data) protocol.event(event);
    } catch { polling = false; }
    if (!signal.aborted) pollTimer = setTimeout(poll, polling ? 500 : 30000);
  }
  async function start() {
    if (!incoming) {
      if (ws) connect();
      else if (v12) poll();
      return;
    }
    server = c.reverseTls ? https.createServer(tlsConfig.server, webhook) : http.createServer(webhook);
    server.requestTimeout = 20000;
    if (ws) server.on('upgrade', (req, sock, head) => {
      sock.on('error', () => sock.destroy());
      const deny = reason => sock.end(`HTTP/1.1 ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      if (req.url.split('?')[0] !== c.reversePath) return deny('404 Not Found');
      if (!authorized(req, c)) return deny('401 Unauthorized');
      const offered = req.headers['sec-websocket-protocol'];
      const protocol = offered?.split(',').map(x => x.trim()).find(x => /^12\.[a-z0-9_-]+$/i.test(x));
      if (v12 && offered && !protocol) return deny('400 Bad Request');
      if (!upgrade(req, sock, v12 ? protocol : '')) return deny('400 Bad Request');
      attach(sock, head);
    });
    await new Promise((resolve, reject) => {
      server.on('error', err => { lastError = err.code || '监听失败'; reject(Error(lastError)); });
      server.listen(c.reversePort, c.reverseHost, resolve);
    });
  }
  function stop() {
    abort.abort(); clearTimeout(retry); clearTimeout(pollTimer);
    disconnect(); server?.close(); server?.closeAllConnections();
  }
  return { start, stop, status, action };
}
