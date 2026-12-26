/* QQ authentication flow retained from the existing client. Layout and app state are owned by app.js. */
/* 登录成功后：等到能读到自己的账号信息，再打开聊天界面 */
let enterTimer = null;
function busy(on, text) {
  $("#busy").hidden = !on;
  if (text) $("#busyText").textContent = text;
  document.body.style.overflow = on ? "hidden" : "";
}

let identityRequest = 0,
  identityController = null;
function beginIdentityRequest() {
  identityController?.abort();
  const controller = new AbortController();
  identityController = controller;
  return { request: ++identityRequest, controller };
}
function identityCurrent(request) {
  return request === identityRequest;
}
async function fetchMe(signal) {
  const r = await api("get_login_info", {}, { signal });
  if (r && r.status === "ok" && r.data) return r.data;
  return null;
}

function showMain(data) {
  me = data;
  setMe(me.nickname || String(me.user_id), "已登录 · QQ " + me.user_id, true);
  busy(false);
  showLogin(false);
  loadConvos();
  refreshRuntime();
}

async function enterMain() {
  const { request, controller } = beginIdentityRequest();
  busy(true, "登录成功，正在打开你的聊天…");
  for (let i = 0; i < 30; i++) {
    const data = await fetchMe(controller.signal);
    if (!identityCurrent(request)) return;
    if (data) {
      showMain(data);
      return;
    }
    await sleep(800);
    if (!identityCurrent(request)) return;
  }
  if (!identityCurrent(request)) return;
  busy(false);
  showLogin(true);
  setPwdState("登录成功，但账号信息读取较慢，请点「刷新」。", "warn");
  setMe("QQ 消息", "已登录，等待读取账号信息…", false);
}

/* 页面打开时判断要不要显示登录框。
   统一走 /qq/status：一次请求、2.5 秒短超时，拿的是登录代理自己记的登录事件，
   不会再因为转发接口慢/刚启动而把「已登录」误判成「未登录」。 */
async function loadMe(attempts = 5) {
  const { request, controller } = beginIdentityRequest();
  let st = null;
  for (let i = 0; i < 3; i++) {
    const s = await qqApi("status", {}, "GET", { signal: controller.signal });
    if (!identityCurrent(request)) return false;
    if (s && s.ok && s.qq) {
      st = s.qq;
      break;
    }
    if (i < 2) await sleep(600);
  }
  if (!identityCurrent(request)) return false;
  if (!st || !st.reachable) {
    me = null;
    setMe("QQ 消息", "正在连接 QQ…", false);
    showLogin(true);
    setPwdState(
      "暂时连不上 QQ（" +
        ((st && st.message) || "服务启动中") +
        "），稍后点「刷新」重试。",
      "warn",
    );
    return false;
  }
  if (!st.ready) {
    me = null;
    setMe("QQ 消息", "未登录", false);
    showLogin(true);
    return false;
  }
  busy(true, "正在打开你的聊天…");
  for (let i = 0; i < attempts; i++) {
    const data = await fetchMe(controller.signal);
    if (!identityCurrent(request)) return false;
    if (data) {
      showMain(data);
      return true;
    }
    if (i + 1 < attempts) await sleep(1000);
  }
  if (!identityCurrent(request)) return false;
  busy(false);
  me = null;
  setMe("QQ 消息", "已登录，等待读取账号信息…", false);
  showLogin(true);
  return false;
}

/* ---------- 二维码绘制 ----------
   服务端只给 0/1 方块表，这里画成 DOM 方块（同时产出一张 PNG 便于长按保存） */
const qrCard = $("#qrCard"),
  qrGrid = $("#qr"),
  qrImg = $("#qrImg"),
  shotState = $("#shotState");
const QUIET = 4; // 静区：标准 4 模块，由码面底色提供（两个主题一致）
const QR_PAD = 16; // 与 .qrCard 的 padding 一致，算码面尺寸时扣掉
// 288-32=256，256/49≈5.2 → 模块固定 5px（1x/2x/3x 都是），码面 245px
let qrRows = null;

// 卡片内容区宽度：码面就按这个尺寸铺满，码面与卡片框之间只剩 padding，
// 不会再出现「框里空一大圈、码只有一小块」的不匹配
function qrAvail(card) {
  const w = ((card && card.clientWidth) || 0) - QR_PAD * 2;
  return Math.max(120, Math.floor(w));
}

// 码面按主题重绘，透明外框和静区尺寸保持不变。
function qrCssVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement)
      .getPropertyValue(name)
      .trim();
    return v || fallback;
  } catch (e) {
    return fallback;
  }
}
function qrInk() {
  return qrCssVar("--qr-ink", "#0f1216");
}
function qrBg() {
  return qrCssVar("--panel", "#f8f7f2");
}

// 内核给的矩阵自带静区（当前 4 个模块），再补一圈就成了「码小框大」。
// 先把四周全空的行列裁掉，只留纯码面，再统一按标准静区画。
function normRows(rows) {
  if (!rows || !rows.length) return rows;
  const blank = (v) => {
    for (let i = 0; i < v.length; i++) if (v[i] === "1") return false;
    return true;
  };
  let t = 0,
    b = rows.length - 1,
    l = 0,
    r = rows[0].length - 1;
  while (t < b && blank(rows[t])) t++;
  while (b > t && blank(rows[b])) b--;
  const colBlank = (c) => {
    for (let i = t; i <= b; i++) if (rows[i][c] === "1") return false;
    return true;
  };
  while (l < r && colBlank(l)) l++;
  while (r > l && colBlank(r)) r--;
  const out = rows.slice(t, b + 1).map((v) => v.slice(l, r + 1));
  return out.length >= 21 ? out : rows; // 裁过头就放弃裁剪
}

