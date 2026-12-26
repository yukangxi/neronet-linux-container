/* NeroNet message workspace. No framework or external font dependencies. */
"use strict";
const $ = (selector) => document.querySelector(selector);
const BASE = new URL(".", location.href).pathname;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const svg = (name) =>
  '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
const preference = (key, fallback) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
const remember = (key, value) => {
  try {
    localStorage.setItem(key, String(value));
  } catch {}
};
const root = document.documentElement;
const mobile = matchMedia("(max-width:700px)");
let me = null,
  groups = [],
  friends = [],
  current = null,
  tab = "group",
  loginVisible = true,
  settingsVisible = false,
  currentGroupRole = "",
  currentGroupMembers = [];
const groupMemberCache = new Map();
let groupRoleRequest = 0;
const THEMES = {
  light: { mode: "light", label: "亮色", pair: "dark" },
  ocean: { mode: "light", label: "海盐", pair: "deepsea" },
  sunset: { mode: "light", label: "暖霞", pair: "ember" },
  lavender: { mode: "light", label: "紫藤", pair: "midnight" },
  dark: { mode: "dark", label: "暗色", pair: "light" },
  deepsea: { mode: "dark", label: "深海", pair: "ocean" },
  ember: { mode: "dark", label: "暮色", pair: "sunset" },
  midnight: { mode: "dark", label: "夜紫", pair: "lavender" },
};
function initialThemePreset() {
  const saved = preference("qq-theme-choice", "");
  if (saved && THEMES[saved]) return saved;
  return preference("qq-theme", "light") === "dark" ? "dark" : "light";
}
let msgTimer = null,
  lastMsgId = 0,
  qrLoaded = false,
  themePreset = initialThemePreset();
let capabilities = new Set(),
  capabilitiesAvailable = false,
  eventSource = null,
  runtimeSnapshot = null,
  activeProtocol = "onebot11";
let messageNodes = new Map(),
  messageRecords = new Map(),
  historyRequest = 0,
  convoRequest = 0,
  sending = false,
  olderLoading = false;
let convoController = null,
  historyController = null,
  olderController = null,
  olderRequest = 0,
  capabilitiesRequest = 0,
  capabilitiesController = null,
  runtimeRequest = 0;
let draftReply = null,
  draftImage = null,
  settingsPrevious = null,
  recent = [];
let chatPollGeneration = 0,
  qqInstallPollGeneration = 0,
  qqInstallPollTimer = null,
  qqInstallInfo = null,
  qqInstallFile = null,
  qqUploadBusy = false;
try {
  recent = JSON.parse(preference("qq-recent", "[]"));
  if (!Array.isArray(recent)) recent = [];
} catch {
  recent = [];
}
const can = (action) => capabilitiesAvailable && capabilities.has(action);
const statusOK = (result) =>
  result && (result.status === "ok" || result.retcode === 0);
async function requestJson(url, options = {}) {
  try {
    const response = await fetch(url, {
      credentials: "same-origin",
      ...options,
    });
    const text = await response.text();
    if (response.status === 401) {
      $("#connectionBanner").hidden = false;
      $("#connectionBanner").textContent = "访问会话已过期，请重新登录网页。";
      stopChatPolling();
    }
    try {
      return JSON.parse(text);
    } catch {
      return {
        ok: false,
        status: "failed",
        message: "服务返回了无法识别的响应",
        error: "服务返回了无法识别的响应",
      };
    }
  } catch (error) {
    return {
      ok: false,
      status: "failed",
      message: String(error.message || error),
      error: String(error.message || error),
    };
  }
}
async function api(action, params = {}, options = {}) {
  return requestJson(BASE + "api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    ...options,
  });
}
async function qqApi(action, payload = {}, method = "POST", options = {}) {
  return requestJson(BASE + "qq/" + action, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(method === "GET"
      ? { cache: "no-store" }
      : { body: JSON.stringify(payload) }),
    ...options,
  });
}
function qqInstallSetStatus(text, state = "") {
  const node = $("#qqInstallStatus");
  node.textContent = String(text || "");
  node.dataset.state = state;
}
function qqInstallFileError(file) {
  if (!file) return "请选择官方 .deb 安装包。";
  if (!qqInstallInfo) return "安装清单暂不可用，请刷新页面重试。";
  if (file.name !== qqInstallInfo.filename)
    return "文件名应为 " + qqInstallInfo.filename + "，请从官方链接重新下载。";
  const max = Number(qqInstallInfo.maxBytes) || 300 * 1_000_000;
  if (file.size <= 0 || file.size > max)
    return "安装包为空或超过 " + formatBytes(max) + " 大小限制。";
  if (
    Number.isSafeInteger(qqInstallInfo.size) &&
    file.size !== qqInstallInfo.size
  )
    return "文件大小与当前发行清单不一致。";
  return "";
}
function renderQQInstall(info) {
  qqInstallInfo = info;
  const panel = $("#qqInstallPanel");
  const installed = info?.installed === true;
  panel.hidden = installed;
  document.body.classList.toggle(
    "qq-install-required",
    !!info?.ok && !installed,
  );
  if (info?.version)
    $("#qqInstallRelease").textContent =
      "v" +
      info.version +
      " · " +
      (info.arch || "") +
      (info.releaseId ? " · " + info.releaseId : "");
  if (info?.officialUrl) {
    try {
      const url = new URL(info.officialUrl, location.href);
      if (url.protocol === "https:") {
        $("#qqOfficialDownload").href = url.href;
        $("#qqOfficialDownload").textContent =
          "下载 " + (info.filename || "官方 .deb");
      }
    } catch {}
  }
  if (installed) {
    $("#qqInstallBadge").textContent = "已安装";
    qqInstallSetStatus("QQ " + (info.version || "") + " 已准备好。");
    return;
  }
  const busy = ["receiving", "validating", "installing"].includes(info?.status);
  $("#qqInstallBadge").textContent =
    info?.status === "failed"
      ? "需要重试"
      : busy
        ? info.status === "receiving"
          ? "正在接收"
          : info.status === "validating"
            ? "正在校验"
            : "正在安装"
        : "尚未安装";
  $("#qqInstallDescription").textContent = info?.version
    ? "尚未安装 QQ v" +
      info.version +
      "（" +
      (info.arch || "当前架构") +
      "）。下载本机架构对应的官方安装包，再上传到此页面。"
    : "正在读取 QQ 发行信息。";
  const fileError = qqInstallFileError(qqInstallFile);
  $("#qqInstallFilename").textContent = qqInstallFile
    ? qqInstallFile.name + " · " + formatBytes(qqInstallFile.size)
    : "尚未选择文件";
  $("#qqInstallStart").disabled =
    qqUploadBusy || busy || !qqInstallFile || !!fileError;
  $("#qqInstallStart").textContent =
    info?.status === "failed" ? "重试上传并安装 QQ" : "上传并安装 QQ";
  const progress = $("#qqInstallProgress");
  if (qqUploadBusy || busy) {
    progress.hidden = false;
    if (!qqUploadBusy && info.status === "receiving")
      progress.removeAttribute("value");
    else if (!qqUploadBusy) progress.value = 100;
  } else progress.hidden = true;
  if (qqUploadBusy) return;
  if (info?.status === "failed" && info.error) {
    qqInstallSetStatus("安装失败：" + info.error, "error");
    return;
  }
  if (busy) {
    qqInstallSetStatus(
      info.status === "receiving"
        ? "正在接收安装包…"
        : info.status === "validating"
          ? "正在校验 Debian 包名、版本和架构…"
          : "安装到 QQ 数据卷中，请保持此页面打开…",
    );
    return;
  }
  if (fileError && qqInstallFile) {
    qqInstallSetStatus(fileError, "error");
    return;
  }
  qqInstallSetStatus(info?.error || "选择与本机架构匹配的官方 .deb 安装包。");
}
function startQQInstallStatusPolling() {
  if (qqInstallPollTimer) clearTimeout(qqInstallPollTimer);
  const generation = ++qqInstallPollGeneration;
  const poll = async () => {
    const info = await requestJson(BASE + "qq/install", {
      method: "GET",
      cache: "no-store",
    });
    if (generation !== qqInstallPollGeneration) return;
    if (info?.ok) {
      renderQQInstall(info);
      if (
        qqUploadBusy ||
        ["receiving", "validating", "installing"].includes(info.status)
      )
        qqInstallPollTimer = setTimeout(poll, 900);
      else qqInstallPollTimer = null;
      return;
    }
    $("#qqInstallPanel").hidden = false;
    document.body.classList.remove("qq-install-required");
    $("#qqInstallBadge").textContent = "无法检查";
    qqInstallSetStatus(
      info?.error || "无法读取 QQ 安装清单，请刷新后重试。",
      "error",
    );
    qqInstallPollTimer = null;
  };
  void poll();
}
function startQQInstallUpload() {
  const file = qqInstallFile,
    problem = qqInstallFileError(file);
  if (problem) {
    qqInstallSetStatus(problem, "error");
    return;
  }
  if (qqUploadBusy) return;
  qqUploadBusy = true;
  renderQQInstall({ ...qqInstallInfo, status: "receiving" });
  qqInstallSetStatus("正在上传安装包…");
  const progress = $("#qqInstallProgress");
  progress.hidden = false;
  progress.value = 0;
  startQQInstallStatusPolling();
  const xhr = new XMLHttpRequest();
  xhr.open("POST", BASE + "qq/install");
  xhr.setRequestHeader("Content-Type", "application/octet-stream");
  xhr.setRequestHeader("X-QQ-Filename", file.name);
  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    const percent = Math.min(
      100,
      Math.round((event.loaded / event.total) * 100),
    );
    progress.value = percent;
    qqInstallSetStatus(
      "上传中 · " +
        percent +
        "%（" +
        formatBytes(event.loaded) +
        " / " +
        formatBytes(event.total) +
        "）",
    );
  };
  xhr.upload.onload = () =>
    qqInstallSetStatus("上传完成，服务器正在校验并安装…");
  const finish = (ok, message) => {
    qqUploadBusy = false;
    if (ok) {
      progress.value = 100;
      qqInstallSetStatus(message || "QQ 安装完成，正在启动登录服务。", "ok");
      qqInstallFile = null;
      $("#qqInstallFile").value = "";
      toast("QQ 已安装，正在启动登录服务。", "ok");
    } else
      qqInstallSetStatus(
        message || "上传或安装失败，请检查文件后重试。",
        "error",
      );
    startQQInstallStatusPolling();
  };
  xhr.onload = () => {
    let result;
    try {
      result = JSON.parse(xhr.responseText);
    } catch {
      result = { error: "服务器返回了无法识别的响应" };
    }
    if (xhr.status >= 200 && xhr.status < 300 && result?.ok && result.installed)
      finish(true, "QQ 安装完成，正在启动登录服务。");
    else
      finish(
        false,
        result?.error || "QQ 安装失败（HTTP " + xhr.status + "）。",
      );
  };
  xhr.onerror = () =>
    finish(false, "网络连接中断。可以保留当前文件并重试上传。");
  xhr.onabort = () => finish(false, "上传已取消。");
  xhr.send(file);
}
function initQQInstall() {
  $("#qqInstallChoose").onclick = () => $("#qqInstallFile").click();
  $("#qqInstallFile").onchange = (event) => {
    qqInstallFile = event.target.files?.[0] || null;
    renderQQInstall({
      ...qqInstallInfo,
      status: qqInstallInfo?.status === "failed" ? "failed" : "idle",
    });
    if (qqInstallFile) {
      const problem = qqInstallFileError(qqInstallFile);
      qqInstallSetStatus(
        problem || "已选择 " + qqInstallFile.name + "，可以开始上传。",
        problem ? "error" : "",
      );
    }
  };
  $("#qqInstallStart").onclick = startQQInstallUpload;
  startQQInstallStatusPolling();
}
function friendly(message) {
  const text = String(message || "");
  if (!text) return "QQ 暂未响应，请稍后重试";
  if (
    /qq-unreachable|ECONN|fetch failed|socket|upstream|reverse-offline/i.test(
      text,
    )
  )
    return "暂时连不上 QQ，请刷新或检查消息连接";
  if (/timeout|time-out/i.test(text)) return "响应时间较长，请稍后重试";
  if (/unsupported|not.support|unknown.action/i.test(text))
    return "当前 NeroNet 暂不支持此功能";
  if (/uin-invalid/.test(text)) return "QQ 账号格式不正确";
  return text.slice(0, 130);
}
function toast(text, kind = "info") {
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.innerHTML =
    svg(kind === "ok" ? "check" : kind === "err" ? "alert" : "info") +
    '<span></span><button class="icon-btn quiet" type="button" aria-label="关闭提示">' +
    svg("close") +
    "</button>";
  el.querySelector("span").textContent = text;
  el.querySelector("button").onclick = () => el.remove();
  $("#toasts").append(el);
  while ($("#toasts").children.length > 3)
    $("#toasts").firstElementChild.remove();
  let timer = setTimeout(() => el.remove(), 5000);
  el.onmouseenter = el.onfocusin = () => clearTimeout(timer);
}
function emptyState(title, text, action = "", fn) {
  const el = document.createElement("div");
  el.className = "empty-state";
  el.innerHTML =
    '<div class="empty-art">' + svg("message") + "</div><h3></h3><p></p>";
  el.querySelector("h3").textContent = title;
  el.querySelector("p").textContent = text;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action;
    button.onclick = fn;
    el.append(button);
  }
  return el;
}
function skeleton(kind = "list") {
  if (kind === "messages")
    return '<div class="skeleton-list" role="status" aria-label="正在读取消息"><div class="skeleton skeleton-msg"></div><div class="skeleton skeleton-msg"></div><div class="skeleton skeleton-msg"></div></div>';
  return (
    '<div class="skeleton-list" role="status" aria-label="正在读取会话">' +
    Array.from(
      { length: 5 },
      () =>
        '<div class="skeleton-row"><div class="skeleton avatar"></div><div class="skeleton-lines"><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line short"></div></div></div>',
    ).join("") +
    "</div>"
  );
}
function initEyes(scope = document) {
  scope.querySelectorAll(".pwdwrap").forEach((wrap) => {
    const input = wrap.querySelector("input");
    if (!input) return;
    wrap.querySelectorAll(".eye-btn").forEach((button) => button.remove());
    const button = document.createElement("button");
    button.type = "button";
    button.className = "eye-btn";
    button.setAttribute("aria-label", "显示密码");
    button.setAttribute("aria-pressed", "false");
    button.innerHTML =
      '<svg class="i-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg><svg class="i-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m3 3 18 18M10 6h2c6.5 0 10 6 10 6a16 16 0 0 1-3 4M6 8a16 16 0 0 0-4 4s3.5 6 10 6a11 11 0 0 0 4-1"/></svg>';
    const sync = () => {
      const show = input.type === "text";
      wrap.classList.toggle("reveal", show);
      button.setAttribute("aria-pressed", String(show));
      button.setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
    };
    button.onmousedown = (event) => event.preventDefault();
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      input.type = input.type === "password" ? "text" : "password";
      sync();
      input.focus({ preventScroll: true });
    };
    input.addEventListener("input", sync);
    input.addEventListener("change", sync);
    wrap.append(button);
    sync();
  });
}
function applyTheme(choice, save = false) {
  const preset = THEMES[choice] ? choice : "light";
  const theme = THEMES[preset];
  themePreset = preset;
  root.dataset.theme = theme.mode;
  root.dataset.themePreset = preset;
  root.style.colorScheme = "only " + theme.mode;
  $("meta[name=color-scheme]").content = "only " + theme.mode;
  const button = $("#themeBtn");
  button.dataset.mode = theme.mode;
  button.dataset.preset = preset;
  button.title =
    theme.mode === "dark" ? "切换到亮色主题" : "切换到暗色主题";
  button.setAttribute("aria-label", button.title);
  document
    .querySelectorAll("[data-theme-choice]")
    .forEach((item) =>
      item.setAttribute(
        "aria-pressed",
        String(item.dataset.themeChoice === preset),
      ),
    );
  $("#themeColor").content = getComputedStyle(root)
    .getPropertyValue("--rail")
    .trim();
  if (save) {
    remember("qq-theme", theme.mode);
    remember("qq-theme-choice", preset);
  }
  window.__qrRepaint?.();
}
function setCompact(value) {
  document.body.classList.toggle("compact-messages", value);
  $("#compactMessages").checked = value;
  remember("qq-compact", value);
}
const layers = [];
const focusable = (el) =>
  [
    ...el.querySelectorAll(
      'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex="0"]',
    ),
  ].filter((node) => !node.closest("[hidden]") && node.getClientRects().length);
