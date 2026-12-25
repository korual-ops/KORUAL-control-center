/* /cc 자동화 파일럿 보드 — 순수 변환 (DOM·네트워크·저장소 없음)
 *
 * `GET /api/operator/pilot-log`가 돌려준 최근 20건(`{at, script, dry_run,
 * summary, ok}`)을 화면이 그대로 그릴 수 있는 값으로 바꾼다.
 *
 * 원칙:
 * - 기록이 없으면(테이블 미적용·동기화 전) 빈 상태 문구를 그대로 돌려준다:
 *   "기록 없음 — 통합 점검 0-6 단계를 기다리는 중". 0건을 성공처럼 꾸미지 않는다.
 * - API가 오류를 냈을 때(응답 없음·ok !== true)는 '불러오지 못했습니다'로 구분한다.
 * - `source`·`reason`은 왜 기록이 없는지 한 줄 메모로 남긴다.
 */

export const PILOT_LIMIT = 20;
export const PILOT_EMPTY_MESSAGE = '기록 없음 — 통합 점검 0-6 단계를 기다리는 중';
export const PILOT_UNAVAILABLE_MESSAGE = '파일럿 기록을 불러오지 못했습니다.';

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, max);
}

/** 실패·빈 상태의 이유 코드를 사람이 읽는 메모로 바꾼다. 모르는 코드는 빈 문자열. */
export function pilotReasonNote(reason) {
  switch (text(reason)) {
    case 'PILOT_LOG_TABLE_MISSING':
      return 'Supabase pilot_log 테이블이 아직 없습니다 — 마이그레이션 SQL 적용·동기화 후 표시됩니다.';
    case 'PILOT_LOG_NOT_CONFIGURED':
      return 'Supabase 환경변수가 없어 파일럿 기록을 읽지 못했습니다.';
    case 'PILOT_LOG_TIMEOUT':
      return 'Supabase 응답이 늦어 파일럿 기록을 읽지 못했습니다.';
    case 'PILOT_LOG_UNAVAILABLE':
      return 'Supabase에 연결하지 못해 파일럿 기록을 읽지 못했습니다.';
    case 'PILOT_LOG_INVALID':
      return '파일럿 기록 응답을 해석하지 못했습니다.';
    case 'PILOT_LOG_EMPTY':
      return '아직 동기화된 파일럿 기록이 없습니다.';
    default:
      return '';
  }
}

/**
 * @param {object|null|undefined} body `/api/operator/pilot-log` 응답
 * @returns {{available:boolean, hasData:boolean, message:string, note:string,
 *            checkedAt:string, stats:object|null, items:Array}}
 */
export function pilotBoardView(body) {
  const unusable = !body || typeof body !== 'object' || body.ok !== true || !Array.isArray(body.items);
  if (unusable) {
    return {
      available: false,
      hasData: false,
      message: PILOT_UNAVAILABLE_MESSAGE,
      note: pilotReasonNote(body && typeof body === 'object' ? body.reason : ''),
      checkedAt: '',
      stats: null,
      items: []
    };
  }

  const checkedAt = text(body.checked_at);
  const note = pilotReasonNote(body.reason);
  const items = [];
  for (const row of body.items) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const at = text(row.at);
    const script = text(row.script, 120);
    if (!at || !script) continue;
    items.push({
      at: at,
      script: script,
      dryRun: row.dry_run === true,
      summary: text(row.summary, 300),
      ok: row.ok === true
    });
    if (items.length >= PILOT_LIMIT) break;
  }

  if (!items.length) {
    return {
      available: true,
      hasData: false,
      message: PILOT_EMPTY_MESSAGE,
      note: note,
      checkedAt: checkedAt,
      stats: null,
      items: []
    };
  }

  let okCount = 0;
  let dryRunCount = 0;
  for (const item of items) {
    if (item.ok) okCount += 1;
    if (item.dryRun) dryRunCount += 1;
  }
  return {
    available: true,
    hasData: true,
    message: '',
    note: note,
    checkedAt: checkedAt,
    stats: {
      total: items.length,
      ok: okCount,
      failed: items.length - okCount,
      dryRun: dryRunCount,
      real: items.length - dryRunCount,
      lastAt: items[0].at
    },
    items: items
  };
}