// 码面铺满卡片内容区；模块尺寸可以是小数，但每个模块的边界都对齐到设备像素，
// 所以既能填满框内区域，边缘也不会出现忽粗忽细的毛边
function paintImgTo(rows, card, img) {
  try {
    const src = normRows(rows) || rows;
    const n = src.length,
      total = n + QUIET * 2;
    const avail = qrAvail(card);
    const dpr = Math.min(
      3,
      Math.max(1, Math.round(window.devicePixelRatio || 1)),
    );
    // 一个模块固定整数个设备像素：不出半像素毛边，模块也不会忽粗忽细
    const cell = Math.max(1, Math.floor((avail * dpr) / total));
    const side = cell * total;
    const cv = document.createElement("canvas");
    cv.width = cv.height = side;
    const g = cv.getContext("2d");
    // 底色跟页面面板走，长按保存的 PNG 也保持同样的底色
    g.fillStyle = qrBg();
    g.fillRect(0, 0, side, side);
    g.fillStyle = qrInk();
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (src[r][c] !== "1") continue;
        g.fillRect((c + QUIET) * cell, (r + QUIET) * cell, cell, cell);
      }
    }
    const url = cv.toDataURL("image/png");
    if (!url || url.length < 200) return false;
    const css = side / dpr;
    img.src = url;
    img.style.width = css + "px";
    img.style.height = css + "px";
    img.classList.add("on");
    return true;
  } catch (e) {
    return false;
  }
}
function paintImg(rows) {
  return paintImgTo(rows, qrCard, qrImg);
}

// DOM 方块版（取不出位图时的退路）：用 1fr 均分，同样铺满卡片内容区
function paintGridTo(rows, card, grid) {
  const src = normRows(rows) || rows;
  const n = src.length,
    total = n + QUIET * 2;
  const px = qrAvail(card);
  grid.style.width = px + "px";
  grid.style.height = px + "px";
  grid.style.gridTemplateColumns = `repeat(${total}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${total}, 1fr)`;
  const frag = document.createDocumentFragment();
  for (let r = 0; r < total; r++) {
    for (let c = 0; c < total; c++) {
      const el = document.createElement("i");
      const mr = r - QUIET,
        mc = c - QUIET;
      const dark =
        mr >= 0 && mc >= 0 && mr < n && mc < n && src[mr][mc] === "1";
      if (dark) el.style.background = qrInk();
      frag.appendChild(el);
    }
  }
  grid.replaceChildren(frag);
}
function paintGrid(rows) {
  paintGridTo(rows, qrCard, qrGrid);
}

let qrRelayoutRaf = 0;
function relayoutQr() {
  if (!qrRows) return;
  cancelAnimationFrame(qrRelayoutRaf);
  qrRelayoutRaf = requestAnimationFrame(() => {
    if (!qrRows) return;
    // 容器尺寸变了，位图版也要按新宽度重画，否则会留一圈对不齐的边
    if (qrImg.classList.contains("on")) {
      if (paintImg(qrRows)) {
        qrGrid.replaceChildren();
        qrGrid.classList.remove("on");
        return;
      }
    }
    paintGrid(qrRows);
    qrGrid.classList.add("on");
    qrImg.classList.remove("on");
  });
}
if (window.ResizeObserver && qrCard)
  new ResizeObserver(relayoutQr).observe(qrCard);
if (window.ResizeObserver && $("#vQrCard")) {
  new ResizeObserver(() => {
    if (vRows) paintVerify(vRows);
  }).observe($("#vQrCard"));
}
window.addEventListener("orientationchange", relayoutQr);

function paintQr(j) {
  if (j && j.state === "ok" && j.rows && j.rows.length) {
    qrRows = j.rows;
    const asImg = paintImg(j.rows);
    if (asImg) {
      qrGrid.replaceChildren();
      qrGrid.classList.remove("on");
    } else {
      qrImg.classList.remove("on");
      qrImg.removeAttribute("src");
      paintGrid(j.rows);
      qrGrid.classList.add("on");
    }
    qrCard.classList.remove("blank");
    shotState.textContent = asImg
      ? "手机 QQ 扫码登录（长按可保存）"
      : "手机 QQ 扫码登录";
    shotState.className = "state ok";
    return true;
  }
  qrRows = null;
  qrGrid.replaceChildren();
  qrGrid.classList.remove("on");
  qrImg.classList.remove("on");
  qrImg.removeAttribute("src");
  qrCard.classList.add("blank");
  if (j && j.state === "stopped") {
    $("#qrPh").textContent = "QQ 已退出\n请检查容器日志";
    shotState.textContent = j.message;
    shotState.className = "state err";
  } else if (j && j.state === "bad") {
    $("#qrPh").textContent = "二维码没生成好\n请重新获取";
    shotState.textContent = "生成失败，请重新获取";
    shotState.className = "state err";
  } else if (j && j.state === "expired") {
    $("#qrPh").textContent = "二维码已过期\n点下方按钮换一张";
    shotState.textContent = "已过期，请换一张";
    shotState.className = "state warn";
  } else {
    $("#qrPh").textContent = "点下方「获取二维码」";
    shotState.textContent = "";
    shotState.className = "state";
  }
  return false;
}

let autoLoginPending = false,
  autoLoginWatch = null,
  clearAutoLoginBusy = false;
