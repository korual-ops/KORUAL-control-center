/* integration-model.js — /cc 06 시스템·보안의 연동 현황 뷰.
 * 순수 함수: DOM·네트워크·저장소를 쓰지 않는다.
 * 서버가 준 그룹·항목을 그대로 상태 행으로 바꾸고, 실패하면 이유 코드와 안내만 남긴다.
 */

function text(value, max) {
  var s = value === null || value === undefined ? "" : String(value).trim();
  if (!s) return "";
  return max && s.length > max ? s.slice(0, max) : s;
}

var STATUS_LABELS = {
  CONNECTED: "설정됨",
  NOT_CONFIGURED: "미설정"
};

export function integrationStatusView(payload) {
  if (!payload || typeof payload !== "object" || payload.ok !== true) {
    var reason = payload && typeof payload.reason === "string" && payload.reason
      ? payload.reason
      : "INTEGRATION_STATUS_UNAVAILABLE";
    return {
      ok: false,
      code: reason,
      rows: [],
      summary: null,
      checkedAt: "",
      note: "연동 현황을 불러오지 못했습니다 (" + reason + "). 로그인·다른 패널은 정상입니다."
    };
  }

  var rows = [];
  var groups = Array.isArray(payload.groups) ? payload.groups : [];
  for (var g = 0; g < groups.length; g += 1) {
    var group = groups[g] || {};
    var items = Array.isArray(group.items) ? group.items : [];
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i] || {};
      var configured = item.configured === true || item.status === "CONNECTED";
      rows.push({
        id: text(item.id, 60),
        label: text(group.label, 40) + (group.label ? " · " : "") + text(item.name, 80),
        status: configured ? "CONNECTED" : "NOT_CONFIGURED",
        statusLabel: configured ? STATUS_LABELS.CONNECTED : STATUS_LABELS.NOT_CONFIGURED,
        state: configured ? "ok" : "bad",
        note: text(item.note, 240)
      });
    }
  }

  var summary = payload.summary && typeof payload.summary === "object" ? payload.summary : {};
  var connected = Number.isFinite(Number(summary.connected)) ? Number(summary.connected) : 0;
  var total = Number.isFinite(Number(summary.total)) ? Number(summary.total) : rows.length;
  var parts = [];
  if (rows.length) parts.push(connected + "/" + total + " 설정됨");
  if (payload.checked_at) parts.push("확인 " + text(payload.checked_at, 40));
  parts.push("키 값은 표시하지 않고 등록 여부만 확인합니다");

  return {
    ok: true,
    code: "",
    rows: rows,
    summary: { connected: connected, total: total, not_configured: Math.max(0, total - connected) },
    checkedAt: text(payload.checked_at, 40),
    note: parts.join(" · ")
  };
}
