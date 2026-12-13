// Required Notice: Copyright 2026 NeroNet 项目组
// QQ's system-face API returns ZIP archives. Extract only bounded raster bytes in memory.
import { inflateRawSync } from 'node:zlib';

const MAX_BYTES = 2 * 1024 * 1024;
export function rasterType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return '';
}
export function extractFaceRaster(zip, id) {
  if (zip.length > MAX_BYTES || zip.length < 22) throw new Error('invalid-face-archive-size');
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50 && i + 22 + zip.readUInt16LE(i + 20) === zip.length) { eocd = i; break; }
  }
  if (eocd < 0 || zip.readUInt16LE(eocd + 4) || zip.readUInt16LE(eocd + 6)) throw new Error('invalid-face-archive');
  const count = zip.readUInt16LE(eocd + 10);
  if (count > 64) throw new Error('too-many-face-files');
  let cursor = zip.readUInt32LE(eocd + 16);
  const candidates = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > eocd || zip.readUInt32LE(cursor) !== 0x02014b50) throw new Error('invalid-face-directory');
    const flags = zip.readUInt16LE(cursor + 8), method = zip.readUInt16LE(cursor + 10);
    const compressed = zip.readUInt32LE(cursor + 20), expanded = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28), extra = zip.readUInt16LE(cursor + 30), comment = zip.readUInt16LE(cursor + 32);
    const local = zip.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLength + extra + comment > eocd) throw new Error('invalid-face-filename');
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extra + comment;
    if (!/\.(png|gif|webp|jpe?g)$/i.test(name) || name.includes('..') || name.includes('\\') || name.startsWith('/')) continue;
    if ((flags & 1) || ![0, 8].includes(method) || !expanded || expanded > MAX_BYTES || compressed > MAX_BYTES) continue;
    candidates.push({ name, method, compressed, expanded, local, rank: (name.endsWith('/' + id + '.gif') ? 0 : name.endsWith('/' + id + '.png') ? 1 : 2) });
  }
  for (const file of candidates.sort((a, b) => a.rank - b.rank)) {
    if (file.local + 30 > zip.length || zip.readUInt32LE(file.local) !== 0x04034b50) continue;
    const start = file.local + 30 + zip.readUInt16LE(file.local + 26) + zip.readUInt16LE(file.local + 28);
    if (start + file.compressed > zip.length) continue;
    const compressed = zip.subarray(start, start + file.compressed);
    const bytes = file.method === 8 ? inflateRawSync(compressed, { maxOutputLength: MAX_BYTES }) : compressed;
    const type = rasterType(bytes);
    if (bytes.length === file.expanded && type) return { bytes, type };
  }
  throw new Error('face-raster-unavailable');
}
async function fetchBytes(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('face-download-failed');
  if (Number(response.headers.get('content-length')) > MAX_BYTES) { await response.body.cancel(); throw new Error('face-too-large'); }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) { throw new Error('face-too-large'); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
export function createFaceLoader(actionJson) {
  const cache = new Map(), pending = new Map();
  let totalBytes = 0;
  return async function loadFace(id) {
    if (!/^\d{1,5}$/.test(String(id))) throw new Error('invalid-face-id');
    id = String(id);
    const cached = cache.get(id);
    if (cached && Date.now() - cached.at < (cached.value ? 86400000 : 30000)) {
      if (!cached.value) throw new Error('face-unavailable');
      return cached.value;
    }
    if (cached) { totalBytes -= cached.value?.bytes.length || 0; cache.delete(id); }
    if (pending.has(id)) return pending.get(id);
    if (pending.size >= 12) throw new Error('face-busy');
    const request = (async () => {
      let value;
      try {
        const entity = await actionJson('fetch_face_entity', { face_id: Number(id) });
        const url = new URL(entity?.data?.url || 'https://invalid.invalid');
        if (entity.status !== 'ok' || url.protocol !== 'https:' || url.hostname !== 'wa.qq.com' || url.port || url.username || url.password || !url.pathname.startsWith('/qgif-web-permanent/sysemoji/')) throw new Error('face-origin-invalid');
        value = extractFaceRaster(await fetchBytes(url), id);
      } catch {
        // QQ's older static face catalog is useful when the native entity is unavailable.
        const bytes = await fetchBytes('https://qzonestyle.gtimg.cn/qzone/em/e' + id + '.gif');
        const type = rasterType(bytes);
        if (!type) throw new Error('face-unavailable');
        value = { bytes, type };
      }
      while (cache.size >= 128 || totalBytes + value.bytes.length > 16 * 1024 * 1024) {
        const key = cache.keys().next().value;
        if (key === undefined) break;
        totalBytes -= cache.get(key).value?.bytes.length || 0; cache.delete(key);
      }
      cache.set(id, { at: Date.now(), value }); totalBytes += value.bytes.length;
      return value;
    })().catch(error => {
      if (cache.size >= 128) { const key = cache.keys().next().value; totalBytes -= cache.get(key).value?.bytes.length || 0; cache.delete(key); }
      cache.set(id, { at: Date.now(), value: null }); throw error;
    }).finally(() => pending.delete(id));
    pending.set(id, request);
    return request;
  };
}
