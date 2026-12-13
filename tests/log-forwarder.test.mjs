import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helper = path.join(root, 'scripts/log-forwarder.mjs');

async function waitFor(fn, timeout = 5000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (fn()) return;
    await sleep(20);
  }
  throw new Error('condition timed out');
}

test('log forwarder tails QQ and Xvfb logs, ignores retired VNC logs, and follows rotations', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neronet-log-forwarder-'));
  const data = path.join(tmp, 'data');
  const bot = path.join(data, 'bot');
  const logs = path.join(bot, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const fixed = path.join(data, 'qq-web.log');
  fs.writeFileSync(fixed, 'old history must not be replayed\n');
  const retired = path.join(data, 'x11vnc.log');
  const retiredHistory = 'retired desktop history\n';
  const retiredTail = 'retired desktop tail must stay local\n';
  fs.writeFileSync(retired, retiredHistory);
  const ready = path.join(tmp, 'ready');
  const child = spawn(process.execPath, [helper], {
    cwd: root,
    env: { ...process.env, QQ_DATA: data, QQ_LOG_FORWARDER_READY: ready },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '', errors = '';
  child.stdout.setEncoding('utf8').on('data', data => { output += data; });
  child.stderr.setEncoding('utf8').on('data', data => { errors += data; });
  t.after(async () => {
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(2000)]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await waitFor(() => fs.existsSync(ready));
  await sleep(50);
  assert.equal(output.includes('old history must not be replayed'), false);

  fs.appendFileSync(retired, retiredTail);
  fs.writeFileSync(path.join(data, 'xvfb.log'), '2026-12-13T01:00:00Z virtual display ready\n');
  fs.appendFileSync(fixed, '2026-12-13T01:00:00Z fixed tail line\n');
  await waitFor(() => output.includes('fixed tail line'));

  const rotating = path.join(bot, 'supervisor-2026-12-13.out.log');
  fs.writeFileSync(rotating, '2026-12-13T01:00:01Z dynamic first line\n');
  await waitFor(() => output.includes('dynamic first line'));

  const moved = rotating + '.old';
  fs.renameSync(rotating, moved);
  fs.writeFileSync(rotating, '2026-12-13T01:00:02Z rotated first line\n');
  await waitFor(() => output.includes('rotated first line'));
  assert.ok(output.includes('virtual display ready'), 'QQ virtual display logs must remain visible');
  assert.equal(output.includes('retired desktop'), false, 'retired VNC logs must not enter container output');
  assert.equal(fs.readFileSync(retired, 'utf8'), retiredHistory + retiredTail, 'old data must remain untouched');
  assert.equal(output.includes('==> '), false);
  assert.match(output, /fixed tail line[\s\S]*dynamic first line[\s\S]*rotated first line/);
  assert.equal(errors, '');
});
