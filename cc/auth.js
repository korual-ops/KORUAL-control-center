/* auth.js — 로그인 화면(index.html) 처리
 *
 * 아이디·비밀번호는 운영자 BFF(POST /api/operator/session)로 한 번만 간다.
 * 성공하면 서버가 httpOnly 세션 쿠키와 CSRF 쿠키를 내려주고, 브라우저에는
 * 운영자 토큰이 남지 않는다. 따라서 여기서 저장하는 값은 없다.
 */
(function () {
  "use strict";
  var cfg = window.KORUAL_CONFIG || {};
  var form = document.getElementById("loginForm");
  if (!form) return;

  var errBox = document.getElementById("loginError");
  var btn = document.getElementById("btnLogin");

  // BFF 오류 코드 → 대표가 읽을 문장. 서버 판정을 그대로 옮기기만 한다.
  var MESSAGES = {
    INVALID_CREDENTIALS: "아이디 또는 비밀번호가 맞지 않습니다.",
    MISSING_CREDENTIALS: "아이디와 비밀번호를 입력해 주세요.",
    INACTIVE_USER: "사용이 중지된 계정입니다.",
    ACCOUNT_INACTIVE: "사용이 중지된 계정입니다.",
    ROLE_NOT_OPERATOR: "운영자 권한이 없는 계정입니다.",
    LOCKED: "로그인 실패가 많아 잠시 잠겼습니다. 잠시 뒤 다시 시도해 주세요.",
    RATE_LIMITED: "시도가 너무 많습니다. 잠시 뒤 다시 시도해 주세요.",
    ORIGIN_NOT_ALLOWED: "이 주소에서는 로그인할 수 없습니다. 운영 주소로 접속해 주세요.",
    BFF_DISABLED: "운영자 로그인이 아직 켜져 있지 않습니다(KORUAL_OPERATOR_BFF_ENABLED).",
    SERVICE_NOT_CONFIGURED: "서버 설정이 끝나지 않았습니다(SUPABASE_URL · SUPABASE_SECRET_KEY · JWT_SECRET).",
    SESSION_STORE_FAILED: "세션을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요."
  };

  function showError(msg) {
    if (!errBox) return;
    errBox.textContent = msg;
    errBox.hidden = false;
  }

  function headers() {
    var h = { "Content-Type": "application/json" };
    if (cfg.operatorHeader) h[cfg.operatorHeader] = cfg.operatorHeaderValue || "1";
    return h;
  }

  function login(payload) {
    if (!cfg.apiBase) return Promise.reject(new Error("로그인 API 주소(config.js의 apiBase)가 비어 있습니다."));
    return fetch(cfg.apiBase + "/session", {
      method: "POST",
      headers: headers(),
      credentials: "include",          // 세션·CSRF 쿠키를 주고받는다
      body: JSON.stringify(payload)
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: "INVALID_RESPONSE" }; })
        .then(function (body) { return { status: r.status, body: body }; });
    });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (errBox) errBox.hidden = true;
    var username = form.username.value.trim();
    var password = form.password.value;
    if (!username || !password) return showError("아이디와 비밀번호를 입력해 주세요.");

    btn.disabled = true;
    btn.textContent = "확인 중…";

    login({ username: username, password: password })
      .then(function (res) {
        var body = res.body || {};
        if (res.status === 200 && body.ok) {
          location.href = "/cc/dashboard.html";
          return;
        }
        var code = body.error || "LOGIN_FAILED";
        throw new Error(MESSAGES[code] || ("로그인에 실패했습니다 (" + code + ")"));
      })
      .catch(function (err) {
        btn.disabled = false;
        btn.textContent = "로그인";
        showError((err && err.message) || "네트워크 오류가 발생했습니다.");
      });
  });
})();
