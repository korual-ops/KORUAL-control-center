/* /cc 필수 6개 카테고리 메뉴 — 모델 (순수 함수, DOM·네트워크·저장소 없음)
 *
 * 대표가 정한 운영 카테고리 6개가 /cc 대시보드의 메뉴 순서이자 화면 구조다.
 * 이 파일은 그 구조(카테고리·항목·데이터 연결 상태)를 값으로만 들고 있고,
 * 브라우저에서는 `/cc/menu.js`가, 테스트에서는
 * `platform/test/cc-menu.test.js`가 같은 파일을 읽는다.
 *
 * 이 파일이 지키는 것
 * - **순서와 이름을 한 곳에 둔다.** dashboard.html의 탭·패널과 이 모델이
 *   어긋나면 테스트가 먼저 실패한다.
 * - **연결되지 않은 것을 연결됐다고 쓰지 않는다.** 각 항목의 state는
 *   `live`(지금 실제 값이 온다), `partial`(일부만 실제 값·나머지는 안내),
 *   `planned`(연결된 API 없음) 셋뿐이다.
 * - **항목은 상태 순으로 둔다.** 영역 안에서 live → partial → planned.
 *   dashboard.html의 블록 순서와 각 블록의 `.cat-state` 배지도 이 순서·상태와 같다.
 */

export const DEFAULT_CATEGORY = 'home';

/** 항목의 데이터 연결 상태와 화면에 쓰는 말. */
export const STATE_LABELS = Object.freeze({
  live: '연결됨',
  partial: '일부 연결',
  planned: '준비 중'
});

