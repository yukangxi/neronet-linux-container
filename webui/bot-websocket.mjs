// WebSocket text transport shared by the outbound client and reverse listener.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { isUtf8 } from 'node:buffer';

const limit = 12 * 1024 * 1024;
const accept = key => crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');

export function upgrade(req, socket, protocol = '') {
  const key = req.headers['sec-websocket-key'];
  if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      req.headers['sec-websocket-version'] !== '13' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return false;
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    (protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : '') + `Sec-WebSocket-Accept: ${accept(key)}\r\n\r\n`);
  return true;
}

export function dial(url, headers, ca, signal, onOpen, onError) {
  const key = crypto.randomBytes(16).toString('base64');
  const mod = url.protocol === 'https:' ? https : http;
  const request = mod.get(url, { ca, signal, agent: false, headers: { ...headers,
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13'
  }});
  const timer = setTimeout(() => request.destroy(new Error('WS 连接超时')), 12000);
  request.on('error', err => { clearTimeout(timer); onError(err.code || err.message); });
  request.on('response', res => {
    clearTimeout(timer);
    res.destroy();
    onError('WS HTTP ' + res.statusCode);
  });
  request.on('upgrade', (res, socket, head) => {
    clearTimeout(timer);
    if (res.statusCode !== 101 || res.headers['sec-websocket-accept'] !== accept(key) ||
        res.headers.upgrade?.toLowerCase() !== 'websocket' || res.headers['sec-websocket-extensions'] || res.headers['sec-websocket-protocol']) {
      socket.destroy();
      return onError('WS 握手失败');
    }
    onOpen(socket, head);
  });
}

function frame(data, opcode, client) {
  const payload = Buffer.from(data);
  const n = payload.length;
  const offset = n < 126 ? 2 : n <= 65535 ? 4 : 10;
  const header = Buffer.alloc(offset + (client ? 4 : 0));
  header[0] = 128 | opcode;
  header[1] = (client ? 128 : 0) | (offset === 2 ? n : offset === 4 ? 126 : 127);
  if (offset === 4) header.writeUInt16BE(n, 2);
  if (offset === 10) header.writeBigUInt64BE(BigInt(n), 2);
  if (client) {
    crypto.randomFillSync(header, offset, 4);
    for (let i = 0; i < n; i++) payload[i] ^= header[offset + (i & 3)];
  }
  return Buffer.concat([header, payload]);
}

export function websocket(socket, client, onText, onPong) {
  let buffer = Buffer.alloc(0), fragments = [], total = 0;
  function send(data, opcode = 1) {
    if (socket.destroyed || !socket.writable || socket.writableLength > limit || Buffer.byteLength(data) > limit) return false;
    socket.write(frame(data, opcode, client));
    return true;
  }
  socket.on('data', chunk => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    while (buffer.length >= 2 && !socket.destroyed) {
      const fin = !!(buffer[0] & 128), op = buffer[0] & 15, masked = !!(buffer[1] & 128);
      let size = buffer[1] & 127, pos = 2;
      if (masked === client || (buffer[0] & 112) || (op >= 8 && (!fin || size > 125))) return socket.destroy();
      if (size === 126) {
        if (buffer.length < 4) return;
        size = buffer.readUInt16BE(2); pos = 4;
      } else if (size === 127) {
        if (buffer.length < 10) return;
        size = Number(buffer.readBigUInt64BE(2)); pos = 10;
      }
      if (size > limit) return socket.destroy();
      const start = pos + (masked ? 4 : 0);
      if (buffer.length < start + size) return;
      const data = Buffer.from(buffer.subarray(start, start + size));
      if (masked) for (let i = 0; i < size; i++) data[i] ^= buffer[pos + (i & 3)];
      buffer = buffer.subarray(start + size);
      if (op === 8) { socket.end(frame(data, 8, client)); socket.setTimeout(2000, () => socket.destroy()); return; }
      if (op === 9) { send(data, 10); continue; }
      if (op === 10) { onPong(); continue; }
      if (op !== (fragments.length ? 0 : 1) || total + size > limit || fragments.length >= 4096) return socket.destroy();
      fragments.push(data); total += size;
      if (!fin) continue;
      const text = fragments.length === 1 ? data : Buffer.concat(fragments);
      fragments = []; total = 0;
      if (!isUtf8(text)) return socket.destroy();
      onText(text.toString());
    }
  });
  return send;
}