function updateAutoLoginHint() {
  const button = $("#clearAutoLogin");
  if (button) button.hidden = !autoLoginPending;
  if (autoLoginPending && curPage === "qr" && !qrRows) {
    $("#qrPh").textContent = "检测到自动登录记录\n正在自动登录 QQ";
    setState(
      "#shotState",
      "QQ 本机已有登录记录，正在自动登录；需要扫码请点「清除记录并扫码」。",
      "warn",
    );
  }
}
function stopLoginStatusWatch() {
  if (autoLoginWatch) {
    clearInterval(autoLoginWatch);
    autoLoginWatch = null;
  }
}
function startLoginStatusWatch() {
  stopLoginStatusWatch();
  autoLoginWatch = setInterval(async () => {
    if (!loginVisible) return;
    const s = await qqApi("status", {}, "GET", { cache: "no-store" });
    if (!loginVisible) return;
    const q = s && s.ok && s.qq && s.qq.reachable ? s.qq : null;
    if (!q) return;
    const pending = !!q.autoLoginPending;
    if (pending !== autoLoginPending) {
      autoLoginPending = pending;
      updateAutoLoginHint();
    }
    if (pending && !qrRows) {
      stopQrWait();
      updateAutoLoginHint();
    }
    if (q.ready) {
      stopLoginStatusWatch();
      loginOk();
    }
  }, 2500);
}
async function clearAutoLoginAndScan() {
  if (clearAutoLoginBusy) return;
  if (
    !(await confirmAction(
      "会清除本机保存的登录记录并重启 QQ，然后重新显示扫码登录二维码。自动登录将不再保留。",
      "清除记录并扫码？",
    ))
  )
    return;
  clearAutoLoginBusy = true;
  const button = $("#clearAutoLogin");
  if (button) {
    button.disabled = true;
    button.textContent = "正在清除…";
  }
  try {
    const r = await qqApi("auto-login/clear", {}, "POST");
    if (!r || !r.ok) {
      setState(
        "#shotState",
        "清除登录记录失败：" + friendly(r && r.error),
        "err",
      );
      return;
    }
    setState("#shotState", "已清除本机登录记录，QQ 正在重启，请稍候…", "warn");
    const deadline = Date.now() + 120000;
    let ready = false;
    while (Date.now() < deadline) {
      await sleep(1500);
      const s = await qqApi("status", {}, "GET", { cache: "no-store" });
      const q = s && s.ok && s.qq && s.qq.reachable ? s.qq : null;
      if (!q) continue;
      if (q.ready) {
        loginOk();
        return;
      }
      if (!q.autoLoginPending) {
        ready = true;
        break;
      }
    }
    autoLoginPending = false;
    updateAutoLoginHint();
    if (!ready) {
      setState(
        "#shotState",
        "QQ 重启时间较长，可稍后再点「换一张二维码」重试。",
        "warn",
      );
      return;
    }
    await loadQr(true);
  } finally {
    clearAutoLoginBusy = false;
    if (button) {
      button.disabled = false;
      button.textContent = "清除记录并扫码";
    }
  }
}
async function requestFreshQr() {
  const s = await qqApi("status", {}, "GET", { cache: "no-store" });
  const pending = !!(s && s.ok && s.qq && s.qq.autoLoginPending);
  if (pending || autoLoginPending) return clearAutoLoginAndScan();
  return loadQr(true);
}
async function loadQr(fresh) {
  const request = ++qrRequest;
  qrController?.abort();
  const controller = new AbortController();
  qrController = controller;
  const btn = $("#refreshShot");
  const restore = btnBusy(btn, "正在获取…");
  setState("#shotState", "", "");
  try {
    for (let i = 0; i < 21; i++) {
      const r = await fetch(
        BASE + "qr.json" + (fresh ? "?fresh=1&t=" : "?t=") + Date.now(),
        { cache: "no-store", signal: controller.signal },
      );
      const j = await r.json();
      if (request !== qrRequest) return;
      if (j && j.autoLoginPending) {
        autoLoginPending = true;
        qrRows = null;
        qrLoaded = true;
        $("#qrPh").textContent = "检测到自动登录记录\n正在自动登录 QQ";
        setState(
          "#shotState",
          j.message ||
            "QQ 本机已有登录记录，正在自动登录；需要扫码请点「清除记录并扫码」。",
          "warn",
        );
        updateAutoLoginHint();
        return;
      }
      if (paintQr(j)) {
        qrLoaded = true;
        qrBase = shotState.textContent;
        startQrWait(j.left);
        return;
      }
      // 内核刚启动时接入 QQ 要十几秒，服务端先回「在申请」，这里小步重试
      if (!j || (j.state !== "pending" && j.state !== "none") || i === 20) {
        qrLoaded = true;
        return;
      }
      $("#qrPh").textContent = "正在申请二维码\n请稍等";
      setState("#shotState", j.message || "正在向 QQ 申请二维码，请稍候…");
      await sleep(1500);
      fresh = false;
    }
  } catch (e) {
    if (request === qrRequest)
      setState("#shotState", "网络不太顺畅，请稍后重试", "err");
  } finally {
    if (request === qrRequest) {
      qrController = null;
      restore();
    }
  }
}

/* 二维码等待：剩余秒数显示 + 过期自动换码 + 扫码成功自动进入（与 NapCat 的扫码体验一致） */
let qrWait = null,
  qrTick = null,
  qrDeadline = 0,
  qrBase = "",
  qrAutoReload = 0,
  qrRequest = 0,
  qrController = null;
function stopQrWait() {
  if (qrWait) {
    clearInterval(qrWait);
    qrWait = null;
  }
  if (qrTick) {
    clearInterval(qrTick);
    qrTick = null;
  }
}
function qrCountdown() {
  const left = Math.max(0, Math.round((qrDeadline - Date.now()) / 1000));
  if (left > 0) {
    shotState.className = "state ok";
    shotState.textContent = qrBase + " · 剩余 " + left + " 秒";
    return;
  }
  stopQrWait();
  shotState.className = "state warn";
  shotState.textContent = "二维码已过期，正在换一张…";
  if (Date.now() - qrAutoReload > 3000) {
    qrAutoReload = Date.now();
    loadQr(true);
  }
}
function startQrWait(seconds) {
  stopQrWait();
  qrDeadline = Date.now() + Math.max(15, Number(seconds) || 120) * 1000;
  qrTick = setInterval(qrCountdown, 1000);
  qrWait = setInterval(async () => {
    const s = await qqApi("status", {});
    if (s && s.ok && s.qq && s.qq.ready) {
      stopQrWait();
      loginOk();
    }
  }, 2500);
}

