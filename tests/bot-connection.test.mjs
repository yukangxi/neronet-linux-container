import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { connection, config } from '../webui/bot-connection.mjs';
import { upgrade, websocket } from '../webui/bot-websocket.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port;
}
async function unusedPort() {
  const probe = net.createServer(); const port = await listen(probe); await new Promise(done => probe.close(done)); return port;
}
async function waitFor(predicate) {
  for (let i = 0; i < 200; i++) { if (predicate()) return; await pause(10); }
  assert.fail('expected event or connection state was not observed');
}
async function start(t, patch, events = []) {
  const bot = connection(config(patch), event => events.push(event));
  t.after(() => bot.stop()); await bot.start(); return bot;
}
async function call(bot, action, params = {}) {
  const r = await bot.action(action, params); assert.equal(r.status, 200, r.error); return JSON.parse(r.text);
}
function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neronet-tls-'));
  const tlsCert = path.join(dir, 'cert.pem'), tlsKey = path.join(dir, 'key.pem');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',tlsKey,'-out',tlsCert], { stdio: 'ignore' });
  return { tlsCert, tlsKey };
}

test('old config migration, redaction and protocol limits', () => {
  assert.equal(config({ mode: 'reverse' }).transport, 'ws');
  assert.equal(config({ mode: 'forward' }).transport, 'http');
  const saved = config({ forwardToken: 'secret-one', reverseToken: 'secret-two' });
  assert.equal(config({ selfId: '42' }, saved).forwardToken, saved.forwardToken);
  assert.equal(config({ forwardToken: '' }, saved).forwardToken, '');
  assert.doesNotMatch(JSON.stringify(connection(saved, () => {}).status()), /secret-/);
  for (const invalid of [{ protocol: 'invalid' }, { forwardUrl: 'http://host/?access_token=secret' }, { reversePort: 65536 },
    { mode: 'reverse', transport: 'ws', protocol: 'satori' }, { transport: 'ws', forwardUrl: 'https://host' }, { reversePath: '/a/../' }]) assert.throws(() => config(invalid));
  assert.throws(() => connection(config({ mode: 'reverse', reverseTls: true }), () => {}), /TLS/);
});

test('OneBot 12 HTTP envelope, account selector, event polling, recent history and file upload', async t => {
  const seen = [], events = [];
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const packet = JSON.parse(text); seen.push({ packet, url: req.url, auth: req.headers.authorization });
    const data = {
      get_self_info: { user_id: '1', user_name: 'bot' }, get_supported_actions: ['send_message','get_self_info'],
      upload_file: { file_id: 'file' }, send_message: { message_id: 'sent' },
      get_latest_events: [{ type: 'message', detail_type: 'group', self: { platform: 'qq', user_id: '1' }, message_id: 'received', group_id: '9', user_id: '2', message: [{ type: 'mention', data: { user_id: '3' } }] }]
    }[packet.action];
    res.end(JSON.stringify({ status: 'ok', retcode: 0, data }));
  });
  const port = await listen(server); t.after(() => server.close());
  const bot = await start(t, { protocol: 'onebot12', forwardUrl: `http://127.0.0.1:${port}/api`, selfId: '1', forwardToken: 'token' }, events);
  assert.equal((await call(bot, 'get_login_info')).data.nickname, 'bot');
  await waitFor(() => events.length);
  assert.equal(events[0].message[0].data.qq, '3');
  assert.ok((await call(bot, 'get_supported_actions')).data.includes('send_group_msg'));
  await call(bot, 'send_group_msg', { group_id: 9, message: [{ type: 'reply', data: { id: 'received' } }, { type: 'image', data: { file: 'base64://AA==' } }] });
  const { packet, url, auth } = seen.find(x => x.packet.action === 'send_message');
  assert.equal(url, '/api'); assert.equal(auth, 'Bearer token'); assert.deepEqual(packet.self, { platform: 'qq', user_id: '1' });
  assert.deepEqual(packet.params, { group_id: '9', detail_type: 'group', message: [{ type: 'reply', data: { message_id: 'received' } }, { type: 'image', data: { file_id: 'file' } }] });
  assert.deepEqual((await call(bot, 'get_group_msg_history', { group_id: '9' })).data.messages.map(x => x.message_id), ['received','sent']);
});