/** 필수 6개 카테고리. 배열 순서가 곧 메뉴 순서다. */
export const CATEGORIES = Object.freeze([
  Object.freeze({
    id: 'home',
    no: '01',
    label: '홈 · 오늘',
    summary: '오늘 브리핑, 결정대기, 마감 알림, 정기 자동화 상태',
    items: Object.freeze([
      Object.freeze({ key: 'briefing', label: '오늘 브리핑', state: 'live', source: '운영시트 summary — 오늘 주문·매출·공헌이익 + Briefing 탭 핵심 KPI (2026-12-26 라이브 확인)' }),
      Object.freeze({ key: 'decisions', label: '결정 대기', state: 'live', source: '운영시트 Decisions 탭 결정 대기 + 주문 파이프라인 주문 처리 할 일 (2026-12-26 라이브 확인)' }),
      Object.freeze({ key: 'automation-status', label: '정기 자동화 상태', state: 'live', source: '운영시트 요약(Apps Script)·운영자 BFF 세션·2분 자동 갱신 배지 — 2026-12-26 라이브 확인' }),
      Object.freeze({ key: 'deadlines', label: '마감 알림', state: 'live', source: '운영시트 Briefing 탭의 D-·마감 행 → /automation/summary.deadlines (마감 행이 없으면 빈 상태로 정직하게 표시 · 2026-12-26 라이브 확인)' })
    ])
  }),
  Object.freeze({
    id: 'orders',
    no: '02',
    label: '주문 · 물류 · 재고',
    summary: '채널별 주문·출고, SKU 재고·품절, 재입고 알림 대기, 송월샵·포장재 발주, B2B 견적·정산',
    items: Object.freeze([
      Object.freeze({ key: 'pipeline', label: '채널별 주문·출고', state: 'live', source: '운영시트 Orders 전체 · Inventory 품절·부족' }),
      Object.freeze({ key: 'invoice', label: '송장 출력·등록', state: 'live', source: '운영자 BFF automation/updateRecord — Orders.송장번호' }),
      Object.freeze({ key: 'quotes', label: 'B2B 견적·정산', state: 'live', source: 'public.b2b_quote_requests — GET·PATCH /api/operator/b2b-quotes · 행의 「견적서 출력」으로 KORUAL B2B 견적서 인쇄·PDF 저장(quote-print-model.js·quote-sheet.js, 2026-12-27)' }),
      Object.freeze({ key: 'inventory', label: 'SKU 재고·품절', state: 'live', source: '운영시트 summary — 품절·부족 SKU 수' }),
      Object.freeze({ key: 'recent-orders', label: '최근 주문', state: 'live', source: '운영시트 summary — 최근 주문 10건' }),
      Object.freeze({ key: 'restock-waitlist', label: '재입고 알림 대기', state: 'partial', source: 'Supabase restock_waitlist → POST /api/restock-waitlist(상품 페이지 품절 SKU 3종 신청)·GET /api/operator/restock-waitlist(ADMIN·MANAGER, 연락처 마스킹)·PATCH /api/operator/restock-waitlist/:id(행의 「알림 보냄」·「취소·삭제」 모두 행 즉시 삭제 — 처리방침, ADMIN·MANAGER, 감사 로그) — 마이그레이션 20261227_restock_waitlist_v1.sql 운영 적용·플래그 KORUAL_RESTOCK_WAITLIST_ENABLED 켜짐(2027-01-01 신청 1건 확인). 신청·조회·상태 변경은 연결됨, 알림 자동 발송(이메일·문자)과 180일 파기 실행(purge_expired_restock_waitlist)은 아직 연결 전' }),
      Object.freeze({ key: 'supplier-orders', label: '송월샵·포장재 발주', state: 'planned', source: '' })
    ])
  }),
  Object.freeze({
    id: 'finance',
    no: '03',
    label: '매출 · 결산 · 경비',
    summary: '일일 매출·매입, 월별 손익, 고정지출(구독·호스팅), 사업용 카드·부가세 매입 증빙',
    items: Object.freeze([
      Object.freeze({ key: 'monthly-sales', label: '이번 달 매출', state: 'live', source: '운영시트 summary — 이번 달 매출' }),
      Object.freeze({ key: 'daily-sales', label: '일일 매출·매입', state: 'partial', source: '오늘 매출·공헌이익은 홈 · 오늘 브리핑, 매입은 연결 전' }),
      Object.freeze({ key: 'monthly-pnl', label: '월별 손익', state: 'partial', source: '운영시트 summary.monthly — Orders 탭 주문일·결제금액·공헌이익을 KST 월별 최근 6개월로 집계(Apps Script 2026-12-27-v13 배포 후 표시 · 현재 라이브는 v12)' }),
      Object.freeze({ key: 'fixed-costs', label: '고정지출(구독·호스팅)', state: 'planned', source: '' }),
      Object.freeze({ key: 'card-vat', label: '사업용 카드·부가세 매입 증빙', state: 'planned', source: '' })
    ])
  }),
  Object.freeze({
    id: 'channels',
    no: '04',
    label: '채널 · 마케팅',
    summary: '자사몰·스마트스토어·그립 상품 상태, 쓰레드·쿠팡파트너스 실적, 외부 자료·환율·피드 상태, 와디즈 2027 펀딩·Cafe24 자사몰·Shopify 스토어 연동 현황',
    items: Object.freeze([
      Object.freeze({ key: 'channel-products', label: '상품 상태·최근 업로드', state: 'partial', source: '운영시트 Content(또는 Products) 최근 업로드·상태, 채널별 실시간 상태는 연결 전' }),
      Object.freeze({ key: 'cafe24-store', label: 'Cafe24 자사몰', state: 'partial', source: '공개 /api/catalog(Supabase catalog_inventory 30분 동기화) — 상품 13 옵션별 가격·품절 현황(주문·결제 API는 메일 파싱 우회 중)' }),
      Object.freeze({ key: 'shopify-store', label: 'Shopify 스토어(2026-12-27 폐쇄)', state: 'partial', source: 'Shopify 스토어(fedwyb-x1)는 2026-12-27 00:01 KST 체험 취소·폐쇄(5분 동기화는 00:54 KST 일시정지) — Supabase shopify_status의 폐쇄 직전 마지막 스냅샷을 GET /api/operator/shopify-status로 읽음 (상품 수·공개 상품은 Shopify Admin API, 위탁 대기·마진 가드·마지막 주문 폴링 시각 포함 · 2026-12-26 라이브 확인)' }),
      Object.freeze({ key: 'threads-partners', label: '쓰레드·쿠팡파트너스 실적', state: 'partial', source: '운영시트 Content 탭의 Threads 행 → /automation/summary.threads (게시 수·조회수·반응 합계·평균 조회, 최근 3건 · 2026-12-26 라이브 확인 · 쿠팡파트너스 수익은 연결 전)' }),
      Object.freeze({ key: 'market-snapshots', label: '외부 자료·환율·피드 상태', state: 'partial', source: '워크스페이스 collect_external.py(state/bigdata/external/market_YYYY-MM-DD.json) → Supabase market_snapshots → GET /api/operator/market-snapshots (최근 7일 · CNY→KRW 환율·출처, X 공개 반응 중복 제거 건수·검색어별 건수, 공개 피드 확인 시각·품절 수) — 마이그레이션 적용·동기화 후 표시' }),
      Object.freeze({ key: 'wadiz-funding', label: '와디즈 2027 펀딩', state: 'planned', source: '실행킷 v3(2026-12-24) — 4장 3단 가격 59,000 / 69,000 / 79,000원 · 소액 CPA 테스트 게이트(CPA ≤ 2,000원, 5~10만 원) · 새소식 10건 캘린더 · 알림 250명 가정 폐기. 2027-01-01 00:00 이후 오픈 예약(라이트 7% 요금제), API 연결 전' })
    ])
  }),
  Object.freeze({
    id: 'docs',
    no: '05',
    label: '자료 · 서류함',
    summary: '사업자 서류함(등록증·통신판매·납세증명 등), 거래처 연락처, B2B 제안서·견적 양식, KORUAL_CLOUD 드라이브 허브',
    items: Object.freeze([
      Object.freeze({ key: 'korual-cloud', label: 'KORUAL_CLOUD (구글 드라이브 허브)', state: 'partial', source: 'KORUAL_CLOUD 폴더 링크 — 본인 2계정 전용 · 비민감 사업 문서 29건(2027-01-01 기준) · 매일 23:00 자동 동기화(실시간 건수 조회 API는 연결 전)' }),
      Object.freeze({ key: 'business-docs', label: '사업자 서류함(등록증·통신판매·납세증명 등)', state: 'planned', source: '' }),
      Object.freeze({ key: 'contacts', label: '거래처 연락처', state: 'planned', source: '' }),
      Object.freeze({ key: 'b2b-templates', label: 'B2B 제안서·견적 양식', state: 'planned', source: '' }),
      Object.freeze({ key: 'b2b-welcome-kit', label: 'B2B 웰컴키트·작업지시서 초안', state: 'planned', source: '' })
    ])
  }),
  Object.freeze({
    id: 'system',
    no: '06',
    label: '시스템 · 보안',
    summary: '자동실행 스케줄, 토큰·비밀번호 보관, 활동 로그, 운영시트·DB 연동',
    items: Object.freeze([
      Object.freeze({ key: 'automation-schedule', label: '자동실행 스케줄', state: 'live', source: '운영시트 Automations 탭 → /automation/summary.automations (가동·예약·비활성 개수, 상위 20개 목록 · 2026-12-26 라이브 확인)' }),
      Object.freeze({ key: 'pilot-board', label: '자동화 파일럿 보드', state: 'live', source: 'Supabase pilot_log → GET /api/operator/pilot-log (최근 20건 · 2026-12-26 라이브 확인)' }),
      Object.freeze({ key: 'audit-log', label: '활동 로그', state: 'live', source: 'Supabase operator_audit_log → GET /api/operator/audit-log (최근 20건, IP·UA·세션해시·user_id 미노출)' }),
      Object.freeze({ key: 'sheet-db', label: '운영시트·DB 연동', state: 'live', source: 'Sheets · Apps Script v12 연결 상태, 운영자 BFF(Supabase 세션·권한) — 2026-12-26 라이브 확인' }),
      Object.freeze({ key: 'secrets', label: '토큰·비밀번호 보관', state: 'partial', source: '운영자 BFF httpOnly 세션 쿠키 — 브라우저 저장소에 토큰 없음' })
    ])
  })
]);