function showLogin(on) {
  loginVisible = on;
  document.body.classList.toggle("is-login", on);
  $("#main").classList.toggle("login", on);
  $("#loginView").classList.toggle("on", on);
  $("#loginView").hidden = !on;
  $("#workspace").hidden = on || settingsVisible;
  $("#setBtn").hidden = false;
  if (on) {
    stopChatPolling();
    setPage(curPage || "qr");
    startLoginStatusWatch();
  } else {
    stopLoginStatusWatch();
  }
}

/* ---------- 密码：只在本地算摘要，明文不出浏览器 ---------- */
function md5hex(str) {
  const rl = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const k = new Int32Array(64);
  for (let i = 0; i < 64; i++)
    k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  const bytes = new TextEncoder().encode(str);
  const len = bytes.length;
  const words = ((len + 8) >> 6) + 1;
  const buf = new Int32Array(words * 16);
  for (let i = 0; i < len; i++) buf[i >> 2] |= bytes[i] << ((i % 4) * 8);
  buf[len >> 2] |= 0x80 << ((len % 4) * 8);
  buf[words * 16 - 2] = len * 8;
  let h0 = 0x67452301,
    h1 = 0xefcdab89,
    h2 = 0x98badcfe,
    h3 = 0x10325476;
  for (let w = 0; w < words; w++) {
    const m = buf.subarray(w * 16, w * 16 + 16);
    let a = h0,
      b = h1,
      c = h2,
      d = h3;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const t = d;
      d = c;
      c = b;
      const s = rl[(i >> 4) * 4 + (i % 4)];
      const x = (a + f + k[i] + m[g]) | 0;
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
      a = t;
    }
    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
  }
  const hex = (n) =>
    [0, 8, 16, 24]
      .map((s) => ((n >>> s) & 255).toString(16).padStart(2, "0"))
      .join("");
  return hex(h0) + hex(h1) + hex(h2) + hex(h3);
}

/* ---------- 登录页三个标签 ---------- */
const LPAGES = ["qr", "pwd", "quick"];
let curPage = "qr";

function setPage(page) {
  if (!LPAGES.includes(page)) page = "qr";
  curPage = page;
  for (const p of LPAGES) {
    const sec = $("#page" + p.charAt(0).toUpperCase() + p.slice(1));
    if (sec) sec.classList.toggle("on", p === page);
  }
  document.querySelectorAll(".ltabs button").forEach((b) => {
    const active = b.dataset.page === page;
    b.classList.toggle("on", active);
    b.setAttribute("aria-selected", String(active));
    b.tabIndex = active ? 0 : -1;
  });
  if (page === "qr" && !qrLoaded) loadQr(false);
  if (page === "quick") loadQuick(false);
}
document.querySelectorAll(".ltabs button").forEach((b) => {
  b.onclick = () => setPage(b.dataset.page);
});

/* ---------- 三种登录方式共用的交互 ----------
 * 状态行统一走 setState(选择器|元素, 文案, 级别)，按钮忙态统一走 btnBusy(按钮, 文案)。
 * 扫码 / 账号密码 / 一键登录因此共用同一套措辞、同一套加载与成功/失败表达。 */
function setState(sel, text, kind) {
  const el = typeof sel === "string" ? $(sel) : sel;
  if (!el) return;
  el.textContent = text || "";
  el.className = "state" + (kind ? " " + kind : "");
}
function btnBusy(btn, text) {
  if (!btn) return function () {};
  const old = btn.textContent;
  btn.disabled = true;
  if (text) btn.textContent = text;
  return function () {
    btn.disabled = false;
    btn.textContent = old;
  };
}
function setPwdState(t, kind) {
  setState("#pwdState", t, kind);
}

const NEED_VERIFY = new Set(["140022010", "140022011", "140022013"]);
const LOGIN_TEXT = {
  0: "登录成功",
  140022008: "需要安全验证",
  140022010: "新设备，请扫码确认",
  140022011: "新设备，请扫码确认",
  140022012: "确认已过期，请重新登录",
  140022013: "新设备，请扫码确认",
  140022015: "登录已失效，请重新登录",
};

function applyLoginState(st, sel) {
  if (!st) return;
  if (st.loggedIn) {
    loginOk();
    return;
  }
  const box = sel || "#pwdState";
  if (NEED_VERIFY.has(String(st.loginCode))) {
    setState(box, LOGIN_TEXT[st.loginCode], "warn");
    return;
  }
  if (st.loginCode)
    setState(
      box,
      LOGIN_TEXT[st.loginCode] ||
        "登录没成功，请再试一次（" + st.loginCode + "）",
      "err",
    );
}

/* ---------- 手机确认这次登录 ---------- */
let vpoll = null;
function stopVPoll() {
  if (vpoll) {
    clearInterval(vpoll);
    vpoll = null;
  }
}
function vStatus(t, kind) {
  setState("#verifyState", t, kind);
}
function verifyShow(on) {
  $("#vModal").hidden = !on;
  if (on) openLayer($("#vModal"), () => $("#vClose").click());
  else closeLayer($("#vModal"));
  if (on) {
    // 锁滚动时补上滚动条宽度，否则页面会横向跳一下（看起来就像「闪了一下」）
    const sw = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    document.body.style.paddingRight = sw > 0 ? sw + "px" : "";
  } else {
    document.body.style.overflow = "";
    document.body.style.paddingRight = "";
  }
  // 弹窗重新打开时按当前尺寸重画一次：关着的时候量不到宽度，画出来会偏小
  if (on && vRows) paintVerify(vRows);
}
$("#vClose").onclick = () => {
  stopVPoll();
  verifyShow(false);
  setPwdState("已关闭确认窗口，可重新点「登录」", "warn");
};
$("#vModal").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) $("#vClose").click();
});

let lastUin = "",
  lastMd5 = "";

/* 把二维码画进弹窗 */
let vRows = null,
  vPx = 0;
