// 极简 QR 编码器（仅 byte 模式，版本 1-10，纠错级别 L/M/Q/H）
// 用途：内核只给二维码 URL 时，在服务端把它渲染成模块矩阵，前端仍然只收 0/1。
'use strict';

var EC_TABLE = {
  L: {
    1: [[1, 19, 7]], 2: [[1, 34, 10]], 3: [[1, 55, 15]], 4: [[1, 80, 20]], 5: [[1, 108, 26]],
    6: [[2, 68, 18]], 7: [[2, 78, 20]], 8: [[2, 97, 24]], 9: [[2, 116, 30]],
    10: [[2, 68, 18], [2, 69, 18]]
  },
  M: {
    1: [[1, 16, 10]], 2: [[1, 28, 16]], 3: [[1, 44, 26]], 4: [[2, 32, 18]], 5: [[2, 43, 24]],
    6: [[4, 27, 16]], 7: [[4, 31, 18]], 8: [[2, 38, 22], [2, 39, 22]],
    9: [[3, 36, 22], [2, 37, 22]], 10: [[4, 43, 26], [1, 44, 26]]
  },
  Q: {
    1: [[1, 13, 13]], 2: [[1, 22, 22]], 3: [[2, 17, 18]], 4: [[2, 24, 26]], 5: [[2, 15, 18], [2, 16, 18]],
    6: [[4, 19, 24]], 7: [[2, 14, 18], [4, 15, 18]], 8: [[4, 18, 22], [2, 19, 22]],
    9: [[4, 16, 20], [4, 17, 20]], 10: [[6, 19, 24], [2, 20, 24]]
  },
  H: {
    1: [[1, 9, 17]], 2: [[1, 16, 28]], 3: [[2, 13, 22]], 4: [[4, 9, 16]], 5: [[2, 11, 22], [2, 12, 22]],
    6: [[4, 15, 28]], 7: [[4, 13, 26], [1, 14, 26]], 8: [[4, 14, 26], [2, 15, 26]],
    9: [[4, 12, 24], [4, 13, 24]], 10: [[6, 15, 28], [2, 16, 28]]
  }
};

var ALIGN = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
};

var EC_BITS = { L: 1, M: 0, Q: 3, H: 2 };

function rawDataModules(ver) {
  var r = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    var na = Math.floor(ver / 7) + 2;
    r -= (25 * na - 10) * na - 55;
    if (ver >= 7) r -= 36;
  }
  return r;
}

function dataCodewords(ver, ecl) {
  var t = EC_TABLE[ecl][ver], sum = 0;
  for (var i = 0; i < t.length; i++) sum += t[i][0] * t[i][1];
  return sum;
}

