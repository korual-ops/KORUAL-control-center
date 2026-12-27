/* /cc 요약 확장 블록 — 순수 함수 (DOM·네트워크·저장소 없음)
 *
 * 운영시트 요약(`/automation/summary`)의 Briefing · Automations · Decisions ·
 * Content(Threads) 블록과 최근 6개월 월별 손익(`monthly`)을 화면이 그대로 그릴 수 있는
 * 값으로 바꾼다.
 *
 * 서버가 새 필드를 주지 않거나(구버전 Apps Script v12 이하) 비어 있으면 0을 채우지 않고
 * `available: false`(또는 `hasData: false`)로 돌려주어, 화면이 '—'와 안내 문구
 * ("Apps Script 새 버전 배포 후 표시됩니다.")를 보여 주게 한다. 없는 마감을
 * 만들어내지 않는다.
 */

export const DEPLOY_NOTE = 'Apps Script 새 버전 배포 후 표시됩니다.';
export const DASH = '—';
export const MONTHLY_EMPTY_MESSAGE = '아직 월별 손익 데이터가 없습니다.';
export const MONTHLY_LIMIT = 6;

function text(value, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, max);
}

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

/** Briefing 탭에서 뽑은 마감 행. 없으면 빈 목록과 안내. */
export function deadlinesView(body) {
  const raw = body && Array.isArray(body.deadlines) ? body.deadlines : null;
  if (!raw) return { available: false, items: [], message: DEPLOY_NOTE };
  const items = raw
    .filter((row) => row && typeof row === 'object')
    .slice(0, 10)
    .map((row) => ({
      label: text(row.label) || '(제목 없음)',
      due: text(row.due),
      note: text(row.note, 200)
    }));
  return {
    available: true,
    items,
    message: items.length ? '' : '운영시트 Briefing 탭에 D-·마감으로 볼 수 있는 행이 없습니다.'
  };
}

/** Content 탭 Threads 행 집계. 게시 수·조회수 합·반응 합·평균 조회·최근 3건. */
export function threadsView(body) {
  const t = body && body.threads;
  const valid = t && typeof t === 'object' && !Array.isArray(t) && Array.isArray(t.recent);
  if (!valid) return { available: false, hasData: false, message: DEPLOY_NOTE, stats: null, recent: [] };
  const posts = count(t.posts);
  const recent = t.recent
    .filter((row) => row && typeof row === 'object')
    .slice(0, 3)
    .map((row) => ({
      date: text(row.date),
      category: text(row.category),
      title: text(row.title, 120),
      views: count(row.views),
      likes: count(row.likes),
      comments: count(row.comments),
      reposts: count(row.reposts)
    }));
  if (!posts) {
    return {
      available: true,
      hasData: false,
      message: '운영시트 Content 탭에 Threads 게시 행이 없습니다.',
      stats: null,
      recent: []
    };
  }
  const measured = count(t.measured);
  return {
    available: true,
    hasData: true,
    message: '',
    stats: {
      posts,
      measured,
      views: count(t.views),
      avgViews: measured ? count(t.avgViews) : null,
      likes: count(t.likes),
      comments: count(t.comments),
      reposts: count(t.reposts)
    },
    recent
  };
}

/** Automations 탭: 가동·예약·비활성 개수와 상위 20개 목록. */
export function automationsView(body) {
  const a = body && body.automations;
  const valid = a && typeof a === 'object' && !Array.isArray(a) && Array.isArray(a.items);
  if (!valid) return { available: false, hasData: false, message: DEPLOY_NOTE, stats: null, items: [] };
  const items = a.items
    .filter((row) => row && typeof row === 'object' && text(row.name))
    .slice(0, 20)
    .map((row) => ({
      name: text(row.name),
      schedule: text(row.schedule),
      state: text(row.state),
      next: text(row.next),
      last: text(row.last)
    }));
  const total = count(a.total);
  if (!total && !items.length) {
    return {
      available: true,
      hasData: false,
      message: '운영시트 Automations 탭에 자동화 행이 없습니다.',
      stats: null,
      items: []
    };
  }
  const rawInactive = a.inactive;
  const inactive = rawInactive === null || rawInactive === undefined || !Number.isFinite(Number(rawInactive))
    ? null
    : count(rawInactive);
  return {
    available: true,
    hasData: true,
    message: '',
    stats: {
      active: count(a.active),
      scheduled: count(a.scheduled),
      inactive,
      total: total || items.length
    },
    items
  };
}