function paintVerify(rows, force) {
  const grid = $("#vQr"),
    card = $("#vQrCard"),
    ph = $("#vQrPh"),
    img = $("#vQrImg");
  const has = !!(rows && rows.length);
  const px = has ? qrAvail(card) : 0;
  // 同一张码、同样的宽度就不用重画：避免尺寸观察者与绘制互相触发
  if (!force && has && rows === vRows && px === vPx) return;
  vRows = has ? rows : null;
  vPx = px;
  if (!has) {
    grid.replaceChildren();
    grid.classList.remove("on");
    img.classList.remove("on");
    img.removeAttribute("src");
    card.classList.add("blank");
    ph.textContent = "正在生成二维码…";
    return;
  }
  // 弹窗里的码要拿手机扫，同样走位图：与卡片内容区一样大，模块边界平整
  if (paintImgTo(rows, card, img)) {
    grid.replaceChildren();
    grid.classList.remove("on");
    card.classList.remove("blank");
    return;
  }
  img.classList.remove("on");
  img.removeAttribute("src");
  paintGridTo(rows, card, grid);
  card.classList.remove("blank");
  grid.classList.add("on");
}

// 换主题后码点颜色要跟着变：按缓存重画，不用重新向腾讯要码
window.__qrRepaint = () => {
  try {
    if (qrRows) relayoutQr();
    if (vRows) paintVerify(vRows, true);
  } catch (e) {}
};

/* 每 2 秒看一次手机那边有没有确认 */
let vStarted = 0;
function startVPoll() {
  stopVPoll();
  vStarted = Date.now();
  vpoll = setInterval(async () => {
    const waited = Date.now() - vStarted;
    if (waited > 150000) {
      stopVPoll();
      vStatus("二维码已过期，点「换一张」重新获取", "warn");
      return;
    }
    const r = await qqApi("state", {});
    const st = (r && r.state) || {};
    const v = (r && r.verify) || null;
    if (st.loggedIn) {
      loginOk();
      return;
    }
    if (v && v.result === 0) {
      vStatus("手机已确认，正在完成登录…", "ok");
      return;
    }
    if (v && (v.result === 1 || v.result === 2)) {
      stopVPoll();
      vStatus("手机上取消了登录，请重新登录", "err");
      return;
    }
    if (waited > 20000) {
      vStatus("等待手机确认，扫码后在手机上点「确认登录」", "warn");
    }
  }, 2000);
}

async function startVerify(uin, fresh) {
  verifyShow(true);
  paintVerify(null);
  vStatus("正在生成确认二维码…");
  let j = null;
  for (let i = 0; i < 3; i++) {
    j = await qqApi(
      "verify_qr",
      fresh && i === 0 ? { uin, fresh: true } : { uin },
    );
    if (j && j.state === "ok" && Array.isArray(j.rows) && j.rows.length) break;
    await sleep(1500);
  }
  if (!j || j.state !== "ok" || !Array.isArray(j.rows) || !j.rows.length) {
    // 主通道这次没给码，再换一条路取一张
    vStatus("正在再试一次…");
    const p = await qqApi("verify_page_qr", { uin });
    if (p && p.ok && Array.isArray(p.rows) && p.rows.length) {
      paintVerify(p.rows);
      setPwdState("需要手机确认", "warn");
      vStatus("手机 QQ 扫码后点「确认登录」", "ok");
      startVPoll();
      return;
    }
    paintVerify(null);
    $("#vQrPh").textContent = "二维码没生成出来\n点下方按钮重试";
    vStatus(
      "没拿到确认码，可点「换一张」重试，或关闭后改用「手机扫码」。",
      "err",
    );
    startVPoll();
    return;
  }
  paintVerify(j.rows);
  setPwdState("需要手机确认", "warn");
  vStatus("手机 QQ 扫码后点「确认登录」", "ok");
  startVPoll();
}

$("#vQrBtn").onclick = async () => {
  const uin = lastUin || $("#pwdUin").value.trim() || "";
  if (!/^\d{5,12}$/.test(uin)) {
    vStatus("请先在「账号密码」填好 QQ 号", "err");
    return;
  }
  stopVPoll();
  await startVerify(uin, true);
};
$("#verifyAgain").onclick = async () => {
  const r = await qqApi("state", {});
  const st = (r && r.state) || {};
  if (st.loggedIn) return loginOk();
  vStatus("已重新检查，确认后自动进入", "warn");
  if (!vpoll) startVPoll();
};

/* 账号密码登录 */
$("#pwdBtn").onclick = async () => {
  const uin = $("#pwdUin").value.trim();
  const pass = $("#pwdPass").value;
  if (!/^\d{5,12}$/.test(uin)) {
    setPwdState("QQ 号不正确", "err");
    return;
  }
  if (!pass) {
    setPwdState("请填写密码", "err");
    return;
  }
  const btn = $("#pwdBtn");
  const restore = btnBusy(btn, "正在登录…");
  stopVPoll();
  stopProofPoll();
  verifyShow(false);
  paintVerify(null);
  proofShow("");
  setPwdState("正在向 QQ 提交登录…");
  lastUin = uin;
  lastMd5 = md5hex(pass);
  try {
    const r = await qqApi("login", { uin, passwordMd5: lastMd5 });
    if (!r || !r.ok) {
      setPwdState("登录失败：" + friendly(r && r.error), "err");
      return;
    }
    const res = r.result || {};
    const code = res.result === undefined ? "" : String(res.result);
    const info = res.loginErrorInfo || {};
    proofStep = Number(info.step) || 0; // 内核给的登录步骤号，回传票据时必须一并对上
    if (code === "0") {
      loginOk();
      return;
    }
    if (NEED_VERIFY.has(code)) {
      $("#pwdPass").value = "";
      setPwdState("新设备，请扫码确认");
      await startVerify(uin);
      return;
    }
    proofShow(info.proofWaterUrl || "");
    setPwdState(
      (LOGIN_TEXT[code] ||
        "登录没成功，请再试一次（" + (code || "未知") + "）") +
        (info.tipsContent ? "：" + info.tipsContent : ""),
      "err",
    );
    // 内核手上已有这次登录的验证上下文时，直接把登录二维码要回来
    autoProofQr(uin);
  } finally {
    restore();
  }
};