/** id로 카테고리를 찾는다. 없으면 null. */
export function categoryById(id) {
  const key = String(id == null ? '' : id).trim().toLowerCase();
  if (!key) return null;
  return CATEGORIES.find((category) => category.id === key) || null;
}

/**
 * 위치 해시(`#orders`, `#pipeline` 등)를 [카테고리, 안쪽 요소]로 나눈다.
 * 카테고리 id면 그 카테고리를 열고, 그 밖의 값은 화면 안 요소 id로 보고
 * 브라우저가 그 요소가 속한 패널을 찾게 category를 비워 둔다.
 * 빈 해시면 기본 카테고리(홈 · 오늘)다.
 */
export function resolveRoute(hash) {
  const raw = String(hash == null ? '' : hash).replace(/^#/, '').trim();
  if (!raw) return { category: DEFAULT_CATEGORY, anchor: '' };
  const direct = categoryById(raw);
  if (direct) return { category: direct.id, anchor: '' };
  return { category: '', anchor: raw };
}

/** 카테고리 하나의 항목 키 목록. 없는 카테고리면 빈 배열. */
export function categoryItemKeys(id) {
  const category = categoryById(id);
  return category ? category.items.map((item) => item.key) : [];
}

/**
 * `/api/version` 응답을 헤더 커밋 배지 문구로 바꾼다. 예: `main b61cb32`.
 * 응답이 없거나 `ok !== true`이거나 커밋이 7자리 이상 hex가 아니면 빈 문자열.
 * (커밋이 `unknown`이면 배지에 보여 줄 배포 정체성이 없다.)
 */
export function versionLabel(json) {
  if (!json || typeof json !== 'object' || json.ok !== true) return '';
  const commit = String(json.commit == null ? '' : json.commit).trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(commit)) return '';
  const short = commit.slice(0, 7);
  const ref = String(json.ref == null ? '' : json.ref).trim();
  const safeRef = /^[A-Za-z0-9._/-]{1,64}$/.test(ref) ? ref : '';
  return safeRef ? safeRef + ' ' + short : short;
}

/** 연결 상태별 항목 수. 화면·보고에서 "연결된 것"과 "준비 중"을 셀 때 쓴다. */
export function menuSummary() {
  const counts = { total: 0, live: 0, partial: 0, planned: 0 };
  for (const category of CATEGORIES) {
    for (const item of category.items) {
      counts.total += 1;
      counts[item.state] += 1;
    }
  }
  return counts;
}
