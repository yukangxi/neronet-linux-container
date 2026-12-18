import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFile = promisify(execFileCallback);
const script = fileURLToPath(new URL('../scripts/install-qq-deb.sh', import.meta.url));
const links = {
  amd64: 'https://qqdl.gtimg.cn/qqfile/QQNT/9.9.38/beta/005a66c9/linuxqq_3.2.36-55539_amd64.deb',
  arm64: 'https://qqdl.gtimg.cn/qqfile/QQNT/9.9.38/beta/005a66c9/linuxqq_3.2.36-55539_arm64.deb',
};

async function setup(t, arch = 'amd64', extra = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neronet-qq-host-install-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const state = path.join(root, 'state');
  const debDir = path.join(root, 'packages');
  await Promise.all([fs.mkdir(bin), fs.mkdir(state)]);
  const add = async (name, body) => fs.writeFile(path.join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  await add('dpkg', `if [ "$1" = --print-architecture ]; then printf '%s\\n' "$QQ_TEST_ARCH"; exit 0; fi\ncase "$1" in -i) count=0; [ ! -f "$QQ_STATE_DIR/dpkg-count" ] || count="$(cat "$QQ_STATE_DIR/dpkg-count")"; count=$((count + 1)); printf '%s\\n' "$count" > "$QQ_STATE_DIR/dpkg-count"; echo "dpkg install attempt $count"; [ "$QQ_DEP_FAIL" != 1 ] || [ "$count" -gt 1 ] ;; *) exit 2 ;; esac`);
  await add('dpkg-deb', `case "$3" in Package) echo linuxqq ;; Version) echo 3.2.36-55539 ;; Architecture) echo "$QQ_TEST_ARCH" ;; *) exit 2 ;; esac`);
  await add('id', 'echo 0');
  await add('curl', `while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; *) url="$1"; shift ;; esac; done\necho "$url" > "$QQ_STATE_DIR/url"\n[ "$QQ_DOWNLOAD_FAIL" != 1 ] || { echo simulated-download-error >&2; exit 22; }\nprintf 'mock deb bytes\\n' > "$out"\necho '# download progress' >&2`);
  await add('apt-get', `echo "$*" >> "$QQ_STATE_DIR/apt-calls"\n[ "$QQ_APT_FAIL" != 1 ] || [ "$1" = update ]`);
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, QQ_DEB_DIR: debDir, QQ_TEST_ARCH: arch, QQ_STATE_DIR: state, QQ_DEP_FAIL: '0', QQ_APT_FAIL: '0', QQ_DOWNLOAD_FAIL: '0', ...extra };
  return { root, bin, state, debDir, env };
}

async function run(env) {
  try { const r = await execFile('sh', [script], { env, timeout: 30000 }); return { code: 0, stdout: r.stdout, stderr: r.stderr }; }
  catch (e) { return { code: e.code === 'ETIMEDOUT' ? 124 : (typeof e.code === 'number' ? e.code : 1), stdout: e.stdout || '', stderr: e.stderr || '' }; }
}

for (const arch of ['amd64', 'arm64']) {
  test(`installer selects and installs the ${arch} package`, async t => {
    const x = await setup(t, arch, { QQ_DEP_FAIL: '1' });
    const r = await run(x.env);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal((await fs.readFile(path.join(x.state, 'url'), 'utf8')).trim(), links[arch]);
    assert.match(r.stdout, new RegExp(`当前架构：${arch}`));
    assert.match(r.stdout, /开始下载/); assert.match(r.stderr, /download progress/);
    assert.match(r.stdout, /开始安装/); assert.match(r.stdout, /安装完成：QQ 3\.2\.36-55539/);
    assert.equal(await fs.readFile(path.join(x.state, 'apt-calls'), 'utf8').then(s => s.includes('-f install -y')), true);
    assert.equal(await fs.readFile(path.join(x.state, 'dpkg-count'), 'utf8'), '2\n');
    assert.equal((await fs.readdir(x.debDir)).includes(`linuxqq_3.2.36-55539_${arch}.deb`), true);
  });
}

test('unsupported architecture exits before download or install', async t => {
  const x = await setup(t, 'riscv64'); const r = await run(x.env);
  assert.notEqual(r.code, 0); assert.match(r.stdout, /不支持的系统架构：riscv64/);
  assert.equal(await fs.access(path.join(x.state, 'url')).then(() => true, () => false), false);
  assert.equal(await fs.access(path.join(x.state, 'dpkg-count')).then(() => true, () => false), false);
});

test('download failure stops before package installation', async t => {
  const x = await setup(t, 'amd64', { QQ_DOWNLOAD_FAIL: '1' }); const r = await run(x.env);
  assert.notEqual(r.code, 0); assert.match(r.stdout, /QQ 安装包下载失败/);
  assert.equal(await fs.access(path.join(x.state, 'dpkg-count')).then(() => true, () => false), false);
  assert.equal((await fs.readdir(x.debDir)).length, 0);
});

test('apt dependency repair failure aborts installation with a clear error', async t => {
  const x = await setup(t, 'amd64', { QQ_DEP_FAIL: '1', QQ_APT_FAIL: '1' }); const r = await run(x.env);
  assert.notEqual(r.code, 0); assert.match(r.stdout, /apt 修复依赖失败/);
  assert.equal(await fs.readFile(path.join(x.state, 'dpkg-count'), 'utf8'), '1\n');
});