/* 腾讯的安全验证（滑块/点选），在本页完成 */
let capCtx = null,
  capSdk = null,
  capSession = null,
  proofAt = 0;
let proofUrl = "",
  proofStep = 0,
  capBusy = false,
  capRetried = false,
  capOpen = false;
const CAP_FRESH_MS = 15000; // 票据最多只用 15 秒，超过就先换新的（腾讯的验证会话很短）
function parseProof(u) {
  try {
    const x = new URL(u);
    return {
      aid: x.searchParams.get("aid") || "",
      loginAppId: x.searchParams.get("login_appid") || "",
      uin: x.searchParams.get("uin") || "",
      sid: x.searchParams.get("sid") || "",
    };
  } catch (e) {
    return null;
  }
}
function proofStatus(t, kind) {
  setState("#proofState", t, kind);
}

function proofShow(url, opt) {
  // keep：即使这次没带回新的验证地址，也把验证入口留在页面上
  const keep = !!(opt && opt.keep);
  const box = $("#proofBox"),
    a = $("#proofLink"),
    cap = $("#capStart");
  const u = String(url || "").replace(/&amp;/g, "&");
  const isUrl = /^https:\/\//i.test(u);
  const isTi = /^https:\/\/ti\.qq\.com\//i.test(u);
  box.hidden = !(isUrl || keep);
  if (isUrl) a.href = u;
  else a.removeAttribute("href");
  a.style.display = isUrl ? "" : "none";
  cap.style.display = isTi ? "" : "none";
  if (isUrl) {
    proofUrl = u;
    capCtx = parseProof(u);
    proofAt = Date.now();
    capRetried = false;
    capOpen = false;
    // 需要人机验证时只提示、不自动弹窗：验证码由用户本人完成，本页不做识别或代答
    proofStatus(
      isTi
        ? "QQ 需要人机验证，点「在这里验证」在本页做完就行，不必跳新窗口，通过后会自动继续"
        : "已拿到验证地址，做完后会自动继续",
      "warn",
    );
    startProofPoll();
    return;
  }
  capCtx = null;
  if (!keep) {
    stopProofPoll();
    proofStatus("");
  }
}

/* 腾讯那边的验证会话只活很短的时间，隔一会儿再提交必然被判「流程已失效」，
 * 这就是「验证老是过期」的根因。点开验证之前先用同一份密码换一张最新票据
 * （密码不重传、也不用用户重输）。silent 模式只更新上下文，不动页面元素。 */
let proofBusy = null;
async function doFreshProof(silent) {
  const f = await qqApi("login", {
    uin: lastUin,
    passwordMd5: lastMd5,
    step: 0,
  });
  const fr = (f && f.result) || {};
  const fc = fr.result === undefined ? "" : String(fr.result);
  if (fc === "0") {
    loginOk();
    return "ok";
  }
  const fi = fr.loginErrorInfo || {};
  proofStep = Number(fi.step) || 0;
  const u = fi.proofWaterUrl || "";
  if (!u) return "";
  const ctx = parseProof(u);
  if (silent && ctx && ctx.sid) {
    proofUrl = u;
    capCtx = ctx;
    proofAt = Date.now();
    try {
      const a = $("#proofLink");
      a.href = u;
      a.style.display = "";
      $("#proofBox").hidden = false;
    } catch (e) {}
    startProofPoll();
  } else {
    proofShow(u, { keep: true });
  }
  return u;
}
function freshProof(silent) {
  if (!lastMd5 || !lastUin) return Promise.resolve("");
  if (proofBusy) return proofBusy;
  proofBusy = doFreshProof(silent)
    .catch(() => "")
    .then((v) => {
      proofBusy = null;
      return v;
    });
  return proofBusy;
}
function loadCapSdk() {
  if (window.TencentCaptcha) return Promise.resolve(true);
  if (capSdk) return capSdk;
  capSdk = new Promise((res) => {
    const s = document.createElement("script");
    s.src = "https://t.captcha.qq.com/TCaptcha.js";
    s.async = true;
    s.onload = () => res(!!window.TencentCaptcha);
    s.onerror = () => res(false);
    document.head.appendChild(s);
  });
  return capSdk;
}

async function startCap() {
  if (capBusy) return;
  capBusy = true;
  try {
    if (!lastMd5 || !lastUin) {
      proofStatus("没有待验证的登录，请重新输入密码登录", "err");
      return;
    }
    // 点开验证前先换成最新票据：只换上下文，页面不重排，所以不会闪
    const age = proofAt ? Date.now() - proofAt : Number.MAX_SAFE_INTEGER;
    if (age > CAP_FRESH_MS) {
      proofStatus("正在准备最新的验证…");
      const u = await freshProof(true);
      if (u === "ok") return;
    }
    if (!capCtx || !capCtx.sid) {
      proofStatus("这次登录的验证参数已失效，请重新输入密码登录", "err");
      return;
    }
    if (!(await loadCapSdk())) {
      proofStatus("验证框没加载出来，可点上面的链接在新窗口完成", "err");
      return;
    }
    capSession = {
      aid: capCtx.aid,
      loginAppId: capCtx.loginAppId,
      uin: capCtx.uin,
      sid: capCtx.sid,
    };
    proofStatus("完成验证后会自动继续登录…");
    const cap = new window.TencentCaptcha(capSession.aid, onCapRes, {
      type: "full",
      showHeader: false,
      enableAged: true,
      login_appid: capSession.loginAppId,
      uin: capSession.uin,
      sid: capSession.sid,
    });
    // 验证框开着的时候，别让后台轮询/自动取码把扫码弹窗盖上来，
    // 否则表现就是「验证框刚出现就被顶掉」
    capOpen = true;
    cap.show();
  } catch (e) {
    capOpen = false;
    proofStatus("验证框打不开，可点上面的链接在新窗口完成", "err");
  } finally {
    capBusy = false;
  }
}