for (const protocol of ['onebot11', 'onebot12', 'satori']) test(`${protocol} reverse HTTP validates path, auth and event format`, async t => {
  const events = [], reversePort = await unusedPort();
  const bot = await start(t, { protocol, mode: 'reverse', transport: 'http', reversePort, reversePath: '/hook', reverseToken: 'fixture' }, events);
  const url = bot.status().reverseUrl;
  const body = JSON.stringify({ onebot11: { post_type: 'message', message_type: 'group', group_id: '42' },
    onebot12: { type: 'message', detail_type: 'group', group_id: '42', message_id: '1', message: [] },
    satori: { type: 'message-created', guild: { id: '42' }, user: { id: '2' }, message: { id: '1', content: 'hi' } }
  }[protocol]);
  const headers = protocol === 'onebot11' ? { 'X-Signature': 'sha1=' + crypto.createHmac('sha1','fixture').update(body).digest('hex') } : { Authorization: 'Bearer fixture', 'Satori-Opcode': '0', 'X-OneBot-Version': '12' };
  const post = (url, headers) => fetch(url, { method: 'POST', body, headers });
  assert.equal((await post(url + '/wrong', headers)).status, 404);
  assert.equal((await post(url, {})).status, 401);
  assert.equal((await post(url, headers)).status, 204);
  assert.equal(events.length, 1); assert.equal(events[0].post_type, 'message'); assert.equal(events[0].group_id, '42');
  assert.equal(bot.status().live, true); assert.ok(bot.status().lastEvent);
});

test('OneBot 12 reverse WS negotiates subprotocol, routes concurrent echoes and releases pending requests', async t => {
  const bot = await start(t, { protocol: 'onebot12', mode: 'reverse', transport: 'ws', reversePort: await unusedPort(), reverseToken: 'fixture' });
  const peer = new WebSocket(bot.status().reverseUrl + '?access_token=fixture', '12.fixture');
  await once(peer, 'open'); assert.equal(peer.protocol, '12.fixture');
  const packets = [];
  peer.onmessage = ({ data }) => { packets.push(JSON.parse(data)); };
  const a = call(bot, 'get_login_info'), b = call(bot, 'get_group_list');
  await waitFor(() => packets.length === 2);
  for (const p of packets.reverse()) peer.send(JSON.stringify({ status: 'ok', echo: p.echo, data: p.action === 'get_self_info' ? { user_id: '2', user_name: 'bot' } : [] }));
  assert.equal((await a).data.nickname, 'bot'); assert.deepEqual((await b).data, []);
  const pending = bot.action('get_status', {}); peer.close(); assert.equal((await pending).status, 0);
});

test('HTTPS webhook and WSS forward/reverse verify certificates, send actions and publish events', async t => {
  const tls = certificate();
  const opts = { mode: 'reverse', reverseTls: true, ...tls, reversePort: await unusedPort() };
  const hook = await start(t, { ...opts, transport: 'http' });
  const insecure = await start(t, { forwardUrl: hook.status().reverseUrl });
  assert.match((await insecure.action('get_status', {})).error, /CERT/);
  await new Promise((resolve, reject) => {
    const req = https.request(hook.status().reverseUrl, { method: 'POST', ca: fs.readFileSync(tls.tlsCert) }, res => { res.resume(); assert.equal(res.statusCode, 204); resolve(); });
    req.on('error', reject); req.end(JSON.stringify({ post_type: 'notice' }));
  });
  const events = [];
  const rev = await start(t, { ...opts, transport: 'ws', reversePort: await unusedPort(), reverseToken: 'key' }, events);
  const fwd = await start(t, { transport: 'ws', forwardUrl: rev.status().reverseUrl, forwardToken: 'key', tlsCa: tls.tlsCert });
  await waitFor(() => fwd.status().connected && rev.status().connected);
  const upstream = https.createServer({ key: fs.readFileSync(tls.tlsKey), cert: fs.readFileSync(tls.tlsCert) });
  upstream.on('upgrade', (req, socket) => {
    assert.equal(req.headers.authorization, 'Bearer test'); assert.ok(upgrade(req, socket));
    const send = websocket(socket, false, text => {
      const packet = JSON.parse(text);
      send(JSON.stringify({ status: 'ok', data: packet.params, echo: packet.echo }));
    }, () => {});
    send(JSON.stringify({ post_type: 'message', message_type: 'group', group_id: 'test' }));
  });
  const port = await listen(upstream); t.after(() => upstream.close());
  const sender = await start(t, { transport: 'ws', forwardUrl: `wss://127.0.0.1:${port}/`, forwardToken: 'test', tlsCa: tls.tlsCert }, events);
  await waitFor(() => events.length);
  assert.equal(events[0].group_id, 'test');
  assert.equal((await call(sender, 'send_group_msg', { message: 'z'.repeat(70000) })).data.message.length, 70000);
});

