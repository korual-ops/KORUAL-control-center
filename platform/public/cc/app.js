/* app.js — 대시보드(dashboard.html) 처리
 *
 * 데이터는 전부 운영자 BFF(`/api/operator`)를 지난다. 브라우저는 세션 쿠키만
 * 들고 있고, 화면을 새로 열 때마다 GET /session 으로 "지금도 유효한 세션인지"를
 * 서버에 다시 묻는다(로그아웃·강등·만료가 다음 요청에 바로 반영된다).
 *
 * 지금 실제로 값이 오는 패널: 대기 견적(B2B 견적 요청, public.b2b_quote_requests).
 * 오늘/이번 달 매출·주문·공헌이익은 운영시트 요약 API(게이트웨이 `summary`)가
 * 아직 이 배포에 연결되지 않아 "—"로 두고 그 사실을 화면에 적는다.
 * 없는 숫자를 0으로 보여 주지 않는다.
 */
(function () {
  "use strict";

  var cfg = window.KORUAL_CONFIG || {};
  var $ = function (s) { return document.querySelector(s); };
  var won = function (n) { return (n || 0).toLocaleString("ko-KR") + "원"; };
  var num = function (n) { return (n || 0).toLocaleString("ko-KR"); };
  var dash = "—";                       // 값이 없을 때 0 대신 쓰는 표시

  function setText(sel, v) { var el = $(sel); if (el) el.textContent = v; }

  function readCookie(name) {
    var parts = (document.cookie || "").split(";");
    for (var i = 0; i < parts.length; i += 1) {
      var part = parts[i].replace(/^\s+/, "");
      if (part.indexOf(name + "=") === 0) return decodeURIComponent(part.slice(name.length + 1));
    }
    return "";
  }

  function csrfToken() {
    var names = cfg.csrfCookies || [];
    for (var i = 0; i < names.length; i += 1) {
      var value = readCookie(names[i]);
      if (value) return value;
    }
    return "";
  }

  function request(path, options) {
    var opt = options || {};
    var headers = {};
    if (cfg.operatorHeader) headers[cfg.operatorHeader] = cfg.operatorHeaderValue || "1";
    if (opt.method && opt.method !== "GET") {
      headers["Content-Type"] = "application/json";
      var csrf = csrfToken();
      if (csrf) headers["x-korual-csrf"] = csrf;
    }
    return fetch(cfg.apiBase + path, {
      method: opt.method || "GET",
      headers: headers,
      credentials: "include",
      body: opt.body === undefined ? undefined : JSON.stringify(opt.body)
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: "INVALID_RESPONSE" }; })
        .then(function (body) { return { status: r.status, body: body }; });
    });
  }

  function backToLogin() { location.replace("/cc/"); }

  function fail(message) {
    var box = $("#errorBox");
    if (box) {
      box.hidden = false;
      box.textContent = message;
    }
  }

  function badge(text, kind) {
    var el = $("#syncState");
    if (!el) return;
    el.textContent = text;
    el.className = "badge" + (kind ? " " + kind : "");
  }

  function rowCells(values) {
    return values.map(function (v) {
      var td = document.createElement("td");
      td.textContent = v == null ? "" : String(v);
      return td;
    });
  }

  function renderTable(tbodySel, rows, cols, emptyMsg) {
    var tb = $(tbodySel);
    if (!tb) return;
    tb.innerHTML = "";
    if (!rows || !rows.length) {
      var tr = document.createElement("tr");
      var td = document.createElement("td");
      td.colSpan = cols.length;
      td.className = "empty";
      td.textContent = emptyMsg;
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    rows.forEach(function (r) {
      var tr = document.createElement("tr");
      cols.forEach(function (c) { tr.appendChild(rowCells([r[c]])[0]); });
      tb.appendChild(tr);
    });
  }

  var STATUS = {
    REQUESTED: "접수", CONTACTED: "연락함", QUOTED: "견적 발송",
    ORDERED: "주문", CLOSED: "종료", CANCELLED: "취소"
  };

  function day(value) {
    if (!value) return "";
    var at = new Date(value);
    if (isNaN(at.getTime())) return String(value).slice(0, 10);
    return at.toLocaleDateString("ko-KR", { year: "2-digit", month: "2-digit", day: "2-digit" });
  }

  function renderQuotes(quotes) {
    renderTable("#recentQuotes", (quotes || []).map(function (q) {
      return {
        접수일: day(q.created_at),
        "호텔/업체": q.company || "",
        수량: q.quantity == null ? "" : num(q.quantity),
        "금액(VAT별도)": q.total_amount == null ? "" : won(q.total_amount),
        상태: STATUS[q.status] || q.status || ""
      };
    }), ["접수일", "호텔/업체", "수량", "금액(VAT별도)", "상태"], "대기 중인 견적이 없습니다.");
  }

  function loadQuotes() {
    return request("/b2b-quotes?status=REQUESTED&limit=20").then(function (res) {
      if (res.status === 401) return { ok: false, auth: true, code: (res.body || {}).error };
      if (!res.body || !res.body.ok) return { ok: false, code: (res.body || {}).error || ("HTTP_" + res.status) };
      renderQuotes(res.body.quotes);
      setText("#kpiOpenQuotes", num(res.body.count));
      return { ok: true, count: res.body.count };
    });
  }

  /* 운영시트 요약(오늘 주문·매출·공헌이익, 이번 달 매출, 품절/부족 SKU,
   * 최근 주문·업로드)은 게이트웨이의 `summary`가 돌려준다. 서버가 값을 주지
   * 못하면 0으로 채우지 않고 '—'로 남겨, 없는 매출이 있는 것처럼 보이지 않게 한다. */
  /* 값이 없다는 표시는 '—' 하나로 둔다. 카드 안의 단위(<span>건</span>, <span>SKU</span>)까지
   * 그대로 두면 '—건'처럼 읽히므로 단위를 숨긴다. */
  function setKpi(sel, text, withUnit) {
    var el = $(sel);
    if (!el) return;
    el.textContent = text;
    var unit = el.nextElementSibling;
    if (unit) unit.hidden = !withUnit;
  }

  function setDash(sel) { setKpi(sel, dash, false); }

  function markSummaryUnavailable(note) {
    setDash("#kpiTodayOrders");
    setText("#kpiTodaySales", dash);
    setText("#kpiTodayMargin", dash);
    setText("#kpiMonthSales", dash);
    setDash("#kpiSoldOut");
    renderTable("#recentOrders", [], ["주문일", "채널", "주문번호", "SKU", "수량", "결제금액", "배송상태"],
      "운영시트 요약을 불러오지 못했습니다.");
    renderTable("#recentContent", [], ["날짜", "카테고리", "상품명", "상태"],
      "운영시트 요약을 불러오지 못했습니다.");
    if (note) fail(note);
  }

  function renderSummary(body) {
    var today = body.today || {};
    var month = body.month || {};
    var soldOut = body.soldOut || {};
    setKpi("#kpiTodayOrders", num(today.orders), true);
    setText("#kpiTodaySales", won(today.sales));
    setText("#kpiTodayMargin", won(today.margin));
    setText("#kpiMonthSales", won(month.sales));
    setKpi("#kpiSoldOut", num(soldOut.count), true);
    renderTable("#recentOrders", body.recentOrders, ["주문일", "채널", "주문번호", "SKU", "수량", "결제금액", "배송상태"],
      "아직 기록된 주문이 없습니다.");
    renderTable("#recentContent", body.recentContent, ["날짜", "카테고리", "상품명", "상태"],
      "등록된 상품이 없습니다.");
  }

  function loadSummary() {
    return request("/automation/summary", { method: "POST", body: { payload: {} } }).then(function (res) {
      var body = res.body || {};
      if (res.status === 401) return { auth: true, code: body.error };
      if (res.status !== 200 || !body.ok) return { ok: false, code: body.error || ("HTTP_" + res.status) };
      renderSummary(body);
      return { ok: true };
    });
  }

  function start(user) {
    setText("#whoami", (user.display_name || user.username || "") + "님");
    setText("#todayLabel", new Date().toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" }));

    var logout = $("#btnLogout");
    if (logout) {
      logout.addEventListener("click", function () {
        logout.disabled = true;
        request("/session", { method: "DELETE" })
          .catch(function () { /* 세션은 서버에서 폐기됐든 아니든 화면을 닫는다 */ })
          .then(backToLogin);
      });
    }

    function refresh() {
      loadQuotes().then(function (result) {
        if (result.auth) return backToLogin();
        return loadSummary().then(function (summary) {
          if (summary.auth) return backToLogin();
          if (result.ok && summary.ok) {
            badge("동기화 " + new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }), "ok");
            var box = $("#errorBox");
            if (box) box.hidden = true;
            return;
          }
          badge("일부 미연결", "bad");
          if (result.code === "BFF_DISABLED") {
            fail("운영자 API가 꺼져 있습니다(KORUAL_OPERATOR_BFF_ENABLED). 로그인은 되었지만 데이터는 불러올 수 없습니다.");
          } else if (!result.ok) {
            fail("견적 목록을 불러오지 못했습니다 (" + (result.code || "UNKNOWN") + ").");
          }
          if (!summary.ok) {
            markSummaryUnavailable("운영시트 요약을 불러오지 못했습니다 (" + (summary.code || "UNKNOWN") + "). 로그인·견적은 정상입니다.");
          }
        });
      }).catch(function () {
        badge("연결 실패", "bad");
        fail("서버에 연결하지 못했습니다. 잠시 뒤 새로고침해 주세요.");
      });
    }

    refresh();
    setInterval(refresh, 120000); // 2분마다 자동 갱신
  }

  // 1) 세션이 살아 있는지 서버에 묻는다. 쿠키만으로 판단하지 않는다.
  request("/session").then(function (res) {
    if (res.status === 200 && res.body && res.body.ok) return start(res.body.user);
    if (res.status === 401) return backToLogin();
    var code = (res.body || {}).error || ("HTTP_" + res.status);
    setText("#todayLabel", new Date().toLocaleDateString("ko-KR"));
    badge("연결 실패", "bad");
    fail("운영자 API에 연결하지 못했습니다 (" + code + ").");
    if (code === "SERVICE_NOT_CONFIGURED" || code === "BFF_DISABLED") {
      // 설정 문제는 로그인 화면으로 되돌려도 같으므로 화면에 이유를 남긴다.
      setText("#whoami", "");
    }
  }).catch(function () {
    badge("연결 실패", "bad");
    fail("서버에 연결하지 못했습니다.");
  });
})();
