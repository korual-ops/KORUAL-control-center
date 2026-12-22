/* KORUAL CONTROL CENTER — 설정
 *
 * 로그인·세션·조회는 모두 **같은 출처의 운영자 BFF**(`/api/operator`)로 보낸다.
 * 브라우저는 운영자 토큰을 저장하지 않는다:
 *   - 세션 토큰: httpOnly 쿠키(`__Host-korual_op`), JS가 읽을 수 없다
 *   - CSRF 값: JS가 읽는 쿠키(`__Host-korual_csrf`)로만 오고, 쓰기 요청 헤더에 붙는다
 *   - localStorage/sessionStorage에는 아무것도 남기지 않는다
 */
window.KORUAL_CONFIG = {
  // 같은 출처. Vercel이 이 경로를 platform/api/operator/*.js 함수로 보낸다.
  apiBase: '/api/operator',
  // BFF가 모든 호출에 요구하는 "브라우저에서 온 운영자 호출" 표식.
  operatorHeader: 'x-korual-operator',
  operatorHeaderValue: '1',
  // CSRF 쿠키 이름: 운영(NODE_ENV=production)은 __Host- 접두사, 그 외는 dev.
  csrfCookies: ['__Host-korual_csrf', 'korual_csrf_dev'],
  appName: 'KORUAL CONTROL CENTER',
  version: '2.0.1',
  //  운영시트 v2 — Apps Script 요약과 같은 시트
  sheetUrl: 'https://docs.google.com/spreadsheets/d/1EjzFJIlkbOZ2fW0QLebrLXL-jekYV2KukEBV6H9Te5s/edit',
  //  KORUAL_CLOUD — 구글 드라이브 허브(본인 2계정 전용, 비민감 사업 문서만)
  cloudUrl: 'https://drive.google.com/drive/folders/1rYwyIhqJWr_EHXQ0s2TieEZiwyGB2cWH'
};