/** Briefing 탭의 생성 시각·기준일과 핵심 KPI 표. */
export function briefingSheetView(body) {
  const b = body && body.briefing;
  const valid = b && typeof b === 'object' && !Array.isArray(b) && Array.isArray(b.kpi);
  if (!valid) return { available: false, hasData: false, message: DEPLOY_NOTE, meta: '', kpi: [] };
  const kpi = b.kpi
    .filter((row) => row && typeof row === 'object' && text(row.label))
    .map((row) => ({
      label: text(row.label),
      value: text(row.value) || DASH,
      note: text(row.note)
    }));
  const generatedAt = text(b.generatedAt);
  const baseDate = text(b.baseDate);
  const meta = '기준일 ' + (baseDate || DASH) + ' · 생성 ' + (generatedAt || DASH);
  if (!kpi.length) {
    return {
      available: true,
      hasData: false,
      message: '운영시트 Briefing 탭에 핵심 KPI 행이 없습니다.',
      meta,
      kpi: []
    };
  }
  return { available: true, hasData: true, message: '', meta, kpi };
}

/**
 * 월별 손익 — `summary.monthly`(운영시트 Orders 탭의 최근 6개월, 최신 월 먼저)를
 * 「월 · 주문 · 매출 · 공헌이익 · 이익률」 표 값으로 바꾼다.
 * - `monthly`가 배열이 아니면(구버전 Apps Script 응답) available:false + DEPLOY_NOTE.
 * - 배열이지만 쓸 수 있는 달이 없으면 available:true, hasData:false + 빈 상태 문구.
 * - 월은 KST `YYYY-MM`(01~12월)만 받고, 잘못된 행·중복 달·숫자가 아닌 값은 버린다.
 *   주문 수는 0 이상 정수, 매출은 0 이상만 인정하고 공헌이익은 음수(손실)도 그대로 둔다.
 * - 이익률 = 공헌이익 / 매출 × 100(소수 첫째 자리), 매출이 0이면 null(화면은 '—').
 * - 최신 월 먼저 최대 6개월(MONTHLY_LIMIT).
 */
export function monthlyView(body) {
  const raw = body && Array.isArray(body.monthly) ? body.monthly : null;
  if (!raw) return { available: false, hasData: false, message: DEPLOY_NOTE, rows: [] };
  const byMonth = new Map();
  for (const row of raw) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const month = text(row.month, 64);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) continue;
    if (byMonth.has(month)) continue;
    const ordersRaw = Number(row.orders);
    const orders = Number.isFinite(ordersRaw) && ordersRaw >= 0 ? Math.round(ordersRaw) : 0;
    const salesRaw = Number(row.sales);
    const sales = Number.isFinite(salesRaw) && salesRaw >= 0 ? Math.round(salesRaw) : 0;
    const marginRaw = Number(row.margin);
    const margin = Number.isFinite(marginRaw) ? Math.round(marginRaw) : 0;
    const marginRate = sales > 0 ? Math.round((margin / sales) * 1000) / 10 : null;
    byMonth.set(month, { month: month, orders: orders, sales: sales, margin: margin, marginRate: marginRate });
  }
  const rows = [...byMonth.values()]
    .sort((a, b) => (a.month < b.month ? 1 : (a.month > b.month ? -1 : 0)))
    .slice(0, MONTHLY_LIMIT);
  return {
    available: true,
    hasData: rows.length > 0,
    message: rows.length ? '' : MONTHLY_EMPTY_MESSAGE,
    rows: rows
  };
}

/** Decisions 탭: 결정 대기 건수와 상위 6건. */
export function decisionsView(body) {
  const d = body && body.decisions;
  const valid = d && typeof d === 'object' && !Array.isArray(d) && Array.isArray(d.items);
  if (!valid) return { available: false, message: DEPLOY_NOTE, count: null, rows: [] };
  const rows = d.items
    .filter((row) => row && typeof row === 'object' && text(row.item))
    .slice(0, 6)
    .map((row) => ({
      date: text(row.date),
      item: text(row.item),
      waiting: text(row.waiting),
      age: text(row.age)
    }));
  const total = count(d.count);
  return {
    available: true,
    count: total,
    rows,
    message: rows.length ? '' : (total ? '' : '운영시트 Decisions 탭에 결정 대기 항목이 없습니다.')
  };
}
