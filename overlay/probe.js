// 探针 v5：注册登录监听器（用 Proxy 捕获 native 实际调用的回调名与参数），
// 触发 getQRCodePicture，再试 startPolling，观察图片与登录态事件如何送达。
// 只读性质：不改 QQ 文件、不做登录、不写账号数据。
(function () {
  'use strict';
  try {
    var fs = require('fs');
    var path = require('path');
    var outDir = process.env.NERONET_PROBE_DIR || '/data/probe';
    var pid = process.pid;

    function safe(v) {
      try {
        if (v === undefined) return '<undefined>';
        if (v === null) return null;
        var t = typeof v;
        if (t === 'string') return v.length > 200 ? v.slice(0, 200) + '...(' + v.length + ')' : v;
        if (t === 'number' || t === 'boolean') return v;
        if (t === 'function') return '<function ' + (v.name || '') + '>';
        if (t === 'object' && Array.isArray(v)) return v.slice(0, 10).map(safe);
        return JSON.parse(JSON.stringify(v));
      } catch (e) { return '<unserializable:' + (e && e.message) + '>'; }
    }

    function write(name, obj) {
      try {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, name), JSON.stringify(obj, null, 2));
      } catch (e) {}
    }

    if (process.type !== 'browser') return;

    var Module = require('module');
    var req = Module.createRequire('/opt/QQ/resources/app/wrapper.node');
    var w = req('/opt/QQ/resources/app/wrapper.node');
    var S = w.NodeIKernelLoginService;
    if (typeof S !== 'function') return;

    var touched = [];
    var events = 0;
    var SKIP = { then: 1, catch: 1, toJSON: 1, inspect: 1, constructor: 1, valueOf: 1, toString: 1 };

    var listener = new Proxy({}, {
      get: function (t, k) {
        if (typeof k !== 'string') return undefined;
        if (SKIP[k]) return undefined;
        if (touched.indexOf(k) < 0) touched.push(k);
        return function () {
          events++;
          var args = Array.prototype.slice.call(arguments);
          write('probe5-event-' + events + '-' + k + '-' + pid + '.json', {
            time: new Date().toISOString(),
            event: k,
            argCount: args.length,
            args: args.map(safe)
          });
          return undefined;
        };
      },
      has: function () { return true; }
    });

    var startup = { time: new Date().toISOString(), pid: pid, steps: [] };
    function step(name, fn) {
      var r = {};
      r.step = name;
      try { var v = fn(); r.ok = true; r.value = safe(v); }
      catch (e) { r.ok = false; r.error = String(e && (e.message || e)).slice(0, 300); }
      startup.steps.push(r);
      write('probe5-steps-' + pid + '.json', startup);
      return r;
    }

    setTimeout(function () {
      var svc = null;
      try { svc = S.get(); } catch (e) { startup.getError = String(e && e.message); }
      if (!svc) { startup.noInstance = true; write('probe5-steps-' + pid + '.json', startup); return; }

      step('addKernelLoginListener', function () { return svc.addKernelLoginListener(listener); });
      step('getQRCodePicture', function () { return svc.getQRCodePicture(); });

      setTimeout(function () {
        step('startPolling', function () { return svc.startPolling(); });
        // 30s 后把访问过的回调名汇总一下（native 若在注册时读取属性也能看到）
        setTimeout(function () {
          startup.touchedKeys = touched.slice(0, 40);
          startup.eventCount = events;
          write('probe5-summary-' + pid + '.json', startup);
        }, 30000);
      }, 2000);
    }, 12000);
  } catch (e) {}
})();
