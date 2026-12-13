/* app.js — 대시보드(dashboard.html) 처리 */
(function () {
  "use strict";

  var cfg = window.KORUAL_CONFIG || {};
  var token = localStorage.getItem("korual_token");
  var user = null;
  try { user = JSON.parse(localStorage.getItem("korual_user") || "null"); } catch (e) { user = null; }

  if (!token || !user) { location.replace("index.html"); return; }

  var $ = function (s) { return document.querySelector(s); };
  var won = function (n) { return (n || 0).toLocaleString("ko-KR") + "원"; };
  var num = function (n) { return (n || 0).toLocaleString("ko-KR"); };

  function setText(sel, v) { var el = $(sel); if (el) el.textContent = v; }

  function api(target, extra) {
    if (!cfg.apiBase) return Promise.reject(new Error("API 주소가 없습니다."));
    var qs = "?target=" + encodeURIComponent(target) + "&token=" + encodeURIComponent(token);
    if (extra) Object.keys(extra).forEach(function (k) {
      qs += "&" + encodeURIComponent(k) + "=" + encodeURIComponent(extra[k]);
    });
    return fetch(cfg.apiBase + qs, { method: "GET", redirect: "follow" }).then(function (r) { return r.json(); });
  }

  setText("#whoami", (user.name || user.username || "") + "님");
  setText("#todayLabel", new Date().toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" }));

  $("#btnLogout").addEventListener("click", function () {
    var t = token;
    token = null;
    localStorage.removeItem("korual_token");
    localStorage.removeItem("korual_user");
    if (cfg.apiBase) {
      fetch(cfg.apiBase, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ target: "logout", token: t })
      }).catch(function () {});
    }
    location.replace("index.html");
  });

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

  function render(d) {
    setText("#kpiTodayOrders", num(d.today.orders));
    setText("#kpiTodaySales", won(d.today.sales));
    setText("#kpiTodayMargin", won(d.today.margin));
    setText("#kpiMonthSales", won(d.month.sales));
    setText("#kpiOpenQuotes", num(d.counts.openQuotes));
    setText("#kpiSoldOut", num(d.counts.soldOut));
    setText("#todayLabel", d.today.date);

    renderTable("#recentOrders", d.recentOrders,
      ["주문일", "채널", "주문번호", "SKU", "수량", "결제금액", "배송상태"], "아직 주문이 없습니다.");

    renderTable("#recentQuotes", d.recentQuotes,
      ["접수일", "호텔/업체", "수량", "금액(VAT별도)", "상태"], "대기 중인 견적이 없습니다.");

    renderTable("#recentContent", d.recentContent,
      ["날짜", "카테고리", "상품명", "상태"], "게시 기록이 없습니다.");

    var badge = $("#syncState");
    if (badge) {
      badge.textContent = "동기화 " + new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
      badge.className = "badge ok";
    }
  }

  function fail(err) {
    var badge = $("#syncState");
    if (badge) { badge.textContent = "연결 실패"; badge.className = "badge bad"; }
    var box = $("#errorBox");
    if (box) {
      box.hidden = false;
      box.textContent = (err && err.message) || "데이터를 불러오지 못했습니다.";
    }
  }

  function load() {
    if (!cfg.apiBase) {
      fail(new Error("config.js의 apiBase에 Apps Script 웹 앱 주소를 넣어 주세요."));
      return;
    }
    api("dashboard").then(function (res) {
      if (!res || !res.ok) throw new Error((res && res.message) || "권한이 없습니다. 다시 로그인해 주세요.");
      render(res.data);
    }).catch(fail);
  }

  load();
  setInterval(load, 120000); // 2분마다 자동 갱신
})();
