/* auth.js — 로그인 화면(index.html) 처리 */
(function () {
  "use strict";
  var cfg = window.KORUAL_CONFIG || {};
  var form = document.getElementById("loginForm");
  if (!form) return;

  var errBox = document.getElementById("loginError");
  var btn = document.getElementById("btnLogin");

  function showError(msg) {
    if (!errBox) return;
    errBox.textContent = msg;
    errBox.hidden = false;
  }

  function apiPost(payload) {
    if (!cfg.apiBase) return Promise.reject(new Error("API 주소가 설정되지 않았습니다. config.js의 apiBase를 채워 주세요."));
    return fetch(cfg.apiBase, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow"
    }).then(function (r) { return r.json(); });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (errBox) errBox.hidden = true;
    var username = form.username.value.trim();
    var password = form.password.value;
    if (!username || !password) return showError("아이디와 비밀번호를 입력해 주세요.");

    btn.disabled = true;
    btn.textContent = "확인 중…";

    apiPost({ target: "login", username: username, password: password })
      .then(function (res) {
        if (!res || !res.ok) {
          throw new Error((res && res.message) || "로그인에 실패했습니다.");
        }
        localStorage.setItem("korual_user", JSON.stringify(res.data.user));
        localStorage.setItem("korual_token", res.data.token);
        location.href = "/cc/dashboard.html";
      })
      .catch(function (err) {
        btn.disabled = false;
        btn.textContent = "로그인";
        showError(err.message || "네트워크 오류가 발생했습니다.");
      });
  });
})();
