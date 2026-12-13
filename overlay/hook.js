// QQ 主进程入口钩子：先加载登录代理（可选探针），再原样加载 QQ 的真实入口。
// 任何异常都不得影响 QQ 启动；失败原因写到 /data/.neronet-login/hook-error.log，
// 容器入口会把这个文件转发到标准输出，`docker logs` 里能直接看到。
function report(e) {
  try {
    var fs = require('fs');
    fs.mkdirSync('/data/.neronet-login', { recursive: true });
    fs.appendFileSync('/data/.neronet-login/hook-error.log',
      new Date().toISOString() + ' ' + ((e && (e.stack || e.message)) || e) + '\n');
  } catch (e2) {}
}
try {
  require('/opt/neronet-login/agent.js');
} catch (e) { report(e); }
try {
  if (process.env.NERONET_PROBE === '1') require('/opt/neronet-probe/probe.js');
} catch (e) { report(e); }
var originalMain = './application.asar/app_launcher/index.js';
try {
  var fs = require('fs');
  var path = require('path');
  var entryFile = path.join(__dirname, '.neronet-original-main.json');
  var entry = JSON.parse(fs.readFileSync(entryFile, 'utf8'));
  if (typeof entry.main === 'string' && entry.main && !path.isAbsolute(entry.main) &&
      !entry.main.split(/[\\/]/).some(function (part) { return part === '..' || part === ''; })) {
    originalMain = entry.main;
  }
} catch (e) {}
require(require('path').resolve(__dirname, originalMain));
