import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';

const root = path.resolve(import.meta.dirname, '..');
async function listen(server) { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return server.address().port; }
async function unusedPort() { const probe = net.createServer(); const port = await listen(probe); await new Promise(resolve => probe.close(resolve)); return port; }
async function startFixture() {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'neronet-web-test-'));
  const toolsDir = path.join(data, 'neronet-tools'); await fs.mkdir(toolsDir);
  await Promise.all([fs.copyFile(path.join(root, 'scripts/qq-bootstrap.mjs'), path.join(toolsDir, 'qq-bootstrap.mjs')), fs.copyFile(path.join(root, 'qq-versions.json'), path.join(toolsDir, 'qq-versions.json'))]);
  const fixtureManifest = JSON.parse(await fs.readFile(path.join(toolsDir, 'qq-versions.json'), 'utf8'));
  fixtureManifest.arch.amd64.size = null; fixtureManifest.arch.amd64.sha256 = null;
  await fs.writeFile(path.join(toolsDir, 'qq-versions.json'), JSON.stringify(fixtureManifest));
  await fs.mkdir(path.join(data, 'qq'));
  await fs.mkdir(path.join(data, 'bot/data/neronet-media'), { recursive: true });
  await fs.mkdir(path.join(data, 'bot/data/upper'), { recursive: true });
  await fs.writeFile(path.join(data, 'bot/data/neronet-media/voice.mp3'), Buffer.from([73,68,51,4,0,0,0,0,0,0]));
  await fs.writeFile(path.join(data, 'bot/data/upper/private.mp3'), 'private message database');
  await fs.writeFile(path.join(data, 'secret.mp3'), 'not media');
  await fs.symlink(path.join(data, 'secret.mp3'), path.join(data, 'bot/data/neronet-media/unsafe.mp3'));
  await fs.writeFile(path.join(data, 'qq/.installed.json'), JSON.stringify({ version: '3.2.36-55539', source: 'test-secret-source' }));
  await fs.writeFile(path.join(data, 'build.json'), JSON.stringify({ version: '2.3.0', sha256: 'test-hash' }));
  await fs.writeFile(path.join(data, 'metrics.jsonl'), JSON.stringify({ event: 'qq-bootstrap', status: 'ready', durationMs: 17, error: 'not-for-client' }) + '\n');
  const calls = [];
  const agentCalls = [];
  const qrFile = path.join(data, 'qr.json');
  await fs.writeFile(qrFile, JSON.stringify({ at: Date.now(), expireTime: 120, size: 2, matrix: [[1, 0], [0, 1]] }));
  const upstream = http.createServer(async (req, res) => {
    if (req.url.startsWith('/gh/')) {
      calls.push({ action: 'group-avatar', path: req.url });
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      return;
    }
    let text = ''; for await (const chunk of req) text += chunk;
    const params = JSON.parse(text || '{}'), action = req.url.slice(1);
    calls.push({ action, params });
    if (action === 'get_group_list') await new Promise(resolve => setTimeout(resolve, 40));
    const responseData = action === 'get_record' ? { file: path.join(data, 'bot/data/neronet-media/voice.mp3') } : action === 'get_file' ? { file: path.join(data, params.file_id === 'unsafe' ? 'bot/data/neronet-media/unsafe.mp3' : 'bot/data/upper/private.mp3') } : action === 'get_supported_actions' ? ['get_group_list', 'send_group_msg', 'get_image', 'get_file', 'fetch_face_entity'] : action === 'get_group_list' ? [{ group_id: 10001, group_name: 'fixture' }] : action === 'send_group_msg' ? { message_id: 10 } : { echoed: params };
    const status = action === 'get_friend_list' ? 'failed' : 'ok';
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status, retcode: status === 'ok' ? 0 : 1404, data: responseData }));
  });
  const upstreamPort = await listen(upstream);
  let agentAutoLoginPending = false;
  const agent = http.createServer(async (req, res) => {
    agentCalls.push({ method: req.method, path: req.url });
    if (req.url === '/auto-login/clear') {
      agentAutoLoginPending = false;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, count: 1 }));
      return;
    }
    if (req.url === '/qr/refresh') await fs.writeFile(qrFile, JSON.stringify({ at: Date.now(), expireTime: 120, size: 2, matrix: [[0, 1], [1, 0]] }));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, state: { loggedIn: true, uin: '12345', autoLoginPending: agentAutoLoginPending, bootId: 'boot-1' } }));
  });
  const sock = path.join(data, 'agent.sock');
  await new Promise(resolve => agent.listen(sock, resolve));
  const native = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ready: true, state: 'attached', instance: 'test-private-instance' })); });
  const nativePort = await listen(native);
  const port = await unusedPort();
  const child = spawn(process.execPath, [path.join(root, 'webui/server.mjs')], { env: { ...process.env, QQ_WEB_HOST: '127.0.0.1', QQ_WEB_PORT: String(port), QQ_DATA: data, QQ_WEB_ROOT: path.join(root, 'webui'), QQ_OB_URL: 'http://127.0.0.1:' + upstreamPort, QQ_AGENT_SOCK: sock, QQ_AGENT_QR: qrFile, QQ_WEB_PASSWORD: 'fixture-password', QQ_INSTALL_DIR: path.join(data, 'qq'), QQ_HOOK_PATH: path.join(root, 'overlay/hook.js'), QQ_BOOTSTRAP_TOOLS: toolsDir, QQ_BOOTSTRAP_MANIFEST: path.join(toolsDir, 'qq-versions.json'), NERONET_BUILD_INFO: path.join(data, 'build.json'), NERONET_STATUS_URL: 'http://127.0.0.1:' + nativePort, QQ_GROUP_AVATAR_BASE: 'http://127.0.0.1:' + upstreamPort + '/gh' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', text => { logs += text; }); child.stderr.on('data', text => { logs += text; });
  const base = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error('Web process exited: ' + logs);
    try { if ((await fetch(base + '/healthz')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  const login = await fetch(base + '/auth', { method: 'POST', body: new URLSearchParams({ pass: 'fixture-password' }), redirect: 'manual' });
  assert.equal(login.status, 302);
  let cookie = login.headers.get('set-cookie').split(';')[0];
  const request = (url, options = {}) => fetch(base + url, { ...options, headers: { Cookie: cookie, ...options.headers } });
  const action = (name, params = {}) => request('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) });
  return { base, data, calls, agentCalls, qrFile, child, request, action, setCookie(value) { cookie = value; }, setAutoLoginPending(value) { agentAutoLoginPending = !!value; }, async close() {
    if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    await Promise.all([new Promise(resolve => upstream.close(resolve)), new Promise(resolve => agent.close(resolve)), new Promise(resolve => native.close(resolve))]);
    // Fixture files stay under the reported temporary directory for inspection.
  } };
}

test('web proxy, media-sized payloads, bounded cache and reverse live events', { timeout: 25000 }, async t => {
  const fixture = await startFixture();
  const { request, action, calls } = fixture;
  t.after(() => fixture.close());
  await t.test('access gate and static assets share the workspace; source modules stay private', async () => {
    const denied = await fetch(fixture.base + '/qq/runtime'); assert.equal(denied.status, 401);
    const access = await fetch(fixture.base + '/auth'); assert.match(await access.text(), /欢迎回来/);
    const page = await request('/'); assert.equal(page.status, 200); const etag = page.headers.get('etag'); assert.match(await page.text(), /消息工作台/);
    assert.equal((await request('/', { headers: { 'If-None-Match': etag } })).status, 304);
    for (const file of ['styles.css', 'app.js', 'login.js']) assert.equal((await request('/' + file)).status, 200);
    assert.equal((await request('/server.mjs')).status, 404);
    assert.equal((await request('/access-page.mjs')).status, 404);
  });
  await t.test('QQ install metadata is session-protected and upload rejects invalid origins and types', async () => {
    assert.equal((await fetch(fixture.base + '/qq/install')).status, 401);
    const response = await request('/qq/install'); assert.equal(response.status, 200);
    const info = await response.json(), arch = process.arch === 'x64' ? 'amd64' : 'arm64';
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'qq-versions.json'), 'utf8'));
    assert.equal(info.version, manifest.version); assert.equal(info.arch, arch);
    assert.equal(info.releaseId, manifest.releaseId); assert.equal(info.filename, manifest.arch[arch].filename);
    assert.equal(info.size, null); assert.equal(info.sha256, null); assert.match(info.officialUrl, /^https:\/\/qqdl\.gtimg\.cn\//);
    const wrongOrigin = await request('/qq/install', { method: 'POST', headers: { Origin: 'https://elsewhere.example', 'Content-Type': 'application/octet-stream' }, body: 'fixture' });
    assert.equal(wrongOrigin.status, 403);
    const wrongType = await request('/qq/install', { method: 'POST', headers: { Origin: fixture.base, 'Content-Type': 'text/plain' }, body: 'fixture' });
    assert.equal(wrongType.status, 415);
  });
  await t.test('authenticated web upload runs QQ bootstrap and verifies the installed package', async () => {
    const arch = process.arch === 'x64' ? 'amd64' : process.arch;
    assert.equal(arch, 'amd64', 'the generated Debian fixture is amd64');
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'qq-versions.json'), 'utf8'));
    const entry = manifest.arch[arch], packageRoot = path.join(fixture.data, 'fixture-deb-root');
    await fs.mkdir(path.join(packageRoot, 'DEBIAN'), { recursive: true });
    await fs.writeFile(path.join(packageRoot, 'DEBIAN/control'), [
      'Package: linuxqq', 'Version: 3.2.36-55539', 'Architecture: amd64',
      'Installed-Size: 1', 'Maintainer: NeroNet fixture', 'Description: test-only QQ package', ''
    ].join('\n'));
    const installRoot = path.join(packageRoot, 'opt/QQ');
    await fs.mkdir(path.join(installRoot, 'resources/app'), { recursive: true });
    const elf = Buffer.alloc(64); elf.set([0x7f,0x45,0x4c,0x46,2,1,1]); elf.writeUInt16LE(62,18);
    await fs.writeFile(path.join(installRoot, 'qq'), elf, { mode: 0o755 });
    await fs.writeFile(path.join(installRoot, 'version.json'), JSON.stringify({ qq: 'test-version' }));
    await fs.writeFile(path.join(installRoot, 'resources/app/package.json'), JSON.stringify({ version: '3.2.36-55539', main: './application.asar/index.js' }));
    await fs.writeFile(path.join(installRoot, 'resources/app/application.asar'), 'test archive');
    const deb = path.join(fixture.data, entry.filename);
    execFileSync('dpkg-deb', ['--build', '--root-owner-group', packageRoot, deb]);
    const bytes = await fs.readFile(deb);
    const installed = await request('/qq/install', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-QQ-Filename': entry.filename }, body: bytes });
    assert.equal(installed.status, 200, await installed.clone().text());
    const result = await installed.json(); assert.equal(result.ok, true); assert.equal(result.installed, true);
    assert.equal(result.version, '3.2.36-55539');
    const marker = JSON.parse(await fs.readFile(path.join(fixture.data, 'qq/.installed.json'), 'utf8'));
    assert.equal(marker.package, 'linuxqq'); assert.equal(marker.architecture, arch);
    assert.match(marker.sha256, /^[a-f0-9]{64}$/); assert.equal(marker.sha256Expected, null);
    const ready = JSON.parse(await fs.readFile(path.join(fixture.data, 'qq-web-install.ready'), 'utf8'));
    assert.equal(ready.version, result.version); assert.equal(ready.arch, arch);
  });
  await t.test('QQ QR delivery and refresh use the login agent; remote desktop routes stay unavailable', async () => {
    assert.equal((await fetch(fixture.base + '/qr.json')).status, 401);
    const qr = await request('/qr.json');
    assert.equal(qr.status, 200);
    assert.equal(qr.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await qr.json()).rows, ['10', '01']);
    const shot = await request('/shot.png');
    assert.equal(shot.status, 200);
    assert.equal(shot.headers.get('x-qr-state'), 'ok');
    assert.equal(await shot.text(), '10\n01\n');
    await fs.writeFile(fixture.qrFile, JSON.stringify({ at: Date.now() - 121000, expireTime: 120, size: 2, matrix: [[1, 0], [0, 1]] }));
    const before = fixture.agentCalls.length;
    const refreshed = await (await request('/qr.json?fresh=1')).json();
    assert.equal(refreshed.state, 'ok');
    assert.deepEqual(refreshed.rows, ['01', '10']);
    assert.ok(fixture.agentCalls.slice(before).some(call => call.method === 'POST' && call.path === '/qr/refresh'));
    const status = await (await request('/qq/status')).json();
    assert.equal(status.qq.ready, true);
    assert.equal(status.qq.uin, '12345');
    assert.equal(status.qq.autoLoginPending, false);
    assert.equal(status.qq.bootId, 'boot-1');
    const agentCallsBeforeDesktop = fixture.agentCalls.length;
    for (const route of ['/vnc', '/vnc.html', '/websockify', '/qq/vnc', '/qq/vnc-password']) {
      assert.equal((await request(route)).status, 404, route + ' must not expose remote desktop access');
    }
    assert.equal(fixture.agentCalls.length, agentCallsBeforeDesktop, 'unknown desktop routes must not reach the QQ agent');
  });
+  await t.test('auto-login pending blocks QR polling until records are cleared', async () => {
    fixture.setAutoLoginPending(true);
    const status = await (await request('/qq/status')).json();
    assert.equal(status.qq.autoLoginPending, true);
    assert.equal(status.qq.bootId, 'boot-1');
    const beforeRefresh = fixture.agentCalls.filter(call => call.path === '/qr/refresh').length;
    const pending = await (await request('/qr.json?fresh=1')).json();
    assert.equal(pending.state, 'pending');
    assert.equal(pending.autoLoginPending, true);
    assert.match(pending.message, /自动登录/);
    assert.equal(fixture.agentCalls.filter(call => call.path === '/qr/refresh').length, beforeRefresh, 'pending auto-login must not request a QR');
    const cleared = await request('/qq/auto-login/clear', { method: 'POST' });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).ok, true);
    assert.ok(fixture.agentCalls.some(call => call.method === 'POST' && call.path === '/auto-login/clear'));
    const after = await (await request('/qq/status')).json();
    assert.equal(after.qq.autoLoginPending, false);
    const qr = await (await request('/qr.json')).json();
    assert.equal(qr.state, 'ok');
    assert.equal((await request('/qq/auto-login/clear')).status, 405);
  });
  await t.test('group avatars are proxied through the QQ avatar endpoint and cached', async () => {
    const avatar = await request('/media/group-avatar/10001');
    assert.equal(avatar.status, 200);
    assert.equal(avatar.headers.get('content-type'), 'image/png');
    assert.deepEqual([...Buffer.from(await avatar.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
    const count = () => calls.filter(call => call.action === 'group-avatar').length;
    const first = count();
    assert.equal(first, 1);
    const cached = await request('/media/group-avatar/10001');
    assert.equal(cached.status, 200);
    assert.equal(count(), first, 'cached group avatar must not refetch upstream');
    assert.equal((await request('/media/group-avatar/not-a-group')).status, 404);
  });

  await t.test('paused QQ cannot serve a cached QR or trigger useless retries', async () => {
    const dir = path.join(fixture.data, 'bot');
    await fs.mkdir(dir, { recursive: true });
    const result = path.join(dir, 'startup-result.json');
    await fs.writeFile(result, JSON.stringify({ state: 'attach-failed', reason: 'NERONET_NATIVE_CLOSED', retry: 'manual' }));
    const before = fixture.agentCalls.length;
    for (const route of ['/qr.json', '/qr.json?fresh=1']) {
      const data = await (await request(route)).json();
      assert.equal(data.state, 'stopped');
      assert.equal(data.rows, null);
      assert.match(data.message, /QQ 已退出/);
    }
    assert.equal(fixture.agentCalls.length, before);
    await fs.writeFile(result, JSON.stringify({ state: 'login-wait' }));
    assert.equal((await (await request('/qr.json')).json()).state, 'ok');
  });
  await t.test('capabilities are queried from NeroNet and concurrent reads are coalesced', async () => {
    const cap = await (await request('/qq/capabilities')).json(); assert.equal(cap.available, true); assert.ok(cap.actions.includes('get_image'));
    const before = calls.filter(x => x.action === 'get_group_list').length;
    const responses = await Promise.all([action('get_group_list'), action('get_group_list'), action('get_group_list')]);
    await Promise.all(responses.map(response => response.text()));
    assert.equal(calls.filter(x => x.action === 'get_group_list').length - before, 1);
    assert.equal((await action('get_group_list')).headers.get('x-cache'), 'HIT');
    await action('get_friend_list'); await action('get_friend_list');
    assert.equal(calls.filter(x => x.action === 'get_friend_list').length, 2, 'failed actions must never cache');
  });
  await t.test('image payloads survive the old 256 KiB limit; writes invalidate cached history', async () => {
    const message = [{ type: 'image', data: { file: 'base64://' + 'A'.repeat(400000) } }];
    const result = await action('send_group_msg', { group_id: 10001, message }); assert.equal(result.status, 200);
    assert.deepEqual(calls.find(x => x.action === 'send_group_msg').params.message, message);
    assert.equal((await action('get_group_list')).headers.get('x-cache'), 'MISS');
    assert.equal((await request('/api/send_group_msg')).status, 405, 'GET must not send');
    const broken = await request('/api/send_group_msg', { method: 'POST', body: '{' }); assert.equal(broken.status, 400);
    const large = await request('/api/send_group_msg', { method: 'POST', body: JSON.stringify({ message: 'A'.repeat(8 * 1024 * 1024) }) }); assert.equal(large.status, 413);
    assert.equal(calls.filter(x => x.action === 'send_group_msg').length, 1);
    assert.equal((await request('/healthz')).status, 200, 'oversized bodies must not crash the process');
  });
  await t.test('runtime exposes build and bootstrap facts without stored secrets', async () => {
    const runtime = await (await request('/qq/runtime')).json();
    assert.equal(runtime.version, '2.3.0'); assert.equal(runtime.native.state, 'attached');
    assert.ok(runtime.qq.bootstrap.durationMs > 0); assert.ok(runtime.web.memoryBytes > 0);
    assert.doesNotMatch(JSON.stringify(runtime), /not-for-client|test-secret-source|test-private-instance|fixture-password/);
  });
  await t.test('reverse OneBot events reach the authenticated SSE stream', async () => {
    const reversePort = await unusedPort();
    const saved = await request('/qq/onebot', { method: 'POST', body: JSON.stringify({ mode: 'reverse', reverseHost: '127.0.0.1', reversePort, reverseToken: 'fixture-token' }) });
    assert.equal(saved.status, 200);
    const socket = new WebSocket('ws://127.0.0.1:' + reversePort + '/?access_token=fixture-token');
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const abort = new AbortController();
    const response = await request('/events', { signal: abort.signal }); assert.equal(response.status, 200);
    const reader = response.body.getReader(); const ready = new TextDecoder().decode((await reader.read()).value); assert.match(ready, /event: ready/);
    socket.send(JSON.stringify({ post_type: 'message', message_type: 'group', group_id: 10001, message_id: 18, message: [{ type: 'text', data: { text: 'fixture-event' } }] }));
    const next = await reader.read(); assert.match(new TextDecoder().decode(next.value), /event: onebot[\s\S]*fixture-event/);
    await reader.cancel(); abort.abort(); socket.close();
  });
});