async function onCapRes(res) {
  capOpen = false;
  if (!res || res.ret !== 0 || !res.ticket) {
    proofStatus("还没完成，可再点「在这里验证」", "warn");
    return;
  }
  const cs = capSession;
  if (!lastMd5 || !lastUin || !cs || !cs.sid) {
    proofStatus("登录状态已失效，请重新输入密码", "err");
    return;
  }
  proofStatus("验证通过，正在继续登录…");
  try {
    const r = await qqApi("login", {
      uin: lastUin,
      passwordMd5: lastMd5,
      step: proofStep || 1,
      proofWaterSig: res.ticket,
      proofWaterRand: res.randstr,
      proofWaterSid: cs.sid,
    });
    if (!r || !r.ok) {
      proofStatus("提交失败：" + friendly(r && r.error), "err");
      return;
    }
    const rr = r.result || {};
    const code = rr.result === undefined ? "" : String(rr.result);
    if (code === "0") {
      loginOk();
      return;
    }
    if (NEED_VERIFY.has(code)) {
      proofStatus("验证通过，还需手机扫码确认", "warn");
      await startVerify(lastUin);
      return;
    }
    // 会话过期（012/015）：换一张最新票据，并直接把验证框再打开一次，
    // 不用用户再点按钮（只自动重开一次，避免反复弹）
    const expired = code === "140022012" || code === "140022015";
    if (expired) {
      proofStatus("这张票据已过期，正在换最新的验证…", "warn");
      const u = await freshProof(true);
      if (u === "ok") return;
      if (!u) {
        proofStatus("验证已失效，请重新输入密码登录", "err");
        return;
      }
      if (!capRetried) {
        capRetried = true;
        proofStatus("请再验证一次，这次用的是最新票据", "warn");
        await startCap();
        return;
      }
      proofStatus("验证已换新，请再点「在这里验证」", "warn");
      return;
    }
    const nInfo = rr.loginErrorInfo || {};
    proofStep = Number(nInfo.step) || proofStep;
    const nextUrl = nInfo.proofWaterUrl || "";
    if (nextUrl) proofShow(nextUrl, { keep: true });
    proofStatus(
      (LOGIN_TEXT[code] || "验证没有通过（" + code + "）") +
        "，可重试或改用扫码登录",
      "err",
    );
    // 验证已经通过、只是内核换了种方式要确认时，自动把登录二维码要回来
    autoProofQr(lastUin);
  } catch (e) {
    proofStatus("提交出错了，请重试", "err");
  }
}

$("#capStart").onclick = startCap;
// 腾讯验证码 SDK 仅在用户请求验证时加载，不增加首屏外部依赖。

let ppoll = null,
  ppollSeq = 0;
function stopProofPoll() {
  ppollSeq++;
  if (ppoll) {
    clearInterval(ppoll);
    ppoll = null;
  }
}

async function proofProbe() {
  const r = await qqApi("state", {});
  const st = (r && r.state) || {};
  if (st.loggedIn || st.userLoggedIn) return "ok";
  return String(st.loginCode || "");
}

function startProofPoll() {
  stopProofPoll();
  const seq = ppollSeq;
  const started = Date.now();
  const tick = async () => {
    if (seq !== ppollSeq) return;
    const left = Math.ceil((300000 - (Date.now() - started)) / 1000);
    if (left <= 0) {
      stopProofPoll();
      proofStatus("等待超时，请重新登录或改用手机扫码", "err");
      return;
    }
    const code = await proofProbe();
    if (seq !== ppollSeq) return;
    if (code === "ok") {
      loginOk();
      return;
    }
    if (code === "140022012" || code === "140022015") {
      if (capOpen) return; // 验证框还开着，以用户提交的结果为准
      stopProofPoll();
      proofStatus(LOGIN_TEXT[code] || "验证已失效，请重新登录", "err");
      return;
    }
    // 验证过了、内核转成「新设备确认」时直接接手出码，不用用户再点任何按钮
    if (NEED_VERIFY.has(code)) {
      if (capOpen) return; // 用户正在填验证码，等他自己提交，别抢焦点
      stopProofPoll();
      setPwdState("需要手机确认", "warn");
      startVerify(lastUin || $("#pwdUin").value.trim());
      return;
    }
    proofStatus("等待验证结果，还剩 " + left + " 秒");
  };
  ppoll = setInterval(tick, 2000);
  tick();
}

/* 人机验证完成后留在浏览器里的那条地址：交给后端带上其中的验证参数，
 * 向腾讯换一张「设备验证二维码」，前端接着弹扫码确认窗口。 */
