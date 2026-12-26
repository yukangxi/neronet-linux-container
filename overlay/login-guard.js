'use strict';

// 仅在 QQ 已勾选自动登录（本机有登录记录）且尚未登录时保护二维码轮询。
// 用户显式点击“扫码登录/换一张”时由 force=true 放行。
function autoLoginPending(state) {
  if (!state) return false;
  return !!(state.hasRecord && !state.loggedIn && !state.userLoggedIn);
}

function needsSavedRecordClear(state) {
  return !!(state && state.hasRecord && !state.loggedIn && !state.userLoggedIn);
}

function shouldSkipQr(state, force) {
  if (!state) return false;
  if (state.loggedIn || state.userLoggedIn) return true;
  if (force) return false;
  return state.autoLoginPending === true || autoLoginPending(state);
}

module.exports = { autoLoginPending, needsSavedRecordClear, shouldSkipQr };
