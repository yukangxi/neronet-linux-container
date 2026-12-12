// QQ 主进程入口钩子：先加载登录代理（可选探针），再原样加载 QQ 的真实入口。
// 任何异常都不得影响 QQ 启动；失败原因写到 /data/.neronet-login/hook-error.log，
// 同时打到容器标准输出，`docker logs` 里能直接看到。
function report(e) {
  var text = new Date().toISOString() + ' ' + ((e && (e.stack || e.message)) || e);
  try {
    var fs = require('fs');
    fs.mkdirSync('/data/.neronet-login', { recursive: true });
    fs.appendFileSync('/data/.neronet-login/hook-error.log', text + '\n');
  } catch (e2) {}
  try { process.stdout.write('[qq-hook] ' + text + '\n'); } catch (e2) {}
}
try {
  require('/opt/neronet-login/agent.js');
} catch (e) { report(e); }
try {
  if (process.env.NERONET_PROBE === '1') require('/opt/neronet-probe/probe.js');
} catch (e) { report(e); }
require('./application.asar/app_launcher/index.js');
