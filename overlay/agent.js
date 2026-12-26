// NeroNet 登录代理（阶段 B）
// 运行在 QQ 主进程内，由 /opt/QQ/resources/app/zz_hook.js 在真入口之前加载。
// 职责：
//   1) 向 NT 内核的 NodeIKernelLoginService 取二维码，转成模块矩阵（不传图片）
//   2) 缓存二维码与登录状态到 /data/.neronet-login/，供容器外 WebUI 读取
//   3) 在 /data/.neronet-login/agent.sock 提供本地 HTTP 控制面
//   4) 账密登录：只接受密码 MD5，驻留内存后立即丢弃，绝不写日志
// 任何异常都不得影响 QQ 启动。
(function () {
  'use strict';
  var fs = require('fs');
  var path = require('path');

  var DIR0 = process.env.NERONET_LOGIN_DIR || '/data/.neronet-login';
  function earlyLog(msg) {
    try {
      fs.mkdirSync(DIR0, { recursive: true });
      fs.appendFileSync(path.join(DIR0, 'boot.log'), new Date().toISOString() + ' ' + msg + '\n');
    } catch (e) {}
  }
  earlyLog('agent.js loaded type=' + (process.type || 'undefined') + ' pid=' + process.pid);

  try {
    if (process.type !== 'browser') return;

    var http = require('http');
    var https = require('https');
    var zlib = require('zlib');
    var crypto = require('crypto');
    var loginGuard = require('/opt/neronet-login/login-guard.js');

    var DIR = DIR0;
    var SOCK = path.join(DIR, 'agent.sock');
    var QR_FILE = path.join(DIR, 'qr.json');
    var VQR_FILE = path.join(DIR, 'vqr.json');
    var STATE_FILE = path.join(DIR, 'state.json');
    var EVENTS_FILE = path.join(DIR, 'events.ndjson');
    var LOG_FILE = path.join(DIR, 'agent.log');

    function ensureDir() { try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) {} }

    function log(msg) {
      try {
        ensureDir();
        var line = new Date().toISOString() + ' ' + String(msg).slice(0, 500) + '\n';
        fs.appendFileSync(LOG_FILE, line);
      } catch (e) {}
    }

    // 只用于比对 sid 是否一致，不输出原值
    function h8(s) {
      try { return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 8); }
      catch (e) { return ''; }
    }

    function writeJson(file, obj) {
      try {
        ensureDir();
        var tmp = file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(obj));
        fs.renameSync(tmp, file);
      } catch (e) {}
    }

    // ---------- PNG(1bit 灰度) -> 模块矩阵 ----------
    function crc32(buf) {
      var c, crc = 0xffffffff;
      for (var n = 0; n < buf.length; n++) {
        c = (crc ^ buf[n]) & 0xff;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crc = (crc >>> 8) ^ c;
      }
      return (crc ^ 0xffffffff) >>> 0;
    }

    function parsePng(raw) {
      if (raw.length < 8 || raw.slice(0, 8).toString('binary') !== '\x89PNG\r\n\x1a\n') return null;
      var i = 8, ihdr = null, idat = [];
      while (i + 8 <= raw.length) {
        var len = raw.readUInt32BE(i);
        var type = raw.slice(i + 4, i + 8).toString('ascii');
        var body = raw.slice(i + 8, i + 8 + len);
        if (type === 'IHDR') {
          ihdr = {
            width: body.readUInt32BE(0),
            height: body.readUInt32BE(4),
            depth: body[8],
            colorType: body[9],
            interlace: body[12]
          };
        } else if (type === 'IDAT') {
          idat.push(body);
        } else if (type === 'IEND') break;
        i += 12 + len;
      }
      if (!ihdr || !idat.length || ihdr.interlace !== 0) return null;
      var raw2;
      try { raw2 = zlib.inflateSync(Buffer.concat(idat)); } catch (e) { return null; }
      return { ihdr: ihdr, data: raw2 };
    }

    function unfilter(ihdr, data) {
      var w = ihdr.width, h = ihdr.height, bpp = 1;
      var channels = ihdr.colorType === 0 ? 1 : ihdr.colorType === 2 ? 3 : ihdr.colorType === 4 ? 2 : 4;
      if (ihdr.depth === 8) bpp = channels;
      else if (ihdr.depth === 16) bpp = channels * 2;
      else bpp = 1; // 1/2/4 bit 均按字节处理
      var stride = Math.ceil(w * channels * ihdr.depth / 8);
      var out = Buffer.alloc(stride * h);
      var prev = Buffer.alloc(stride);
      var pos = 0;
      for (var y = 0; y < h; y++) {
        var ft = data[pos++];
        var line = data.slice(pos, pos + stride); pos += stride;
        var cur = Buffer.from(line);
        for (var x = 0; x < stride; x++) {
          var a = x >= bpp ? cur[x - bpp] : 0;
          var b = prev[x];
          var c = x >= bpp ? prev[x - bpp] : 0;
          var v = cur[x];
          if (ft === 1) v = (v + a) & 0xff;
          else if (ft === 2) v = (v + b) & 0xff;
          else if (ft === 3) v = (v + ((a + b) >> 1)) & 0xff;
          else if (ft === 4) {
            var p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
          }
          cur[x] = v;
        }
        cur.copy(out, y * stride);
        prev = cur;
      }
      return { pixels: out, stride: stride };
    }

    function pixelAt(px, stride, ihdr, x, y) {
      if (ihdr.depth === 1) {
        var byte = px[y * stride + (x >> 3)];
        return (byte >> (7 - (x & 7))) & 1;
      }
      if (ihdr.depth === 8) {
        if (ihdr.colorType === 0) return px[y * stride + x] > 127 ? 1 : 0;
        var o = y * stride + x * (ihdr.colorType === 6 ? 4 : ihdr.colorType === 2 ? 3 : 2);
        var r = px[o], g = ihdr.colorType === 0 ? r : px[o + 1], b = ihdr.colorType === 0 ? r : px[o + 2];
        return (r + g + b) / 3 > 127 ? 0 : 1; // 深色=1(模块黑)
      }
      return 0;
    }

    // 把位图降采样成 QR 模块矩阵。QQ 内核给的是 1bit、147x147（21 模块 x 7 像素）。
    function pngToMatrix(dataUrl) {
      try {
        var b64 = String(dataUrl || '').split(',')[1];
        if (!b64) return null;
        var raw = Buffer.from(b64, 'base64');
        var p = parsePng(raw);
        if (!p) return null;
        var uf = unfilter(p.ihdr, p.data);
        var w = p.ihdr.width, h = p.ihdr.height;
        // 1bit 灰度：黑=1，白=0（PNG 中 1 表示白，这里取反成“模块黑=1”）
        var isDark = function (x, y) {
          if (p.ihdr.depth === 1 && p.ihdr.colorType === 0) return pixelAt(uf.pixels, uf.stride, p.ihdr, x, y) === 0;
          return pixelAt(uf.pixels, uf.stride, p.ihdr, x, y) === 1;
        };
        // 推断模块尺寸：QR 边长必然是 21+4k
        var scale = 0, modules = 0;
        for (var s = 3; s <= Math.min(w, h); s++) {
          if (w % s || h % s) continue;
          var m = w / s;
          if (m >= 21 && m <= 177 && (m - 21) % 4 === 0) { scale = s; modules = m; break; }
        }
        if (!scale) {
          // 兜底：整体按 1 像素 1 模块返回（前端按比例渲染）
          scale = 1; modules = w;
        }
        var matrix = [];
        for (var r = 0; r < modules; r++) {
          var row = [];
          for (var c = 0; c < modules; c++) {
            var cx = Math.floor(c * scale + scale / 2);
            var cy = Math.floor(r * scale + scale / 2);
            if (cx >= w) cx = w - 1;
            if (cy >= h) cy = h - 1;
            row.push(isDark(cx, cy) ? 1 : 0);
          }
          matrix.push(row);
        }
        return { width: w, height: h, scale: scale, size: modules, matrix: matrix };
      } catch (e) { log('pngToMatrix error: ' + (e && e.message)); return null; }
    }

    // ---------- 内核接口 ----------
    var Module = require('module');
    var req = Module.createRequire('/opt/QQ/resources/app/wrapper.node');
    var wrapper = null;
    try { wrapper = req('/opt/QQ/resources/app/wrapper.node'); } catch (e) { log('wrapper load fail: ' + (e && e.message)); }
    var LoginService = wrapper && wrapper.NodeIKernelLoginService;

    var svc = null;
    var qr = null;            // 最近一次登录二维码
    var vqr = null;           // 最近一次新设备验证二维码
    var lastVerifyTry = 0;    // 上次向内核发起 loginUnusualDevice 的时刻，避免前端重试反复顶掉上下文
    var verifyGen = 0;        // 账密登录轮次：每次提交密码都 +1，旧轮次的验证码一律不再返回
    // 140022010 返回里的新设备验证上下文：只驻留内存，不写盘、不写日志
    var lastSig = { newDevicePullQrCodeSig: '', unusualDeviceQrSig: '', uinToken: '', jumpUrl: '', jumpWord: '' };
    var lastMd5 = '';         // 仅供 verifyNewDeviceWithPwd 即时重试，一旦结束立刻清空
    var lastSidHash = '';     // 最近一次 008 链接里 sid 的短哈希，用于核对前端提交的 sid 是否同一个
    var lastProofAt = 0;      // 最近一次 008 票据下发的时刻：用来量「票据放了多久才提交」
    // loggedIn 只认内核事件（onLoginState=3 / onQRCodeLoginSucceed / 新设备验证通过），
    // getLoginList 有记录只代表本机存过号（hasRecord），不代表当前已登录。
    var state = { bootId: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())), loggedIn: false, hasRecord: false, userLoggedIn: false, autoLoginPending: false, uin: null, msfStatus: null, loginState: null, updatedAt: null, lastError: null };
    var events = 0;

    function touchState(patch) {
      state.updatedAt = new Date().toISOString();
      if (patch) for (var k in patch) state[k] = patch[k];
      state.autoLoginPending = loginGuard.autoLoginPending(state);
      writeJson(STATE_FILE, state);
    }

    function storeQr(arg) {
      try {
        var m = pngToMatrix(arg && arg.pngBase64QrcodeData);
        qr = {
          at: Date.now(),
          atIso: new Date().toISOString(),
          url: arg && arg.qrcodeUrl || null,
          expireTime: (arg && arg.expireTime) || 120,
          pollTimeInterval: (arg && arg.pollTimeInterval) || 2,
          pngWidth: m && m.width, pngHeight: m && m.height,
          scale: m && m.scale, size: m && m.size,
          matrix: m && m.matrix,
          decodeError: m ? null : 'png-to-matrix failed'
        };
        writeJson(QR_FILE, qr);
        log('qr stored size=' + (m && m.size) + ' expire=' + qr.expireTime + 's');
      } catch (e) { log('storeQr error: ' + (e && e.message)); }
    }

    // ---------- 新设备验证二维码 ----------
    // 内核不会把这张码放进 getQRCodePicture，而是通过 onUnusualDeviceVerifyState 事件下发
    // （NotifyUnusualDeviceVerifyState uin/state/qrcode/tips）。qrcode 可能是 PNG(base64)
    // 也可能只是一段 URL，两种都在这里转成模块矩阵，原文一律不落盘、不外传。
    var qrgen = null;
    try { qrgen = require('/opt/neronet-login/qrgen.js'); } catch (e) { log('qrgen load fail: ' + (e && e.message)); }

    function encodeTextQr(text) {
      try {
        if (!qrgen) return null;
        var r = qrgen.encode(String(text), 'M');
        return r ? { size: r.size, matrix: r.matrix } : null;
      } catch (e) { log('encodeTextQr error: ' + (e && e.message)); return null; }
    }

    function storeVerifyState(arg) {
      try {
        var a = arg || {};
        var q = a.qrcode || a.qrCode || a.qr_code || '';
        var kind = 'none', m = null;
        if (typeof q === 'string' && q) {
          if (/^data:image\/png;base64,/i.test(q)) { kind = 'png'; m = pngToMatrix(q); }
          else if (/^iVBORw0KGgo/.test(q)) { kind = 'png'; m = pngToMatrix('data:image/png;base64,' + q); }
          else { kind = /^https?:\/\//i.test(q) ? 'url' : 'text'; m = encodeTextQr(q); }
        }
        vqr = {
          at: Date.now(),
          atIso: new Date().toISOString(),
          state: a.state,
          tips: String(a.tips || '').slice(0, 200),
          kind: kind,
          size: m && m.size,
          matrix: m && m.matrix,
          decodeError: m ? null : 'png-to-matrix failed'
        };
        writeJson(VQR_FILE, vqr);
        log('verify state=' + a.state + ' qr-kind=' + kind + ' size=' + (m && m.size));
      } catch (e) { log('storeVerifyState error: ' + (e && e.message)); }
    }

    function maskUin(u) {
      u = String(u || '');
      return u.length > 4 ? u.slice(0, 1) + '***' + u.slice(-2) : u;
    }

    // 进入新设备验证：必须紧跟在 passwordLogin 返回 140022010 之后调用，
    // 否则内核里的待验证上下文会过期（返回 140022012「你太久没有操作」）。
    function startUnusualVerify(uin) {
      try {
        if (!svc) return false;
        ensurePolling();   // 扫码结果要靠内核轮询回传，这里确保它开着
        lastVerifyTry = Date.now();
        // 关键：新设备拉码必须带上 passwordLogin 返回的 newDevicePullQrCodeSig / uinToken，
        // 只传 uin 内核会直接回 result=1 且不下发任何二维码事件。
        var arg = { uin: String(uin) };
        if (lastSig.newDevicePullQrCodeSig) arg.newDevicePullQrCodeSig = lastSig.newDevicePullQrCodeSig;
        if (lastSig.unusualDeviceQrSig) arg.unusualDeviceQrSig = lastSig.unusualDeviceQrSig;
        if (lastSig.uinToken) arg.uinToken = lastSig.uinToken;
        log('loginUnusualDevice args uin=' + maskUin(uin) +
            ' pullSig=' + (arg.newDevicePullQrCodeSig ? 'Y' : 'N') +
            ' qrSig=' + (arg.unusualDeviceQrSig ? 'Y' : 'N') +
            ' token=' + (arg.uinToken ? 'Y' : 'N'));
        var r = svc.loginUnusualDevice(arg);
        if (r && typeof r.then === 'function') {
          r.then(function (v) { log('loginUnusualDevice result=' + (v && v.result)); },
                 function (e) { log('loginUnusualDevice err: ' + String(e && (e.message || e)).slice(0, 160)); });
        } else if (r && r.result !== undefined) {
          log('loginUnusualDevice result=' + r.result);
        }
        log('loginUnusualDevice requested uin=' + maskUin(uin));
        return true;
      } catch (e) {
        log('loginUnusualDevice throw: ' + String(e && (e.message || e)).slice(0, 160));
        return false;
      }
    }

    // ---------- 新设备验证二维码：由客户端 o3 代腾讯验证页发 CreateGuarantee ----------
    // 页面只做一件事：mqq.invoke('o3','sendRequest',{cmd:'CreateGuarantee',data:{guarantee_src:1,login_sig:{...}}})。
    // 原生对应 NodeIO3MiscService.passthroughO3Data(cmd:string, data:string)，只接受两个字符串参数。
    // 时效：jumpUrl 里的 sig 只对这次 passwordLogin 有效，随后的 loginUnusualDevice 会换掉验证会话，
    // 晚发就是 code=4「请求已失效，请重新登录」，所以必须在 010 的当口先发这一发。
    var pageQrPending = false;
    // 从一条外部链接解析出验证上下文。人机验证做完后浏览器停在的那条地址里带着
    // sig / uin-token，形状与 010 下发的 jumpUrl 一致，可以同样拿去取新设备二维码。
    function ctxFromUrl(raw) {
      var s = String(raw || '').trim();
      if (!s || s.length > 4096) return null;
      // 有些验证页把真正的地址塞在 jump_url / url / redirect_uri 里，展开一次再试
      var cands = [s];
      try {
        var m = /[?&](?:jump_url|jumpUrl|redirect_uri|redirect|url|src_url)=([^&#]+)/i.exec(s);
        if (m) { try { cands.push(decodeURIComponent(m[1])); } catch (e) {} }
      } catch (e0) {}
      for (var i = 0; i < cands.length; i++) {
        try {
          var x = new URL(String(cands[i]).replace(/&amp;/g, '&'));
          var sig = x.searchParams.get('sig') || '';
          if (!sig) continue;
          return {
            sig: sig,
            tok: x.searchParams.get('uin-token') || x.searchParams.get('uin_token') || '',
            uin: String(x.searchParams.get('uin') || '').replace(/\D/g, ''),
            envfrom: x.searchParams.get('envfrom') || x.searchParams.get('from') || 'nt',
            vid: x.searchParams.get('verify_id') || '',
            vsc: x.searchParams.get('verify_scene') || '',
            host: x.hostname
          };
        } catch (e) {}
      }
      return null;
    }

    function pageQrCtx(juOverride) {
      if (juOverride) return ctxFromUrl(juOverride);
      var ju = lastSig && lastSig.jumpUrl;
      if (!ju) return null;
      try {
        var u = new URL(String(ju));
        if (u.hostname !== 'accounts.qq.com') return null;
        var sig = u.searchParams.get('sig') || '';
        var tok = u.searchParams.get('uin-token') || '';
        if (!sig) return null;
        try {
          var kn = [];
          u.searchParams.forEach(function (v, k) { kn.push(k + '(' + String(v).length + ')'); });
          log('jumpUrl params: ' + kn.join(' ').slice(0, 300));
        } catch (e0) {}
        return {
          sig: sig, tok: tok,
          uin: u.searchParams.get('uin') || gvUin || '',
          envfrom: u.searchParams.get('envfrom') || u.searchParams.get('from') || 'nt',
          vid: u.searchParams.get('verify_id') || '',
          vsc: u.searchParams.get('verify_scene') || ''
        };
      } catch (e) { return null; }
    }

    // 粘贴进来的链接可能是码内容本身，也可能是带 str_url 的跳转页。
    // 只判断「这条链接能不能直接当二维码内容用」。
    function linkQrText(raw) {
      var s = String(raw || '').replace(/&amp;/g, '&').trim();
      var x = null;
      try { x = new URL(s); } catch (e) { return ''; }
      var v = x.searchParams.get('str_url') || '';
      if (!v) return '';
      if (/^https?:\/\//i.test(v)) return v;                                  // 参数里装的是完整码地址
      if (/^(accounts|aq)\.qq\.com$/i.test(x.hostname)) return x.toString();  // 整条链接就是要编的码
      return v;
    }

    function linkHostOk(h) {
      h = String(h || '').toLowerCase();
      return h === 'qq.com' || /\.qq\.com$/.test(h) || h === 'tencent.com' || /\.tencent\.com$/.test(h);
    }

    // 内核自己取这条链接的响应：只解析出码所需的参数，响应正文一律不回给前端。
    // 只跟腾讯域名的链接，取之前先验一次，避免被当成任意地址的探针。
    function fetchLink(raw, cb) {
      var done = false, ac = null;
      var timer = null;
      var firstHost = '';
      try { firstHost = new URL(String(raw)).hostname; } catch (e0) { return cb('host-blocked', '', raw); }
      if (!linkHostOk(firstHost)) return cb('host-blocked', '', raw);
      try { ac = new AbortController(); } catch (e) {}
      timer = setTimeout(function () { try { ac && ac.abort(); } catch (e) {} }, 9000);
      var finish = function (err, body, finalUrl) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cb(err, body, finalUrl);
      };
      try {
        fetch(raw, {
          redirect: 'follow',
          signal: ac && ac.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8'
          }
        }).then(function (r) {
          var finalUrl = String(r.url || raw);
          var host = '';
          try { host = new URL(finalUrl).hostname; } catch (e0) {}
          if (!linkHostOk(host)) return finish('host-blocked', '', finalUrl);
          return r.text().then(function (t) {
            finish('', String(t || '').slice(0, 262144), finalUrl);
          });
        }).catch(function (e1) { finish('net', '', raw); });
      } catch (e2) { finish('net', '', raw); }
    }

    // 从响应正文里认出「能扫的码地址」或「验证参数」，只保留提取结果
    function scanLinkBody(body) {
      var out = { text: '', ctx: null };
      var t = String(body || '')
        .replace(/\\u0026/gi, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
      var urls = t.match(/https?:\/\/[^\s"'<>\\]{16,900}/g) || [];
      for (var i = 0; i < urls.length && i < 400; i++) {
        var s = urls[i], h = '';
        try { h = new URL(s).hostname; } catch (e0) { continue; }
        if (!linkHostOk(h)) continue;
        if (!out.text && /[?&]str_url=/.test(s)) out.text = s;
        if (!out.ctx) { try { out.ctx = ctxFromUrl(s); } catch (e1) {} }
      }
      return out;
    }

    function rowsOfMatrix(mat) {
      return mat.map(function (row) {
        return row.map(function (v) { return v ? '1' : '0'; }).join('');
      });
    }

    // 拿到码内容就地编码并落盘；返回给前端的只有矩阵，没有任何页面内容
    function sendLinkQr(res, uin, text, from) {
      var mm = encodeTextQr(String(text));
      if (!mm) return json(res, 200, { ok: false, error: 'qr-encode-failed' });
      var g0 = verifyGen;
      vqr = { at: Date.now(), atIso: new Date().toISOString(), state: 1, gen: g0,
              kind: 'text', size: mm.size, matrix: mm.matrix, tips: '用手机QQ扫码确认这次登录' };
      writeJson(VQR_FILE, vqr);
      if (/^\d{5,12}$/.test(uin)) ndPoll(uin, '', String(text), g0);
      log('verify/link 本地出码 via=' + from + ' size=' + mm.size + ' textLen=' + String(text).length);
      return json(res, 200, { ok: true, state: 'ok', kind: 'text', size: mm.size,
        tips: vqr.tips, left: 120, rows: rowsOfMatrix(vqr.matrix) });
    }

    function createPageQr(uin, ctxOverride) {
      return new Promise(function (resolve) {
        // ctxOverride 可以是一段链接，也可以是已解析好的验证上下文：
        // 验证方式选择页拿到的 sig 与 010 的 jumpUrl 同构，不必非等 jumpUrl
        var ctx = (ctxOverride && typeof ctxOverride === 'object')
          ? ctxOverride
          : pageQrCtx(ctxOverride);
        var o3u = String((ctx && ctx.uin) || uin || '');
        if (!ctx) return resolve({ ok: false, error: 'no-jump-url' });
        if (!/^\d{5,12}$/.test(o3u)) return resolve({ ok: false, error: 'uin-required' });
        if (!wrapper || !wrapper.NodeIO3MiscService) return resolve({ ok: false, error: 'no-o3-service' });
        pageQrPending = true;
        var done = false;
        var to = null;
        var finish = function (r) {
          if (done) return;
          done = true;
          pageQrPending = false;
          clearTimeout(to);
          resolve(r);
        };
        to = setTimeout(function () { log('page/qr timeout'); finish({ ok: false, error: 'o3-timeout' }); }, 12000);
        log('page/qr CreateGuarantee sigLen=' + ctx.sig.length + ' tokLen=' + ctx.tok.length);
        var p;
        try {
          p = wrapper.NodeIO3MiscService.get().passthroughO3Data('CreateGuarantee', JSON.stringify({
            guarantee_src: 1,   // GUARANTEE_SRC_MOBILE_QQ_DOUBLE_CHECK：手机QQ扫码验证
            login_sig: { uin: Number(o3u), uin_token: encodeURIComponent(ctx.tok), sig: encodeURIComponent(ctx.sig) }
          }));
        } catch (e) {
          log('page/qr call err: ' + String(e && (e.message || e)).slice(0, 120));
          return finish({ ok: false, error: 'o3-call-failed' });
        }
        Promise.resolve(p).then(function (r2) {
          var out = (r2 && r2.o3data) || '';
          var env = null;
          try { env = typeof out === 'string' ? JSON.parse(out) : out; } catch (e) {}
          var rc = env && (env.ret_code !== undefined ? env.ret_code : env.retcode);
          var inner = env && env.data;
          if (typeof inner === 'string' && inner) { try { inner = JSON.parse(inner); } catch (e) {} }
          var cr = inner && (inner.create_rsp || (inner.result && inner.result.create_rsp));
          var sUrl = cr && cr.str_url;
          if (!sUrl) {
            var st = (inner && (inner.result || inner)) || {};
            log('page/qr no-str-url retCode=' + rc + ' state=' + st.state + ' code=' + st.code +
                ' prompt=' + String(st.prompt || '').slice(0, 60));
            return finish({
              ok: false, error: 'no-str-url',
              retCode: rc === undefined ? null : rc,
              code: st.code === undefined ? null : st.code,
              prompt: String(st.prompt || '').slice(0, 80)
            });
          }
          var qrText = 'https://accounts.qq.com/safe/scanresult?_wv=3&_wwv=1&str_url=' +
            encodeURIComponent(sUrl) + '&envfrom=' + encodeURIComponent(ctx.envfrom) +
            '&verify_id=' + encodeURIComponent(ctx.vid) + '&verify_scene=' + encodeURIComponent(ctx.vsc) +
            '&uin=' + o3u;
          var m = encodeTextQr(qrText);
          if (!m) return finish({ ok: false, error: 'qr-encode-failed' });
          vqr = { at: Date.now(), atIso: new Date().toISOString(), kind: 'str_url',
                  size: m.size, matrix: m.matrix, tips: '手机QQ扫码验证' };
          writeJson(VQR_FILE, { at: vqr.at, atIso: vqr.atIso, kind: 'str_url', size: m.size, tips: vqr.tips });
          log('page/qr ok size=' + m.size);
          try { ensurePolling(); } catch (e5) {}   // 扫码结果仍要靠内核轮询回传
          finish({ ok: true, size: m.size, left: 300, rows: m.matrix.map(function (row) {
            return row.map(function (v) { return v ? '1' : '0'; }).join('');
          }) });
        }, function (e2) {
          log('page/qr err: ' + String(e2 && (e2.message || e2)).slice(0, 120));
          finish({ ok: false, error: 'o3-failed' });
        });
      });
    }

    // ---------- 新设备验证：在客户端内渲染腾讯验证页并截取扫码 ----------
    // 该验证页的 CGI 走客户端原生 o3 桥（window.mqq.invoke），浏览器里必然超时，
    // 所以只能在客户端进程内开一个隐藏窗口加载它；页面本身落地就是「手机QQ扫码」，
    // 扫完由页面自己调 newLoginAutoLogin 完成登录，这里只负责出码与状态回传。
    var GV_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/120.0.0.0 Mobile Safari/537.36 V1_AND_SQ_9.1.50_3000_YYB_D QQ/9.1.50.20360 NetType/WIFI WebP/0.4.1';
    var gvWin = null, gvTimer = null, gvDeadline = 0, gvUin = '';
    var gvInfo = { at: 0, phase: 'idle', qr: '', text: '', err: '' };

    // 只接受内核下发的 010 验证页，取出 sig / uin-token 拼成扫码验证页
    function gvBuildUrl() {
      var ju = lastSig && lastSig.jumpUrl;
      if (!ju) return { err: 'no-jump-url' };
      try {
        var u = new URL(String(ju));
        if (u.hostname !== 'accounts.qq.com' || u.pathname.indexOf('/safe/verify') !== 0) return { err: 'bad-jump-url' };
        var sig = u.searchParams.get('sig') || '';
        var tok = u.searchParams.get('uin-token') || '';
        if (!sig) return { err: 'no-sig' };
        // uin 必须带上：qrcode 页从 URL 取 uin 组 login_sig，空值会让 CreateGuarantee 直接失败
        if (!gvUin) return { err: 'no-uin' };
        var qs = new URLSearchParams({
          uin: gvUin, sig: sig, envfrom: u.searchParams.get('from') || 'nt',
          verify_id: '', verify_scene: '', 'uin-token': tok, 'mask-uin': '', _wv: '67108866'
        });
        return { url: 'https://accounts.qq.com/safe/qrcode?' + qs.toString(), sigLen: sig.length, tokLen: tok.length };
      } catch (e) { return { err: 'bad-jump-url' }; }
    }

    function gvStop(phase) {
      try { if (gvTimer) clearInterval(gvTimer); } catch (e) {}
      gvTimer = null;
      try { if (gvWin && !gvWin.isDestroyed()) gvWin.destroy(); } catch (e) {}
      gvWin = null;
      if (phase) gvInfo.phase = phase;
    }

    // 页面里的二维码可能是 canvas，也可能是 data:image 的 img，两种都取
    var GV_PROBE = '(function(){' +
      'var el=document.querySelector("canvas");var src="";' +
      'if(!el){var a=[].slice.call(document.images);' +
      'for(var i=0;i<a.length;i++){var s=String(a[i].src||"");' +
      'if(s.indexOf("data:image")===0||/qrcode|qr\\./i.test(s)){el=a[i];src=s;break;}}}' +
      'var r=el&&el.getBoundingClientRect?el.getBoundingClientRect():null;' +
      'return {has:!!el,src:src,x:r?Math.round(r.x):0,y:r?Math.round(r.y):0,' +
      'w:r?Math.round(r.width):0,h:r?Math.round(r.height):0,' +
      'text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,220)};})()';

    function gvCreate() {
      var el = require('electron');
      var w = new el.BrowserWindow({
        show: false, width: 420, height: 660, skipTaskbar: true,
        webPreferences: { contextIsolation: false, nodeIntegration: false, sandbox: false }
      });
      try { w.webContents.setBackgroundThrottling(false); } catch (e) {}
      return w;
    }

    function gvStart() {
      gvStop('starting');
      var built = gvBuildUrl();
      if (!built.url) {
        gvInfo = { at: Date.now(), phase: 'error', qr: '', text: '', err: built.err };
        log('guarantee start failed: ' + built.err);
        return gvInfo;
      }
      var w;
      try { w = gvCreate(); } catch (e) {
        gvInfo = { at: Date.now(), phase: 'error', qr: '', text: '', err: 'window-create-failed' };
        log('guarantee window failed: ' + String(e && e.message).slice(0, 120));
        return gvInfo;
      }
      gvWin = w;
      gvInfo = { at: Date.now(), phase: 'loading', qr: '', text: '', err: '' };
      gvDeadline = Date.now() + 240000;
      log('guarantee start sigLen=' + built.sigLen + ' tokLen=' + built.tokLen);
      var tries = 0;
      w.loadURL(built.url, { userAgent: GV_UA }).catch(function (e) {
        log('guarantee loadURL err: ' + String(e && e.message).slice(0, 120));
      });
      gvTimer = setInterval(function () {
        if (!gvWin || gvWin.isDestroyed()) { gvStop('closed'); return; }
        if (Date.now() > gvDeadline) { gvStop('expired'); return; }
        if (state.loggedIn) { gvStop('done'); log('guarantee done: logged in'); return; }
        tries++;
        w.webContents.executeJavaScript(GV_PROBE, true).then(function (r) {
          if (!r) return;
          gvInfo.text = String(r.text || '').slice(0, 220);
          if (r.src && /^data:image\//i.test(r.src) && r.src.length < 900000) {
            gvInfo.qr = r.src;
            gvInfo.phase = 'qr';
            return;
          }
          if (r.has && r.w >= 80 && r.h >= 80) {
            var rect = { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(420, r.w + 16), height: Math.min(660, r.h + 16) };
            return w.webContents.capturePage(rect).then(function (img) {
              if (img && !img.isEmpty()) {
                gvInfo.qr = img.toDataURL();
                gvInfo.phase = 'qr';
              }
            });
          }
          if (tries > 12 && r.text && /系统繁忙|失败|不支持|错误/.test(r.text)) {
            gvInfo.phase = 'error';
            gvInfo.err = 'page-blocked';
          }
        }).catch(function (e) {
          if (tries > 15) {
            gvInfo.phase = 'error';
            gvInfo.err = String(e && e.message).slice(0, 80);
          }
        });
      }, 1200);
      return gvInfo;
    }

    function recordEvent(name, args) {
      events++;
      try {
        ensureDir();
        var safeArgs;
        try {
          safeArgs = JSON.parse(JSON.stringify(args, function (k, v) {
            if (typeof v === 'string' && v.length > 400) return v.slice(0, 400) + '...';
            if (typeof v === 'function') return '<fn>';
            return v;
          }));
        } catch (e) { safeArgs = '<unserializable>'; }
        fs.appendFileSync(EVENTS_FILE, JSON.stringify({ t: new Date().toISOString(), name: name, args: safeArgs }) + '\n');
      } catch (e) {}
    }

    var listener = new Proxy({}, {
      get: function (t, k) {
        if (typeof k !== 'string' || k === 'then' || k === 'catch' || k === 'toJSON') return undefined;
        return function () {
          var args = Array.prototype.slice.call(arguments);
          try { recordEvent(k, args); } catch (e) {}
          try {
            if (k === 'onQRCodeGetPicture') storeQr(args[0]);
            if (k === 'onQRCodeSessionFailed') {
              // 内核把登录二维码会话判死了：丢掉旧码，下次要码会重新出
              qr = null;
              log('qr session failed ' + JSON.stringify(args).slice(0, 120));
            }
            if (k === 'onUnusualDeviceVerifyState') storeVerifyState(args[0]);
            if (k === 'onUnusualDeviceVerifyResult') {
              var vr = args[0] || {};
              if (vqr) {
                vqr.result = vr.state;
                vqr.resultAt = Date.now();
                writeJson(VQR_FILE, vqr);
              }
              log('verify result state=' + vr.state + ' uin=' + maskUin(vr.uin));
              if (vr.state === 0) touchState({ loggedIn: true, lastError: null });
            }
            if (k === 'onUnusualDeviceNeedVerify') {
              log('verify need-verify uin=' + maskUin((args[0] || {}).uin) + ' sig=' +
                  ((args[0] || {}).sig ? 'present' : 'none'));
            }
            if (k === 'onLoginState') {
              // 内核 onLoginState 直接给一个数字：0 离线 / 1 登录中 / 3 已登录
              var s0 = args[0];
              if (s0 && typeof s0 === 'object') s0 = s0.state !== undefined ? s0.state : s0.status;
              var sn = Number(s0);
              if (!isNaN(sn)) {
                if (sn === 3) touchState({ loggedIn: true, loginState: 3, lastError: null });
                else touchState(sn === 0 ? { loginState: 0, loggedIn: false } : { loginState: sn });
                log('login state=' + sn);
              }
            }
            if (/Succeed|LoginSuccess|loginSucceed/i.test(k)) {
              var a0 = args[0] || {};
              touchState({ loggedIn: true, uin: a0.uin || a0.uid || state.uin, lastError: null });
            }
            if (/Fail|Error/i.test(k) && /login|qr/i.test(k)) {
              touchState({ lastError: String((args[0] && (args[0].message || args[0].errMsg)) || k) });
            }
          } catch (e) {}
          return undefined;
        };
      },
      has: function () { return true; }
    });

    var kernelReady = false;   // activate() 之前一律不碰内核，否则会把 QQ 主进程拖崩
    var polling = false;
    // 内核轮询只在真正要扫码时才开：开机就 startPolling 会在「本机已有登录记录」时
    // 把 QQ 主进程拖进崩溃重启循环（12s 激活后必崩）。
    function ensurePolling() {
      if (polling) return true;
      if (!kernelReady) { log('startPolling skipped: kernel not ready'); return false; }
      try {
        if (!svc) svc = LoginService && LoginService.get();
        if (!svc) return false;
        svc.startPolling();
        polling = true;
        log('startPolling ok');
        return true;
      } catch (e) { log('startPolling fail: ' + (e && e.message)); return false; }
    }

    function requestQrNow(force) {
      try {
        if (!kernelReady) { log('requestQr skipped: kernel not ready'); return false; }
        if (!svc) svc = LoginService && LoginService.get();
        if (!svc) { log('requestQr: no service'); return false; }
        // 自动登录即将接管时不要启动二维码轮询：内核在“本机已有登录记录”状态下调用
        // startPolling 会把 QQ 主进程拖入崩溃重启循环。只有用户显式点击扫码才放行。
        if (loginGuard.shouldSkipQr(state, force)) {
          if (state.loggedIn || state.userLoggedIn) log('requestQr skipped: already logged in');
          else { touchState({ autoLoginPending: true }); log('requestQr skipped: auto-login pending'); }
          return false;
        }
        // QQ 的 startPolling 在本机仍有登录记录时会拖死主进程。必须先通过
        // /auto-login/clear 清除记录并等待 QQ 重启，之后才允许启动二维码轮询。
        if (loginGuard.needsSavedRecordClear(state)) {
          log('requestQr skipped: saved login records need clearing');
          return false;
        }
        if (!ensurePolling()) {
          log('requestQr skipped: polling unavailable');
          return false;
        }
        var r = svc.getQRCodePicture();
        log('requestQr -> ' + r);
        return true;
      } catch (e) { log('requestQr error: ' + (e && e.message)); return false; }
    }

    function clearSavedLoginsForRestart() {
      if (!svc.deleteLoginInfo) return Promise.resolve({ ok: false, error: 'deleteLoginInfo unavailable' });
      return Promise.resolve(svc.getLoginList()).then(function (v) {
        var list = (v && v.LocalLoginInfoList) || [];
        if (!list.length && state.uin) list = [{ uin: state.uin }];
        var uins = list.map(function (x) { return String(x.uin || x.uid || x.account || '').trim(); }).filter(Boolean);
        if (!uins.length) return { ok: true, count: 0 };
        log('clearing saved login records count=' + uins.length);
        setTimeout(function () {
          Promise.all(uins.map(function (uin) {
            try {
              return Promise.resolve(svc.deleteLoginInfo(uin)).then(function () { return true; }, function (e) {
                log('deleteLoginInfo fail: ' + String(e && e.message).slice(0, 160));
                return false;
              });
            } catch (e) { log('deleteLoginInfo fail: ' + String(e && e.message).slice(0, 160)); return false; }
          })).then(function () {
            function wait(attempts) {
              return Promise.resolve(svc.getLoginList()).then(function (info) {
                var left = (info && info.LocalLoginInfoList) || [];
                if (!left.length) {
                  log('saved login records cleared; restarting QQ for explicit QR login');
                  setTimeout(function () { try { process.kill(process.pid, 'SIGKILL'); } catch (e) {} }, 250);
                  return;
                }
                if (attempts <= 0) { log('QQ restart skipped: saved login records remain'); return; }
                return new Promise(function (resolve) { setTimeout(resolve, 250); }).then(function () { return wait(attempts - 1); });
              }, function () {
                if (attempts <= 0) { log('QQ restart skipped: login list unavailable'); return; }
                return new Promise(function (resolve) { setTimeout(resolve, 250); }).then(function () { return wait(attempts - 1); });
              });
            }
            return wait(20);
          });
        }, 120);
        return { ok: true, count: uins.length };
      }).catch(function (e) { return { ok: false, error: String(e && e.message).slice(0, 160) }; });
    }

    function requestQr(force) {
      return Promise.resolve(refreshState()).catch(function () {}).then(function () { return requestQrNow(force); });
    }

    function refreshState() {
      try {
        if (!svc) return Promise.resolve(state);
        var msf = svc.getMsfStatus();
        touchState({ msfStatus: typeof msf === 'number' ? msf : state.msfStatus });
        var p = svc.getLoginList();
        if (p && typeof p.then === 'function') {
          return p.then(function (v) {
            var list = (v && v.LocalLoginInfoList) || [];
            var first = list[0] || {};
            // 只更新「本机有没有记录」，不据此认定已登录（否则未登录也会显示 head 成功）
            touchState({
              hasRecord: list.length > 0,
              // isUserLogin=true 才代表这个号当前是登录着的，用它挡掉开机时的扫码请求
              userLoggedIn: list.some(function (x) { return !!(x && x.isUserLogin); }),
              uin: state.uin || first.uin || first.uid || first.account || null
            });
            return state;
          }, function () { return state; });
        }
      } catch (e) {}
      return Promise.resolve(state);
    }

    // ---------- 账密登录的返回处理 ----------
    // 只保留 UI 需要的东西：结果码、提醒文案、防水墙地址。密码/票据类字段一律丢弃。
    var ALLOW = new Set(['getSms', 'checkSms', 'getUpSmsInfo', 'checkUpSms', 'loginUnusualDevice',
      'verifyNewDeviceWithPwd', 'submitIdentityInfo', 'checkLimitHandleResult', 'getLoginMiscData',
      'setLoginMiscData', 'isHasLoginInfo', 'getLoginList', 'getRegisterSmsCode', 'getRegisterUin',
      'changeLimit', 'getMachineGuid', 'setRemerberPwd', 'setAutoLogin', 'quickLoginWithUin']);
    var SECRET_KEY = /pass|pwd|md5|token|ticket|sig|cookie|secret/i;

    function sanitize(v, depth) {
      depth = depth || 0;
      if (v === null || v === undefined) return v;
      if (depth > 6) return '<deep>';
      if (typeof v === 'string') {
        return /^[0-9a-fA-F]{32}$/.test(v) ? '<redacted>' : v.slice(0, 600);
      }
      if (typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.slice(0, 30).map(function (x) { return sanitize(x, depth + 1); });
      var out = {};
      for (var k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        if (SECRET_KEY.test(k) && !/url|Url/i.test(k)) { out[k] = '<redacted>'; continue; }
        try { out[k] = sanitize(v[k], depth + 1); } catch (e) { out[k] = '<unreadable>'; }
      }
      return out;
    }

    function onLoginResult(v) {
      try {
        var info = (v && v.loginErrorInfo) || {};
        var code = v && (v.result !== undefined ? String(v.result) : '');
        var step = Number(info.step) || 0;
        var patch = {
          loginStep: step,
          loginCode: code,
          proofWaterUrl: info.proofWaterUrl || '',
          tipsTitle: info.tipsTitle || '',
          tipsContent: info.tipsContent || '',
          lastError: null
        };
        // 140022008 / 需要补验证：内核要求走防水墙（短信验证）
        if (info.proofWaterUrl) patch.loginHint = '需要完成安全验证';
        if (code === '0' || (v && v.result === 0)) patch.loggedIn = true;
        // 记住本次 008 链接里的 sid 哈希，后面核对前端提交的是不是同一个会话
        var sidM = /[?&]sid=([^&]+)/.exec(String(info.proofWaterUrl || ''));
        // 只有拿到新的 008 链接才更新，避免 012/成功返回把基准清空导致后续无法比对
        if (sidM) lastSidHash = h8(sidM[1]);
        if (info.proofWaterUrl) lastProofAt = Date.now();
        // 保存新设备验证上下文（仅内存）：010 的返回里确实带 sig，之前只传 uin 所以一直拿不到码
        lastSig = {
          newDevicePullQrCodeSig: info.newDevicePullQrCodeSig ? String(info.newDevicePullQrCodeSig) : '',
          unusualDeviceQrSig: info.unusualDeviceQrSig ? String(info.unusualDeviceQrSig) : '',
          uinToken: info.uinToken ? String(info.uinToken) : '',
          jumpUrl: info.jumpUrl ? String(info.jumpUrl) : '',
          jumpWord: info.jumpWord ? String(info.jumpWord) : '',
          pull: info.newDevicePullQrCodeSig || null
        };
        touchState(patch);
        log('passwordLogin result code=' + code + ' step=' + step +
            (patch.proofWaterUrl ? ' proofWater=yes' : '') +
            ' infoKeys=' + Object.keys(info).join(',').slice(0, 200) +
            ' sig=pull:' + (lastSig.newDevicePullQrCodeSig ? 'Y' : 'N') +
            '/qr:' + (lastSig.unusualDeviceQrSig ? 'Y' : 'N') +
            '/tok:' + (lastSig.uinToken ? 'Y' : 'N') +
            ' msg=' + String(info.errMsg || '').replace(/\s+/g, ' ').slice(0, 140));
        // 只记录字段形状与长度，不记录值：定位 sig 到底落在哪一层
        try {
          var shape = [];
          for (var sk in info) {
            var sv = info[sk];
            var st = sv === null ? 'null' : typeof sv;
            if (typeof sv === 'string') st += '(' + sv.length + ')';
            else if (Array.isArray(sv)) st += '[' + sv.length + ']';
            shape.push(sk + '=' + st);
          }
          log('loginErrorInfo shape: ' + shape.join(' ').slice(0, 500));
          var top = [];
          for (var tk in v) {
            var tv = v[tk];
            var tt = tv === null ? 'null' : typeof tv;
            if (typeof tv === 'string') tt += '(' + tv.length + ')';
            top.push(tk + '=' + tt);
          }
          log('loginResult top: ' + top.join(' ').slice(0, 400));
          // newDevicePullQrCodeSig 实际是对象：只记键名、类型、长度与 URL 宿主，便于判断验证方式
          var po = info.newDevicePullQrCodeSig;
          if (po && typeof po === 'object') {
            var pk = [];
            var pkeys = Object.keys(po);
            for (var pi = 0; pi < pkeys.length; pi++) {
              var pn = pkeys[pi];
              var pv = po[pn];
              var pt = pv === null ? 'null' : typeof pv;
              if (typeof pv === 'string') {
                pt += '(' + pv.length + ')';
                if (/^https?:\/\//i.test(pv)) {
                  try { pt += '@' + new URL(pv).host; } catch (e5) {}
                }
              } else if (Array.isArray(pv)) pt += '[' + pv.length + ']';
              pk.push(pn + '=' + pt);
            }
            log('pullQrCodeSig shape: isArray=' + Array.isArray(po) + ' ' + pk.join(' ').slice(0, 600));
          } else {
            log('pullQrCodeSig type=' + (po === null ? 'null' : typeof po));
          }
        } catch (e4) {}
      } catch (e) { log('onLoginResult error: ' + (e && e.message)); }
    }

    // ---------- 验证页 CGI 只读探测 ----------
    // 010 的 jumpUrl 指向 /safe/verify 验证页，它的首个请求是 QueryVerifyReason
    // （busi_type=7 即 Or.WT，scene_type=9 即 Er.VFY_LIST），随后 QueryVerifyList 列出可用的验证方式。
    // 之前只发过取码页的 CreateGuarantee，所以一直被回 4「请求已失效」。这里只看返回结构，不改流程。
    function o3ValueShape(v, depth) {
      depth = depth || 0;
      if (v === null || v === undefined) return String(v);
      if (typeof v === 'string') {
        var s = 'str(' + v.length + ')';
        if (/^https?:\/\//i.test(v)) { try { s += '@' + new URL(v).host; } catch (e) {} }
        return s;
      }
      if (typeof v === 'number' || typeof v === 'boolean') return typeof v;
      if (depth > 2) return typeof v;
      if (Array.isArray(v)) {
        return 'arr[' + v.length + ']' + (v.length ? '{' + o3ValueShape(v[0], depth + 1) + '}' : '');
      }
      if (typeof v === 'object') {
        var ks = [];
        for (var k in v) {
          if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
          ks.push(k + '=' + o3ValueShape(v[k], depth + 1));
        }
        return '{' + ks.join(' ').slice(0, 300) + '}';
      }
      return typeof v;
    }

    function o3Call(cmd, payload) {
      return new Promise(function (resolve) {
        try {
          if (!wrapper || !wrapper.NodeIO3MiscService) return resolve({ ok: false, err: 'no-o3-service' });
          var p = wrapper.NodeIO3MiscService.get().passthroughO3Data(cmd, JSON.stringify(payload));
          Promise.resolve(p).then(function (r) {
            var out = (r && r.o3data) || '';
            var env = null, inner = null;
            try { env = typeof out === 'string' ? JSON.parse(out) : out; } catch (e) {}
            var rc = env && (env.ret_code !== undefined ? env.ret_code : env.retcode);
            inner = env && env.data;
            if (typeof inner === 'string' && inner) { try { inner = JSON.parse(inner); } catch (e) {} }
            resolve({ ok: true, rc: rc === undefined ? null : rc, data: inner || null,
                      rawLen: typeof out === 'string' ? out.length : 0 });
          }, function (e) {
            resolve({ ok: false, err: String(e && (e.message || e)).slice(0, 120) });
          });
        } catch (e) {
          resolve({ ok: false, err: String(e && (e.message || e)).slice(0, 120) });
        }
      });
    }

    function o3Brief(tag, r) {
      if (!r || !r.ok) return tag + ' fail=' + ((r && r.err) || 'unknown');
      var d = r.data || {};
      var st = (d.result && d.result) || d;
      return tag + ' rc=' + r.rc + ' rawLen=' + r.rawLen +
        ' state=' + st.state + ' code=' + st.code +
        ' prompt=' + String(st.prompt || '').replace(/\s+/g, ' ').slice(0, 40) +
        ' shape=' + o3ValueShape(d, 0).slice(0, 420);
    }

    function probeVerifyWeb(uin) {
      var ctx = pageQrCtx();
      if (!ctx) { log('verify.o3 skip: no-jump-url'); return Promise.resolve(false); }
      var base = {
        busi_type: 7,    // Or.WT
        scene_type: 9,   // Er.VFY_LIST
        version: '1.0.0',
        login_time: Math.round(Date.now() / 1000),
        platform: 'pc',
        login_sig: { uin: Number(ctx.uin || uin), sig: ctx.sig, uin_token: ctx.tok }
      };
      log('verify.o3 start sigLen=' + ctx.sig.length + ' tokLen=' + ctx.tok.length + ' uin=' + maskUin(ctx.uin || uin));
      return o3Call('QueryVerifyReason', base).then(function (r1) {
        log(o3Brief('verify.o3 QueryVerifyReason', r1));
        return o3Call('QueryVerifyList', base).then(function (r2) {
          log(o3Brief('verify.o3 QueryVerifyList', r2));
          // 只记验证方式编号（枚举值，不是票据）：10=扫码，5=密码，3/4=上下行短信…
          try {
            var d = (r2 && r2.data) || {};
            var vl = Array.isArray(d.verify_list) ? d.verify_list.map(function (x) { return Number(x) || 0; }) : [];
            log('verify.o3 list ids=' + vl.join(',') + ' default=' + d.default_verify +
                ' smsPhone=' + (d.sms_phone ? 'Y' : 'N') +
                ' keys=' + Object.keys(d).join(',').slice(0, 220));
          } catch (e6) {}
          return true;
        });
      }).catch(function () { return false; });
    }

    // ---------- 让验证页在客户端窗口里自己跑一遍（官方路径） ----------
    // 验证页的取码请求是页面自己发的：mqq.invoke('o3','sendRequest',...) → 与我们的 passthrough 同一条桥。
    // 之前我们是从主进程直接代发，页面本身没跑过；这里用 QQ 自己的 preload 开一个隐藏窗口加载
    // /safe/qrcode，让页面按官方顺序取码，只回传「页面有没有出 canvas / 文本是什么」，不截登录窗口。
    function probeScanWindow(uin) {
      return new Promise(function (resolve) {
        var el = null;
        try { el = require('electron'); } catch (e) { return resolve('no-electron'); }
        var ctx = pageQrCtx();
        if (!ctx) return resolve('no-jump-url');
        var u = Number(ctx.uin || uin);
        if (!u) return resolve('no-uin');
        var src = null, wins = [];
        try { wins = el.BrowserWindow.getAllWindows(); } catch (e) {}
        for (var i = 0; i < wins.length; i++) {
          try {
            var wc = wins[i].webContents;
            if (wc && /login\.html/.test(String(wc.getURL()))) { src = wins[i]; break; }
          } catch (e) {}
        }
        var prefs = {};
        try { prefs = (src && src.webContents.getLastWebPreferences()) || {}; } catch (e) {}
        log('scan.probe prefs=' + Object.keys(prefs).join(',').slice(0, 260) +
            ' preload=' + (prefs.preload ? 'Y' : 'N') + ' partition=' + (prefs.partition ? 'Y' : 'N'));
        var url = 'https://accounts.qq.com/safe/qrcode?uin=' + u + '&sig=' + ctx.sig +
          '&envfrom=' + (ctx.envfrom || 'nt') + '&verify_id=' + (ctx.vid || '') +
          '&verify_scene=' + (ctx.vsc || '') + '&uin-token=' + (ctx.tok || '') +
          '&mask-uin=&_wv=67108866';
        var win = null, done = false, to = null;
        var finish = function (tag, extra) {
          if (done) return; done = true;
          try { clearTimeout(to); } catch (e) {}
          try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
          log('scan.probe ' + tag + (extra ? ' | ' + extra : ''));
          resolve(tag);
        };
        to = setTimeout(function () { finish('timeout'); }, 16000);
        try {
          win = new el.BrowserWindow({
            show: false, width: 480, height: 680,
            webPreferences: {
              preload: prefs.preload, partition: prefs.partition,
              contextIsolation: prefs.contextIsolation !== false,
              nodeIntegration: !!prefs.nodeIntegration
            }
          });
        } catch (e) { return finish('window-err', String(e && e.message).slice(0, 90)); }
        win.webContents.on('did-finish-load', function () {
          setTimeout(function () {
            win.webContents.executeJavaScript(
              '(function(){var c=[].slice.call(document.querySelectorAll("canvas"));' +
              'var im=[].slice.call(document.images).map(function(a){return String(a.src||"").slice(0,20);});' +
              'return {cv:c.map(function(x){return x.width+"x"+x.height;}),im:im.slice(0,4),' +
              'txt:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,120)};})()'
            ).then(function (r) { finish('loaded', JSON.stringify(r).slice(0, 420)); },
                    function (e) { finish('exec-err', String(e && e.message).slice(0, 90)); });
          }, 6000);
        });
        win.webContents.on('did-fail-load', function (ev, code, desc) {
          finish('load-fail', code + ' ' + String(desc || '').slice(0, 60));
        });
        try { win.loadURL(url); } catch (e) { finish('load-err', String(e && e.message).slice(0, 90)); }
      });
    }

    // ---------- 新设备验证二维码：直连腾讯 OIDB（与 NapCat WebUI 同一条路） ----------
    // NapCat 的做法是纯 HTTPS：POST oidb.tim.qq.com/v3/oidbinterface/oidb_0xc9e_8
    //   flag=1 取码 → 返回 str_url（二维码内容串）+ bytes_token
    //   flag=0 轮询 → uint32_guarantee_status 0 等待 / 3 已扫码 / 1 已确认（带 str_nt_succ_token）
    // 确认后再次 passwordLogin(step:2, newDeviceLoginSig=str_nt_succ_token) 即完成登录。
    // 这条路不依赖内核的待验证上下文，也不需要 o3 桥，sig/uin-token 直接取自 010 的 jumpUrl。
    var nd = null;

    function oidbPost(uin, body, timeout) {
      return new Promise(function (resolve) {
        var payload = JSON.stringify(body);
        var done = false;
        var finish = function (r) { if (done) return; done = true; resolve(r); };
        var req = null;
        try {
          req = https.request({
            hostname: 'oidb.tim.qq.com',
            path: '/v3/oidbinterface/oidb_0xc9e_8?uid=' + encodeURIComponent(String(uin)) +
                  '&getqrcode=1&sdkappid=39998&actype=2',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
              'Accept': 'application/json, text/plain, */*'
            }
          }, function (r) {
            var data = '';
            r.setEncoding('utf8');
            r.on('data', function (c) { data += c; if (data.length > 1000000) { try { req.destroy(); } catch (e) {} } });
            r.on('end', function () {
              var j = null;
              try { j = JSON.parse(data); } catch (e) {}
              finish({ ok: !!j, json: j, len: data.length });
            });
          });
        } catch (e) { return finish({ ok: false, err: String(e && (e.message || e)).slice(0, 120) }); }
        req.setTimeout(timeout || 12000, function () { try { req.destroy(new Error('oidb-timeout')); } catch (e) {} });
        req.on('error', function (e) { finish({ ok: false, err: String(e && (e.message || e)).slice(0, 120) }); });
        try { req.write(payload); req.end(); } catch (e) { finish({ ok: false, err: 'write-fail' }); }
      });
    }

    // 只记返回码与长度，绝不把 str_url / bytes_token / str_nt_succ_token 写进日志
    function ndBrief(j) {
      if (!j) return 'no-json';
      return 'ActionStatus=' + j.ActionStatus + ' ErrorCode=' + j.ErrorCode +
        ' status=' + (j.uint32_guarantee_status === undefined ? 'undefined' : j.uint32_guarantee_status) +
        ' strUrl=' + (j.str_url ? String(j.str_url).length : 0) +
        ' bytesToken=' + (j.bytes_token ? String(j.bytes_token).length : 0) +
        ' succToken=' + (j.str_nt_succ_token ? String(j.str_nt_succ_token).length : 0) +
        ' info=' + String(j.ErrorInfo || '').replace(/\s+/g, ' ').slice(0, 60);
    }

    function ndStop(tag) {
      try {
        if (nd && nd.timer) clearInterval(nd.timer);
        if (nd && tag) log('nd.poll stop: ' + tag + ' tries=' + nd.tries);
      } catch (e) {}
      nd = null;
    }

    // 确认后由内核完成登录：与 NapCat setNewDeviceLoginCall 完全一致（step 2 + newDeviceLoginSig）
    function ndFinishLogin(uin, succ) {
      try {
        if (!succ) { log('nd.login skip: empty-succ-token'); return; }
        if (!svc) svc = LoginService && LoginService.get();
        if (!svc) { log('nd.login skip: no-login-service'); return; }
        if (!lastMd5) {
          log('nd.login skip: no-password-context');
          touchState({ loginHint: '验证已通过，但登录上下文已过期，请重新提交账密' });
          return;
        }
        var args = {
          uin: String(uin), passwordMd5: lastMd5, step: 2,
          newDeviceLoginSig: new TextEncoder().encode(String(succ)),
          proofWaterSig: new Uint8Array(0), proofWaterRand: new Uint8Array(0),
          proofWaterSid: new Uint8Array(0), unusualDeviceCheckSig: new Uint8Array(0)
        };
        log('nd.login step2 uin=' + maskUin(uin) + ' succLen=' + String(succ).length);
        var r = svc.passwordLogin(args);
        var done = function (v) {
          log('nd.login result=' + (v && v.result));
          onLoginResult(v);
          if (v && String(v.result) === '0') touchState({ loggedIn: true, loginCode: '0', loginStep: 2, loginHint: '登录成功' });
        };
        if (r && typeof r.then === 'function') {
          r.then(done, function (e) { log('nd.login err ' + String(e && (e.message || e)).slice(0, 120)); });
        } else done(r);
      } catch (e) { log('nd.login throw ' + String(e && (e.message || e)).slice(0, 140)); }
    }

    function ndPoll(uin, token, strUrl, gen) {
      ndStop('restart');
      var tok = String(token || '');
      if (!tok && strUrl) {
        // 与 NapCat 前端一致：没有 bytes_token 时取 str_url 里的 str_url 参数做 base64
        try {
          var v = new URL(String(strUrl)).searchParams.get('str_url') || '';
          if (v) tok = Buffer.from(v, 'utf8').toString('base64');
        } catch (e) {}
      }
      nd = { uin: String(uin), tok: tok, at: Date.now(), tries: 0, timer: null, gen: gen, scanned: false };
      if (!tok) { log('nd.poll skip: no-token'); return; }
      nd.timer = setInterval(function () {
        if (!nd || nd.tok !== tok) return;
        if (nd.gen !== verifyGen) { ndStop('login-changed'); return; }
        nd.tries++;
        if (nd.tries > 96) { ndStop('timeout'); return; }
        oidbPost(nd.uin, { uint32_flag: 0, bytes_token: tok }, 10000).then(function (r) {
          if (!nd || nd.tok !== tok) return;
          if (!r.ok || !r.json) { if (nd.tries % 8 === 0) log('nd.poll transport-fail ' + (r.err || '')); return; }
          var st = r.json.uint32_guarantee_status;
          if (nd.tries === 1) log('nd.poll keys: ' + Object.keys(r.json).join(',').slice(0, 240));
          if (nd.tries % 4 === 1 || st === 1 || st === 3) log('nd.poll #' + nd.tries + ' ' + ndBrief(r.json));
          if (Number(st) === 3 && !nd.scanned) {
            nd.scanned = true;
            if (vqr && vqr.gen === verifyGen) {
              vqr.tips = '手机上已经扫到了，请在手机上点「确认登录」';
              try { writeJson(VQR_FILE, vqr); } catch (e) {}
            }
          }
          if (Number(st) === 1) {
            var succ = String(r.json.str_nt_succ_token || '');
            ndStop('confirmed');
            ndFinishLogin(uin, succ);
          }
        });
      }, 2500);
    }

    // 只记形态不记值：确认 str_url 是什么样子、bytes_token 有没有
    function ndUrlShape(u) {
      try {
        var x = new URL(String(u));
        var ps = [];
        x.searchParams.forEach(function (v, k) { ps.push(k + '(' + String(v).length + ')'); });
        return x.host + x.pathname.slice(0, 40) + ' ' + ps.join(' ').slice(0, 200);
      } catch (e) { return 'len=' + String(u || '').length; }
    }

    // 取码入口：先 flag=1 拿 str_url，编码成矩阵写进 vqr，再开轮询
    // ctxOverride：来自用户粘贴的验证链接时，用它替代 lastSig.jumpUrl
    function newDeviceQr(uin, ctxOverride) {
      var ctx = ctxOverride || pageQrCtx();
      if (!ctx) return Promise.resolve({ ok: false, error: 'no-jump-url' });
      var g = verifyGen;
      var u = String(ctx.uin || uin || '');
      if (!/^\d{5,12}$/.test(u)) return Promise.resolve({ ok: false, error: 'uin-required' });
      return oidbPost(u, {
        str_dev_auth_token: ctx.sig,
        uint32_flag: 1,
        uint32_url_type: 0,
        str_uin_token: ctx.tok,
        str_dev_type: 'Windows',
        str_dev_name: (function () {
          try { return String(require('os').hostname() || 'DESKTOP-NERONET').slice(0, 40); } catch (e) { return 'DESKTOP-NERONET'; }
        })()
      }).then(function (r) {
        log('nd.qr oidb ' + (r.ok ? ndBrief(r.json) : 'fail=' + (r.err || '')) +
            ' sigLen=' + ctx.sig.length + ' tokLen=' + ctx.tok.length);
        if (r.ok && r.json && r.json.str_url) log('nd.qr url shape: ' + ndUrlShape(r.json.str_url));
        if (g !== verifyGen) return { ok: false, state: 'none', error: 'login-context-changed' };
        if (!r.ok) return { ok: false, error: r.err || 'oidb-fail' };
        var j = r.json || {};
        if (String(j.ActionStatus) !== 'OK' || !j.str_url) {
          return { ok: false, retCode: j.ErrorCode === undefined ? null : j.ErrorCode,
                   prompt: String(j.ErrorInfo || '').trim().slice(0, 80) || '取码失败' };
        }
        var m = encodeTextQr(String(j.str_url));
        vqr = {
          at: Date.now(), atIso: new Date().toISOString(), state: 1, gen: g,
          tips: '用手机QQ扫描确认这次登录', kind: 'text', size: m && m.size,
          matrix: m && m.matrix, decodeError: m ? null : 'text-to-matrix failed'
        };
        writeJson(VQR_FILE, vqr);
        ndPoll(u, j.bytes_token, j.str_url, g);
        var rows = m && m.matrix ? m.matrix.map(function (row) {
          return row.map(function (v) { return v ? '1' : '0'; }).join('');
        }) : null;
        return {
          ok: true, state: 'ok', kind: 'text', size: vqr.size, tips: vqr.tips,
          rows: rows, left: 120,
          message: rows ? '' : '二维码编码失败'
        };
      });
    }

    // 账密登录返回后的分支：只有 140022010 才需要、也才能出「新设备验证二维码」。
    function afterLoginResult(v, uin) {
      try {
        var code = v && v.result !== undefined ? String(v.result) : '';
        if (code === '140022010' || code === '140022011' || code === '140022013') {
          touchState({ loginHint: '需要扫码确认这是你本人登录' });
          // 010 之后不用再探验证页/隐藏窗口：新设备二维码走上面的 OIDB 通道，
          // 由前端在打开验证弹窗时调用 /verify/qr 触发（不碰内核的待验证上下文）。
          log('verify round: 010 已就绪，等待前端取码（OIDB 通道）');
        } else if (code === '140022008') {
          // 短信/防水墙通道按需求关闭，不在这里发短信
          touchState({ loginHint: '该账号触发了安全验证，请改用扫码登录' });
        } else if (code === '140022012' || code === '140022015') {
          touchState({ loginHint: '验证已过期，请重新提交账密' });
        } else if (code === '0') {
          touchState({ loggedIn: true, uin: uin, loginStep: 0, loginCode: '0', loginHint: '登录成功' });
        }
      } catch (e) { log('afterLoginResult error: ' + (e && e.message)); }
    }

    // ---------- 控制面 ----------
    function json(res, code, obj) {
      try {
        var body = JSON.stringify(obj);
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
      } catch (e) {}
    }

    function readBody(req, cb) {
      var chunks = [], size = 0;
      req.on('data', function (c) {
        size += c.length;
        if (size > 64 * 1024) { req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', function () {
        try { cb(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { cb(null); }
      });
      req.on('error', function () { cb(null); });
    }

    function startServer() {
      try { if (fs.existsSync(SOCK)) fs.unlinkSync(SOCK); } catch (e) {}
      var server = http.createServer(function (req, res) {
        var u = req.url.split('?')[0];
        try {
          if (req.method === 'POST' && u === '/auto-login/clear') {
            return clearSavedLoginsForRestart().then(function (result) {
              json(res, result.ok ? 200 : 500, result);
            }, function (e) {
              json(res, 500, { ok: false, error: String(e && e.message).slice(0, 160) });
            });
          }
          if (req.method === 'GET' && u === '/qr') {
            refreshState();
            var expired = !qr || (Date.now() - qr.at) > qr.expireTime * 1000;
            if (!qr || expired) requestQr().catch(function () {});
            return json(res, 200, {
              ok: !!qr, expired: expired, autoLoginPending: !!state.autoLoginPending, qr: qr ? {
                at: qr.atIso, url: qr.url, expireTime: qr.expireTime,
                pollTimeInterval: qr.pollTimeInterval,
                size: qr.size, matrix: qr.matrix, decodeError: qr.decodeError
              } : null
            });
          }
          if (req.method === 'GET' && u === '/state') {
            refreshState();
            var vinfo = null;
            if (vqr) {
              vinfo = {
                active: vqr.gen === verifyGen && (Date.now() - vqr.at) < 120000,
                at: vqr.atIso,
                hasQr: !!vqr.matrix,
                state: vqr.state === undefined ? null : vqr.state,
                result: vqr.result === undefined ? null : vqr.result,
                tips: vqr.tips
              };
            }
            return json(res, 200, { ok: true, state: state, verify: vinfo, events: events });
          }
          if (req.method === 'POST' && u === '/qr/refresh') {
            return readBody(req, function (b) {
              var force = !!(b && b.force);
              requestQr(force).then(function (ok) {
                if (!ok) log(force ? 'requestQr force skipped' : 'requestQr skipped');
                json(res, ok ? 200 : 409, { ok: ok, autoLoginPending: !!state.autoLoginPending });
              }, function (e) {
                json(res, 500, { ok: false, autoLoginPending: !!state.autoLoginPending, error: String(e && e.message).slice(0, 200) });
              });
            });
          }
          if (req.method === 'POST' && u === '/login') {
            return readBody(req, function (b) {
              if (!b) return json(res, 400, { ok: false, error: 'bad-json' });
              var uin = b.uin ? String(b.uin) : '';
              var md5 = b.passwordMd5 ? String(b.passwordMd5) : '';
              if (uin) gvUin = uin;   // 扫码验证页要用它，仅内存
              if (!uin || !/^[0-9a-fA-F]{32}$/.test(md5)) {
                return json(res, 400, { ok: false, error: 'uin-and-md5-required' });
              }
              try {
                if (!svc) svc = LoginService && LoginService.get();
                if (!svc) return json(res, 500, { ok: false, error: 'no-login-service' });
                // 140022008 防水墙：验证码在前端完成后，ticket/randstr 必须回传给内核才能完成登录
                var psig = b.proofWaterSig ? String(b.proofWaterSig).slice(0, 2048) : '';
                var prand = b.proofWaterRand ? String(b.proofWaterRand).slice(0, 512) : '';
                var psid = b.proofWaterSid ? String(b.proofWaterSid).slice(0, 512) : '';
                // 内核把这轮登录拆成 step：首次 0、要补防水墙/验证 1、新设备确认 2。
                // 老版本没传 step，回传票据时内核按「新的一次登录」处理，腾讯侧就判
                // 「你太久没有操作」（140022012）——票据本身没过期。
                var stepN = Number(b.step);
                if (!isFinite(stepN) || stepN < 0 || stepN > 9) stepN = 0;
                var args = { uin: uin, passwordMd5: md5, step: stepN };
                if (psig) {
                  // 内核这几个字段是二进制：传字符串会被当成字符数组，腾讯侧判票据无效，
                  // 表现就是「验证完成后立刻提示身份验证时间过长/流程已失效」
                  var enc = new TextEncoder();
                  args.proofWaterSig = enc.encode(psig);
                  args.proofWaterRand = enc.encode(prand);
                  args.proofWaterSid = enc.encode(psid);
                  args.unusualDeviceCheckSig = new Uint8Array(0);
                  args.newDeviceLoginSig = '';
                }
                // 只记 uin 与验证结果是否携带，绝不记密码、ticket 值
                log('passwordLogin start uin=' + maskUin(uin) + ' proofSig=' + (psig ? 'Y' : 'N') +
                    (psig ? '/step:' + stepN + '/sigLen:' + psig.length + '/rand:' + prand.length + '/sid:' + psid.length +
                      '/sidMatch:' + (lastSidHash && h8(psid) === lastSidHash ? 'Y' : 'N') +
                      '/ticketAge:' + (lastProofAt ? Math.round((Date.now() - lastProofAt) / 1000) + 's' : '-') : ''));
                // 新一轮账密登录：上一轮的新设备验证码与轮询立刻作废，
                // 否则前端会拿旧码给用户扫，手机上必定「请求失败」。
                verifyGen++;
                vqr = null;
                ndStop('new-login');
                // 不要在这里 abortPolling：新设备验证二维码挂在同一条内核登录会话上，
                // 杀掉会话后 loginUnusualDevice 会直接失败（onQRCodeSessionFailed [7,4]）。
                ensurePolling();
                var r = svc.passwordLogin(args);
                lastMd5 = md5;   // 仅内存保留，供 verifyNewDeviceWithPwd 即时重试，用完清除
                md5 = null;
                if (r && typeof r.then === 'function') {
                  r.then(function (v) {
                    onLoginResult(v);
                    afterLoginResult(v, uin);
                    json(res, 200, { ok: true, result: sanitize(v) });
                  }, function (e) { json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 300) }); });
                } else {
                  onLoginResult(r);
                  afterLoginResult(r, uin);
                  json(res, 200, { ok: true, result: sanitize(r) });
                }
              } catch (e) {
                json(res, 500, { ok: false, error: String(e && (e.message || e)).slice(0, 300) });
              }
            });
          }
          // 快捷登录：本机登录记录 + 一键登录
          if (req.method === 'POST' && u === '/quick/list') {
            try {
              if (!svc) svc = LoginService && LoginService.get();
              if (!svc) return json(res, 500, { ok: false, error: 'no-login-service' });
              var pl = svc.getLoginList();
              var emit = function (v) {
                var list = (v && v.LocalLoginInfoList) || [];
                json(res, 200, {
                  ok: true,
                  list: list.slice(0, 20).map(function (x) {
                    return {
                      uin: String(x.uin || x.displayAccount || ''),
                      nickName: String(x.nickName || ''),
                      loginType: x.loginType,
                      isQuickLogin: !!x.isQuickLogin
                    };
                  })
                });
              };
              if (pl && typeof pl.then === 'function') pl.then(emit, function (e) {
                json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 200) });
              });
              else emit(pl);
            } catch (e) {
              json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 200) });
            }
            return;
          }
          if (req.method === 'POST' && u === '/quick/login') {
            return readBody(req, function (b) {
              var uin = b && b.uin ? String(b.uin) : '';
              if (!/^\d{5,12}$/.test(uin)) return json(res, 400, { ok: false, error: 'uin-required' });
              try {
                if (!svc) svc = LoginService && LoginService.get();
                if (!svc) return json(res, 500, { ok: false, error: 'no-login-service' });
                log('quickLogin start uin=' + uin);
                var rr = svc.quickLoginWithUin(uin);
                if (rr && typeof rr.then === 'function') {
                  rr.then(function (v) { onLoginResult(v); json(res, 200, { ok: true, result: sanitize(v) }); },
                          function (e) { json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 200) }); });
                } else {
                  onLoginResult(rr);
                  json(res, 200, { ok: true, result: sanitize(rr) });
                }
              } catch (e) {
                json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 200) });
              }
            });
          }
          // 验证方式选择页：腾讯把这一页交给客户端的 o3 桥，浏览器里点不动。
          // 内核代发 QueryVerifyReason + QueryVerifyList，把可用方式列出来给前端渲染。
          if (req.method === 'POST' && u === '/verify/methods') {
            return readBody(req, function (b) {
              try {
                var murl = String((b && b.url) || '').trim().slice(0, 4096);
                var muin = String((b && b.uin) || gvUin || '').replace(/\D/g, '');
                // 链接解析不出票据时（例如贴的是验证页本体），仍用本次登录自己拿到的上下文
                var mctx = (murl && ctxFromUrl(murl)) || pageQrCtx();
                if (!mctx) return json(res, 200, { ok: false, error: murl ? 'no-sig' : 'no-jump-url' });
                var m2 = String(mctx.uin || muin || '').replace(/\D/g, '');
                if (!/^\d{5,12}$/.test(m2)) return json(res, 200, { ok: false, error: 'uin-required' });
                var mbase = {
                  busi_type: 7, scene_type: 9, version: '1.0.0',
                  login_time: Math.round(Date.now() / 1000), platform: 'pc',
                  login_sig: { uin: Number(m2), sig: mctx.sig, uin_token: mctx.tok }
                };
                log('verify/methods start sigLen=' + String(mctx.sig || '').length +
                    ' tokLen=' + String(mctx.tok || '').length + ' uin=' + maskUin(m2));
                return o3Call('QueryVerifyReason', mbase).then(function (r1) {
                  log(o3Brief('verify/methods QueryVerifyReason', r1));
                  return o3Call('QueryVerifyList', mbase).then(function (r2) {
                    log(o3Brief('verify/methods QueryVerifyList', r2));
                    var d = (r2 && r2.data) || {};
                    var ids = [];
                    try {
                      if (Array.isArray(d.verify_list)) {
                        d.verify_list.forEach(function (x) {
                          var id = Number(x);
                          if (id && ids.indexOf(id) < 0) ids.push(id);
                        });
                      }
                    } catch (e7) {}
                    // 10/11=手机QQ扫码，5/2=密码校验，3/4=短信验证；只暴露编号与名称
                    var names = { 2: '密码验证', 3: '短信验证', 4: '短信验证', 5: '密码验证',
                                  10: '手机QQ扫码验证', 11: '手机QQ扫码验证' };
                    var list = ids.map(function (id) {
                      return { id: id, name: names[id] || ('验证方式 ' + id) };
                    });
                    if (!list.length) {
                      return json(res, 200, { ok: false, error: 'method-list-failed',
                        retCode: (r2 && r2.rc === undefined) ? null : r2.rc });
                    }
                    return json(res, 200, { ok: true, methods: list,
                      def: Number(d.default_verify) || 0, sms: !!d.sms_phone });
                  });
                }).catch(function (e) {
                  json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 120) });
                });
              } catch (e8) {
                json(res, 500, { ok: false, error: String(e8 && (e8.message || e8)).slice(0, 160) });
              }
            });
          }
          // 人机验证完成后浏览器停在的那条地址：用它换「设备验证二维码」。
          // 链接里带 sig / uin-token 时走 OIDB flag=1（与 NapCat 同一条 HTTPS 路），
          // 链接本身就是码内容（带 str_url）时本地直接编码，不再向腾讯要。
          if (req.method === 'POST' && u === '/verify/link') {
            return readBody(req, function (b) {
              try {
                var raw = String((b && b.url) || '').trim().slice(0, 4096);
                if (!/^https?:\/\//i.test(raw)) return json(res, 400, { ok: false, error: 'link-invalid' });
                // 只记参数名与长度，不记值：真实链接的形状决定后面走哪条取码路
                var shape = '';
                try {
                  var lk = new URL(raw.replace(/&amp;/g, '&'));
                  var ps = [];
                  lk.searchParams.forEach(function (v, k) { ps.push(k + '(' + String(v).length + ')'); });
                  shape = 'host=' + lk.hostname + ' path=' + lk.pathname.slice(0, 32) +
                          ' params=' + ps.join(' ').slice(0, 260);
                } catch (eShape) {}
                var luin = String((b && b.uin) || gvUin || '').replace(/\D/g, '');
                var text = linkQrText(raw);
                if (text) { log('verify/link shape ' + shape + ' mode=text'); return sendLinkQr(res, luin, text, 'link'); }
                var lctx = ctxFromUrl(raw);
                log('verify/link shape ' + shape + ' mode=' + (lctx ? 'oidb' : 'fetch'));
                // OIDB 不行就由内核直接取这条链接的响应，自己把参数解析出来；
                // 前端只会收到矩阵或错误码，正文一律不过去。
                var fail = function (prev) {
                  fetchLink(raw, function (err, body) {
                    if (err) {
                      return json(res, 200, (prev && prev.retCode !== undefined) ? prev
                        : { ok: false, error: 'link-fetch-' + err });
                    }
                    var found = scanLinkBody(body);
                    if (found.text) return sendLinkQr(res, luin, found.text, 'page');
                    if (found.ctx) {
                      var u2 = String(found.ctx.uin || luin || '').replace(/\D/g, '');
                      if (!/^\d{5,12}$/.test(u2)) return json(res, 400, { ok: false, error: 'uin-invalid' });
                      gvUin = u2;
                      return newDeviceQr(u2, found.ctx).then(function (r2) { json(res, 200, r2); },
                        function (e4) {
                          json(res, 200, { ok: false, error: String(e4 && (e4.message || e4)).slice(0, 120) });
                        });
                    }
                    json(res, 200, (prev && (prev.retCode !== undefined || prev.prompt)) ? prev
                      : { ok: false, error: 'link-no-qr' });
                  });
                };
                if (!lctx) return fail();
                var u1 = String(lctx.uin || luin || '').replace(/\D/g, '');
                if (!/^\d{5,12}$/.test(u1)) return json(res, 400, { ok: false, error: 'uin-invalid' });
                gvUin = u1;
                log('verify/link oidb sigLen=' + lctx.sig.length + ' tokLen=' + lctx.tok.length +
                    ' uin=' + maskUin(u1));
                newDeviceQr(u1, lctx).then(function (r) {
                  if (r && r.ok) return json(res, 200, r);
                  fail(r);
                }, function (e2) { fail(null); });
              } catch (e3) {
                json(res, 500, { ok: false, error: String(e3 && (e3.message || e3)).slice(0, 200) });
              }
            });
          }
          // 新设备验证二维码：内核在待验证上下文里出码，成功后返回矩阵
          // 新设备验证二维码：由 onUnusualDeviceVerifyState 事件下发，这里只读缓存，
          // 缓存过期才在待验证上下文里补一次 loginUnusualDevice。
          if (req.method === 'POST' && u === '/verify/qr') {
            return readBody(req, function (b) {
              var uin = b && b.uin ? String(b.uin) : '';
              if (!/^\d{5,12}$/.test(uin)) return json(res, 400, { ok: false, error: 'uin-required' });
              try { if (!svc) svc = LoginService && LoginService.get(); } catch (e) {}
              if (!svc) return json(res, 500, { ok: false, error: 'no-login-service' });
              var respond = function () {
                var left = Math.max(0, Math.round((vqr.at + 120000 - Date.now()) / 1000));
                return json(res, 200, {
                  ok: true, state: 'ok', size: vqr.size, kind: vqr.kind, tips: vqr.tips,
                  result: vqr.result === undefined ? null : vqr.result,
                  rows: vqr.matrix.map(function (row) {
                    return row.map(function (v) { return v ? '1' : '0'; }).join('');
                  }),
                  left: left
                });
              };
              if (!(b && b.fresh) && vqr && vqr.gen === verifyGen && Array.isArray(vqr.matrix) &&
                  (Date.now() - vqr.at) < 110000) return respond();
              // 010 带了 jumpUrl：直接用 OIDB 通道取新设备验证码（与 NapCat 同一条路），
              // 不碰内核的待验证上下文，也就不会把 0x31 的会话顶掉。
              if (lastSig && lastSig.jumpUrl) {
                return newDeviceQr(uin).then(function (r) { return json(res, 200, r); },
                  function (e) {
                    return json(res, 200, { ok: false, state: 'none', error: String(e && (e.message || e)).slice(0, 120) });
                  });
              }
              var before = vqr && vqr.at;
              var maxTries = pageQrPending ? 34 : 12;
              // 前端会重试；8 秒内不重复向内核要码，否则待验证上下文会被自己顶掉。
              // 验证页通道正在要码时更不能动内核的待验证上下文（会顶掉 sig）
              if (pageQrPending) {
                log('verify/qr: wait page-qr pending');
              } else if (Date.now() - lastVerifyTry > 8000) {
                lastVerifyTry = Date.now();
                startUnusualVerify(uin);
              } else {
                log('verify/qr: reuse pending session');
              }
              var tries = 0;
              var timer = setInterval(function () {
                tries++;
                if (vqr && vqr.at !== before && Array.isArray(vqr.matrix) && vqr.matrix.length) {
                  clearInterval(timer);
                  return respond();
                }
                if (tries >= maxTries) {
                  clearInterval(timer);
                  json(res, 200, {
                    ok: false, state: 'none',
                    message: vqr ? '验证二维码解析失败（' + (vqr.decodeError || 'unknown') + '）'
                                 : '内核没有下发验证二维码，请重新提交账号密码'
                  });
                }
              }, 400);
            });
          }
          // 新设备验证二维码（与腾讯验证页同源）：账密登录 010 之后，腾讯把验证交给
          // accounts.qq.com 的页面，页面出码只做一件事——mqq.invoke('o3','sendRequest',
          // {cmd:'CreateGuarantee',data:{guarantee_src:1,login_sig:{uin,uin_token,sig}}})。
          // 浏览器里没有 o3，这条请求发不出去，页面就一直卡在「请点击重新获取二维码」。
          // 这里改由客户端自带的 o3 服务代发：NodeIO3MiscService.passthroughO3Data(cmd,data)，
          // 参数与页面完全一致，拿回 create_rsp.str_url 后本地编码成二维码。
          if (req.method === 'POST' && u === '/verify/o3') {
            return readBody(req, function (b) {
              try {
                var ouin = String((b && b.uin) || gvUin || '').replace(/\D/g, '');
                var ourl = String((b && b.url) || '').trim().slice(0, 4096);
                var method = Number((b && b.method) || 10) || 10;
                // 只实现了「手机QQ扫码验证」（guarantee_src=1）；其余方式由腾讯页面处理
                if (method !== 10 && method !== 11) {
                  return json(res, 200, { ok: false, error: 'method-unsupported' });
                }
                // 优先用这条链接自带的验证参数，其次才回退到 010 下发的 jumpUrl
                var octx = (ourl && ctxFromUrl(ourl)) || pageQrCtx();
                if (!octx) return json(res, 200, { ok: false, error: ourl ? 'no-sig' : 'no-jump-url' });
                var ou = String(octx.uin || ouin || '').replace(/\D/g, '');
                if (!/^\d{5,12}$/.test(ou)) return json(res, 200, { ok: false, error: 'uin-required' });
                gvUin = ou;
                log('verify/o3 CreateGuarantee uin=' + maskUin(ou) +
                    ' sigLen=' + String(octx.sig || '').length + ' tokLen=' + String(octx.tok || '').length);
                return createPageQr(ou, octx).then(function (r) { json(res, 200, r); },
                  function (e) { json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 160) }); });
              } catch (e3) {
                json(res, 500, { ok: false, error: String(e3 && (e3.message || e3)).slice(0, 200) });
              }
            });
          }
          // 新设备验证的备选路径：用同一次 passwordLogin 的摘要 + sig 直接核验，不需要扫码
          if (req.method === 'POST' && u === '/verify/pwd') {
            return readBody(req, function (b) {
              try {
                if (!svc) svc = LoginService && LoginService.get();
                if (!svc) return json(res, 500, { ok: false, error: 'no-login-service' });
                if (!lastMd5) return json(res, 400, { ok: false, error: 'no-password-context' });
                var sig = String((b && b.sig) || lastSig.newDevicePullQrCodeSig || lastSig.unusualDeviceQrSig || '');
                if (!sig) return json(res, 400, { ok: false, error: 'no-sig' });
                log('verifyNewDeviceWithPwd try sigLen=' + sig.length);
                var rr = svc.verifyNewDeviceWithPwd({ passwordMd5: lastMd5, verifyNewDeviceSig: sig });
                lastMd5 = '';
                var done = function (v) {
                  if (v && String(v.result) === '0') touchState({ loggedIn: true, loginCode: '0', loginHint: '登录成功' });
                  json(res, 200, { ok: true, result: sanitize(v) });
                };
                if (rr && typeof rr.then === 'function') {
                  rr.then(done, function (e) {
                    json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 300) });
                  });
                } else done(rr);
              } catch (e) {
                json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 300) });
              }
            });
          }
          // 新设备验证扫码页：客户端内经原生 o3 桥加载腾讯验证页并截图取码
          // 页面自身就是「手机QQ扫码」，扫完由页面调 newLoginAutoLogin 完成登录
          if (req.method === 'POST' && u === '/verify/guarantee') {
            return readBody(req, function (b) {
              var restart = !!(b && b.restart);
              try {
                if (state.loggedIn) {
                  gvStop('done');
                  return json(res, 200, { ok: true, phase: 'done', qr: '', text: '', err: '' });
                }
                var needStart = restart || !gvWin ||
                  (gvInfo.phase !== 'qr' && gvInfo.phase !== 'loading' && gvInfo.phase !== 'starting');
                if (needStart) gvStart();
                return json(res, 200, {
                  ok: true,
                  phase: gvInfo.phase,
                  qr: gvInfo.qr || '',
                  text: gvInfo.text || '',
                  err: gvInfo.err || '',
                  age: gvInfo.at ? Math.round((Date.now() - gvInfo.at) / 1000) : 0
                });
              } catch (e) {
                return json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 200) });
              }
            });
          }
          // 账密登录的后续步骤：防水墙/新设备/短信，参数形状未定时用它探测
          if (req.method === 'POST' && u === '/probe/call') {
            return readBody(req, function (b) {
              if (!b || !b.method) return json(res, 400, { ok: false, error: 'method-required' });
              if (!ALLOW.has(String(b.method))) return json(res, 403, { ok: false, error: 'not-allowed' });
              var args = Array.isArray(b.args) ? b.args : [];
              if (args.length > 5) return json(res, 400, { ok: false, error: 'too-many-args' });
              try {
                if (!svc) svc = LoginService && LoginService.get();
                if (!svc) return json(res, 500, { ok: false, error: 'no-login-service' });
                log('probe.cell ' + b.method + ' argc=' + args.length);
                var rr = svc[b.method].apply(svc, args);
                if (rr && typeof rr.then === 'function') {
                  rr.then(function (v) { json(res, 200, { ok: true, result: sanitize(v) }); },
                          function (e) { json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 300) }); });
                } else {
                  json(res, 200, { ok: true, result: sanitize(rr) });
                }
              } catch (e) {
                json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 300) });
              }
            });
          }
          // 诊断路由默认关闭：容器内存在 /data/.neronet-login/diag.on 才启用，发布镜像前不创建该文件
          function diagOn() { try { return fs.existsSync(path.join(DIR, 'diag.on')); } catch (e) { return false; } }
          // 诊断：列出 Electron 窗口，供渲染层 hook 做可行性验证（只读）
          if (req.method === 'GET' && u === '/diag/windows' && diagOn()) {
            try {
              var el = require('electron');
              var wins = el.BrowserWindow.getAllWindows();
              var list = wins.map(function (w, i) {
                var o = { i: i, id: w.id };
                try { o.destroyed = w.isDestroyed(); } catch (e) {}
                try { o.visible = w.isVisible(); } catch (e) {}
                try { o.title = String(w.getTitle()).slice(0, 80); } catch (e) {}
                try { o.url = String(w.webContents.getURL()).slice(0, 160); } catch (e) {}
                try { o.loading = w.webContents.isLoading(); } catch (e) {}
                return o;
              });
              log('diag.windows n=' + list.length);
              return json(res, 200, { ok: true, electron: process.versions.electron, windows: list });
            } catch (e) {
              return json(res, 500, { ok: false, error: String(e && e.message).slice(0, 200) });
            }
          }
          // 诊断：查看 010 返回里的 newDevicePullQrCodeSig 对象（仅本地、需 diag.on）
          if (req.method === 'GET' && u === '/diag/pull' && diagOn()) {
            try {
              var po2 = lastSig && lastSig.pull;
              if (!po2) return json(res, 200, { ok: true, pull: null });
              var out2 = {};
              var ks2 = Object.keys(po2);
              for (var k3 = 0; k3 < ks2.length; k3++) {
                var v3 = po2[ks2[k3]];
                if (typeof v3 === 'string') out2[ks2[k3]] = v3.length > 500 ? v3.slice(0, 500) + '...' : v3;
                else if (v3 && typeof v3 === 'object') out2[ks2[k3]] = Array.isArray(v3) ? '[' + v3.length + ' items]' : '{' + Object.keys(v3).slice(0, 10).join(',') + '}';
                else out2[ks2[k3]] = v3;
              }
              // 这个对象自己取不出字符串（String() 是空串），说明值藏在原型方法/二进制里，
              // 下面只报结构、类型、长度，绝不回显值本身。
              var probe = { tag: Object.prototype.toString.call(po2) };
              try { probe.ctor = (po2.constructor && po2.constructor.name) || ''; } catch (e) {}
              try { probe.own = Reflect.ownKeys(po2).map(String).slice(0, 40); } catch (e) {}
              try {
                var proto = Object.getPrototypeOf(po2);
                var pn = proto ? Object.getOwnPropertyNames(proto).slice(0, 60) : [];
                probe.protoNames = pn;
                var proto2 = proto && Object.getPrototypeOf(proto);
                probe.proto2 = proto2 ? Object.getOwnPropertyNames(proto2).slice(0, 20) : [];
              } catch (e) {}
              try { probe.jsonLen = JSON.stringify(po2).length; } catch (e) { probe.jsonErr = String(e && e.message).slice(0, 60); }
              try { probe.hasToJSON = typeof po2.toJSON; } catch (e) {}
              try { probe.byteLength = typeof po2.byteLength === 'number' ? po2.byteLength : null; } catch (e) {}
              try { probe.isBuffer = typeof Buffer !== 'undefined' && Buffer.isBuffer(po2); } catch (e) {}
              try { probe.isTypedArray = typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(po2); } catch (e) {}
              log('diag.pull keys=' + ks2.join(',') + ' own=' + probe.own.join(',') +
                  ' proto=' + (probe.protoNames || []).join(',').slice(0, 200));
              return json(res, 200, { ok: true, pull: out2, probe: probe });
            } catch (e) {
              return json(res, 500, { ok: false, error: String(e && e.message).slice(0, 200) });
            }
          }
          // 诊断：用内存里的账密摘要重跑一次 passwordLogin，比较 CreateGuarantee 的几种取码方式。
          // 密码摘要只在内存、不进日志；结果只回 ret_code/state/code/prompt。
          if (req.method === 'POST' && u === '/diag/verifytry' && diagOn()) {
            return readBody(req, function (b) {
              var uin = String((b && b.uin) || gvUin || '');
              if (!/^\d{5,12}$/.test(uin)) return json(res, 400, { ok: false, error: 'uin-required' });
              if (!lastMd5) return json(res, 400, { ok: false, error: 'no-md5' });
              if (!svc) svc = LoginService && LoginService.get();
              if (!svc) return json(res, 500, { ok: false, error: 'no-login-service' });
              var steps = [];
              function o3(src, ctx) {
                return new Promise(function (resolve) {
                  var t = setTimeout(function () { resolve({ err: 'timeout' }); }, 12000);
                  var p;
                  try {
                    p = wrapper.NodeIO3MiscService.get().passthroughO3Data('CreateGuarantee', JSON.stringify({
                      guarantee_src: src,
                      login_sig: { uin: Number(uin), uin_token: encodeURIComponent(ctx.tok), sig: encodeURIComponent(ctx.sig) }
                    }));
                  } catch (e) { clearTimeout(t); return resolve({ err: String(e && e.message).slice(0, 80) }); }
                  Promise.resolve(p).then(function (r) {
                    clearTimeout(t);
                    var out = (r && r.o3data) || '';
                    var env = null;
                    try { env = typeof out === 'string' ? JSON.parse(out) : out; } catch (e) {}
                    var inner = env && env.data;
                    if (typeof inner === 'string' && inner) { try { inner = JSON.parse(inner); } catch (e) {} }
                    var cr = inner && (inner.create_rsp || (inner.result && inner.result.create_rsp));
                    var st = (inner && (inner.result || inner)) || {};
                    resolve({
                      src: src, ret: env && env.ret_code,
                      state: st.state, code: st.code, prompt: String(st.prompt || '').slice(0, 40),
                      strUrlLen: cr && cr.str_url ? String(cr.str_url).length : 0
                    });
                  }, function (e) { clearTimeout(t); resolve({ err: String(e && e.message).slice(0, 80) }); });
                });
              }
    // 网页里的取参是自己 split('&') + decodeURIComponent，不会把 '+' 变成空格；
    // URLSearchParams 会把 '+' 当空格，重新编码后就从 %2B 变成 %20，签名/令牌随即失效。
    function qsRaw(url, key) {
      var q = String(url).split('?')[1] || '';
      q = q.split('#')[0];
      var parts = q.split('&');
      for (var i = 0; i < parts.length; i++) {
        var eq = parts[i].indexOf('=');
        if (eq < 0) continue;
        if (parts[i].slice(0, eq) !== key) continue;
        var raw = parts[i].slice(eq + 1);
        try { return decodeURIComponent(raw); } catch (e) { return raw; }
      }
      return '';
    }
    function ctxFrom(ju) {
      var u = new URL(String(ju));
      return {
        sig: qsRaw(ju, 'sig'),
        tok: qsRaw(ju, 'uin-token'),
        uin: u.searchParams.get('uin') || uin,
        sigDiff: qsRaw(ju, 'sig') !== (u.searchParams.get('sig') || ''),
        tokDiff: qsRaw(ju, 'uin-token') !== (u.searchParams.get('uin-token') || '')
      };
    }
              function pageGet(ctx) {
                return new Promise(function (resolve) {
                  var https = require('https');
                  var path2 = '/safe/qrcode?uin=' + ctx.uin + '&sig=' + encodeURIComponent(ctx.sig) +
                    '&uin-token=' + encodeURIComponent(ctx.tok) + '&envfrom=nt&_wv=67108866';
                  var rq = https.request({
                    host: 'accounts.qq.com', path: path2, method: 'GET', timeout: 8000,
                    headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 ' +
                      '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 V1_AND_SQ_9.1.50_3000_YYB_D QQ/9.1.50.20360 NetType/WIFI WebP/0.4.1' }
                  }, function (rs) {
                    var n = 0;
                    rs.on('data', function (c) { n += c.length; });
                    rs.on('end', function () { resolve({ status: rs.statusCode, len: n, loc: String(rs.headers.location || '').slice(0, 60) }); });
                  });
                  rq.on('timeout', function () { rq.destroy(); resolve({ err: 'timeout' }); });
                  rq.on('error', function (e) { resolve({ err: String(e && e.message).slice(0, 60) }); });
                  rq.end();
                });
              }
              var p0 = svc.passwordLogin({ uin: uin, passwordMd5: lastMd5 });
              Promise.resolve(p0).then(function (v) {
                var info = (v && v.loginErrorInfo) || {};
                steps.push({ step: 'login', code: String(v && v.result), hasJump: !!info.jumpUrl });
                onLoginResult(v);
                if (!lastSig.jumpUrl) return steps;
                var ctx = ctxFrom(lastSig.jumpUrl);
                  steps.push({ step: 'ctx', sigLen: ctx.sig.length, tokLen: ctx.tok.length,
                    sigHasPlus: ctx.sig.indexOf('+') >= 0, tokHasPlus: ctx.tok.indexOf('+') >= 0,
                    sigDiff: ctx.sigDiff, tokDiff: ctx.tokDiff });
                  return o3(1, ctx).then(function (a) {
                    steps.push(Object.assign({ step: 'A-src1-rawplus' }, a));
                    return o3(2, ctx);
                  }).then(function (c) {
                    steps.push(Object.assign({ step: 'B-src2-rawplus' }, c));
                    return steps;
                  });
              }).then(function (out) {
                for (var i = 0; i < out.length; i++) log('diag.verifytry ' + JSON.stringify(out[i]));
                json(res, 200, { ok: true, steps: out });
              }, function (e) {
                json(res, 200, { ok: false, error: String(e && (e.message || e)).slice(0, 160) });
              });
            });
          }
          // 诊断：在主进程里执行只读表达式（仅本地、需 diag.on），用于探内核/登录模块结构
          if (req.method === 'POST' && u === '/diag/main' && diagOn()) {
            return readBody(req, function (b) {
              try {
                if (!b || typeof b.expr !== 'string') return json(res, 400, { ok: false, error: 'expr-required' });
                var src6 = String(b.expr).slice(0, 4000);
                var f6 = new Function('return (' + src6 + ')');
                var v6 = f6();
                var send6 = function (v7) { json(res, 200, { ok: true, result: sanitize(v7) }); };
                if (v6 && typeof v6.then === 'function') {
                  v6.then(send6, function (e7) { json(res, 200, { ok: false, error: String(e7 && (e7.message || e7)).slice(0, 300) }); });
                } else send6(v6);
              } catch (e6) {
                json(res, 200, { ok: false, error: String(e6 && (e6.message || e6)).slice(0, 300) });
              }
            });
          }
          // 诊断：在指定窗口里执行只读探测，确认渲染层是否暴露登录桥接
          if (req.method === 'POST' && u === '/diag/renderer' && diagOn()) {
            return readBody(req, function (b) {
              try {
                var el2 = require('electron');
                var w2 = el2.BrowserWindow.getAllWindows()[Number(b && b.index) || 0];
                if (!w2) return json(res, 404, { ok: false, error: 'no-window' });
                if (b && b.expr) {
                  var pe = w2.webContents.executeJavaScript(String(b.expr).slice(0, 4000), true);
                  pe.then(function (v) { json(res, 200, { ok: true, mode: 'expr', result: v }); },
                          function (e) { json(res, 200, { ok: false, error: String(e && e.message).slice(0, 200) }); });
                  return;
                }
                var mode = String((b && b.mode) || 'basic');
                var fn;
                if (mode === 'globals') {
                  fn = function () {
                    var re = /node|api|bridge|qq|ipc|kernel|login|preload|electron/i;
                    var out = {};
                    for (var k in window) {
                      try { if (re.test(k)) out[k] = typeof window[k]; } catch (e) {}
                      if (Object.keys(out).length > 60) break;
                    }
                    return { keys: out, scripts: [].slice.call(document.scripts || []).map(function (s) { return String(s.src).slice(0, 120); }).filter(Boolean).slice(0, 20) };
                  };
                } else if (mode === 'ipc') {
                  fn = function () {
                    function shape(o) {
                      var r = { type: typeof o };
                      try { r.keys = Object.keys(o).slice(0, 40); } catch (e) {}
                      return r;
                    }
                    return {
                      electron: shape(window.electron),
                      ipcImpl: shape(window.ipcImpl),
                      ipcRenderer: shape(window.ipcRenderer),
                      loginStoredAccounts: shape(window.loginStoredAccounts)
                    };
                  };
                } else if (mode === 'webpack') {
                  fn = function () {
                    var r = { chunkType: typeof window.webpackChunkqq_chat, req: false, loaded: 0, found: [] };
                    if (!window.webpackChunkqq_chat) return r;
                    var req = null;
                    try {
                      window.webpackChunkqq_chat.push([['neronet-probe'], {}, function (x) { req = x; }]);
                    } catch (e) { r.pushErr = String(e && e.message).slice(0, 80); }
                    r.req = !!req;
                    if (!req) return r;
                    var cache = req.c || {};
                    var ids = Object.keys(cache);
                    r.loaded = ids.length;
                    ids.forEach(function (id) {
                      var ex;
                      try { ex = cache[id] && cache[id].exports; } catch (e) { return; }
                      if (!ex) return;
                      var ks = [];
                      try { ks = Object.keys(ex); } catch (e) { return; }
                      var hit = ks.some(function (k) { return /login|kernel|Login/i.test(k); });
                      if (hit) r.found.push(id + ' => ' + ks.slice(0, 10).join(','));
                    });
                    r.found = r.found.slice(0, 40);
                    return r;
                  };
                } else if (mode === 'vue') {
                  fn = function () {
                    var el = document.querySelector('#app');
                    var app = el && el.__vue_app__;
                    var r = { hasApp: !!app, href: String(location.href).slice(0, 120) };
                    if (app) {
                      var gp = (app.config && app.config.globalProperties) || {};
                      r.gpKeys = Object.keys(gp).slice(0, 20);
                      r.hasPinia = !!gp.$pinia;
                      if (gp.$pinia && gp.$pinia._s) r.stores = Object.keys(gp.$pinia._s).slice(0, 30);
                    }
                    return r;
                  };
                } else if (mode === 'deep') {
                  fn = function () {
                    var names = ['nodeIKernelLoginService', 'electron', 'electronAPI', 'ntApi', 'qq', 'ipcRenderer', 'ipc', 'kernelLogin'];
                    var out = {};
                    names.forEach(function (n) {
                      var v;
                      try { v = window[n]; } catch (e) { out[n] = 'err'; return; }
                      if (v === undefined) { out[n] = 'undefined'; return; }
                      if (v === null) { out[n] = 'null'; return; }
                      var t = typeof v;
                      if (t === 'object' || t === 'function') {
                        out[n] = t + ':' + Object.keys(v).slice(0, 15).join(',');
                      } else out[n] = t;
                    });
                    return out;
                  };
                } else {
                  fn = function () {
                    var r = { href: String(location.href).slice(0, 160), title: String(document.title).slice(0, 80) };
                    try { r.bridge = typeof window.nodeIKernelLoginService; } catch (e) { r.bridge = 'err'; }
                    try { r.nodeRequire = typeof window.require; } catch (e) { r.nodeRequire = 'err'; }
                    try { r.appRoot = !!document.querySelector('#app'); } catch (e) {}
                    return r;
                  };
                }
                var pr = w2.webContents.executeJavaScript('(' + fn.toString() + ')()', true);
                pr.then(function (v) { json(res, 200, { ok: true, mode: mode, result: v }); },
                        function (e) { json(res, 200, { ok: false, error: String(e && e.message).slice(0, 200) }); });
              } catch (e) {
                json(res, 500, { ok: false, error: String(e && e.message).slice(0, 200) });
              }
            });
          }
          return json(res, 404, { ok: false, error: 'not-found' });
        } catch (e) {
          try { json(res, 500, { ok: false, error: String(e && e.message).slice(0, 200) }); } catch (e2) {}
        }
      });
      server.on('error', function (e) { log('server error: ' + (e && e.message)); });
      server.listen(SOCK, function () { log('agent listening on ' + SOCK); });
    }

    // ---------- 启动 ----------
    // 注意：内核在 QQ 启动初期（<10s）尚未就绪，此时注册 listener / 出码会拖崩 QQ 主进程。
    // 实测 v5 探针在 12s 后操作稳定，这里同样延后，且只激活一次。
    var ticks = 0;
    var activated = false;
    var serverStarted = false;

    function startServerOnce() {
      if (serverStarted) return;
      serverStarted = true;
      try { startServer(); } catch (e) { log('startServer error: ' + (e && e.message)); }
    }

    function activate() {
      if (activated) return;
      activated = true;
      try {
        try { svc.addKernelLoginListener(listener); } catch (e) { log('addListener fail: ' + (e && e.message)); }
        kernelReady = true;
        refreshState();
        // 不在开机时自动出码：二维码由前端打开登录页时按需索取（/qr、/qr/refresh），
        // 这样开机阶段完全不碰内核轮询与二维码会话。
        setInterval(refreshState, 15000);
        log('agent activated pid=' + process.pid);
      } catch (e) { log('activate error: ' + (e && e.message)); }
    }

    function boot() {
      ticks++;
      try {
        if (!svc) svc = LoginService && LoginService.get();
        if (!svc) {
          if (ticks === 1) log('waiting login service; LoginService=' + typeof LoginService);
          if (ticks < 60) return setTimeout(boot, 1000);
          log('boot: service never appeared');
          return;
        }
        log('login service ready at tick ' + ticks + ', will activate in 12s');
        startServerOnce();            // 控制面先起，宿主可先读到状态
        setTimeout(activate, 12000);  // 内核相关操作延后，避免拖崩 QQ
      } catch (e) {
        log('boot error: ' + (e && (e.stack || e.message)));
      }
    }

    setTimeout(boot, 2000);
  } catch (e) {
    earlyLog('agent fatal: ' + ((e && (e.stack || e.message)) || e));
  }
})();