// GF(256)
var EXP = new Array(512), LOG = new Array(256);
(function () {
  var x = 1;
  for (var i = 0; i < 255; i++) {
    EXP[i] = x; LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
})();

function mul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function rsGenerator(degree) {
  var g = [1];
  for (var i = 0; i < degree; i++) {
    var ng = new Array(g.length + 1).fill(0);
    for (var j = 0; j < g.length; j++) {
      ng[j] ^= mul(g[j], 1);
      ng[j + 1] ^= mul(g[j], EXP[i]);
    }
    g = ng;
  }
  return g; // 长度 degree+1
}

function rsRemainder(data, degree) {
  var g = rsGenerator(degree);
  var res = new Array(degree).fill(0);
  for (var i = 0; i < data.length; i++) {
    var factor = data[i] ^ res[0];
    res.shift();
    res.push(0);
    for (var j = 0; j < degree; j++) res[j] ^= mul(g[j + 1], factor);
  }
  return res;
}

function utf8Bytes(str) {
  return Array.from(Buffer.from(String(str), 'utf8'));
}

function buildCodewords(text, ver, ecl) {
  var bytes = utf8Bytes(text);
  var bits = [];
  function push(val, len) {
    for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  }
  push(4, 4); // byte mode
  push(bytes.length, ver <= 9 ? 8 : 16);
  for (var i = 0; i < bytes.length; i++) push(bytes[i], 8);

  var capacity = dataCodewords(ver, ecl) * 8;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  var data = [];
  for (var b = 0; b < bits.length; b += 8) {
    var v = 0;
    for (var k = 0; k < 8; k++) v = (v << 1) | bits[b + k];
    data.push(v);
  }
  var pad = [0xEC, 0x11], pi = 0;
  while (data.length < capacity / 8) data.push(pad[pi++ % 2]);

  // 分块
  var t = EC_TABLE[ecl][ver];
  var blocks = [], off = 0;
  for (var gi = 0; gi < t.length; gi++) {
    for (var n = 0; n < t[gi][0]; n++) {
      var dlen = t[gi][1], eccLen = t[gi][2];
      var chunk = data.slice(off, off + dlen); off += dlen;
      blocks.push({ data: chunk, ec: rsRemainder(chunk, eccLen), eccLen: eccLen });
    }
  }
  var maxD = 0, eccLen = t[0][2];
  blocks.forEach(function (bl) { maxD = Math.max(maxD, bl.data.length); });
  var out = [];
  for (var c = 0; c < maxD; c++) {
    blocks.forEach(function (bl) { if (c < bl.data.length) out.push(bl.data[c]); });
  }
  for (var e = 0; e < eccLen; e++) {
    blocks.forEach(function (bl) { out.push(bl.ec[e]); });
  }
  return out;
}

function pickVersion(text, ecl) {
  var len = utf8Bytes(text).length;
  for (var v = 1; v <= 10; v++) {
    var cap = dataCodewords(v, ecl) * 8;
    var need = 4 + (v <= 9 ? 8 : 16) + 8 * len;
    if (need <= cap) return v;
  }
  return null;
}

function encode(text, ecl, forcedMask, forcedVersion) {
  ecl = ecl || 'M';
  if (!EC_TABLE[ecl]) ecl = 'M';
  var ver = forcedVersion || pickVersion(text, ecl);
  if (!ver) return null; // 超出支持范围
  var size = ver * 4 + 17;
  var mod = [], fn = [];
  for (var y = 0; y < size; y++) {
    mod.push(new Array(size).fill(0));
    fn.push(new Array(size).fill(false));
  }
  function setFn(x, yy, dark) {
    mod[yy][x] = dark ? 1 : 0;
    fn[yy][x] = true;
  }

  // 定位图形 + 分隔符
  function drawFinder(cx, cy) {
    for (var dy = -4; dy <= 4; dy++) {
      for (var dx = -4; dx <= 4; dx++) {
        var x = cx + dx, yy = cy + dy;
        if (x < 0 || yy < 0 || x >= size || yy >= size) continue;
        var dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(x, yy, dist !== 2 && dist !== 4);
      }
    }
  }
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // 定时图形
  for (var i = 8; i < size - 8; i++) {
    setFn(i, 6, i % 2 === 0);
    setFn(6, i, i % 2 === 0);
  }

  // 校正图形
  var al = ALIGN[ver];
  for (var a = 0; a < al.length; a++) {
    for (var bb = 0; bb < al.length; bb++) {
      var ax = al[a], ay = al[bb];
      if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
      for (var dy2 = -2; dy2 <= 2; dy2++) {
        for (var dx2 = -2; dx2 <= 2; dx2++) {
          var d2 = Math.max(Math.abs(dx2), Math.abs(dy2));
          setFn(ax + dx2, ay + dy2, d2 !== 1);
        }
      }
    }
  }

  // 预留格式信息区（先画占位值，同时把这些模块标记为功能模块）
  drawFormat(0);

  // 版本信息（v7+）
  if (ver >= 7) {
    var rem = ver;
    for (var i3 = 0; i3 < 12; i3++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    var bits = (ver << 12) | rem;
    for (var i4 = 0; i4 < 18; i4++) {
      var bit = (bits >>> i4) & 1;
      var xx = size - 11 + (i4 % 3), yy = Math.floor(i4 / 3);
      setFn(xx, yy, bit);
      setFn(yy, xx, bit);
    }
  }

  // 数据区（之字形）
  var cw = buildCodewords(text, ver, ecl);
  var bitIdx = 0, total = cw.length * 8;
  for (var right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (var vert = 0; vert < size; vert++) {
      for (var j2 = 0; j2 < 2; j2++) {
        var x2 = right - j2;
        var upward = ((right + 1) & 2) === 0;
        var y2 = upward ? size - 1 - vert : vert;
        if (fn[y2][x2]) continue;
        var dark = false;
        if (bitIdx < total) {
          dark = ((cw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
          bitIdx++;
        }
        mod[y2][x2] = dark ? 1 : 0;
      }
    }
  }

  function drawFormat(mask) {
    var data = (EC_BITS[ecl] << 3) | mask;
    var rem2 = data;
    for (var i5 = 0; i5 < 10; i5++) rem2 = (rem2 << 1) ^ ((rem2 >>> 9) * 0x537);
    var bits2 = ((data << 10) | rem2) ^ 0x5412;
    for (var i6 = 0; i6 <= 5; i6++) setFn(8, i6, (bits2 >>> i6) & 1);
    setFn(8, 7, (bits2 >>> 6) & 1);
    setFn(8, 8, (bits2 >>> 7) & 1);
    setFn(7, 8, (bits2 >>> 8) & 1);
    for (var i7 = 9; i7 < 15; i7++) setFn(14 - i7, 8, (bits2 >>> i7) & 1);
    for (var i8 = 0; i8 < 8; i8++) setFn(size - 1 - i8, 8, (bits2 >>> i8) & 1);
    for (var i9 = 8; i9 < 15; i9++) setFn(8, size - 15 + i9, (bits2 >>> i9) & 1);
    setFn(8, size - 8, true);
  }

  function maskFn(m, x, y) {
    switch (m) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    }
    return false;
  }

  function applyMask(m) {
    var out = mod.map(function (row) { return row.slice(); });
    for (var yy = 0; yy < size; yy++) {
      for (var xx = 0; xx < size; xx++) {
        if (fn[yy][xx]) continue;
        if (maskFn(m, xx, yy)) out[yy][xx] ^= 1;
      }
    }
    return out;
  }

  function penalty(m2) {
    var p = 0, x, y;
    // 连续同色
    for (y = 0; y < size; y++) {
      var run = 1;
      for (x = 1; x < size; x++) {
        if (m2[y][x] === m2[y][x - 1]) { run++; if (run === 5) p += 3; else if (run > 5) p++; }
        else run = 1;
      }
    }
    for (x = 0; x < size; x++) {
      var run2 = 1;
      for (y = 1; y < size; y++) {
        if (m2[y][x] === m2[y - 1][x]) { run2++; if (run2 === 5) p += 3; else if (run2 > 5) p++; }
        else run2 = 1;
      }
    }
    // 2x2 色块
    for (y = 0; y < size - 1; y++) {
      for (x = 0; x < size - 1; x++) {
        var v = m2[y][x];
        if (v === m2[y][x + 1] && v === m2[y + 1][x] && v === m2[y + 1][x + 1]) p += 3;
      }
    }
    // 1:1:3:1:1 模式
    var pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    var pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    function matches(arr, i, pat) {
      for (var k = 0; k < pat.length; k++) if (arr[i + k] !== pat[k]) return false;
      return true;
    }
    for (y = 0; y < size; y++) {
      for (x = 0; x <= size - 11; x++) {
        if (matches(m2[y], x, pat1) || matches(m2[y], x, pat2)) p += 40;
      }
    }
    for (x = 0; x < size; x++) {
      var col = [];
      for (y = 0; y < size; y++) col.push(m2[y][x]);
      for (y = 0; y <= size - 11; y++) {
        if (matches(col, y, pat1) || matches(col, y, pat2)) p += 40;
      }
    }
    // 深色比例
    var dark = 0;
    for (y = 0; y < size; y++) for (x = 0; x < size; x++) dark += m2[y][x];
    var pct = dark * 100 / (size * size);
    p += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return p;
  }

  var maskToUse = forcedMask;
  if (maskToUse === undefined || maskToUse === null) {
    var best = Infinity;
    for (var mm = 0; mm < 8; mm++) {
      var cand = applyMask(mm);
      drawFormatOn(cand, mm);
      var sc = penalty(cand);
      if (sc < best) { best = sc; maskToUse = mm; }
    }
  }
  function drawFormatOn(target, mask) {
    // 在指定矩阵上画格式位（复用 setFn 的坐标规则）
    var saved = null;
    var tmp = mod;
    mod = target;
    drawFormat(mask);
    mod = tmp;
  }
  var result = applyMask(maskToUse);
  drawFormatOn(result, maskToUse);
  return {
    version: ver, size: size, ecl: ecl, mask: maskToUse, matrix: result,
    fn: fn, codewords: cw // 仅供测试校验
  };
}

module.exports = { encode: encode, pickVersion: pickVersion };
