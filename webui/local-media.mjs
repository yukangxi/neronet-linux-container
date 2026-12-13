// Required Notice: Copyright 2026 NeroNet 项目组
// Local media is served only after a successful NeroNet media action grants a bounded URL.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const types = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp', '.mp3':'audio/mpeg', '.wav':'audio/wav', '.ogg':'audio/ogg', '.m4a':'audio/mp4', '.mp4':'video/mp4', '.webm':'video/webm', '.pdf':'application/pdf' };
const isInside = (root, file) => file.startsWith(root + path.sep);
export function createLocalMedia(dataRoot) {
  const mediaRoot = path.resolve(dataRoot, 'bot/data');
  const grants = new Map();
  const insideMedia = file => isInside(mediaRoot, file) && !isInside(path.join(mediaRoot, 'upper'), file);
  async function grant(file, kind) {
    if (typeof file !== 'string') return '';
    if (file.startsWith('file://')) { try { file = new URL(file).pathname; } catch { return ''; } }
    if (!path.isAbsolute(file)) return '';
    let real;
    try { real = await fs.promises.realpath(file); } catch { return ''; }
    if (!insideMedia(real)) return '';
    const ext = path.extname(real).toLowerCase(), type = types[ext];
    const downloadable = kind === 'file' && ['.pdf','.zip','.7z','.txt','.csv','.docx','.xlsx','.pptx'].includes(ext);
    if (!type && !downloadable) return '';
    const stat = await fs.promises.stat(real);
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) return '';
    const id = crypto.randomBytes(24).toString('base64url');
    if (grants.size >= 256) grants.delete(grants.keys().next().value);
    grants.set(id, { file: real, expires: Date.now() + 15 * 60000, size: stat.size, dev: stat.dev, ino: stat.ino, type: type || 'application/octet-stream', attachment: kind === 'file' });
    return '/media/file/' + id;
  }
  async function augment(action, response) {
    if (!['get_image', 'get_record', 'get_file'].includes(action) || response.status !== 200) return response;
    let value;
    try { value = JSON.parse(response.text); } catch { return response; }
    if (value.status !== 'ok' || !value.data || typeof value.data !== 'object') return response;
    if (/^https?:\/\//i.test(String(value.data.url || ''))) return response;
    const url = await grant(value.data.file || value.data.path, action === 'get_file' ? 'file' : action === 'get_record' ? 'audio' : 'image');
    if (!url) return response;
    value.data.url = url;
    return { ...response, text: JSON.stringify(value) };
  }
  async function serve(id, req, res) {
    const entry = grants.get(id);
    if (!entry || entry.expires < Date.now()) { grants.delete(id); res.writeHead(404); res.end(); return; }
    let handle;
    try {
      handle = await fs.promises.open(entry.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size !== entry.size) throw new Error('media-changed');
      let start = 0, end = stat.size - 1, status = 200;
      const range = String(req.headers.range || '');
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }); res.end(); return; }
        if (match[1]) { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), end) : end; }
        else start = Math.max(0, stat.size - Number(match[2]));
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= stat.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }); res.end(); return; }
        status = 206;
      }
      const headers = { 'Content-Type': entry.type, 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes', 'Content-Length': Math.max(0, end - start + 1) };
      if (status === 206) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size;
      if (entry.attachment) headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(entry.file));
      res.writeHead(status, headers);
      if (req.method === 'HEAD' || !stat.size) { res.end(); return; }
      const stream = handle.createReadStream({ start, end, autoClose: false });
      await new Promise((resolve, reject) => { stream.on('error', reject); res.on('close', () => { stream.destroy(); resolve(); }); res.on('finish', resolve); stream.pipe(res); });
    } catch { if (!res.headersSent) { res.writeHead(404); res.end(); } else res.destroy(); }
    finally { await handle?.close(); }
  }
  return { augment, serve };
}
