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
import { versionLabel } from './menu-model.js';
import {
  DEPLOY_NOTE,
  deadlinesView,
  threadsView,
  automationsView,
  briefingSheetView,
  decisionsView,
  monthlyView
} from './summary-model.js';
import { pilotBoardView } from './pilot-model.js';
import { auditLogView } from './audit-model.js';
import { shopifyStatusView } from './shopify-model.js';
import { cafe24StoreView } from './cafe24-model.js';
import { marketSnapshotsView } from './market-model.js';
import { restockWaitlistView, restockRowActions, restockActionOutcome } from './restock-model.js';
import { integrationStatusView } from './integration-model.js';
import { buildQuoteSheet } from './quote-print-model.js';
import { bindQuoteSheet, openQuoteSheet } from './quote-sheet.js';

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

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /* 슬롯 목록 한 줄 — 상태 안내(배포 전·자료 없음)에도 같은 모양을 쓴다. */
  function slotMessage(ulSel, label, pillText, pillClass, note) {
    var ul = $(ulSel);
    if (!ul) return;
    ul.innerHTML = "";
    var li = el("li", "slot");
    li.appendChild(el("span", "slot-label", label));
    if (pillText) li.appendChild(el("span", "pill " + (pillClass || "tone-muted"), pillText));
    if (note) li.appendChild(el("span", "slot-note", note));
    ul.appendChild(li);
  }

  /* Briefing·Automations·Decisions·Content(Threads) 블록을 모두 빈 상태로 돌린다.
   * 요약을 못 불렀을 때(markSummaryUnavailable)와 초기 상태에서 같은 모양을 쓴다. */
  function resetExtraBlocks(note) {
    var message = note || DEPLOY_NOTE;
    slotMessage("#deadlineList", "마감 알림", "대기", "tone-muted", message);
    setText("#deadlineNote", "운영시트 Briefing 탭의 마감 행(D-·마감 표기)을 읽어 표시합니다.");
    setKpi("#kpiThreadsPosts", dash, false);
    setText("#kpiThreadsViews", dash);
    setText("#kpiThreadsAvgViews", dash);
    setText("#kpiThreadsReactions", dash);
    renderTable("#threadsRecent", [], ["날짜", "카테고리", "상품명", "조회", "좋아요", "댓글", "리포스트"], message);
    setText("#threadsNote", message);
    setKpi("#kpiAutoActive", dash, false);
    setKpi("#kpiAutoScheduled", dash, false);
    setKpi("#kpiAutoInactive", dash, false);
    renderTable("#autoScheduleRows", [], ["자동화", "주기", "상태", "다음 실행", "마지막 실행"], message);
    setText("#autoScheduleNote", message);
    var kpiList = $("#briefingSheetKpi");
    if (kpiList) {
      kpiList.innerHTML = "";
      var kpiLi = el("li");
      kpiLi.appendChild(el("span", "", "운영시트 데일리 브리핑"));
      kpiLi.appendChild(el("b", "", message));
      kpiList.appendChild(kpiLi);
    }
    setText("#briefingSheetNote", message);
    renderTable("#sheetDecisions", [], ["등록일", "항목", "기다리는 것", "묵은 일"], message);
    setText("#sheetDecisionsNote", message);
    renderTable("#monthlyPnlRows", [], MONTHLY_COLS,
      note ? message : ("아직 월별 손익 데이터가 없습니다 · " + DEPLOY_NOTE));
    setText("#monthlyPnlNote", note ? message : ("운영시트 summary의 monthly(최근 6개월)는 " + DEPLOY_NOTE));
  }

  /* 서버가 새 필드를 주지 않으면(라이브 Apps Script 배포 전) 0을 채우지 않고
   * '—'·안내 문구만 보여 준다. 값이 오면 그때 실제 숫자를 그린다. */
  function renderDeadlines(body) {
    var view = deadlinesView(body);
    if (!view.available) {
      slotMessage("#deadlineList", "마감 알림", "대기", "tone-muted", view.message);
      setText("#deadlineNote", "운영시트 Briefing 탭의 마감 행(D-·마감 표기)을 읽어 표시합니다.");
      return;
    }
    var list = $("#deadlineList");
    if (!list) return;
    list.innerHTML = "";
    if (!view.items.length) {
      slotMessage("#deadlineList", "마감 알림", "없음", "tone-muted", view.message);
      setText("#deadlineNote", "마감 데이터가 생기면 여기에 표시됩니다. 없는 마감은 만들어내지 않습니다.");
      return;
    }
    view.items.forEach(function (item) {
      var li = el("li", "slot");
      li.appendChild(el("span", "slot-label", item.label));
      if (item.due) li.appendChild(el("span", "pill tone-warn", item.due));
      if (item.note) li.appendChild(el("span", "slot-note", item.note));
      list.appendChild(li);
    });
    setText("#deadlineNote", "운영시트 Briefing 탭에서 D-·마감 표기가 있는 행만 표시합니다.");
  }

  function renderThreads(body) {
    var view = threadsView(body);
    if (!view.available || !view.hasData) {
      setKpi("#kpiThreadsPosts", dash, false);
      setText("#kpiThreadsViews", dash);
      setText("#kpiThreadsAvgViews", dash);
      setText("#kpiThreadsReactions", dash);
      renderTable("#threadsRecent", [], ["날짜", "카테고리", "상품명", "조회", "좋아요", "댓글", "리포스트"], view.message);
      setText("#threadsNote", view.available
        ? "운영시트 Content 탭에서 Threads 게시 행을 찾지 못했습니다. 쿠팡파트너스 수익 데이터는 아직 연결되지 않았습니다."
        : ("운영시트 Content 탭의 Threads 집계는 " + view.message));
      return;
    }
    var stats = view.stats;
    setKpi("#kpiThreadsPosts", num(stats.posts), true);
    setText("#kpiThreadsViews", num(stats.views));
    setText("#kpiThreadsAvgViews", stats.avgViews == null ? dash : num(stats.avgViews));
    setText("#kpiThreadsReactions", num(stats.likes) + " · " + num(stats.comments) + " · " + num(stats.reposts));
    var rows = view.recent.map(function (r) {
      return {
        "날짜": r.date, "카테고리": r.category, "상품명": r.title,
        "조회": num(r.views), "좋아요": num(r.likes), "댓글": num(r.comments), "리포스트": num(r.reposts)
      };
    });
    renderTable("#threadsRecent", rows, ["날짜", "카테고리", "상품명", "조회", "좋아요", "댓글", "리포스트"], "Threads 게시 기록이 없습니다.");
    setText("#threadsNote", "운영시트 Content 탭 Threads 게시 " + num(stats.posts) + "건 · 조회수 수집 " + num(stats.measured)
      + "건 기준 평균 " + (stats.avgViews == null ? dash : num(stats.avgViews)) + ". 쿠팡파트너스 수익 데이터는 아직 연결되지 않았습니다.");
  }

  function renderAutomations(body) {
    var view = automationsView(body);
    if (!view.available || !view.hasData) {
      setKpi("#kpiAutoActive", dash, false);
      setKpi("#kpiAutoScheduled", dash, false);
      setKpi("#kpiAutoInactive", dash, false);
      renderTable("#autoScheduleRows", [], ["자동화", "주기", "상태", "다음 실행", "마지막 실행"], view.message);
      setText("#autoScheduleNote", view.available
        ? "운영시트 Automations 탭에서 자동화 행을 찾지 못했습니다."
        : ("운영시트 Automations 탭의 자동실행 스케줄은 " + view.message));
      return;
    }
    var stats = view.stats;
    setKpi("#kpiAutoActive", num(stats.active), true);
    setKpi("#kpiAutoScheduled", num(stats.scheduled), true);
    setKpi("#kpiAutoInactive", stats.inactive == null ? dash : num(stats.inactive), stats.inactive != null);
    var rows = view.items.map(function (it) {
      return { "자동화": it.name, "주기": it.schedule, "상태": it.state, "다음 실행": it.next, "마지막 실행": it.last };
    });
    renderTable("#autoScheduleRows", rows, ["자동화", "주기", "상태", "다음 실행", "마지막 실행"], "자동화 목록이 없습니다.");
    setText("#autoScheduleNote", "운영시트 Automations 탭 기준 · 가동 " + num(stats.active) + " · 예약 " + num(stats.scheduled)
      + " · 비활성 " + (stats.inactive == null ? dash : num(stats.inactive)) + " · 목록 " + num(view.items.length) + "개(최대 20).");
  }

  function renderBriefingSheet(body) {
    var view = briefingSheetView(body);
    var list = $("#briefingSheetKpi");
    if (!view.available || !view.hasData) {
      if (list) {
        list.innerHTML = "";
        var li = el("li");
        li.appendChild(el("span", "", "운영시트 데일리 브리핑"));
        li.appendChild(el("b", "", view.message));
        list.appendChild(li);
      }
      setText("#briefingSheetNote", view.available ? view.meta : ("운영시트 Briefing 탭의 핵심 KPI는 " + view.message));
      return;
    }
    if (!list) return;
    list.innerHTML = "";
    view.kpi.forEach(function (row) {
      var li = el("li");
      li.appendChild(el("span", "", row.label + (row.note ? " — " + row.note : "")));
      li.appendChild(el("b", "", row.value));
      list.appendChild(li);
    });
    setText("#briefingSheetNote", "운영시트 Briefing 탭 · " + view.meta);
  }

  function renderDecisionsSheet(body) {
    var view = decisionsView(body);
    var cols = ["등록일", "항목", "기다리는 것", "묵은 일"];
    if (!view.available) {
      renderTable("#sheetDecisions", [], cols, view.message);
      setText("#sheetDecisionsNote", "운영시트 Decisions 탭의 결정 대기는 " + view.message);
      return;
    }
    var rows = view.rows.map(function (r) {
      return { "등록일": r.date, "항목": r.item, "기다리는 것": r.waiting, "묵은 일": r.age };
    });
    renderTable("#sheetDecisions", rows, cols, view.message || "결정 대기 항목이 없습니다.");
    setText("#sheetDecisionsNote", view.count
      ? ("운영시트 Decisions 탭 · 결정 대기 " + num(view.count) + "건 중 상위 " + num(rows.length) + "건.")
      : "운영시트 Decisions 탭에 결정 대기 항목이 없습니다.");
  }

  var MONTHLY_COLS = ["월", "주문", "매출", "공헌이익", "이익률"];

  /* 월별 손익 (2026-12-27) — 운영시트 summary의 monthly(최근 6개월, 최신 월 먼저).
   * 라이브 Apps Script가 아직 v12면 이 블록이 없으므로 0을 채우지 않고
   * "아직 월별 손익 데이터가 없습니다 · Apps Script 새 버전 배포 후 표시됩니다." 안내만 둔다. */
  function renderMonthlyPnl(body) {
    var view = monthlyView(body);
    if (!view.available) {
      renderTable("#monthlyPnlRows", [], MONTHLY_COLS, "아직 월별 손익 데이터가 없습니다 · " + view.message);
      setText("#monthlyPnlNote", "운영시트 summary의 monthly(최근 6개월)는 " + view.message);
      return;
    }
    if (!view.hasData) {
      renderTable("#monthlyPnlRows", [], MONTHLY_COLS, view.message);
      setText("#monthlyPnlNote", "운영시트 Orders 탭에 주문일·결제금액·공헌이익이 있는 주문이 기록되면 월별 손익이 표시됩니다.");
      return;
    }
    var rows = view.rows.map(function (r) {
      return {
        "월": r.month,
        "주문": num(r.orders) + "건",
        "매출": won(r.sales),
        "공헌이익": won(r.margin),
        "이익률": r.marginRate == null ? dash : r.marginRate.toFixed(1) + "%"
      };
    });
    renderTable("#monthlyPnlRows", rows, MONTHLY_COLS, "월별 손익 데이터가 없습니다.");
    setText("#monthlyPnlNote", "운영시트 Orders 탭 집계 · 최근 " + num(rows.length)
      + "개월(최신 월 먼저) · 공헌이익 합계 기준이며 매출이 0인 달의 이익률은 " + dash + "로 둡니다.");
  }

  /* 자동화 파일럿 보드 (2026-12-25) — `GET /api/operator/pilot-log`의 최근 20건.
   * 기록이 없으면(테이블 적용·동기화 전) 지어내지 않고 empty-model의 문구를 낸다. */
  var PILOT_COLS = ["시각", "스크립트", "dry_run", "결과", "요약"];

  function formatPilotTime(value) {
    if (!value) return dash;
    var at = new Date(value);
    if (isNaN(at.getTime())) return String(value);
    return at.toLocaleString("ko-KR", {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
  }

  function renderPilotBoard(body) {
    var view = pilotBoardView(body);
    if (!view.available || !view.hasData) {
      renderTable("#pilotBoardRows", [], PILOT_COLS, view.message);
      var emptyNote = "마지막 확인 " + formatPilotTime(view.checkedAt);
      if (view.note) emptyNote += " · " + view.note;
      setText("#pilotBoardNote", emptyNote);
      return;
    }
    var rows = view.items.map(function (it) {
      return {
        "시각": formatPilotTime(it.at),
        "스크립트": it.script,
        "dry_run": it.dryRun ? "true (미리보기)" : "false (실행)",
        "결과": it.ok ? "성공" : "실패",
        "요약": it.summary
      };
    });
    renderTable("#pilotBoardRows", rows, PILOT_COLS, "기록 없음 — 통합 점검 0-6 단계를 기다리는 중");
    var summary = "마지막 확인 " + formatPilotTime(view.checkedAt) + " · 최근 기록 " + formatPilotTime(view.stats.lastAt)
      + " · 통과 " + num(view.stats.ok) + " · 실패 " + num(view.stats.failed) + " (최근 " + num(view.stats.total) + "건)";
    if (view.note) summary += " · " + view.note;
    setText("#pilotBoardNote", summary);
  }

  function loadPilotBoard() {
    return request("/pilot-log").then(function (res) {
      var body = res.body || {};
      if (res.status === 401) return { auth: true, code: body.error };
      if (res.status !== 200 || body.ok !== true) {
        renderPilotBoard({ ok: false, reason: body.error || ("HTTP_" + res.status), items: [] });
        return { ok: false, code: body.error || ("HTTP_" + res.status) };
      }
      renderPilotBoard(body);
      return { ok: true };
    }).catch(function () {
      renderPilotBoard(null);
      return { ok: false, code: "NETWORK" };
    });
  }

  /* Shopify 스토어 연동 현황 (2026-12-25) — `GET /api/operator/shopify-status`.
   * 상품 수·공개 상품·위탁 대기 주문·마진 가드 마지막 실행·마지막 주문 폴링 시각.
   * 스냅샷이 없으면 0으로 채우지 않고 KPI는 '—', 이유는 메모로 보여 준다. */
  function formatShopifyTime(value) {
    if (!value) return dash;
    var at = new Date(value);
    if (isNaN(at.getTime())) return dash;
    return at.toLocaleString("ko-KR", {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
    });
  }

  function setStatusValue(sel, text, kind) {
    var node = $(sel);
    if (!node) return;
    node.textContent = text;
    node.setAttribute("data-state", kind || "");
  }

  function renderShopifyStatus(body) {
    var view = shopifyStatusView(body);
    setKpi("#kpiShopifyProducts", view.products.total == null ? dash : num(view.products.total), view.products.total != null);
    setKpi("#kpiShopifyPublished", view.products.published == null ? dash : num(view.products.published), view.products.published != null);
    setKpi("#kpiShopifyPending", view.orders.pending == null ? dash : num(view.orders.pending), view.orders.pending != null);

    var mg = view.marginGuard;
    if (mg && mg.at) {
      var mgParts = [formatShopifyTime(mg.at)];
      if (mg.changes != null) mgParts.push(mg.changes > 0 ? "인상 " + num(mg.changes) + "건" : "변경 없음");
      if (mg.skipped != null) mgParts.push("건너뜀 " + num(mg.skipped));
      if (mg.apply === false) mgParts.push("미리보기");
      if (mg.ok === false) mgParts.push("실패");
      setStatusValue("#shopifyMarginState", mgParts.join(" · "), mg.ok === false ? "bad" : "ok");
    } else {
      setStatusValue("#shopifyMarginState", dash, "");
    }
    setStatusValue("#shopifyPollState", view.orders.lastPollAt ? formatShopifyTime(view.orders.lastPollAt) : dash, view.orders.lastPollAt ? "ok" : "");
    setStatusValue("#shopifySyncState", view.syncedAt ? formatShopifyTime(view.syncedAt) : dash, view.syncedAt ? "ok" : "");

    var noteParts = [];
    if (view.shop) noteParts.push(view.shop);
    noteParts.push("마지막 확인 " + formatShopifyTime(view.checkedAt));
    if (view.note) noteParts.push(view.note);
    setText("#shopifyNote", noteParts.join(" · "));
  }

  function loadShopifyStatus() {
    return request("/shopify-status").then(function (res) {
      var body = res.body || {};
      if (res.status === 401) return { auth: true, code: body.error };
      if (res.status !== 200 || body.ok !== true) {
        renderShopifyStatus({ ok: false, reason: body.error || ("HTTP_" + res.status) });
        return { ok: false, code: body.error || ("HTTP_" + res.status) };
      }
      renderShopifyStatus(body);
      return { ok: true };
    }).catch(function () {
      renderShopifyStatus(null);
      return { ok: false, code: "NETWORK" };
    });
  }

  /* 운영자 활동 로그 (2026-12-26) — `GET /api/operator/audit-log`의 최근 20건.
   * 역할·동작·대상·결과·상태코드·지연시간만 그린다(IP·UA·세션해시·user_id 없음).
   * 기록이 없거나 실패하면 지어내지 않고 빈 상태와 이유를 보여 준다. */
  var AUDIT_COLS = ["시각", "역할", "동작", "대상", "결과", "상태코드", "지연시간"];

  function renderAuditLog(body) {
    var view = auditLogView(body);
    if (!view.available || !view.hasData) {
      renderTable("#auditLogRows", [], AUDIT_COLS, view.message);
      var emptyNote = "마지막 확인 " + formatPilotTime(view.checkedAt);
      if (view.note) emptyNote += " · " + view.note;
      setText("#auditLogNote", emptyNote);
      return;
    }
    var rows = view.items.map(function (it) {
      return {
        "시각": formatPilotTime(it.at),
        "역할": it.role || dash,
        "동작": it.action,
        "대상": it.target || dash,
        "결과": it.outcomeLabel,
        "상태코드": it.statusCode == null ? dash : String(it.statusCode),
        "지연시간": it.latencyMs == null ? dash : num(it.latencyMs) + "ms"
      };
    });
    renderTable("#auditLogRows", rows, AUDIT_COLS, "활동 기록 없음 — 운영자 작업이 기록되면 여기에 표시됩니다.");
    var summary = "마지막 확인 " + formatPilotTime(view.checkedAt) + " · 최근 기록 " + formatPilotTime(view.stats.lastAt)
      + " · 거부·오류 " + num(view.stats.denied) + " (최근 " + num(view.stats.total) + "건 · IP·UA·세션해시·user_id 미노출)";
    if (view.note) summary += " · " + view.note;
    setText("#auditLogNote", summary);
  }

  function loadAuditLog() {
    return request("/audit-log").then(function (res) {
      var body = res.body || {};
      if (res.status === 401) return { auth: true, code: body.error };
      if (res.status !== 200 || body.ok !== true) {
        renderAuditLog({ ok: false, reason: body.error || ("HTTP_" + res.status), items: [] });
        return { ok: false, code: body.error || ("HTTP_" + res.status) };
      }
      renderAuditLog(body);
      return { ok: true };
    }).catch(function () {
      renderAuditLog(null);
      return { ok: false, code: "NETWORK" };
    });
  }

  /* Cafe24 자사몰 현황 (2026-12-26) — 공개 `GET /api/catalog`(Supabase catalog_inventory 30분 동기화).
   * 응답이 없거나 실패해도 다른 패널(요약·견적·Shopify)을 건드리지 않는 fail-safe 블록이다.
   * 자사몰 링크는 모델이 https로 검증한 주소만 href에 넣고, HTML 문자열은 쓰지 않는다. */
  function renderCafe24Store(body) {
    var view = cafe24StoreView(body);
    var hasVariants = view.variants.length > 0;
    setKpi("#kpiCafe24OnSale", hasVariants ? num(view.counts.onSale) : dash, hasVariants);
    setKpi("#kpiCafe24SoldOut", hasVariants ? num(view.counts.soldOut) : dash, hasVariants);
    setKpi("#kpiCafe24Variants", hasVariants ? num(view.counts.total) : dash, hasVariants);

    setStatusValue("#cafe24Product", view.productName || dash, view.productName ? "ok" : "");
    setStatusValue("#cafe24CatalogVersion", view.catalogVersion || dash, view.catalogVersion ? "ok" : "");
    setStatusValue("#cafe24SyncSource", view.inventorySourceLabel || dash, view.inventorySource === "catalog_inventory" ? "ok" : "");
    setStatusValue("#cafe24SyncTime", view.syncedAt ? formatShopifyTime(view.syncedAt) : dash, view.syncedAt ? "ok" : "");

    var tb = $("#cafe24Variants");
    if (tb) {
      tb.innerHTML = "";
      if (!hasVariants) {
        var emptyTr = el("tr");
        var emptyTd = el("td", "empty", view.variantsNote || "판매 옵션 정보가 없습니다.");
        emptyTd.colSpan = 4;
        emptyTr.appendChild(emptyTd);
        tb.appendChild(emptyTr);
      } else {
        view.variants.forEach(function (v) {
          var tr = el("tr");
          tr.appendChild(cellNode(v.name || v.sku));
          tr.appendChild(cellNode(v.sku));
          tr.appendChild(cellNode(v.priceLabel));
          var stateTd = document.createElement("td");
          stateTd.appendChild(el("span", "pill tone-" + v.tone, v.availabilityLabel));
          tr.appendChild(stateTd);
          tb.appendChild(tr);
        });
      }
    }

    var link = $("#cafe24StoreLink");
    if (link) {
      if (view.storeUrl) {
        link.href = view.storeUrl;
        link.textContent = (view.storeName || "Cafe24 자사몰") + " 상품 페이지 열기";
        link.hidden = false;
      } else {
        link.removeAttribute("href");
        link.hidden = true;
      }
    }

    var parts = [];
    if (!view.available || !view.hasData) {
      parts.push(view.message);
      if (view.note) parts.push(view.note);
    } else {
      parts.push("공개 /api/catalog 기준 · 옵션별 가격·품절 현황이며 주문·결제는 아직 연결되지 않았습니다.");
    }
    if (view.inventoryNote) parts.push(view.inventoryNote);
    if (view.storeLinkNote) parts.push(view.storeLinkNote);
    setText("#cafe24Note", parts.join(" · "));
  }

  function loadCafe24Catalog() {
    return fetch("/api/catalog", { cache: "no-store" }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: "INVALID_RESPONSE" }; })
        .then(function (body) { return { status: r.status, body: body }; });
    }).then(function (res) {
      var body = res.body || {};
      if (res.status !== 200 || body.ok !== true) {
        renderCafe24Store({ ok: false, reason: body.error || ("HTTP_" + res.status) });
        return { ok: false, code: body.error || ("HTTP_" + res.status) };
      }
      renderCafe24Store(body);
      return { ok: true };
    }).catch(function () {
      renderCafe24Store(null);
      return { ok: false, code: "NETWORK" };
    });
  }

  /* 외부 자료·환율·공개 피드 상태 (2026-12-27) — `GET /api/operator/market-snapshots` 최근 7일.
   * CNY→KRW 환율·출처, X 공개 반응 중복 제거 건수·검색어별 건수, 공개 피드 확인·동기화
   * 시각과 품절 수를 보여 준다. 스냅샷이 없으면 0으로 채우지 않고 KPI는 '—', 이유는
   * 메모로 보여 준다. 실패해도 다른 패널을 건드리지 않는 fail-safe 블록이다. */
  var MARKET_COLS = ["수집일", "CNY→KRW", "X 중복 제거", "공개 피드 품절", "피드 확인"];

  function renderMarketSnapshots(body) {
    var view = marketSnapshotsView(body);
    var latest = view.latest;
    var hasFx = Boolean(latest && latest.fxRate != null);
    var hasX = Boolean(latest && latest.xUniquePosts != null);
    var hasSoldOut = Boolean(latest && latest.feedSoldOutCount != null);
    setKpi("#kpiMarketFx", hasFx ? latest.fxLabel : dash, hasFx);
    setKpi("#kpiMarketXPosts", hasX ? num(latest.xUniquePosts) : dash, hasX);
    setKpi("#kpiMarketFeedSoldOut", hasSoldOut ? num(latest.feedSoldOutCount) : dash, hasSoldOut);

    setStatusValue("#marketFxSource", latest && latest.fxSourceLabel ? latest.fxSourceLabel : dash, latest && latest.fxSourceLabel ? "ok" : "");
    setStatusValue("#marketCollectedAt", latest && latest.collectedAt ? formatShopifyTime(latest.collectedAt) : dash, latest && latest.collectedAt ? "ok" : "");
    setStatusValue("#marketFeedChecked", latest && latest.feedCheckedAt ? formatShopifyTime(latest.feedCheckedAt) : dash, latest && latest.feedCheckedAt ? "ok" : "");
    setStatusValue("#marketFeedSynced", latest && latest.feedSyncedAt ? formatShopifyTime(latest.feedSyncedAt) : dash, latest && latest.feedSyncedAt ? "ok" : "");
    var hasQueries = Boolean(latest && latest.xQueries.length);
    var queryText = hasQueries
      ? latest.xQueries.map(function (q) { return q.query + " " + num(q.count); }).join(" · ")
      : dash;
    setStatusValue("#marketXQueries", queryText, hasQueries ? "ok" : "");

    var rows = view.trend.map(function (r) {
      return {
        "수집일": r.date,
        "CNY→KRW": r.fxLabel || dash,
        "X 중복 제거": r.xUniquePosts == null ? dash : num(r.xUniquePosts) + "건",
        "공개 피드 품절": r.feedSoldOutCount == null
          ? dash
          : num(r.feedSoldOutCount) + (r.feedItemsCount == null ? "" : " / " + num(r.feedItemsCount) + "개"),
        "피드 확인": r.feedCheckedAt ? formatShopifyTime(r.feedCheckedAt) : dash
      };
    });
    renderTable("#marketTrendRows", rows, MARKET_COLS, view.message || "외부 자료 스냅샷이 없습니다.");

    var parts = [];
    if (!view.hasData) {
      parts.push(view.message);
      if (view.note) parts.push(view.note);
    } else {
      parts.push("일별 스냅샷 " + num(view.stats.days) + "일 · 최근 수집 " + formatShopifyTime(latest.collectedAt));
      if (latest.xQueriesNote) parts.push(latest.xQueriesNote);
    }
    if (view.checkedAt) parts.push("마지막 확인 " + formatShopifyTime(view.checkedAt));
    setText("#marketNote", parts.join(" · "));
  }

  function loadMarketSnapshots() {
    return request("/market-snapshots").then(function (res) {
      var body = res.body || {};
      if (res.status === 401) return { auth: true, code: body.error };
      if (res.status !== 200 || body.ok !== true) {
        renderMarketSnapshots({ ok: false, reason: body.error || ("HTTP_" + res.status), items: [] });
        return { ok: false, code: body.error || ("HTTP_" + res.status) };
      }
      renderMarketSnapshots(body);
      return { ok: true };
    }).catch(function () {
      renderMarketSnapshots(null);
      return { ok: false, code: "NETWORK" };
    });
  }

  /* 재입고 알림 대기 (2026-12-27) — `GET /api/operator/restock-waitlist`.
   * 대기·알림 보냄·취소 건수, SKU별 대기 인원, 최근 신청 목록(연락처는 서버가 마스킹).
   * available:false(테이블 미적용·DB 미연결)면 0으로 채우지 않고 KPI는 '—'다.
   * 2027-01-02: 행의 「처리」 버튼은 PATCH /api/operator/restock-waitlist/:id —
   * 알림 보냄(notified)·취소(cancelled) 둘 다 연락처를 즉시 삭제한다(처리방침).
   * 버튼과 결과 문구(확인 상자 포함)는 restock-model.js가 정한다. */
  var RESTOCK_SKU_COLS = ["구성", "SKU", "대기"];
  var RESTOCK_COLS = ["신청 시각", "구성", "연락처(마스킹)", "유형", "상태", "처리"];
  var restockActing = false;

  function renderRestockWaitlist(body) {
    var view = restockWaitlistView(body);
    setKpi("#kpiRestockWaiting", view.kpis.waiting == null ? dash : num(view.kpis.waiting), view.kpis.waiting != null);
    setKpi("#kpiRestockNotified", view.kpis.notified == null ? dash : num(view.kpis.notified), view.kpis.notified != null);
    setKpi("#kpiRestockCancelled", view.kpis.cancelled == null ? dash : num(view.kpis.cancelled), view.kpis.cancelled != null);

    var skuRows = view.skus.map(function (row) {
      return { "구성": row.label, "SKU": row.sku, "대기": row.waiting == null ? dash : num(row.waiting) + "명" };
    });
    renderTable("#restockSkuRows", skuRows, RESTOCK_SKU_COLS, view.message || "SKU별 대기 현황이 없습니다.");
    renderRestockRows(view);

    var parts = [];
    if (!view.hasData) {
      parts.push(view.message);
      if (view.note && view.note !== view.message) parts.push(view.note);
    } else {
      parts.push("대기 " + num(view.kpis.waiting) + "명 · 전체 " + num(view.kpis.total) + "건");
      if (view.truncated) parts.push("최근 200건 기준 집계");
      parts.push("연락처는 서버에서 마스킹해 표시하며, 알림 보냄·취소 처리 시 즉시 삭제합니다");
    }
    if (view.checkedAt) parts.push("마지막 확인 " + formatShopifyTime(view.checkedAt));
    setText("#restockWaitlistNote", parts.join(" · "));
  }

  function renderRestockRows(view) {
    var tb = $("#restockWaitlistRows");
    if (!tb) return;
    while (tb.firstChild) tb.removeChild(tb.firstChild);
    if (!view.items.length) {
      var emptyRow = document.createElement("tr");
      var emptyCell = document.createElement("td");
      emptyCell.colSpan = RESTOCK_COLS.length;
      emptyCell.className = "empty";
      emptyCell.textContent = view.message || "아직 재입고 알림 신청이 없습니다.";
      emptyRow.appendChild(emptyCell);
      tb.appendChild(emptyRow);
      return;
    }
    view.items.forEach(function (it) {
      var tr = document.createElement("tr");
      [formatShopifyTime(it.createdAt), it.label, it.contact || dash, it.contactLabel || dash, it.statusLabel].forEach(function (value) {
        tr.appendChild(rowCells([value])[0]);
      });
      var actionCell = document.createElement("td");
      actionCell.className = "restock-action-cell";
      var actions = it.id == null ? [] : restockRowActions(it.status);
      actions.forEach(function (action) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = action.destructive ? "ghost restock-danger" : "ghost";
        button.textContent = action.label;
        button.setAttribute("data-restock-action", action.status);
        button.setAttribute("data-restock-id", String(it.id));
        button.addEventListener("click", function () { submitRestockAction(it.id, action, button); });
        actionCell.appendChild(button);
      });
      tr.appendChild(actionCell);
      tb.appendChild(tr);
    });
  }

  function setRestockAction(message, kind) {
    var el = $("#restockActionNote");
    if (!el) return;
    el.textContent = message || "";
    el.dataset.kind = kind || "";
  }

  function submitRestockAction(id, action, button) {
    if (restockActing) return;
    // 알림 보냄·취소 둘 다 연락처를 즉시 삭제하므로 확인 상자 뒤에만 보낸다.
    if (action.destructive && !window.confirm(action.confirm || "연락처를 즉시 삭제할까요? 되돌릴 수 없습니다.")) return;
    restockActing = true;
    button.disabled = true;
    setRestockAction(action.status === "cancelled" ? "취소·삭제 처리 중…" : "알림 보냄 처리 중…", "");
    request("/restock-waitlist/" + encodeURIComponent(String(id)), { method: "PATCH", body: { status: action.status } })
      .then(function (res) {
        var body = res.body || {};
        if (res.status === 401) return backToLogin();
        var outcome = restockActionOutcome(res.status, body);
        restockActing = false;
        if (outcome.ok) {
          setRestockAction(outcome.message, "ok");
          loadRestockWaitlist();
          return;
        }
        button.disabled = false;
        setRestockAction(outcome.message, "bad");
      }).catch(function () {
        restockActing = false;
        button.disabled = false;
        setRestockAction("서버에 연결하지 못했습니다. 반영됐는지 확실하지 않으니 새로고침해 확인하세요.", "bad");
      });
  }

  function loadRestockWaitlist() {
    return request("/restock-waitlist").then(function (res) {
      var body = res.body || {};
      if (res.status === 401) return { auth: true, code: body.error };
      if (res.status === 403) {
        // GUEST 등 권한 없는 계정은 이 블록만 보이지 않고, 다른 패널은 그대로 둔다.
        renderRestockWaitlist({ ok: false, reason: body.error || "ROLE_FORBIDDEN" });
        return { ok: true, skipped: true, code: body.error || "ROLE_FORBIDDEN" };
      }
      if (res.status !== 200 || body.ok !== true) {
        renderRestockWaitlist({ ok: false, reason: body.error || ("HTTP_" + res.status), items: [] });
        return { ok: false, code: body.error || ("HTTP_" + res.status) };
      }
      renderRestockWaitlist(body);
      return { ok: true };
    }).catch(function () {
      renderRestockWaitlist(null);
      return { ok: false, code: "NETWORK" };
    });
  }

  /* AI·메신저·데이터 연동 현황 (2027-01-01) — `GET /api/operator/integrations`.
   * 키 값은 응답에 없고, 환경변수 등록 여부만 상태 행으로 그린다. */
  function renderIntegrationStatus(body) {
    var view = integrationStatusView(body);
    var list = $("#integrationList");
    if (list) {
      while (list.firstChild) list.removeChild(list.firstChild);
      if (view.rows.length) {
        for (var i = 0; i < view.rows.length; i += 1) {
          var row = view.rows[i];
          var li = document.createElement("li");
          var name = document.createElement("span");
          name.textContent = row.label || row.id || "연동";
          var state = document.createElement("b");
          state.textContent = row.statusLabel;
          state.setAttribute("data-state", row.state);
          if (row.note) state.title = row.note;
          li.appendChild(name);
          li.appendChild(state);
          list.appendChild(li);
        }
      } else {
        var fallback = document.createElement("li");
        var fallbackName = document.createElement("span");
        fallbackName.textContent = "연동 상태";
        var fallbackState = document.createElement("b");
        fallbackState.textContent = "확인 불가";
        fallback.appendChild(fallbackName);
        fallback.appendChild(fallbackState);
        list.appendChild(fallback);
      }
    }
    setText("#integrationNote", view.note);
  }

  function loadIntegrationStatus() {
    return request("/integrations").then(function (res) {
      var body = res.body || {};
      if (res.status === 401) return { auth: true };
      if (res.status === 403) {
        return { ok: true, skipped: true };
      }
      if (res.status !== 200 || body.ok !== true) {
        return { ok: false, code: body.error || ("HTTP_" + res.status) };
      }
      var block = $("#integrationsBlock");
      if (block) block.hidden = false;
      renderIntegrationStatus(body);
      return { ok: true };
    }).catch(function () {
      renderIntegrationStatus(null);
      return { ok: false, code: "NETWORK" };
    });
  }

  var STATUS = {
    REQUESTED: "접수", CONTACTED: "연락함", QUOTED: "견적 발송",
    ORDERED: "주문", CLOSED: "종료", CANCELLED: "취소"
  };

  /* B2B 견적 회신 (2026-12-16) — 대기 견적 패널에서 ADMIN이 상태·메모를 바꿉니다.
   * 전이표·300자 제한은 서버(platform/lib/operator/quote-reply.mjs)가 다시 검사합니다. */
  var QUOTE_NEXT = {
    REQUESTED: ["CONTACTED", "QUOTED", "CLOSED", "CANCELLED"],
    CONTACTED: ["QUOTED", "CLOSED", "CANCELLED"],
    QUOTED: ["ORDERED", "CLOSED", "CANCELLED"],
    ORDERED: ["CLOSED", "CANCELLED"],
    CLOSED: [],
    CANCELLED: []
  };
  var QUOTE_MEMO_MAX = 300;
  var canReplyQuotes = false;
  var quoteSaving = false;

  function quoteStatusOptions(current) {
    var list = [current];
    (QUOTE_NEXT[current] || []).forEach(function (s) { if (list.indexOf(s) === -1) list.push(s); });
    return list;
  }

  function setQuoteAction(text, kind) {
    var el = $("#quoteActionStatus");
    if (!el) return;
    el.textContent = text;
    el.dataset.kind = kind || "";
  }

  function cellNode(value) {
    var td = document.createElement("td");
    td.textContent = value == null ? "" : String(value);
    return td;
  }

  function day(value) {
    if (!value) return "";
    var at = new Date(value);
    if (isNaN(at.getTime())) return String(value).slice(0, 10);
    return at.toLocaleDateString("ko-KR", { year: "2-digit", month: "2-digit", day: "2-digit" });
  }

  function renderQuotes(quotes) {
    var tb = $("#recentQuotes");
    if (!tb) return;
    tb.innerHTML = "";
    if (!quotes || !quotes.length) {
      var emptyTr = document.createElement("tr");
      var emptyTd = document.createElement("td");
      emptyTd.colSpan = canReplyQuotes ? 7 : 6;
      emptyTd.className = "empty";
      emptyTd.textContent = "대기 중인 견적이 없습니다.";
      emptyTr.appendChild(emptyTd);
      tb.appendChild(emptyTr);
      return;
    }
    quotes.forEach(function (q) {
      var tr = document.createElement("tr");
      if (q.request_code) tr.setAttribute("data-quote-code", q.request_code);
      tr.appendChild(cellNode(day(q.created_at)));
      tr.appendChild(cellNode(q.company || ""));
      tr.appendChild(cellNode(q.quantity == null ? "" : num(q.quantity)));
      tr.appendChild(cellNode(q.total_amount == null ? "" : won(q.total_amount)));
      tr.appendChild(cellNode(STATUS[q.status] || q.status || ""));
      /* 견적서 원클릭 출력(2026-12-27) — 행의 스냅샷 값으로 KORUAL B2B 견적서를 만들어
       * 모달을 연다. 인쇄/PDF 저장은 모달 툴바의 버튼이 window.print()를 부른다. */
      var printCell = document.createElement("td");
      printCell.className = "quote-print-cell";
      var printButton = document.createElement("button");
      printButton.type = "button";
      printButton.className = "ghost";
      printButton.textContent = "견적서 출력";
      printButton.setAttribute("aria-label", (q.request_code || q.company || "견적") + " 견적서 출력");
      printButton.addEventListener("click", function () {
        var sheet = buildQuoteSheet(q);
        if (!sheet || !openQuoteSheet(document, window, sheet)) {
          setQuoteAction("견적서를 열지 못했습니다(견적번호 또는 화면 요소를 확인해 주세요).", "bad");
        }
      });
      printCell.appendChild(printButton);
      tr.appendChild(printCell);
      if (canReplyQuotes) {
        var actionCell = document.createElement("td");
        actionCell.className = "quote-reply-cell";
        var select = document.createElement("select");
        select.setAttribute("aria-label", (q.request_code || "") + " 상태");
        quoteStatusOptions(q.status || "REQUESTED").forEach(function (s) {
          var opt = document.createElement("option");
          opt.value = s;
          opt.textContent = (STATUS[s] || s) + " (" + s + ")";
          if (s === q.status) opt.selected = true;
          select.appendChild(opt);
        });
        select.value = q.status || "REQUESTED";
        var memo = document.createElement("input");
        memo.type = "text";
        memo.maxLength = QUOTE_MEMO_MAX;
        memo.value = typeof q.memo === "string" ? q.memo : "";
        memo.placeholder = "회신 메모";
        memo.setAttribute("aria-label", (q.request_code || "") + " 회신 메모");
        var button = document.createElement("button");
        button.type = "button";
        button.className = "ghost";
        button.textContent = "저장";
        button.addEventListener("click", function () {
          submitQuoteReply(q.request_code, select, memo, button);
        });
        actionCell.appendChild(select);
        actionCell.appendChild(memo);
        actionCell.appendChild(button);
        tr.appendChild(actionCell);
      }
      tb.appendChild(tr);
    });
  }

  function submitQuoteReply(code, select, memoInput, button) {
    if (!canReplyQuotes || quoteSaving) return;
    var status = String(select.value || "").toUpperCase();
    var memo = String(memoInput.value || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
    if (Array.from(memo).length > QUOTE_MEMO_MAX) {
      setQuoteAction("메모는 300자까지 입력할 수 있습니다.", "bad");
      return;
    }
    quoteSaving = true;
    button.disabled = true; select.disabled = true; memoInput.disabled = true;
    button.textContent = "저장 중…";
    setQuoteAction(code + " 저장 중…", "");
    request("/b2b-quotes/" + encodeURIComponent(code), { method: "PATCH", body: { status: status, memo: memo } })
      .then(function (res) {
        var body = res.body || {};
        if (res.status === 401) return backToLogin();
        if (res.status === 200 && body.ok === true && body.quote && body.quote.request_code) {
          quoteSaving = false;
          setQuoteAction("견적 " + code + " " + (body.changed === false ? "변경된 내용이 없습니다." : "상태·메모를 저장했습니다."), "ok");
          loadQuotes();
          return;
        }
        quoteSaving = false;
        button.disabled = false; select.disabled = false; memoInput.disabled = false;
        button.textContent = "저장";
        if (res.status === 409 && body.error === "INVALID_STATUS_TRANSITION") {
          setQuoteAction("현재 상태에서는 그 상태로 바꿀 수 없습니다. 새로고침 후 허용된 상태 중에서 고르세요.", "bad");
        } else {
          setQuoteAction("저장하지 못했습니다 (" + (body.error || ("HTTP_" + res.status)) + ").", "bad");
        }
      }).catch(function () {
        quoteSaving = false;
        button.disabled = false; select.disabled = false; memoInput.disabled = false;
        button.textContent = "저장";
        setQuoteAction("서버에 연결하지 못했습니다. 저장되었는지 확실하지 않으니 새로고침해 확인하세요.", "bad");
      });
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

  function setStateNode(sel, text, kind) {
    var nodes = document.querySelectorAll(sel);
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].textContent = text;
      nodes[i].setAttribute("data-state", kind || "");
    }
  }

  function setSheetSource(ok, detail) {
    var el = $("#sheetSource");
    if (el) {
      el.className = "badge " + (ok ? "ok" : "bad");
      el.textContent = ok ? ("Sheets · Apps Script" + (detail ? " " + detail : "")) : "Sheets 미연결";
    }
    // 홈 · 오늘('정기 자동화 상태')과 시스템 · 보안('운영시트 · DB 연동')에 같은 상태를 적는다.
    setStateNode("#autoSheetsState, #systemSheetsState", ok ? ("연결됨" + (detail ? " · " + detail : "")) : "미연결", ok ? "ok" : "bad");
  }

  function markSummaryUnavailable(note) {
    setSheetSource(false, "");
    setDash("#kpiTodayOrders");
    setText("#kpiTodaySales", dash);
    setText("#kpiTodayMargin", dash);
    setText("#kpiMonthSales", dash);
    setDash("#kpiSoldOut");
    renderTable("#recentOrders", [], ["주문일", "채널", "주문번호", "SKU", "수량", "결제금액", "배송상태"],
      "운영시트 요약을 불러오지 못했습니다.");
    renderTable("#recentContent", [], ["날짜", "카테고리", "상품명", "상태"],
      "운영시트 요약을 불러오지 못했습니다.");
    resetExtraBlocks("운영시트 요약을 불러오지 못했습니다.");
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
    var checked = String(body.checkedAt || "");
    var time = "";
    try {
      if (checked) time = new Date(checked).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    } catch (e) { time = ""; }
    setSheetSource(true, time);
    renderTable("#recentOrders", body.recentOrders, ["주문일", "채널", "주문번호", "SKU", "수량", "결제금액", "배송상태"],
      "아직 기록된 주문이 없습니다.");
    renderTable("#recentContent", body.recentContent, ["날짜", "카테고리", "상품명", "상태"],
      "등록된 상품이 없습니다.");
    renderDeadlines(body);
    renderThreads(body);
    renderAutomations(body);
    renderBriefingSheet(body);
    renderDecisionsSheet(body);
    renderMonthlyPnl(body);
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

  function start(user, capabilities) {
    var sheetLink = $("#sheetLink");
    if (sheetLink && window.KORUAL_CONFIG && window.KORUAL_CONFIG.sheetUrl) sheetLink.href = window.KORUAL_CONFIG.sheetUrl;
    var sheetLinks = document.querySelectorAll("[data-sheet-link]");
    for (var s = 0; s < sheetLinks.length; s += 1) {
      if (window.KORUAL_CONFIG && window.KORUAL_CONFIG.sheetUrl) sheetLinks[s].href = window.KORUAL_CONFIG.sheetUrl;
    }
    var cloudLink = $("#cloudLink");
    if (cloudLink && window.KORUAL_CONFIG && window.KORUAL_CONFIG.cloudUrl) cloudLink.href = window.KORUAL_CONFIG.cloudUrl;
    var cloudLinks = document.querySelectorAll("[data-cloud-link]");
    for (var c = 0; c < cloudLinks.length; c += 1) {
      if (window.KORUAL_CONFIG && window.KORUAL_CONFIG.cloudUrl) cloudLinks[c].href = window.KORUAL_CONFIG.cloudUrl;
    }
    setStateNode("#autoBffState, #systemBffState", "연결됨", "ok");
    var role = String((capabilities && capabilities.role) || (user && user.role) || "").toUpperCase();
    canReplyQuotes = role === "ADMIN";
    // 견적서 모달의 닫기·바깥 클릭·Esc·「인쇄 / PDF 저장」 → window.print() 연결.
    bindQuoteSheet(document, window);
    var replyHead = $("#quoteReplyHead");
    if (replyHead) replyHead.hidden = !canReplyQuotes;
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
        loadIntegrationStatus().then(function (integration) {
          if (integration && integration.auth) backToLogin();
        });
        return Promise.all([loadSummary(), loadPilotBoard(), loadShopifyStatus(), loadAuditLog(), loadCafe24Catalog(), loadMarketSnapshots(), loadRestockWaitlist()]).then(function (all) {
          var summary = all[0];
          var pilot = all[1];
          var shopify = all[2];
          var audit = all[3];
          var cafe24 = all[4];
          var market = all[5];
          var restock = all[6];
          if (summary.auth || pilot.auth || shopify.auth || audit.auth || market.auth || restock.auth) return backToLogin();
          // 공개 카탈로그(Cafe24 자사몰)는 실패해도 다른 패널의 연결 배지·오류 상자를 바꾸지 않는다.
          if (!cafe24.ok) {
            setText("#cafe24Note", "Cafe24 자사몰 현황을 불러오지 못했습니다 (" + (cafe24.code || "UNKNOWN") + "). 다른 패널은 정상입니다.");
          }
          if (result.ok && summary.ok && pilot.ok && shopify.ok && audit.ok && market.ok && restock.ok) {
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
          if (!pilot.ok) {
            setText("#pilotBoardNote", "파일럿 기록을 불러오지 못했습니다 (" + (pilot.code || "UNKNOWN") + "). 로그인·요약은 정상입니다.");
          }
          if (!shopify.ok) {
            setText("#shopifyNote", "Shopify 현황을 불러오지 못했습니다 (" + (shopify.code || "UNKNOWN") + "). 로그인·요약은 정상입니다.");
          }
          if (!audit.ok) {
            setText("#auditLogNote", "활동 로그를 불러오지 못했습니다 (" + (audit.code || "UNKNOWN") + "). 로그인·요약은 정상입니다.");
          }
          if (!market.ok) {
            setText("#marketNote", "외부 자료·환율·피드 상태를 불러오지 못했습니다 (" + (market.code || "UNKNOWN") + "). 로그인·요약은 정상입니다.");
          }
          if (!restock.ok) {
            setText("#restockWaitlistNote", "재입고 알림 대기를 불러오지 못했습니다 (" + (restock.code || "UNKNOWN") + "). 로그인·요약은 정상입니다.");
          }
        });
      }).catch(function () {
        badge("연결 실패", "bad");
        setStateNode("#autoBffState, #systemBffState", "연결 실패", "bad");
        fail("서버에 연결하지 못했습니다. 잠시 뒤 새로고침해 주세요.");
      });
    }

    refresh();
    setInterval(refresh, 120000); // 2분마다 자동 갱신
  }

  /* 헤더 커밋 배지 — `/api/version`이 알려 주는 실제 배포 커밋(예: main b61cb32).
   * 실패해도 오류 상자·연결 배지는 건드리지 않고 조용히 '버전 확인 불가'로 둔다. */
  function loadVersion() {
    var el = $("#versionBadge");
    if (!el) return;
    function unavailable() {
      el.textContent = "버전 확인 불가";
      el.title = "배포된 커밋";
    }
    try {
      fetch("/api/version", { cache: "no-store" })
        .then(function (r) { return r.json(); })
        .then(function (body) {
          var label = versionLabel(body);
          if (!label) { unavailable(); return; }
          el.textContent = label;
          var env = body && typeof body.environment === "string" ? body.environment : "";
          el.title = "배포된 커밋" + (env ? " · " + env : "");
        })
        .catch(unavailable);
    } catch (e) {
      unavailable();
    }
  }

  loadVersion();

  // 1) 세션이 살아 있는지 서버에 묻는다. 쿠키만으로 판단하지 않는다.
  request("/session").then(function (res) {
    if (res.status === 200 && res.body && res.body.ok) return start(res.body.user, res.body.capabilities);
    if (res.status === 401) return backToLogin();
    var code = (res.body || {}).error || ("HTTP_" + res.status);
    setText("#todayLabel", new Date().toLocaleDateString("ko-KR"));
    badge("연결 실패", "bad");
    setStateNode("#autoBffState, #systemBffState", "연결 실패 (" + code + ")", "bad");
    fail("운영자 API에 연결하지 못했습니다 (" + code + ").");
    if (code === "SERVICE_NOT_CONFIGURED" || code === "BFF_DISABLED") {
      // 설정 문제는 로그인 화면으로 되돌려도 같으므로 화면에 이유를 남긴다.
      setText("#whoami", "");
    }
  }).catch(function () {
    badge("연결 실패", "bad");
    setStateNode("#autoBffState, #systemBffState", "연결 실패", "bad");
    fail("서버에 연결하지 못했습니다.");
  });
})();