function syncLayers() {
  const top = layers.at(-1);
  $("#appShell").inert = !!top;
  document
    .querySelectorAll(".vmodal")
    .forEach((el) => (el.inert = !!top && top.el !== el));
}
function openLayer(el, close) {
  if (layers.some((layer) => layer.el === el)) return;
  layers.push({ el, close, previous: document.activeElement });
  syncLayers();
  (focusable(el)[0] || el).focus({ preventScroll: true });
}
function closeLayer(el) {
  const index = layers.findIndex((layer) => layer.el === el);
  if (index < 0) return;
  const [entry] = layers.splice(index, 1);
  syncLayers();
  if (
    entry.previous?.isConnected &&
    entry.previous.getClientRects().length &&
    !entry.previous.closest("[inert]")
  )
    entry.previous.focus({ preventScroll: true });
}
let confirmResolve = null;
function settleConfirm(value) {
  $("#confirmModal").hidden = true;
  closeLayer($("#confirmModal"));
  const resolve = confirmResolve;
  confirmResolve = null;
  resolve?.(value);
}
function confirmAction(text, title = "确认修改") {
  $("#confirmTitle").textContent = title;
  $("#confirmText").textContent = text;
  $("#confirmAccept").textContent = "确认";
  $("#confirmModal").hidden = false;
  openLayer($("#confirmModal"), () => settleConfirm(false));
  return new Promise((resolve) => {
    confirmResolve = resolve;
  });
}
function setMe(name, sub, online, userId = me?.user_id) {
  if (name) $("#meName").textContent = name;
  $("#meSub").textContent = sub || "";
  $("#stateDot").classList.toggle("on", !!online);
  $("#meInitial").textContent = (name || "N").slice(0, 1);
  $("#meBadge").title = (name || "NeroNet") + " · " + (sub || "");
  const img = $("#meAvatar"),
    uin = qqAvatarUrl(userId);
  img.dataset.uin = uin;
  img.onload = () => {
    if (img.dataset.uin === uin && uin) {
      img.hidden = false;
      $("#meInitial").hidden = true;
    }
  };
  img.onerror = () => {
    if (img.dataset.uin === uin) {
      img.hidden = true;
      $("#meInitial").hidden = false;
      img.removeAttribute("src");
    }
  };
  if (uin) {
    img.hidden = false;
    $("#meInitial").hidden = true;
    img.src = uin;
  } else {
    img.hidden = true;
    $("#meInitial").hidden = false;
    img.removeAttribute("src");
  }
}
function qqAvatarUrl(id) {
  const uin = String(id ?? "").trim();
  if (!/^\d{5,12}$/.test(uin)) return "";
  /* user_id provides the UIN; the QQ qlogo URL remains an unverified external dependency. */ return (
    "https://q1.qlogo.cn/g?b=qq&nk=" + encodeURIComponent(uin) + "&s=100"
  );
}
function groupAvatarUrl(id) {
  const gid = String(id ?? "").trim();
  if (!/^\d{5,12}$/.test(gid)) return "";
  return BASE + "media/group-avatar/" + encodeURIComponent(gid);
}
function avatarURLFor(id = "", uin = "", kind = "") {
  return kind === "group" ? groupAvatarUrl(id) : qqAvatarUrl(uin);
}
function fillAvatar(avatar, name, id = "", uin = "", kind = "") {
  avatar.className = "avatar";
  avatar.dataset.kind = kind || "user";
  avatar.dataset.tone = String(
    [...String(id || name || "")].reduce((sum, c) => sum + c.charCodeAt(0), 0) %
      5,
  );
  const fallback = document.createElement("span");
  fallback.className = "avatar-fallback";
  fallback.textContent = String(name || "?").slice(0, 1);
  avatar.replaceChildren(fallback);
  const url = avatarURLFor(id, uin, kind);
  if (url) {
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.onload = () => {
      if (image.isConnected) avatar.classList.add("has-photo");
    };
    image.onerror = () => {
      avatar.classList.remove("has-photo");
      image.remove();
    };
    image.src = url;
    avatar.append(image);
  }
  return avatar;
}
function avatarNode(name, id = "", uin = "", kind = "") {
  return fillAvatar(document.createElement("div"), name, id, uin, kind);
}
function activateNav(name) {
  document.querySelectorAll(".rail-nav button,#setBtn").forEach((button) => {
    const on = button.id === name;
    button.classList.toggle("on", on);
    if (on) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}
function setTab(name) {
  tab = ["recent", "group", "friend"].includes(name) ? name : "group";
  document.querySelectorAll("[data-tab]").forEach((button) => {
    const on = button.dataset.tab === tab;
    button.classList.toggle("on", on);
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
  });
  $("#convos").setAttribute(
    "aria-labelledby",
    "tab" + tab[0].toUpperCase() + tab.slice(1),
  );
  $("#listCaption").textContent =
    tab === "recent"
      ? "在此浏览器最近打开"
      : tab === "group"
        ? "我的群聊"
        : "我的好友";
  renderList();
}
function conversationSource() {
  if (tab === "group")
    return groups.map((item) => ({
      type: "group",
      id: item.group_id,
      name: item.group_name || String(item.group_id),
      subtitle: "群聊 · " + item.group_id,
    }));
  if (tab === "friend")
    return friends.map((item) => ({
      type: "friend",
      id: item.user_id,
      name: item.remark || item.nickname || String(item.user_id),
      subtitle:
        item.nickname && item.remark
          ? item.nickname + " · " + item.user_id
          : "QQ " + item.user_id,
    }));
  return recent.filter(
    (item) =>
      !me || !item.account || String(item.account) === String(me.user_id),
  );
}
function renderList() {
  const source = conversationSource(),
    keyword = $("#search").value.trim().toLowerCase();
  const items = source.filter(
    (item) =>
      !keyword ||
      [item.name, item.id, item.subtitle].some((value) =>
        String(value || "")
          .toLowerCase()
          .includes(keyword),
      ),
  );
  const box = $("#convos");
  box.replaceChildren();
  $("#convoCount").textContent = String(items.length);
  if (!items.length) {
    box.append(
      emptyState(
        keyword
          ? "没有找到匹配的会话"
          : tab === "recent"
            ? "还没有最近会话"
            : tab === "group"
              ? "还没有群聊"
              : "还没有好友",
        keyword
          ? "换个名称或 QQ 号，再试一次。"
          : tab === "recent"
            ? "打开群聊或好友后，会保存在此浏览器。"
            : "在手机 QQ 添加联系人后，刷新列表。",
        keyword ? "清空搜索" : tab === "recent" ? "浏览群聊" : "刷新列表",
        () => {
          if (keyword) {
            $("#search").value = "";
            renderList();
            $("#search").focus();
          } else if (tab === "recent") setTab("group");
          else loadConvos();
        },
      ),
    );
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const item of items) {
    const row = document.createElement("button");
    row.type = "button";
    row.className =
      "item" +
      (current?.type === item.type && String(current.id) === String(item.id)
        ? " selected"
        : "");
    row.dataset.conversation = item.type + ":" + item.id;
    row.setAttribute(
      "aria-pressed",
      String(row.classList.contains("selected")),
    );
    row.title = item.name + " · " + item.id;
    row.append(
      avatarNode(
        item.name,
        item.id,
        item.type === "friend" ? item.id : "",
        item.type,
      ),
    );
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.innerHTML = '<div class="name"></div><div class="id"></div>';
    meta.querySelector(".name").textContent = item.name;
    meta.querySelector(".id").textContent =
      item.subtitle || (item.type === "group" ? "群聊 · " : "QQ ") + item.id;
    row.append(meta);
    row.onclick = () => openChat(item.type, item.id, item.name);
    fragment.append(row);
  }
  box.append(fragment);
}
async function loadConvos() {
  const request = ++convoRequest;
  convoController?.abort();
  const controller = new AbortController();
  convoController = controller;
  $("#convos").innerHTML = skeleton();
  $("#convos").setAttribute("aria-busy", "true");
  const [g, f] = await Promise.all([
    api("get_group_list", {}, { signal: controller.signal }),
    api("get_friend_list", {}, { signal: controller.signal }),
  ]);
  if (request !== convoRequest) return;
  convoController = null;
  $("#convos").setAttribute("aria-busy", "false");
  groups = Array.isArray(g.data) ? g.data : [];
  friends = Array.isArray(f.data) ? f.data : [];
  if (!statusOK(g) && !statusOK(f)) {
    $("#convos").replaceChildren(
      emptyState(
        "暂时无法读取会话",
        "QQ 连接未就绪。重试，或到设置检查消息连接。",
        "重新读取",
        loadConvos,
      ),
    );
    $("#convoCount").textContent = "0";
    return;
  }
  renderList();
}
function saveRecent() {
  recent = recent.filter(
    (item) =>
      item.type !== current.type ||
      String(item.id) !== String(current.id) ||
      String(item.account) !== String(me?.user_id),
  );
  recent.unshift({ ...current, account: me?.user_id, openedAt: Date.now() });
  recent = recent.slice(0, 40);
  remember("qq-recent", JSON.stringify(recent));
}
function clearDraft() {
  draftReply = null;
  $("#replyPreview").hidden = true;
  removeImage();
  $("#input").value = "";
  $("#input").style.height = "auto";
  syncSend();
}
function updateChatMeta() {
  if (!current) return;
  const base =
    (current.type === "group" ? "群聊" : "好友") + " · " + current.id;
  const role =
    current.type === "group"
      ? { owner: " · 我是群主", admin: " · 我是管理员" }[currentGroupRole] || ""
      : "";
  $("#chatMeta").textContent = base + role;
}
async function fetchGroupMembers(groupId, { force = false } = {}) {
  const key = String(groupId);
  const hit = groupMemberCache.get(key);
  if (!force && hit && Date.now() - hit.at < 30000) return hit.result;
  const result = await api("get_group_member_list", { group_id: groupId });
  if (statusOK(result)) {
    if (groupMemberCache.size >= 32)
      groupMemberCache.delete(groupMemberCache.keys().next().value);
    groupMemberCache.set(key, { at: Date.now(), result });
  }
  return result;
}
async function loadGroupRole() {
  const target = current;
  if (
    !target ||
    target.type !== "group" ||
    !me?.user_id ||
    !can("get_group_member_list")
  )
    return;
  const request = ++groupRoleRequest;
  const result = await fetchGroupMembers(target.id);
  if (request !== groupRoleRequest || current !== target || !statusOK(result))
    return;
  const rows = Array.isArray(result.data) ? result.data : [];
  currentGroupMembers = rows;
  const self = rows.find(
    (member) => String(member.user_id) === String(me.user_id),
  );
  const role =
    self?.role === "owner" || self?.role === "admin" ? self.role : "member";
  if (role !== currentGroupRole) {
    currentGroupRole = role;
    updateChatMeta();
    if (messageRecords.size) renderHistory([]);
  }
}
function openChat(type, id, name) {
  if (settingsVisible) closeSettings();
  document.body.classList.add("mobile-chat");
  if (current?.type === type && String(current.id) === String(id)) {
    $("#chatName").focus({ preventScroll: true });
    return;
  }
  current = { type, id, name };
  currentGroupRole = "";
  currentGroupMembers = [];
  groupRoleRequest++;
  historyController?.abort();
  historyController = null;
  historyRequest++;
  cancelOlder();
  messageNodes = new Map();
  messageRecords = new Map();
  clearDraft();
  $("#chat").classList.add("on");
  $("#chatName").textContent = name;
  updateChatMeta();
  fillAvatar(
    $("#chatAvatar"),
    name,
    id,
    type === "friend" ? id : "",
    type,
  );
  $("#msgs").innerHTML = skeleton("messages");
  $("#msgs").setAttribute("aria-busy", "true");
  $("#historyStatus").textContent = "";
  $("#loadOlder").disabled = false;
  $("#details").hidden = true;
  $("#detailsBtn").setAttribute("aria-expanded", "false");
  saveRecent();
  renderList();
  syncCapabilities();
  loadHistory();
  if (type === "group") loadGroupRole();
  startChatPolling();
  $("#chatName").focus({ preventScroll: true });
}
function stopChatPolling() {
  chatPollGeneration++;
  if (msgTimer) {
    clearTimeout(msgTimer);
    msgTimer = null;
  }
}
function startChatPolling() {
  stopChatPolling();
  if (!current || loginVisible) return;
  const generation = chatPollGeneration;
  const poll = async () => {
    if (generation !== chatPollGeneration || !current || loginVisible) return;
    if (document.hidden || settingsVisible) {
      msgTimer = setTimeout(poll, 18000);
      return;
    }
    await loadHistory();
    if (generation !== chatPollGeneration || !current || loginVisible) return;
    msgTimer = setTimeout(poll, eventSource ? 25000 : 8000);
  };
  msgTimer = setTimeout(poll, eventSource ? 25000 : 8000);
}
function segText(message) {
  if (typeof message === "string") return message;
  if (!Array.isArray(message)) return "";
  return message
    .map((segment) => {
      const d = segment.data || {};
      switch (segment.type) {
        case "text":
          return d.text || "";
        case "image":
          return "[图片]";
        case "mface":
          return "[动态表情]";
        case "face":
          return (
            "[" + (d.name || faceNames[d.id] || "QQ 表情 " + (d.id ?? "")) + "]"
          );
        case "at":
          return "@" + (d.qq === "all" ? "全体成员" : d.name || d.qq || "");
        case "reply":
          return "";
        case "file":
          return "[文件] " + (d.name || d.file_name || "");
        case "record":
          return "[语音]";
        case "video":
          return "[视频]";
        case "forward":
          return "[合并转发]";
        case "dice":
          return "[骰子 " + (d.result ?? "?") + "]";
        case "rps":
          return "[猜拳 " + (d.result ?? "?") + "]";
        default:
          return "[" + segment.type + "]";
      }
    })
    .join("");
}
const faceNames = {
  0: "惊讶",
  1: "撇嘴",
  2: "色",
  3: "发呆",
  4: "得意",
  5: "流泪",
  6: "害羞",
  7: "闭嘴",
  8: "睡",
  9: "大哭",
  14: "微笑",
  21: "可爱",
  66: "爱心",
  76: "赞",
  96: "冷汗",
  99: "鼓掌",
  104: "亲亲",
  144: "喝彩",
  277: "汪汪",
  318: "比心",
};
function messageTime(message) {
  const time = Number(message.time);
  return time ? (time > 1e12 ? time : time * 1000) : 0;
}
function messageKey(message, index) {
  return message.message_id != null
    ? "id:" + message.message_id
    : "fallback:" +
        messageTime(message) +
        ":" +
        (message.sender?.user_id || "") +
        ":" +
        segText(message.message) +
        ":" +
        index;
}
function safeURL(value, kind = "link") {
  if (typeof value !== "string" || !value || value.length > 12 * 1024 * 1024)
    return "";
  try {
    const url = new URL(value);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.href;
    if (
      kind === "image" &&
      /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
    )
      return value;
    if (
      kind === "audio" &&
      /^data:audio\/(mpeg|mp3|wav|ogg);base64,[A-Za-z0-9+/=]+$/.test(value)
    )
      return value;
  } catch {}
  return "";
}
function mediaURL(data, kind = "image") {
  const direct = safeURL(
    data?.url || data?.file_url || data?.download_url || data?.path || "",
    kind,
  );
  if (direct) return direct;
  if (kind === "image" && typeof data?.content === "string") {
    let content = data.content;
    const full = safeURL(content, "image");
    if (full) return full;
    if (/^[A-Za-z0-9+/=]+$/.test(content)) {
      const mime = content.startsWith("/9j/")
        ? "jpeg"
        : content.startsWith("R0lG")
          ? "gif"
          : content.startsWith("UklGR")
            ? "webp"
            : "png";
      return safeURL("data:image/" + mime + ";base64," + content, "image");
    }
  }
  return "";
}
function mediaError(el, text) {
  el.replaceChildren();
  const message = document.createElement("span");
  message.className = "media-error";
  message.textContent = text;
  el.append(message);
}
function renderImage(parent, url, alt = "聊天图片") {
  const safe = safeURL(url, "image");
  if (!safe) return false;
  const image = document.createElement("img");
  image.className = "message-image";
  image.alt = alt;
  image.loading = "lazy";
  image.referrerPolicy = "no-referrer";
  image.src = safe;
  image.onerror = () => {
    const text = document.createElement("span");
    text.className = "media-error";
    text.textContent = alt + "暂时无法加载";
    image.replaceWith(text);
  };
  const link = document.createElement("a");
  link.href = safe;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.setAttribute("aria-label", "查看" + alt);
  link.append(image);
  parent.append(link);
  return true;
}
function mediaResolver(parent, label, action, params, kind) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "media-button";
  button.innerHTML =
    svg(kind === "image" ? "image" : kind === "file" ? "file" : "download") +
    "<span></span>";
  button.querySelector("span").textContent = label;
  button.disabled = !can(action);
  if (button.disabled) button.title = "当前服务未提供此功能";
  button.onclick = async () => {
    button.disabled = true;
    button.querySelector("span").textContent = "正在获取…";
    const result = await api(action, params);
    if (!statusOK(result)) {
      button.disabled = false;
      button.querySelector("span").textContent = "重试获取";
      toast(friendly(result.message), "err");
      return;
    }
    const data = result.data || {},
      url = mediaURL(data, kind);
    if (!url) {
      mediaError(parent, "资源地址不可用或格式不受支持");
      return;
    }
    parent.replaceChildren();
    if (kind === "image") renderImage(parent, url, label);
    else if (kind === "file") {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "下载文件";
      link.className = "button-link";
      parent.append(link);
    } else renderAV(parent, url, kind);
  };
  parent.append(button);
}
function renderAV(parent, url, kind) {
  const safe = safeURL(url, kind === "audio" ? "audio" : "link");
  if (!safe) return false;
  const media = document.createElement(kind === "audio" ? "audio" : "video");
  media.controls = true;
  media.preload = "none";
  media.src = safe;
  media.className = "message-media";
  if (kind === "video") media.playsInline = true;
  media.onerror = () =>
    mediaError(parent, (kind === "audio" ? "语音" : "视频") + "暂时无法播放");
  parent.append(media);
  return true;
}
function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  return (n / 1_000_000).toFixed(2) + " MB";
}
function renderSegments(parent, message, depth = 0) {
  const segments =
    typeof message === "string"
      ? [{ type: "text", data: { text: message } }]
      : Array.isArray(message)
        ? message
        : [];
  for (const segment of segments) {
    const data = segment.data || {};
    switch (segment.type) {
      case "text": {
        const span = document.createElement("span");
        span.textContent = String(data.text || "");
        parent.append(span);
        break;
      }
      case "at": {
        const span = document.createElement("span");
        span.textContent =
          "@" + (data.qq === "all" ? "全体成员" : data.name || data.qq || "");
        span.className = "mention";
        parent.append(span);
        break;
      }
      case "reply": {
        const quote = document.createElement("div");
        quote.className = "message-reply";
        const record = messageRecords.get("id:" + data.id);
        quote.textContent = record
          ? (record.sender?.card || record.sender?.nickname || "消息") +
            "：" +
            segText(record.message).slice(0, 100)
          : "回复消息 #" + String(data.id || "");
        parent.append(quote);
        break;
      }
      case "image":
      case "mface": {
        const box = document.createElement("div");
        const emote = segment.type === "mface";
        box.className = "media-content" + (emote ? " emote" : "");
        box.dataset.segment = segment.type;
        const label = emote ? "动态表情" : "图片";
        const url = mediaURL(data, "image") || safeURL(data.file, "image");
        if (!renderImage(box, url, label)) {
          const file = data.file || data.file_id;
          if (file)
            mediaResolver(
              box,
              "加载" + label,
              "get_image",
              data.file_id ? { file_id: data.file_id } : { file },
              "image",
            );
          else box.textContent = "[" + label + "]";
        }
        parent.append(box);
        break;
      }
      case "face": {
        const name =
          data.name || faceNames[data.id] || "QQ 表情 " + String(data.id ?? "");
        const wrap = document.createElement("span");
        wrap.className = "qq-face";
        wrap.title = name;
        if (/^\d{1,6}$/.test(String(data.id))) {
          const image = document.createElement("img");
          image.src = BASE + "media/face/" + encodeURIComponent(data.id);
          image.alt = name;
          image.loading = "lazy";
          image.onerror = () => {
            wrap.textContent = "[" + name + "]";
          };
          wrap.append(image);
        } else wrap.textContent = "[" + name + "]";
        parent.append(wrap);
        break;
      }
      case "record": {
        const box = document.createElement("div");
        box.className = "media-content";
        const url = mediaURL(data, "audio") || safeURL(data.file, "audio");
        if (!renderAV(box, url, "audio"))
          mediaResolver(
            box,
            "加载语音",
            "get_record",
            { file: data.file || data.file_id || "", out_format: "mp3" },
            "audio",
          );
        parent.append(box);
        break;
      }
      case "video": {
        const box = document.createElement("div");
        box.className = "media-content";
        if (
          !renderAV(box, mediaURL(data, "link") || safeURL(data.file), "video")
        )
          box.textContent = "[视频暂不可用]";
        parent.append(box);
        break;
      }
      case "file": {
        const box = document.createElement("div");
        box.className = "message-file";
        box.innerHTML =
          svg("file") +
          '<div><strong></strong><div class="file-size"></div><div class="file-download"></div></div>';
        box.querySelector("strong").textContent = String(
          data.name || data.file_name || "文件",
        );
        box.querySelector(".file-size").textContent = formatBytes(
          data.size || data.file_size,
        );
        const target = box.querySelector(".file-download"),
          url = mediaURL(data, "link");
        if (url) {
          const link = document.createElement("a");
          link.textContent = "下载文件";
          link.href = url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          target.append(link);
        } else if (data.file_id) {
          let action = "get_file",
            params = { file_id: data.file_id };
          if (
            !can(action) &&
            current?.type === "group" &&
            can("get_group_file_url")
          ) {
            action = "get_group_file_url";
            params = {
              group_id: current.id,
              file_id: data.file_id,
              busid: data.busid || 0,
            };
          } else if (!can(action) && can("get_private_file_url")) {
            action = "get_private_file_url";
            params = { file_id: data.file_id };
          }
          mediaResolver(target, "获取下载链接", action, params, "file");
        } else target.textContent = "下载地址暂不可用";
        parent.append(box);
        break;
      }
      case "forward": {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "forward-card";
        button.innerHTML =
          svg("message") + "<span>查看合并转发</span>" + svg("next");
        button.disabled = !can("get_forward_msg") || depth >= 3;
        button.onclick = () => openForward(data.id || data.message_id, depth);
        parent.append(button);
        break;
      }
      case "dice":
      case "rps": {
        const span = document.createElement("span");
        span.className = "result-card";
        const result = String(data.result ?? "");
        span.textContent =
          segment.type === "dice"
            ? "骰子 · " + (result || "未知点数")
            : "猜拳 · " +
              ({ 1: "石头", 2: "剪刀", 3: "布" }[result] || "结果未提供");
        parent.append(span);
        break;
      }
      default: {
        const span = document.createElement("span");
        span.className = "unsupported-segment";
        span.textContent =
          "[" +
          ({
            json: "卡片消息",
            xml: "卡片消息",
            share: "分享",
            location: "位置",
            contact: "联系人",
          }[segment.type] || "暂不支持的消息") +
          "]";
        parent.append(span);
      }
    }
  }
  if (!segments.length) {
    const span = document.createElement("span");
    span.textContent = "[暂无可显示的消息内容]";
    parent.append(span);
  }
}
function makeMessage(message) {
  const el = document.createElement("article"),
    mine = me && String(message.sender?.user_id) === String(me.user_id);
  el.className = "msg" + (mine ? " me" : "");
  const name =
    message.sender?.card ||
    message.sender?.nickname ||
    String(message.sender?.user_id || "QQ");
  el.append(
    avatarNode(
      mine ? me.nickname || "我" : name,
      message.sender?.user_id,
      message.sender?.user_id,
    ),
  );
  const content = document.createElement("div");
  content.className = "msg-content";
  const who = document.createElement("span");
  who.className = "who";
  who.textContent = name;
  content.append(who);
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  renderSegments(bubble, message.message);
  content.append(bubble);
  if (messageTime(message)) {
    const time = document.createElement("time");
    time.className = "message-time";
    time.dateTime = new Date(messageTime(message)).toISOString();
    time.textContent = new Date(messageTime(message)).toLocaleTimeString(
      "zh-CN",
      { hour: "2-digit", minute: "2-digit" },
    );
    content.append(time);
  }
  el.append(content);
  if (message.message_id != null) {
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const sendAction =
      current?.type === "group" ? "send_group_msg" : "send_private_msg";
    if (can(sendAction)) {
      const reply = document.createElement("button");
      reply.type = "button";
      reply.className = "quiet";
      reply.innerHTML = svg("reply");
      reply.setAttribute("aria-label", "回复这条消息");
      reply.title = "回复";
      reply.onclick = () => setReply(message);
      actions.append(reply);
    }
    const canModerate =
      current?.type === "group" &&
      ["owner", "admin"].includes(currentGroupRole);
    if (can("delete_msg") && (mine || canModerate)) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "quiet danger";
      remove.innerHTML = svg("trash");
      remove.setAttribute("aria-label", "撤回这条消息");
      remove.title = "撤回";
      remove.onclick = () => retractMessage(message);
      actions.append(remove);
    }
    if (actions.children.length) el.append(actions);
  }
  return el;
}
function renderHistory(list, { older = false } = {}) {
  const box = $("#msgs"),
    oldHeight = box.scrollHeight,
    oldTop = box.scrollTop,
    nearBottom = oldHeight - oldTop - box.clientHeight < 100,
    firstRender = !messageNodes.size;
  box
    .querySelectorAll(".skeleton-list,.empty-state,.history-notice")
    .forEach((el) => el.remove());
  for (const [index, message] of list.entries())
    messageRecords.set(messageKey(message, index), message);
  const sorted = [...messageRecords.entries()].sort(
    (a, b) => messageTime(a[1]) - messageTime(b[1]),
  );
  if (!sorted.length) {
    box.replaceChildren(
      emptyState(
        "还没有消息",
        "写下第一句问候，开始这段对话。",
        "开始输入",
        () => $("#input").focus(),
      ),
    );
    return;
  }
  const desired = new Set();
  let minute = "",
    anchor = null,
    added = 0;
  for (const [key, message] of sorted) {
    const time = messageTime(message),
      nextMinute = time ? String(Math.floor(time / 60000)) : "";
    if (nextMinute && minute !== nextMinute) {
      const timeKey = "time:" + nextMinute;
      desired.add(timeKey);
      let group = messageNodes.get(timeKey);
      if (!group) {
        group = document.createElement("div");
        group.className = "time-group";
        const date = new Date(time);
        group.textContent =
          (date.toDateString() === new Date().toDateString()
            ? "今天"
            : date.toLocaleDateString("zh-CN", {
                month: "short",
                day: "numeric",
              })) +
          " " +
          date.toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
          });
        messageNodes.set(timeKey, group);
      }
      if (group.parentNode !== box || group.previousSibling !== anchor)
        box.insertBefore(group, anchor ? anchor.nextSibling : box.firstChild);
      anchor = group;
      minute = nextMinute;
    }
    desired.add(key);
    let el = messageNodes.get(key);
    const signature = JSON.stringify([
      message.sender,
      message.message,
      [...capabilities],
      me?.user_id || "",
      current?.type === "group" ? currentGroupRole : "",
    ]);
    if (!el) {
      el = makeMessage(message);
      el.dataset.content = signature;
      messageNodes.set(key, el);
      added++;
    } else if (el.dataset.content !== signature) {
      const next = makeMessage(message);
      next.dataset.content = signature;
      el.replaceWith(next);
      el = next;
      messageNodes.set(key, el);
    }
    if (el.parentNode !== box || el.previousSibling !== anchor)
      box.insertBefore(el, anchor ? anchor.nextSibling : box.firstChild);
    anchor = el;
  }
  for (const [key, el] of messageNodes)
    if (!desired.has(key)) {
      el.remove();
      messageNodes.delete(key);
    }
  if (older) box.scrollTop = oldTop + (box.scrollHeight - oldHeight);
  else if (nearBottom || firstRender) box.scrollTop = box.scrollHeight;
  if (added && !firstRender && !older)
    $("#messageAnnouncement").textContent = "收到 " + added + " 条新消息";
  lastMsgId = sorted.at(-1)?.[1]?.message_id || 0;
}
function cancelOlder() {
  olderRequest++;
  olderController?.abort();
  olderController = null;
  olderLoading = false;
  $("#loadOlder").disabled = false;
}
async function loadHistory() {
  if (!current) return;
  const target = current,
    request = ++historyRequest;
  cancelOlder();
  historyController?.abort();
  const controller = new AbortController();
  historyController = controller;
  const action =
      target.type === "group"
        ? "get_group_msg_history"
        : "get_friend_msg_history",
    key = target.type === "group" ? "group_id" : "user_id";
  const result = await api(
    action,
    { [key]: target.id, count: 30 },
    { signal: controller.signal },
  );
  if (current !== target || request !== historyRequest) return;
  if (historyController === controller) historyController = null;
  $("#msgs").setAttribute("aria-busy", "false");
  if (!statusOK(result)) {
    if (!messageNodes.size)
      $("#msgs").replaceChildren(
        emptyState(
          "暂时无法读取消息",
          friendly(result.message),
          "重新读取",
          loadHistory,
        ),
      );
    else if (!$("#msgs .history-notice")) {
      const notice = document.createElement("div");
      notice.className = "history-notice";
      notice.textContent = "连接暂时中断，稍后自动重试。已有消息仍可阅读。";
      $("#msgs").append(notice);
    }
    return;
  }
  const list = result.data?.messages || result.data || [];
  renderHistory(Array.isArray(list) ? list : []);
}
async function loadOlder() {
  if (!current || olderLoading) return;
  const target = current,
    historyToken = historyRequest,
    action =
      target.type === "group"
        ? "get_group_msg_history"
        : "get_friend_msg_history";
  if (!can(action)) return;
  const first = [...messageRecords.values()]
    .filter((message) => message.message_id != null)
    .sort((a, b) => messageTime(a) - messageTime(b))[0];
  if (!first) {
    $("#historyStatus").textContent = "暂无更早消息";
    return;
  }
  olderController?.abort();
  const request = ++olderRequest,
    controller = new AbortController();
  olderController = controller;
  olderLoading = true;
  $("#loadOlder").disabled = true;
  $("#historyStatus").textContent = "正在读取更早消息…";
  const result = await api(
    action,
    {
      [target.type === "group" ? "group_id" : "user_id"]: target.id,
      count: 30,
      message_id: first.message_id,
      reverse_order: true,
    },
    { signal: controller.signal },
  );
  if (
    request !== olderRequest ||
    current !== target ||
    historyToken !== historyRequest
  )
    return;
  olderLoading = false;
  olderController = null;
  $("#loadOlder").disabled = false;
  if (!statusOK(result)) {
    $("#historyStatus").textContent = friendly(result.message);
    return;
  }
  const list = result.data?.messages || result.data || [],
    before = messageRecords.size;
  renderHistory(Array.isArray(list) ? list : [], { older: true });
  $("#historyStatus").textContent =
    messageRecords.size === before
      ? "已经到达最早消息"
      : "已加载更早的 " + (messageRecords.size - before) + " 条消息";
}
function setReply(message) {
  draftReply = message;
  $("#replyText").textContent =
    (message.sender?.card || message.sender?.nickname || "消息") +
    "：" +
    segText(message.message).slice(0, 130);
  $("#replyPreview").hidden = false;
  $("#input").focus();
}
async function retractMessage(message) {
  if (
    !(await confirmAction(
      "这条消息会从 QQ 会话中撤回。超过 QQ 允许的时间后可能无法撤回。",
      "撤回这条消息？",
    ))
  )
    return;
  const params = { message_id: message.message_id };
  if (activeProtocol === "satori")
    params[current.type === "group" ? "channel_id" : "user_id"] = current.id;
  const result = await api("delete_msg", params);
  if (statusOK(result)) {
    const key = "id:" + message.message_id;
    messageRecords.delete(key);
    messageNodes.get(key)?.remove();
    messageNodes.delete(key);
    renderHistory([]);
    toast("消息已撤回", "ok");
  } else toast("撤回失败：" + friendly(result.message), "err");
}
function syncSend() {
  const blocked =
    capabilitiesAvailable &&
    !can(current?.type === "group" ? "send_group_msg" : "send_private_msg");
  $("#send").disabled =
    !current ||
    sending ||
    blocked ||
    (!$("#input").value.trim() && !draftImage);
  $("#composerState").textContent = blocked
    ? "当前服务不支持此会话发送"
    : sending
      ? "正在发送…"
      : "与 QQ 保持连接";
}
async function selectImage(file) {
  if (!file) return;
  if (
    !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)
  ) {
    toast("请选择 PNG、JPEG、WebP 或 GIF 图片", "err");
    return;
  }
  if (file.size > 4 * 1000 * 1000) {
    toast("图片不能超过 4 MB，请压缩后重试", "err");
    return;
  }
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  draftImage = { name: file.name, size: file.size, data };
  $("#attachmentImage").src = data;
  $("#attachmentName").textContent = file.name;
  $("#attachmentSize").textContent = formatBytes(file.size);
  $("#attachmentPreview").hidden = false;
  syncSend();
}
function removeImage() {
  draftImage = null;
  $("#attachmentPreview").hidden = true;
  $("#attachmentImage").removeAttribute("src");
  $("#imageInput").value = "";
  syncSend();
}
async function send() {
  const input = $("#input"),
    text = input.value.trim();
  if ((!text && !draftImage) || !current || sending) return;
  const target = current,
    segments = [];
  if (draftReply)
    segments.push({
      type: "reply",
      data: { id: String(draftReply.message_id) },
    });
  if (draftImage)
    segments.push({
      type: "image",
      data: { file: "base64://" + draftImage.data.split(",")[1] },
    });
  if (text) segments.push({ type: "text", data: { text } });
  sending = true;
  syncSend();
  const result = await api(
    target.type === "group" ? "send_group_msg" : "send_private_msg",
    {
      [target.type === "group" ? "group_id" : "user_id"]: target.id,
      message: segments,
    },
  );
  sending = false;
  if (statusOK(result)) {
    if (current === target) {
      const localSegments = segments.map((segment) =>
        segment.type === "image"
          ? { type: "image", data: { url: draftImage?.data } }
          : segment,
      );
      if (result.data?.message_id != null)
        renderHistory([
          {
            message_id: result.data.message_id,
            time: Math.floor(Date.now() / 1000),
            message: localSegments,
            sender: { user_id: me?.user_id, nickname: me?.nickname },
          },
        ]);
      clearDraft();
      loadHistory();
      input.focus({ preventScroll: true });
    }
    toast("消息已发送", "ok");
  } else toast("发送失败：" + friendly(result.message), "err");
  syncSend();
}
async function markRead() {
  if (!current || !lastMsgId || !can("mark_msg_as_read")) {
    toast("暂无可标记的消息");
    return;
  }
  $("#markRead").disabled = true;
  const result = await api("mark_msg_as_read", {
    message_id: lastMsgId,
    target_id: current.id,
  });
  $("#markRead").disabled = false;
  toast(
    statusOK(result) ? "已标记为已读" : friendly(result.message),
    statusOK(result) ? "ok" : "err",
  );
}
function addFact(list, label, value) {
  if (value == null || value === "") return;
  const row = document.createElement("div"),
    dt = document.createElement("dt"),
    dd = document.createElement("dd");
  dt.textContent = label;
  dd.textContent = String(value);
  row.append(dt, dd);
  list.append(row);
}
function roleLabel(role) {
  return role === "owner" ? "群主" : role === "admin" ? "管理员" : "";
}
async function memberAction(action, params, options = {}) {
  const { confirmText, title, success, button } = options;
  if (confirmText && !(await confirmAction(confirmText, title || "确认操作")))
    return;
  const oldText = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = "处理中…";
  }
  const result = await api(action, params);
  if (!statusOK(result)) {
    toast("操作失败：" + friendly(result.message), "err");
    if (button && button.isConnected) {
      button.disabled = false;
      button.textContent = oldText;
    }
    return;
  }
  toast(success || "操作成功", "ok");
  groupMemberCache.delete(String(params.group_id ?? current?.id ?? ""));
  if (current?.type === "group") {
    await loadGroupRole();
    if (!$("#details").hidden) openDetails();
    loadHistory();
  }
}
function memberShutUpMs(member) {
  const until = Number(
    member.shut_up_timestamp || member.shut_up_time || member.shutup_time || 0,
  );
  return until ? (until > 1e12 ? until : until * 1000) : 0;
}
async function openDetails() {
  if (!current) return;
  $("#details").hidden = false;
  $("#detailsBtn").setAttribute("aria-expanded", "true");
  const target = current,
    box = $("#detailsBody");
  box.innerHTML = skeleton();
  const infoAction =
    target.type === "group" ? "get_group_info" : "get_stranger_info";
  const [info, members] = await Promise.all([
    can(infoAction)
      ? api(infoAction, {
          [target.type === "group" ? "group_id" : "user_id"]: target.id,
        })
      : null,
    target.type === "group" && can("get_group_member_list")
      ? fetchGroupMembers(target.id, { force: true })
      : null,
  ]);
  if (current !== target) return;
  const rows = Array.isArray(members?.data) ? members.data : [];
  if (target.type === "group" && statusOK(members)) {
    currentGroupMembers = rows;
    const self = rows.find(
      (member) => String(member.user_id) === String(me?.user_id),
    );
    const role =
      self?.role === "owner" || self?.role === "admin" ? self.role : "member";
    if (role !== currentGroupRole) {
      currentGroupRole = role;
      updateChatMeta();
      if (messageRecords.size) renderHistory([]);
    }
  }
  box.replaceChildren();
  const profile = document.createElement("div");
  profile.className = "detail-profile";
  profile.append(
    avatarNode(
      target.name,
      target.id,
      target.type === "friend" ? target.id : "",
      target.type,
    ),
  );
  const h = document.createElement("h3");
  h.textContent = target.name;
  const p = document.createElement("p");
  p.textContent = (target.type === "group" ? "GROUP " : "QQ ") + target.id;
  profile.append(h, p);
  box.append(profile);
  const facts = document.createElement("dl");
  facts.className = "facts-list";
  const data = statusOK(info) ? info.data : {};
  if (target.type === "group") {
    addFact(
      facts,
      "群成员",
      data.member_count != null
        ? data.member_count + " / " + (data.max_member_count || "—")
        : null,
    );
    addFact(facts, "群介绍", data.group_memo || data.group_remark);
    const selfRole = { owner: "群主", admin: "管理员", member: "成员" }[
      currentGroupRole
    ];
    if (selfRole) addFact(facts, "我的角色", selfRole);
  } else {
    addFact(facts, "昵称", data.nickname);
    addFact(facts, "年龄", data.age);
    addFact(
      facts,
      "地区",
      [data.country, data.province, data.city].filter(Boolean).join(" · "),
    );
    addFact(facts, "个性签名", data.long_nick || data.sign);
  }
  if (!statusOK(info))
    addFact(
      facts,
      "资料状态",
      info ? "暂时无法读取" : "当前服务未提供详情接口",
    );
  box.append(facts);
  if (target.type === "group") {
    const caption = document.createElement("div");
    caption.className = "detail-caption";
    caption.textContent = "群成员" + (rows.length ? " · " + rows.length : "");
    box.append(caption);
    if (!rows.length) {
      const note = document.createElement("p");
      note.className = "setNote";
      note.textContent = members
        ? "暂无可读取的成员"
        : "当前服务未提供群成员接口";
      box.append(note);
    }
    const canAdmin = ["owner", "admin"].includes(currentGroupRole);
    const canOwner = currentGroupRole === "owner";
    const anyAdminAction =
      can("set_group_ban") || can("set_group_kick") || can("set_group_admin");
    if (rows.length && canAdmin && !anyAdminAction) {
      const note = document.createElement("p");
      note.className = "setNote";
      note.textContent =
        "当前 NeroNet 未开启群管理动作（可在 NeroNet 控制台「动作权限」中开启）。";
      box.append(note);
    }
    for (const member of rows.slice(0, 150)) {
      const row = document.createElement("div");
      row.className = "member-row";
      if (memberShutUpMs(member) > Date.now()) row.classList.add("muted");
      row.append(
        avatarNode(
          member.card || member.nickname,
          member.user_id,
          member.user_id,
        ),
      );
      const label = document.createElement("span");
      label.className = "member-name";
      label.textContent =
        member.card || member.nickname || String(member.user_id);
      const role = document.createElement("small");
      role.className =
        "member-role" +
        (member.role === "owner"
          ? " owner"
          : member.role === "admin"
            ? " admin"
            : "");
      role.textContent = roleLabel(member.role);
      row.append(label, role);
      if (canAdmin) {
        const isSelf = String(member.user_id) === String(me?.user_id);
        const targetOwner = member.role === "owner";
        const targetAdmin = member.role === "admin";
        const canManage = !isSelf && !targetOwner && (canOwner || !targetAdmin);
        const actions = document.createElement("div");
        actions.className = "member-actions";
        if (canManage) {
          if (can("set_group_ban")) {
            const muted = memberShutUpMs(member) > Date.now();
            const button = document.createElement("button");
            button.type = "button";
            button.className = "mini" + (muted ? "" : " warn");
            button.textContent = muted ? "解除禁言" : "禁言 10 分钟";
            button.onclick = () =>
              memberAction(
                "set_group_ban",
                {
                  group_id: target.id,
                  user_id: member.user_id,
                  duration: muted ? 0 : 600,
                },
                {
                  confirmText: muted
                    ? ""
                    : "将在群内禁言该成员 10 分钟。",
                  title: "禁言成员？",
                  success: muted ? "已解除禁言" : "已禁言 10 分钟",
                  button,
                },
              );
            actions.append(button);
          }
          if (can("set_group_kick")) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "mini danger";
            button.textContent = "移出群聊";
            button.onclick = () =>
              memberAction(
                "set_group_kick",
                {
                  group_id: target.id,
                  user_id: member.user_id,
                },
                {
                  confirmText: "将把该成员移出群聊，操作无法撤销。",
                  title: "移出群聊？",
                  success: "已移出群聊",
                  button,
                },
              );
            actions.append(button);
          }
          if (canOwner && can("set_group_admin")) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "mini";
            button.textContent = targetAdmin ? "取消管理员" : "设为管理员";
            button.onclick = () =>
              memberAction(
                "set_group_admin",
                {
                  group_id: target.id,
                  user_id: member.user_id,
                  enable: !targetAdmin,
                },
                {
                  confirmText: targetAdmin
                    ? "将取消该成员的管理员身份。"
                    : "将把该成员设为群管理员。",
                  title: targetAdmin ? "取消管理员？" : "设为管理员？",
                  success: targetAdmin ? "已取消管理员" : "已设为管理员",
                  button,
                },
              );
            actions.append(button);
          }
        }
        if (actions.children.length) row.append(actions);
      }
      box.append(row);
    }
  }
  $("#closeDetails").focus({ preventScroll: true });
}
async function openForward(id, depth = 0) {
  if (depth >= 3) {
    toast("嵌套转发层数过多");
    return;
  }
  let modal = $("#forwardModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "forwardModal";
    modal.className = "vmodal";
    modal.innerHTML =
      '<div class="vmodalCard forward-dialog" role="dialog" aria-modal="true" aria-labelledby="forwardTitle"><button class="vclose icon-btn quiet" type="button" aria-label="关闭合并转发">' +
      svg("close") +
      '</button><h2 id="forwardTitle">合并转发</h2><div id="forwardBody"></div></div>';
    document.body.append(modal);
    modal.querySelector("button").onclick = () => {
      modal.hidden = true;
      closeLayer(modal);
    };
    modal.onclick = (event) => {
      if (event.target === modal) modal.querySelector("button").click();
    };
  }
  modal.hidden = false;
  openLayer(modal, () => modal.querySelector("button").click());
  const box = $("#forwardBody");
  box.innerHTML = skeleton();
  const result = await api("get_forward_msg", {
    id: String(id),
    message_id: String(id),
  });
  box.replaceChildren();
  if (!statusOK(result)) {
    box.append(emptyState("暂时无法读取转发", friendly(result.message)));
    return;
  }
  const messages = result.data?.messages || result.data?.message || [];
  if (!Array.isArray(messages) || !messages.length) {
    box.append(emptyState("暂无转发内容", "原始消息可能已过期。"));
    return;
  }
  for (const message of messages.slice(0, 100)) {
    const node = document.createElement("article");
    node.className = "forward-node";
    const name = document.createElement("strong");
    name.textContent =
      message.sender?.nickname ||
      message.sender?.card ||
      message.nickname ||
      "QQ 用户";
    const content = document.createElement("div");
    renderSegments(content, message.content || message.message, depth + 1);
    node.append(name, content);
    box.append(node);
  }
}
function syncCapabilities() {
  const historyAction =
    current?.type === "group"
      ? "get_group_msg_history"
      : "get_friend_msg_history";
  $("#loadOlder").hidden = !can(historyAction);
  $("#markRead").hidden = !can("mark_msg_as_read");
  $("#attachBtn").disabled =
    capabilitiesAvailable &&
    !can(current?.type === "group" ? "send_group_msg" : "send_private_msg");
  syncSend();
  if (current?.type === "group" && capabilitiesAvailable) loadGroupRole();
  if (messageRecords.size) renderHistory([]);
}
async function loadCapabilities() {
  const request = ++capabilitiesRequest;
  capabilitiesController?.abort();
  const controller = new AbortController();
  capabilitiesController = controller;
  const result = await qqApi("capabilities", {}, "GET", {
    signal: controller.signal,
  });
  if (request !== capabilitiesRequest) return result;
  capabilitiesController = null;
  if (result.protocol) activeProtocol = result.protocol;
  eventSource?.close();
  eventSource = null;
  capabilitiesAvailable = !!(
    result.ok &&
    result.available &&
    Array.isArray(result.actions)
  );
  capabilities = new Set(capabilitiesAvailable ? result.actions : []);
  syncCapabilities();
  if (result.events?.live && typeof EventSource !== "undefined") {
    const source = new EventSource(BASE + "events");
    eventSource = source;
    source.addEventListener("message", (event) => {
      try {
        const data = JSON.parse(event.data);
        if (!current || settingsVisible) return;
        if (
          data.message &&
          String(data.group_id || data.user_id) === String(current.id)
        )
          loadHistory();
        else if (data.type === "notice" || data.post_type === "notice")
          loadHistory();
      } catch {}
    });
    source.onerror = () => {
      source.close();
      if (eventSource === source) eventSource = null;
      startChatPolling();
    };
  }
  return result;
}
function setSettingsTab(name) {
  document
    .querySelectorAll("[data-settings-panel]")
    .forEach(
      (section) => (section.hidden = section.dataset.settingsPanel !== name),
    );
  document.querySelectorAll("[data-settings]").forEach((button) => {
    const on = button.dataset.settings === name;
    button.classList.toggle("on", on);
    if (on) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  $(".settings-content").scrollTop = 0;
  if (name === "runtime") refreshRuntime();
}
function clearSettingsSecrets() {
  [
    "oldPass",
    "newPass",
    "newPass2",
    "obForwardToken",
    "obReverseToken",
  ].forEach((id) => {
    const input = $("#" + id);
    input.value = "";
    input.type = "password";
    const wrap = input.closest(".pwdwrap");
    wrap?.classList.remove("reveal");
    const button = wrap?.querySelector(".eye-btn");
    button?.setAttribute("aria-label", "显示密码");
    button?.setAttribute("aria-pressed", "false");
  });
}
async function openSettings(section = "appearance") {
  settingsPrevious = document.activeElement;
  settingsVisible = true;
  $("#settingsView").hidden = false;
  $("#workspace").hidden = true;
  $("#loginView").hidden = true;
  activateNav("setBtn");
  setSettingsTab(typeof section === "string" ? section : "appearance");
  clearSettingsSecrets();
  $("#setAddr").textContent = location.origin + BASE;
  $("#setMsg").textContent = "";
  $("#obMsg").textContent = "";
  $("#webPortMsg").textContent = "";
  $(".settings-content").focus({ preventScroll: true });
  await Promise.all([loadPort(), loadOnebot(), loadCredentialInfo()]);
}
function closeSettings() {
  if (!settingsVisible) return;
  settingsVisible = false;
  $("#settingsView").hidden = true;
  $("#workspace").hidden = loginVisible;
  $("#loginView").hidden = !loginVisible;
  activateNav("navMessages");
  clearSettingsSecrets();
  $("#setInit").textContent = "初始密码由服务端保管";
  $("#setConsole").textContent = "初始密码由服务端保管";
  if (settingsPrevious?.isConnected && settingsPrevious.getClientRects().length)
    settingsPrevious.focus({ preventScroll: true });
}
function setSay(text, kind = "") {
  const el = $("#setMsg");
  el.textContent = text || "";
  el.className = "setMsg " + kind;
  if (text && kind) toast(text, kind);
}
function setObSay(text, kind = "") {
  const el = $("#obMsg");
  el.textContent = text || "";
  el.className = "setMsg " + kind;
}
async function loadCredentialInfo() {
  const info = await qqApi("info", {}, "GET");
  const initial = info.initialPassword || {},
    consoleInfo = info.consolePassword || {};
  $("#setInitRow").hidden = false;
  $("#setInit").textContent = info.ok
    ? initial.exists
      ? "初始密码仍可查看；更改密码后会自动删除。"
      : initial.changed
        ? "已修改密码，初始密码不再保留。"
        : "暂无初始密码记录。"
    : "暂时无法读取，请重新打开设置。";
  $("#setInitBar").hidden = !initial.exists;
  $("#setConsoleRow").hidden = !consoleInfo.exists;
  $("#setConsole").textContent = "更改控制台密码后，此凭据将不再保留。";
  $("#setConsoleBar").hidden = false;
}
async function showCredential(action, target, bar) {
  const result = await qqApi(action, {}, "GET");
  if (result.ok) {
    $(target).textContent = result.password || "";
    $(target).classList.add("revealed-secret");
    $(bar).hidden = true;
  } else toast(friendly(result.error), "err");
}
function obStatus(config) {
  const protocol =
    { onebot11: "OneBot 11", onebot12: "OneBot 12", satori: "Satori" }[
      config.protocol
    ] || "OneBot 11";
  const reverse = config.mode === "reverse",
    ws = config.transport ? config.transport === "ws" : reverse;
  const secure = reverse
    ? config.reverseTls
    : /^(https|wss):/i.test(config.forwardUrl);
  const label =
    protocol +
    " · " +
    (reverse ? "反向" : "正向") +
    (ws ? " WS" : " HTTP") +
    (secure ? "S" : "");
  const state = ws
    ? config.connected
      ? "已连接"
      : reverse && !config.listening
        ? "未监听"
        : "等待连接"
    : reverse
      ? config.listening
        ? "正在监听"
        : "未监听"
      : "按需请求";
  return {
    label,
    state: config.lastError ? friendly(config.lastError) : state,
    good:
      !config.lastError &&
      (ws ? config.connected : !reverse || config.listening),
  };
}
function applyObMode() {
  const protocol = $("#obProtocol").value,
    reverse = $("#obMode").value === "reverse",
    satori = protocol === "satori";
  const transport = $("#obTransport");
  transport.querySelector("[value=ws]").disabled = satori && reverse;
  if (satori && reverse) transport.value = "http";
  const ws = transport.value === "ws",
    tls = $("#obReverseTls").checked;
  $("#obIdentity").hidden = protocol === "onebot11";
  $("#obSelfId").placeholder = satori ? "留空自动发现" : "";
  $("#obForwardRow").hidden = reverse && ws;
  $("#obReverseRow").hidden = !reverse;
  $("#obServerCerts").hidden = !tls;
  $("#obTlsLabel").textContent = "启用 TLS（" + (ws ? "WSS" : "HTTPS") + "）";
  $("#obReverseLabel").textContent =
    !ws && protocol === "onebot11"
      ? "上报签名密钥（HMAC-SHA1）"
      : "接收令牌（Bearer Token）";
  $("#obHint").textContent =
    (reverse
      ? ws
        ? "由上游连接工作台，收发消息共用此连接。"
        : "通过 HTTP 接口调用动作，另开监听地址接收事件上报。" +
          (satori ? "Satori 反向连接仅支持 Webhook。" : "")
      : ws
        ? "工作台主动连接上游 WebSocket，接收实时事件。"
        : "工作台通过 HTTP 接口主动请求数据。") +
    (protocol === "onebot12"
      ? " OneBot 12 历史仅包含本地缓存的近期事件。"
      : "");
  const url = $("#obForwardUrl");
  url.placeholder =
    (ws ? "ws" : "http") + "://127.0.0.1:3000" + (satori ? "/v1" : "");
  $("#obForwardHint").textContent =
    (ws ? "使用 ws:// 或 wss://。" : "使用 http:// 或 https://。") +
    (satori
      ? "填写 /v1 基址" +
        (ws ? "，工作台自动追加 /events，动作使用同址 HTTP(S)。" : "。")
      : "");
  $("#obCaRow").hidden = !/^(https|wss):/i.test(url.value.trim());
  const endpoint =
    (ws ? "ws" : "http") +
    (tls ? "s" : "") +
    "://" +
    $("#obReverseAddr").value.trim() +
    ($("#obReversePath").value.trim() || "/");
  $("#obReverseHint").textContent =
    "在上游填写" +
    (ws ? "反向 WebSocket" : "事件上报") +
    "地址 " +
    endpoint +
    "。跨容器时请替换为上游可访问的主机名。";
}
function populateOnebot(config) {
  const reverse = config.mode === "reverse";
  $("#obProtocol").value = config.protocol || "onebot11";
  $("#obMode").value = reverse ? "reverse" : "forward";
  $("#obTransport").value = config.transport || (reverse ? "ws" : "http");
  const host = config.reverseHost || "127.0.0.1";
  $("#obReverseAddr").value =
    (host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host) +
    ":" +
    (config.reversePort || 3002);
  $("#obReverseTls").checked = !!config.reverseTls;
  for (const key of [
    "forwardUrl",
    "platform",
    "selfId",
    "reversePath",
    "tlsCert",
    "tlsKey",
    "tlsCa",
  ]) {
    $("#ob" + key[0].toUpperCase() + key.slice(1)).value =
      config[key] ?? ({ platform: "qq", reversePath: "/" }[key] || "");
  }
  for (const role of ["Forward", "Reverse"]) {
    const input = $("#ob" + role + "Token");
    input.value = "";
    input.type = "password";
    input.dispatchEvent(new Event("change"));
    input.placeholder = config[role.toLowerCase() + "TokenSet"]
      ? "已配置，留空保留"
      : "未配置";
  }
  const { label, state } = obStatus(config);
  $("#obState").textContent = "当前连接：" + label + " · " + state;
  applyObMode();
}
function lockOnebot(locked) {
  $("#obFields").disabled = locked;
  $("#obSave").disabled = locked;
}
async function loadOnebot() {
  lockOnebot(true);
  const result = await qqApi("onebot", {}, "GET");
  if (!result.ok) {
    $("#obState").textContent = "读取失败，请重新打开设置";
    return;
  }
  populateOnebot(result);
  lockOnebot(false);
}
async function saveOnebot() {
  const protocol = $("#obProtocol").value,
    mode = $("#obMode").value,
    transport = $("#obTransport").value;
  const body = { protocol, mode, transport };
  if (protocol !== "onebot11") {
    body.platform = $("#obPlatform").value.trim() || "qq";
    body.selfId = $("#obSelfId").value.trim();
  }
  if (mode === "forward" || transport === "http") {
    body.forwardUrl = $("#obForwardUrl").value.trim();
    const ws = transport === "ws";
    try {
      const url = new URL(body.forwardUrl);
      if (
        !(ws ? ["ws:", "wss:"] : ["http:", "https:"]).includes(url.protocol) ||
        url.username ||
        url.password ||
        url.hash
      )
        throw new Error();
      if (["wss:", "https:"].includes(url.protocol))
        body.tlsCa = $("#obTlsCa").value.trim();
    } catch {
      return setObSay(
        "请输入有效的 " +
          (ws ? "WS 或 WSS" : "HTTP 或 HTTPS") +
          " 地址，不含账号、密码或片段",
        "err",
      );
    }
    if ($("#obForwardToken").value)
      body.forwardToken = $("#obForwardToken").value;
  }
  if (mode === "reverse") {
    const address = $("#obReverseAddr")
      .value.trim()
      .match(/^(?:\[([^\]]+)\]|([^:\s/]+)):(\d{1,5})$/);
    if (!address || +address[3] < 1 || +address[3] > 65535)
      return setObSay(
        "请输入主机和 1–65535 之间的端口，例如 127.0.0.1:3002",
        "err",
      );
    body.reverseHost = address[1] || address[2];
    body.reversePort = +address[3];
    body.reversePath = $("#obReversePath").value.trim() || "/";
    if (!/^\/[^?#\s]*$/.test(body.reversePath))
      return setObSay("接收路径需以 / 开头，且不含空格、查询参数或片段", "err");
    body.reverseTls = $("#obReverseTls").checked;
    if (body.reverseTls) {
      body.tlsCert = $("#obTlsCert").value.trim();
      body.tlsKey = $("#obTlsKey").value.trim();
      if (!body.tlsCert || !body.tlsKey)
        return setObSay("请填写证书链和私钥的文件路径", "err");
    }
    if ($("#obReverseToken").value)
      body.reverseToken = $("#obReverseToken").value;
  }
  if (
    [body.tlsCa, body.tlsCert, body.tlsKey].some(
      (path) => path && !path.startsWith("/"),
    )
  )
    return setObSay("证书与私钥请使用容器内的绝对路径", "err");
  lockOnebot(true);
  setObSay("正在保存连接…");
  const result = await qqApi("onebot", body);
  lockOnebot(false);
  if (!result.ok) return setObSay(friendly(result.error), "err");
  populateOnebot(result);
  activeProtocol = protocol;
  setObSay("连接已保存", "ok");
  toast("消息连接已保存", "ok");
  loadCapabilities();
}
async function loadPort() {
  const result = await qqApi("port", {}, "GET");
  if (!result.ok) {
    $("#webPortNote").textContent = "暂时无法读取端口";
    return;
  }
  $("#webPort").value = String(result.port || "");
  $("#webPortNote").textContent =
    "当前监听端口 " +
    result.port +
    "。修改后需同步调整容器端口映射与反向代理。";
}
async function savePort() {
  const port = Number($("#webPort").value.trim()),
    message = $("#webPortMsg");
  message.className = "setMsg";
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    message.textContent = "请输入 1024–65535 之间的整数端口";
    message.classList.add("err");
    return;
  }
  if (
    !(await confirmAction(
      "切换端口可能中断当前连接；容器端口映射和反向代理需要同步修改。",
      "切换网页端口？",
    ))
  )
    return;
  $("#webPortSave").disabled = true;
  message.textContent = "正在保存…";
  const result = await qqApi("port", { port });
  $("#webPortSave").disabled = false;
  message.textContent = result.ok
    ? result.unchanged
      ? "端口没有变化"
      : "端口已切换为 " +
        result.port +
        "。" +
        (result.hint || "请同步调整映射后重新访问。")
    : friendly(result.error);
  message.className = "setMsg " + (result.ok ? "ok" : "err");
}
async function saveSettings() {
  const old = $("#oldPass").value,
    password = $("#newPass").value;
  if (!old) return setSay("请输入当前密码", "err");
  if (password.length < 6 || password.length > 128)
    return setSay("新密码需要为 6–128 位", "err");
  if (password !== $("#newPass2").value)
    return setSay("两次输入的新密码不一致", "err");
  if (
    !(await confirmAction(
      "修改后，其他设备的网页访问会话将失效，需要使用新密码重新登录。",
      "更新访问密码？",
    ))
  )
    return;
  $("#setSave").disabled = true;
  const result = await qqApi("passwd", { old, new: password });
  $("#setSave").disabled = false;
  if (result.ok) {
    clearSettingsSecrets();
    setSay("新密码已保存，其他设备需重新登录", "ok");
    $("#setInit").textContent = "已修改密码，初始密码不再保留。";
    $("#setInitBar").hidden = true;
  } else setSay(friendly(result.error), "err");
}
function runtimeCard(label, value, detail, good) {
  const card = document.createElement("div");
  card.className = "runtime-card";
  card.innerHTML =
    '<span></span><strong><i class="status-dot"></i><b></b></strong><small></small>';
  card.querySelector("span").textContent = label;
  card.querySelector("b").textContent = value;
  card.querySelector("small").textContent = detail || "";
  if (!good) {
    card.querySelector("strong").className = "warn";
    card.querySelector("i").style.background = "var(--warn)";
  }
  return card;
}
async function refreshRuntime() {
  const request = ++runtimeRequest,
    button = $("#runtimeRefresh");
  button.disabled = true;
  const [runtime, status] = await Promise.all([
    qqApi("runtime", {}, "GET"),
    qqApi("status", {}, "GET"),
  ]);
  if (request !== runtimeRequest) return;
  button.disabled = false;
  runtimeSnapshot = runtime;
  const cards = $("#runtimeCards");
  cards.replaceChildren();
  const qq = status.qq || {},
    onebot = runtime.onebot || status.onebot || {},
    web = runtime.web || {},
    connection = obStatus(onebot);
  cards.append(
    runtimeCard(
      "QQ 账号",
      qq.ready ? "已登录" : qq.reachable ? "等待登录" : "连接中",
      qq.uin ? "QQ " + qq.uin : qq.message || "等待 QQ 连接",
      qq.ready,
    ),
    runtimeCard(
      "消息连接",
      connection.state,
      connection.label,
      connection.good,
    ),
    runtimeCard(
      "网页服务",
      runtime.ok ? "运行中" : "状态未提供",
      web.uptimeSeconds != null
        ? "已运行 " + Math.floor(web.uptimeSeconds / 60) + " 分钟"
        : "当前网页已连接",
      !!runtime.ok,
    ),
  );
  const facts = $("#runtimeFacts");
  facts.replaceChildren();
  addFact(
    facts,
    "NeroNet",
    runtime.version || runtime.neronet?.version || "未提供",
  );
  addFact(facts, "QQ 版本", runtime.qq?.version || "未提供");
  addFact(
    facts,
    "运行平台",
    [runtime.platform, runtime.arch].filter(Boolean).join(" / ") || "未提供",
  );
  addFact(facts, "网页端口", web.port || status.port);
  addFact(
    facts,
    "网页服务内存",
    formatBytes(web.memoryBytes?.rss || web.memoryBytes),
  );
  addFact(
    facts,
    "QQ 安装状态",
    runtime.qq?.bootstrap?.status ||
      (runtime.qq?.installed ? "已安装" : "未提供"),
  );
  if (runtime.qq?.bootstrap?.durationMs != null)
    addFact(facts, "最近安装耗时", runtime.qq.bootstrap.durationMs + " ms");
  addFact(facts, "实时消息", eventSource ? "连接事件推送" : "可见页面自动刷新");
  $("#runtimeMessage").textContent = runtime.ok
    ? ""
    : "此服务暂未提供完整运行信息，基础聊天可继续使用。";
  $("#runtimeAt").textContent =
    "状态更新于 " + new Date().toLocaleString("zh-CN");
  const capabilityList = $("#capabilityList");
  capabilityList.replaceChildren();
  for (const [action, label] of [
    ["get_group_msg_history", "历史翻页"],
    ["send_group_msg", "群聊发送"],
    ["send_private_msg", "私聊发送"],
    ["get_image", "图片资源"],
    ["get_file", "文件下载"],
    ["get_record", "语音播放"],
    ["get_forward_msg", "合并转发"],
    ["delete_msg", "消息撤回"],
    ["get_group_member_list", "群成员"],
    ["mark_msg_as_read", "标记已读"],
  ]) {
    const tag = document.createElement("span");
    tag.className = can(action) ? "supported" : "";
    tag.textContent = label + (can(action) ? " · 可用" : " · 未提供");
    capabilityList.append(tag);
  }
}
function resizeViewport() {
  root.style.setProperty(
    "--app-height",
    (window.visualViewport
      ? Math.round(window.visualViewport.height)
      : innerHeight) + "px",
  );
}
function bindApp() {
  initEyes();
  applyTheme(themePreset, false);
  setCompact(preference("qq-compact", "false") === "true");
  $("#themeBtn").onclick = () =>
    applyTheme(THEMES[themePreset]?.pair || "light", true);
  document
    .querySelectorAll("[data-theme-choice]")
    .forEach(
      (button) =>
        (button.onclick = () => applyTheme(button.dataset.themeChoice, true)),
    );
  window.addEventListener("storage", (event) => {
    if (
      event.key === "qq-theme" ||
      event.key === "qq-theme-choice" ||
      event.key === null
    )
      applyTheme(initialThemePreset());
  });
  $("#compactMessages").onchange = (event) => setCompact(event.target.checked);
  $("#confirmAccept").onclick = () => settleConfirm(true);
  $("#confirmCancel").onclick = () => settleConfirm(false);
  $("#confirmModal").onclick = (event) => {
    if (event.target.id === "confirmModal") settleConfirm(false);
  };
  document.addEventListener(
    "keydown",
    (event) => {
      const top = layers.at(-1);
      if (top) {
        if (typeof capOpen !== "undefined" && capOpen) return;
        if (event.key === "Escape") {
          event.preventDefault();
          top.close();
          return;
        }
        if (event.key === "Tab") {
          const items = focusable(top.el);
          if (!items.length) {
            event.preventDefault();
            return;
          }
          if (
            event.shiftKey &&
            (document.activeElement === items[0] ||
              !top.el.contains(document.activeElement))
          ) {
            event.preventDefault();
            items.at(-1).focus();
          } else if (
            !event.shiftKey &&
            (document.activeElement === items.at(-1) ||
              !top.el.contains(document.activeElement))
          ) {
            event.preventDefault();
            items[0].focus();
          }
        }
        return;
      }
      if (event.key === "Escape") {
        if (!$("#details").hidden) {
          $("#details").hidden = true;
          $("#detailsBtn").setAttribute("aria-expanded", "false");
          $("#detailsBtn").focus();
        } else if (settingsVisible) closeSettings();
      }
      if (
        event.key === "/" &&
        !/INPUT|TEXTAREA|SELECT/.test(event.target.tagName) &&
        !loginVisible &&
        !settingsVisible
      ) {
        event.preventDefault();
        document.body.classList.remove("mobile-chat");
        $("#search").focus();
      }
    },
    true,
  );
  $("#navMessages").onclick = () => {
    if (settingsVisible) closeSettings();
    activateNav("navMessages");
    $("#listTitle").textContent = "消息";
    if (mobile.matches) document.body.classList.remove("mobile-chat");
  };
  $("#navContacts").onclick = () => {
    if (settingsVisible) closeSettings();
    if (loginVisible) {
      toast("连接 QQ 后即可浏览通讯录");
      return;
    }
    activateNav("navContacts");
    $("#listTitle").textContent = "通讯录";
    document.body.classList.remove("mobile-chat");
    setTab("friend");
  };
  $("#setBtn").onclick = () => openSettings();
  $("#setClose").onclick = closeSettings;
  document
    .querySelectorAll("[data-settings]")
    .forEach(
      (button) =>
        (button.onclick = () => setSettingsTab(button.dataset.settings)),
    );
  document
    .querySelectorAll("[data-tab]")
    .forEach((button) => (button.onclick = () => setTab(button.dataset.tab)));
  $("#search").oninput = renderList;
  $("#reload").onclick = async () => {
    $("#reload").disabled = true;
    try {
      await loadMe(2);
      await loadCapabilities();
    } finally {
      $("#reload").disabled = false;
    }
  };
  $("#back").onclick = () => {
    document.body.classList.remove("mobile-chat");
    $("#search").focus({ preventScroll: true });
  };
  $("#chatRefresh").onclick = loadHistory;
  $("#loadOlder").onclick = loadOlder;
  $("#detailsBtn").onclick = () => {
    if ($("#details").hidden) openDetails();
    else {
      $("#details").hidden = true;
      $("#detailsBtn").setAttribute("aria-expanded", "false");
    }
  };
  $("#closeDetails").onclick = () => {
    $("#details").hidden = true;
    $("#detailsBtn").setAttribute("aria-expanded", "false");
    $("#detailsBtn").focus();
  };
  $("#markRead").onclick = markRead;
  $("#send").onclick = send;
  $("#input").oninput = () => {
    const input = $("#input");
    input.style.height = "auto";
    input.style.height = Math.min(150, input.scrollHeight) + "px";
    syncSend();
  };
  $("#input").onkeydown = (event) => {
    if (
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey) &&
      !event.isComposing
    ) {
      event.preventDefault();
      send();
    }
  };
  $("#attachBtn").onclick = () => $("#imageInput").click();
  $("#imageInput").onchange = (event) =>
    selectImage(event.target.files[0]).catch(() =>
      toast("图片读取失败，请重试", "err"),
    );
  $("#removeAttachment").onclick = removeImage;
  $("#cancelReply").onclick = () => {
    draftReply = null;
    $("#replyPreview").hidden = true;
  };
  $("#obFields").oninput = () => {
    setObSay("");
    applyObMode();
  };
  $("#obSave").onclick = saveOnebot;
  $("#webPortSave").onclick = savePort;
  $("#setSave").onclick = saveSettings;
  $("#setInitShow").onclick = () =>
    showCredential("initial", "#setInit", "#setInitBar");
  $("#setConsoleShow").onclick = () =>
    showCredential("console-initial", "#setConsole", "#setConsoleBar");
  $("#runtimeRefresh").onclick = refreshRuntime;
  document.querySelectorAll('[role="tablist"]').forEach(
    (list) =>
      (list.onkeydown = (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        const tabs = [...list.querySelectorAll('[role="tab"]')],
          index = tabs.indexOf(document.activeElement),
          next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : (index +
                    (event.key === "ArrowRight" ? 1 : -1) +
                    tabs.length) %
                  tabs.length;
        tabs[next].click();
        tabs[next].focus();
      }),
  );
  window.visualViewport?.addEventListener("resize", resizeViewport);
  window.addEventListener("resize", resizeViewport);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && current && !settingsVisible && !loginVisible) {
      loadHistory();
      startChatPolling();
    }
  });
  resizeViewport();
  setTab("group");
}
bindApp();
window.addEventListener("DOMContentLoaded", () => {
  $("#refreshShot").onclick = () =>
    typeof requestFreshQr === "function" ? requestFreshQr() : loadQr(true);
  loadCapabilities();
  loadMe(3);
  initQQInstall();
});