function linkErr(j) {
  const e = String((j && j.error) || "").slice(0, 80);
  const map = {
    "link-invalid": "链接要以 https:// 开头，请把地址栏里的完整地址复制过来",
    "link-no-sig": "这条链接里没有验证参数，请确认复制的是验证完成后的那条地址",
    "link-no-qr":
      "这条链接里没有可用的扫码信息，请复制验证完成后最终停留的那条地址",
    "link-fetch-net": "没能读到这条链接的内容，请确认地址完整后重试",
    "link-fetch-host-blocked": "链接跳到了腾讯以外的域名，为安全起见已停止取码",
    "link-fetch-timeout": "读取这条链接超时，请稍后重试或重新登录一次",
    "qr-encode-failed": "二维码生成失败，请重试",
    "uin-invalid": "请先在「账号密码」里填好 QQ 号",
    "no-jump-url": "这次登录的验证参数已过期，请重新输入密码登录",
    "no-sig": "这次登录的验证参数已过期，请重新输入密码登录",
    "no-o3-service": "登录内核还没准备好，请等几秒再试",
    "method-unsupported": "这种方式内核暂不支持，请选「手机QQ扫码验证」",
    "method-list-failed": "这次没能读到验证方式，稍后会自动再试",
    "o3-timeout": "腾讯那边没有响应，请稍后重试",
    "o3-failed": "取码请求被腾讯拒绝了，请重新登录后再试",
    "o3-call-failed": "内核桥调用失败，请重启登录服务后再试",
    "login-context-changed": "登录状态变了，请重新输入密码登录",
    "oidb-timeout": "腾讯那边没有响应，请稍后重试",
    "no-str-url": "腾讯没有给出二维码，请重新登录后再试",
  };
  if (map[e]) return map[e];
  const rc = j && (j.retCode !== undefined ? j.retCode : j.code);
  return (
    "没取到二维码" +
    (rc !== undefined && rc !== null && rc !== ""
      ? "（错误码 " + rc + "）"
      : "") +
    (e ? "：" + e : "") +
    "，可稍后重试或改用扫码登录"
  );
}

/* 腾讯的「验证方式选择页」原本只在 QQ 客户端里能点：这一步由内核代发同一条请求，
 * 自动挑「手机QQ扫码验证」并直接换码，前端不出现方式按钮、也不要求粘贴地址。 */
let proofAutoBusy = false;
async function autoProofQr(uin) {
  const u = String(uin || "");
  if (proofAutoBusy || capOpen || !/^\d{5,12}$/.test(u)) return false;
  proofAutoBusy = true;
  try {
    proofStatus("正在自动获取登录二维码…");
    const m = await qqApi("verify_methods", { uin: u });
    const list = m && m.ok && Array.isArray(m.methods) ? m.methods : [];
    const pick = list.find((x) => x && (x.id === 10 || x.id === 11));
    if (!pick) return autoHint(m);
    const j = await qqApi("verify_page_qr", { uin: u, method: pick.id });
    if (j && j.ok && Array.isArray(j.rows) && j.rows.length) {
      stopProofPoll();
      verifyShow(true);
      paintVerify(j.rows);
      setPwdState("需要手机确认", "warn");
      vStatus("用手机 QQ 扫码后点「确认登录」", "ok");
      startVPoll();
      return true;
    }
    proofStatus(linkErr(j), "err");
    return false;
  } catch (e) {
    return false;
  } finally {
    proofAutoBusy = false;
  }
}
// 拿不到码时只给一句可操作的提示，不把内部错误名甩给用户
function autoHint(m) {
  const e = String((m && m.error) || "");
  if (e === "no-jump-url" || e === "no-sig") {
    proofStatus("这次登录的验证参数已失效，请重新输入密码登录", "err");
    return false;
  }
  proofStatus("还没拿到登录二维码，稍等片刻会自动再试一次", "warn");
  return false;
}

/* 登录成功：直接进主界面 */
function loginOk() {
  stopLoginStatusWatch();
  autoLoginPending = false;
  updateAutoLoginHint();
  stopQrWait();
  stopVPoll();
  stopProofPoll();
  lastMd5 = "";
  verifyShow(false);
  enterMain();
}
$("#clearAutoLogin").onclick = clearAutoLoginAndScan;

/* ---------- 快捷登录 ---------- */
let quickLoaded = false,
  quickRequest = 0,
  quickController = null;
async function loadQuick(force) {
  if (quickLoaded && !force) return;
  quickLoaded = true;
  const request = ++quickRequest;
  quickController?.abort();
  const controller = new AbortController();
  quickController = controller;
  const box = $("#quickList");
  box.innerHTML = '<div class="hint loading">正在读取本机账号…</div>';
  const r = await qqApi("quick_list", {}, "POST", {
    signal: controller.signal,
  });
  if (request !== quickRequest) return;
  quickController = null;
  const list = r && r.ok && Array.isArray(r.list) ? r.list : [];
  box.replaceChildren();
  if (!list.length) {
    box.innerHTML = '<div class="hint">暂无登录记录</div>';
    $("#quickState").textContent = "";
    return;
  }
  for (const it of list) {
    const row = document.createElement("div");
    row.className = "item";
    row.appendChild(avatarNode(it.nickName || it.uin, it.uin, it.uin));
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.innerHTML =
      '<div class="name">' +
      esc(it.nickName || it.uin) +
      '</div><div class="id">' +
      esc(it.uin) +
      "</div>";
    row.appendChild(meta);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-primary";
    btn.textContent = "登录";
    btn.onclick = () => quickLogin(it.uin, btn);
    row.appendChild(btn);
    box.appendChild(row);
  }
}
$("#quickRefresh").onclick = () => {
  quickLoaded = false;
  loadQuick(true);
};

async function quickLogin(uin, btn) {
  const restore = btnBusy(btn, "登录中…");
  setState("#quickState", "正在用本机记录登录 " + uin + "…");
  try {
    const r = await qqApi("quick_login", { uin });
    if (!r || !r.ok) {
      setState("#quickState", "登录失败：" + friendly(r && r.error), "err");
      return;
    }
    setState("#quickState", "已提交，正在等 QQ 返回结果…");
    // 与扫码共用同一个「登录是否完成」的判断来源，最多等 20 秒
    for (let i = 0; i < 8; i++) {
      const s = await qqApi("status", {});
      if (s && s.ok && s.qq && s.qq.ready) {
        loginOk();
        return;
      }
      await sleep(2500);
    }
    const st = (await qqApi("state", {})).state || {};
    if (st.loggedIn) {
      loginOk();
      return;
    }
    if (st.loginCode) {
      applyLoginState(st, "#quickState");
      return;
    }
    setState(
      "#quickState",
      "还没有结果，可稍后重试，或改用手机扫码登录",
      "warn",
    );
  } finally {
    restore();
  }
}
