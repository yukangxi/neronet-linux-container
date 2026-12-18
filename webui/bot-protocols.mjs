// Translate the workbench's OneBot 11-shaped requests and events at the wire boundary.
const ok = data => ({ status: 'ok', retcode: 0, data });
const failed = message => ({ status: 'failed', retcode: 10002, message });
const list = value => Array.isArray(value) ? value : value.data;
const count = p => Math.max(1, Math.min(100, Number(p.count) || 30));
const segments = msg => Array.isArray(msg) ? msg : [{ type: 'text', data: { text: String(msg ?? '') } }];
const id = value => {
  if (value == null || value === '') throw Error('缺少目标 ID');
  return String(value);
};
const user = u => ({ ...u, user_id: u.user_id ?? u.id, nickname: u.user_displayname || u.user_name || u.nick || u.name || u.nickname, remark: u.user_remark || u.remark });
const group = g => {
  const groupId = g.group_id ?? g.guild_id ?? g.id;
  return { ...g, group_id: groupId, group_name: g.group_name ?? g.guild_name ?? g.name ?? groupId };
};

const ob12Names = {
  get_login_info: 'get_self_info', get_stranger_info: 'get_user_info', get_version_info: 'get_version',
  get_group_list: 'get_guild_list', get_group_info: 'get_guild_info',
  get_group_member_info: 'get_guild_member_info', get_group_member_list: 'get_guild_member_list',
  send_group_msg: 'send_message', send_private_msg: 'send_message', delete_msg: 'delete_message'
};
const ob12Params = {
  get_group_info: { group_id: 'guild_id' },
  get_group_member_info: { group_id: 'guild_id' },
  get_group_member_list: { group_id: 'guild_id' }
};
function ob12Segment({ type, data }) {
  if (type === 'mention') return { type: 'at', data: { qq: data.user_id } };
  if (type === 'mention_all') return { type: 'at', data: { qq: 'all' } };
  if (type === 'reply') return { type, data: { id: data.message_id } };
  return { type: type === 'voice' ? 'record' : type, data };
}
function onebot12(c, rpc, publish) {
  // OneBot 12 has no chat history action. Keep a bounded window only for this connection.
  const recent = new Map();
  let self = c.selfId, bytes = 0;
  function remove(key) {
    if (recent.has(key)) bytes -= recent.get(key).size;
    recent.delete(key);
  }
  function remember(msg) {
    const key = String(msg.message_id);
    const size = Buffer.byteLength(JSON.stringify(msg));
    if (size > 256 * 1024) return;
    remove(key); recent.set(key, { msg, size }); bytes += size;
    while (bytes > 4 * 1024 * 1024 || recent.size > 1000) remove(recent.keys().next().value);
  }
  function event(e) {
    if (!['message', 'notice', 'request', 'meta'].includes(e?.type)) return false;
    if (e.self && ((c.platform && c.platform !== e.self.platform) || (self && self !== String(e.self.user_id)))) return true;
    const msg = { ...e, post_type: e.type === 'meta' ? 'meta_event' : e.type, self_id: e.self?.user_id };
    msg[msg.post_type + '_type'] = e.detail_type;
    if (e.type === 'message') {
      msg.message = segments(e.message).map(ob12Segment);
      msg.sender = { user_id: e.user_id, nickname: e.user_name || e.user_id };
      remember(msg);
    }
    if (e.type === 'notice' && e.detail_type?.endsWith('_message_delete')) remove(String(e.message_id));
    publish(msg);
    return true;
  }
  async function convert({ type, data }) {
    if (type === 'reply') return { type, data: { message_id: id(data.id) } };
    if (type === 'at') return data.qq === 'all' ? { type: 'mention_all', data: {} } : { type: 'mention', data: { user_id: id(data.qq) } };
    if (type === 'image' && !data.file_id) {
      const file = String(data.file || data.url || '');
      if (!/^(base64|https?):\/\//.test(file)) throw Error('图片需要 base64 或网络地址');
      const source = file.startsWith('base64://') ? { type: 'data', data: file.slice(9) } : { type: 'url', url: file };
      const uploaded = await rpc('upload_file', { ...source, name: 'image' });
      if (uploaded.status !== 'ok' || !uploaded.data?.file_id) throw Error('OneBot 12 图片上传失败');
      return { type, data: { file_id: uploaded.data.file_id } };
    }
    return { type, data };
  }
  async function action(name, p) {
    if (name === 'get_group_msg_history' || name === 'get_friend_msg_history') {
      const group = name === 'get_group_msg_history';
      const messages = [];
      for (const { msg } of recent.values()) {
        if (p.message_id != null && String(msg.message_id) === String(p.message_id)) break;
        if (group ? msg.message_type === 'group' && String(msg.group_id) === String(p.group_id) :
          msg.message_type === 'private' && String(msg.target_id ?? msg.user_id) === String(p.user_id)) messages.push(msg);
      }
      return ok({ messages: messages.slice(-count(p)), source: 'recent-events' });
    }
    const method = Object.hasOwn(ob12Names, name) ? ob12Names[name] : name;
    const params = { ...p };
    for (const key of ['user_id', 'group_id', 'message_id']) if (key in params) params[key] = id(params[key]);
    for (const [from, to] of Object.entries(ob12Params[name] || {})) {
      if (from in params) { params[to] = params[from]; delete params[from]; }
    }
    const send = ['send_group_msg', 'send_private_msg'].includes(name);
    if (send) {
      params.detail_type = name === 'send_group_msg' ? 'group' : 'private';
      params.message = [];
      for (const segment of segments(p.message)) params.message.push(await convert(segment));
    }
    const result = await rpc(method, params);
    if (result.status !== 'ok') return result;
    const { data } = result;
    if (name === 'get_supported_actions') {
      const actions = new Set(data);
      for (const [local, wire] of Object.entries(ob12Names)) if (actions.has(wire)) actions.add(local);
      return ok([...actions]);
    }
    if (name === 'get_login_info') self = String(data.user_id);
    if (['get_login_info', 'get_group_member_info', 'get_stranger_info'].includes(name)) return ok(user(data));
    if (name === 'get_group_info') return ok(group(data));
    if (name === 'get_group_list') return ok(data.map(group));
    if (name === 'get_friend_list' || name === 'get_group_member_list') return ok(data.map(user));
    if (name === 'delete_msg') remove(params.message_id);
    if (send && data?.message_id != null) remember({
      message_id: data.message_id, time: data.time || Date.now() / 1000, message: segments(p.message),
      message_type: params.detail_type, group_id: params.group_id, target_id: params.user_id, user_id: self, sender: { user_id: self }
    });
    return result;
  }
  return { action, event };
}

function escape(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
function content(message) {
  return segments(message).map(({ type, data }) => {
    if (type === 'text') return escape(data.text);
    if (type === 'reply') return `<quote id="${escape(data.id)}"/>`;
    if (type === 'at') return data.qq === 'all' ? '<at type="all"/>' : `<at id="${escape(data.qq)}"/>`;
    if (type === 'image') {
      let src = String(data.url || data.file || '');
      if (src.startsWith('base64://')) {
        const raw = src.slice(9);
        const mime = raw.startsWith('/9j/') ? 'jpeg' : raw.startsWith('R0lG') ? 'gif' : raw.startsWith('UklG') ? 'webp' : 'png';
        src = `data:image/${mime};base64,${raw}`;
      }
      if (!/^(https?:\/\/|data:image\/)/.test(src)) throw Error('Satori 图片地址无效');
      return `<img src="${escape(src)}"/>`;
    }
    throw Error('Satori 暂不支持该消息段');
  }).join('');
}
function decode(text) {
  return text.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}
function parseContent(text) {
  const output = [];
  for (const part of String(text || '').match(/<[^<>]*>|[^<]+|</g) || []) {
    if (!part.startsWith('<') || part === '<') { output.push({ type: 'text', data: { text: decode(part) } }); continue; }
    const name = part.match(/^<([\w-]+)/)?.[1];
    const attrs = Object.fromEntries([...part.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)].map(m => [m[1], decode(m[2] ?? m[3])]));
    if (name === 'br' || part === '</p>') output.push({ type: 'text', data: { text: '\n' } });
    if (name === 'at') output.push({ type: 'at', data: { qq: attrs.id || attrs.type } });
    if (name === 'quote') output.push({ type: 'reply', data: { id: attrs.id } });
    if (['img', 'audio', 'video', 'file'].includes(name)) output.push({ type: ({ img: 'image', audio: 'record' })[name] || name, data: { url: attrs.src, name: attrs.title } });
  }
  return output;
}
const methods = {
  get_login_info: 'login.get', get_status: 'login.get', get_group_list: 'guild.list', get_group_info: 'guild.get',
  get_friend_list: 'friend.list', get_stranger_info: 'user.get', get_group_member_list: 'guild.member.list',
  get_group_member_info: 'guild.member.get', send_group_msg: 'message.create', send_private_msg: 'message.create',
  get_group_msg_history: 'message.list', get_friend_msg_history: 'message.list', delete_msg: 'message.delete'
};
function satori(c, rpc, publish) {
  let login, discovering;
  const pages = new Map();
  function logins(rows) {
    const candidates = rows.filter(row => row.user?.id && (!c.platform || row.platform === c.platform) && (!c.selfId || c.selfId === String(row.user.id)));
    login = candidates.length === 1 ? candidates[0] : undefined;
  }
  async function call(method, params = {}) {
    if (!c.selfId && !login) {
      discovering ??= rpc('meta', {}).then(meta => logins(meta.logins)).finally(() => { discovering = null; });
      await discovering;
      if (!login) throw Error('请指定唯一的 Satori 平台与账号');
    }
    return rpc(method, params, { 'Satori-Platform': c.platform || login?.platform, 'Satori-User-ID': c.selfId || login?.user.id });
  }
  function message(m) {
    return { message_id: m.id, message: parseContent(m.content), time: (m.created_at || Date.now()) / 1000, user_id: m.user?.id, sender: user(m.user || {}) };
  }
  function event(e) {
    if (!e || typeof e.type !== 'string') return false;
    const self = c.selfId || login?.user?.id;
    if ((self && e.login?.user?.id && self !== e.login.user.id) || (c.platform && e.login?.platform && c.platform !== e.login.platform)) return true;
    if (e.type.startsWith('login-')) {
      login = e.type === 'login-removed' ? undefined : e.login;
      publish({ post_type: 'meta_event', meta_event_type: e.type });
      return true;
    }
    const groupId = e.guild?.id || (e.channel?.type === 0 ? e.channel.id : undefined);
    const post = e.type === 'message-created' ? 'message' : e.type.endsWith('-request') ? 'request' : 'notice';
    publish({ ...message({ ...e.message, user: e.user || e.message?.user, created_at: e.timestamp }),
      post_type: post, self_id: e.login?.user?.id, message_type: groupId ? 'group' : 'private', group_id: groupId,
      channel_id: e.channel?.id, notice_type: e.type });
    return true;
  }
  async function action(name, p) {
    if (name === 'get_supported_actions') {
      const info = login?.features ? login : await call('login.get');
      if (!Array.isArray(info.features)) return failed('Satori 未报告平台能力');
      return ok(Object.keys(methods).filter(key => info.features.includes(methods[key]) &&
        (!['send_private_msg','get_friend_msg_history'].includes(key) || info.features.includes('user.channel.create'))));
    }
    if (!Object.hasOwn(methods, name)) return failed('Satori 未提供对应动作');
    const method = methods[name];
    if (method === 'login.get') {
      const info = await call(method);
      return ok(name === 'get_status' ? { online: info.status === 1, good: info.status === 1 } : user(info.user));
    }
    if (method === 'user.get') return ok(user(await call(method, { user_id: id(p.user_id) })));
    if (method === 'guild.get') return ok(group(await call(method, { guild_id: id(p.group_id) })));
    if (method === 'guild.member.get') return ok(user((await call(method, { guild_id: id(p.group_id), user_id: id(p.user_id) })).user));
    if (method.endsWith('.list') && method !== 'message.list') {
      const result = await call(method, method === 'guild.member.list' ? { guild_id: id(p.group_id) } : {});
      return ok(list(result).map(row => method === 'guild.list' ? group(row) : user(row.user || row)));
    }
    // QQ guilds have one text channel. Private channels must be resolved by the SDK.
    const channel_id = id(p.channel_id ?? p.group_id ?? (await call('user.channel.create', { user_id: id(p.user_id) })).id);
    if (method === 'message.create') {
      const messages = await call(method, { channel_id, content: content(p.message) });
      return ok({ message_id: messages[0]?.id });
    }
    if (method === 'message.delete') return ok(await call(method, { channel_id, message_id: id(p.message_id) }));
    const next = p.message_id != null ? pages.get(JSON.stringify([channel_id, String(p.message_id)])) : undefined;
    if (p.message_id != null && !next) return ok({ messages: [] });
    const response = await call(method, { channel_id, next, direction: 'before', order: 'asc', limit: count(p) });
    const messages = list(response).map(message);
    if (messages.length) {
      if (pages.size >= 256) pages.delete(pages.keys().next().value);
      pages.set(JSON.stringify([channel_id, String(messages[0].message_id)]), response.prev || response.next);
    }
    return ok({ messages });
  }
  return { action, event, logins };
}

export function adapter(c, rpc, publish) {
  if (c.protocol === 'onebot12') return onebot12(c, rpc, publish);
  if (c.protocol === 'satori') return satori(c, rpc, publish);
  return { action: rpc, event(e) {
    if (!e?.post_type) return false;
    publish(e);
    return true;
  } };
}