test('Satori WS identifies and resumes, receives events, uses HTTP RPC and channel-aware message encoding', async t => {
  const calls = [], events = [], identify = [];
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    calls.push({ url: req.url, body: JSON.parse(text), headers: req.headers });
    res.end(JSON.stringify({ '/v1/user.channel.create': { id: 'private-channel' }, '/v1/message.create': [{ id: '42' }],
      '/v1/message.list': { data: [{ id: 'a', content: 'a&amp;b<img src="https://example.com/image"/>', user: { id: '2' } }], prev: 'older' }
    }[req.url]));
  });
  server.on('upgrade', (req, socket) => {
    assert.equal(req.url, '/v1/events'); assert.ok(upgrade(req, socket));
    const send = websocket(socket, false, text => {
      const packet = JSON.parse(text);
      if (packet.op !== 3) return;
      identify.push(packet.body);
      send(JSON.stringify({ op: 4, body: { logins: [{ platform: 'qq', user: { id: '1' }, features: ['message.create','user.channel.create'] }] } }));
      if (identify.length === 1) {
        send(JSON.stringify({ op: 0, body: { sn: 33, type: 'message-created', user: { id: '2' }, message: { id: 'm', content: 'hi' } } }));
        socket.end();
      }
    }, () => {});
  });
  const port = await listen(server); t.after(() => server.close());
  const bot = await start(t, { protocol: 'satori', transport: 'ws', forwardUrl: `ws://127.0.0.1:${port}/v1`, forwardToken: 'secret' }, events);
  await waitFor(() => identify.length === 2 && bot.status().connected);
  assert.equal(events[0].message[0].data.text, 'hi');
  assert.deepEqual(identify, [{ token: 'secret' }, { token: 'secret', sn: 33 }]);
  assert.deepEqual((await call(bot, 'get_supported_actions')).data, ['send_group_msg','send_private_msg']);
  const result = await call(bot, 'send_private_msg', { user_id: '2', message: [{ type: 'reply', data: { id: '4' } }, { type: 'text', data: { text: '<test>&' } }] });
  assert.equal(result.data.message_id, '42');
  assert.equal(calls[0].url, '/v1/user.channel.create');
  assert.equal(calls[1].headers['satori-platform'], 'qq'); assert.equal(calls[1].headers['satori-user-id'], '1');
  assert.equal(calls[1].headers.authorization, 'Bearer secret');
  assert.deepEqual(calls[1].body, { channel_id: 'private-channel', content: '<quote id="4"/>&lt;test&gt;&amp;' });
  const result2 = await call(bot, 'get_group_msg_history', { group_id: '3' });
  assert.equal(result2.data.messages[0].message[0].data.text, 'a&b');
  assert.equal(result2.data.messages[0].message[1].data.url, 'https://example.com/image');
  await call(bot, 'get_group_msg_history', { group_id: '3', message_id: 'a' });
  assert.equal(calls.at(-1).body.next, 'older');
});
