#!/usr/bin/env node
// One Node process tails the fixed and rotating NeroNet log files without path headers.
import fs from 'node:fs';
import path from 'node:path';

const data = process.env.QQ_DATA || '/data';
const fixed = [
  '.neronet-login/agent.log', '.neronet-login/boot.log', '.neronet-login/hook-error.log',
  'bot/qq-output.log', 'qq-console.log', 'qq-web.log', 'xvfb.log'
].map(p => path.join(data, p));
const dynamic = [
  ['bot', /^supervisor-.*\.(?:out|err)\.log$/],
  ['bot/logs', /^neronet-.*\.log$/]
];
const files = new Map();
const ready = process.env.QQ_LOG_FORWARDER_READY || '/tmp/neronet-log-forwarder.ready';
let primed = false;
let stopping = false;

function discover() {
  const found = [...fixed];
  for (const [dir, re] of dynamic) {
    try {
      for (const name of fs.readdirSync(path.join(data, dir))) {
        if (re.test(name)) found.push(path.join(data, dir, name));
      }
    } catch {}
  }
  return found;
}

function flushFile(file, item, stat) {
  if (!stat.isFile()) return;
  const id = `${stat.dev}:${stat.ino}`;
  if (item.id !== id || stat.size < item.offset) {
    item.id = id;
    item.offset = primed ? 0 : stat.size;
  }
  if (stat.size <= item.offset) return;

  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const max = stat.size;
    let pos = item.offset;
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, max - pos));
    while (pos < max && !stopping) {
      const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, max - pos), pos);
      if (!n) break;
      const writable = process.stdout.write(buffer.subarray(0, n));
      pos += n; // write() accepts the bytes even when it signals back-pressure.
      if (!writable) break;
    }
    item.offset = pos;
  } catch {}
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

function tick() {
  if (stopping) return;
  const found = discover();
  const live = new Set(found);
  for (const [file, item] of files) {
    if (!live.has(file)) files.delete(file);
  }
  for (const file of found) {
    let item = files.get(file);
    if (!item) { item = { id: '', offset: 0 }; files.set(file, item); }
    try { flushFile(file, item, fs.statSync(file)); } catch {}
  }
  if (!primed) {
    primed = true;
    try { fs.writeFileSync(ready, 'ready\n'); } catch {}
  }
  setTimeout(tick, 1000);
}

function stop() {
  stopping = true;
  try { fs.rmSync(ready, { force: true }); } catch {}
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
try { fs.rmSync(ready, { force: true }); } catch {}
tick();
