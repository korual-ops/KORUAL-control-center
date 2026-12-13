# THIRD-PARTY NOTICES / 제3자 저작물 고지

이 파일은 코루알 저장소에 포함된 제3자 저작물과 그 이용 조건을 기록한다.
**출처가 확인되지 않은 자산은 "확인 필요"로 표시**했고, 그 목록이 곧 남은 지적재산권 리스크다.

---

## 1. 폰트

| 파일 | 라이선스 | 권리자 | 고지 |
| --- | --- | --- | --- |
| `platform/assets/fonts/nanum-myeongjo-regular.woff2` | SIL Open Font License 1.1 | © NAVER Corp. | `platform/assets/fonts/NOTICE.txt` 동봉 |
| `platform/assets/fonts/nanum-myeongjo-bold.woff2` | SIL Open Font License 1.1 | © NAVER Corp. | 동일 |

OFL 요구사항: ① 라이선스 전문 동봉 ② 폰트 이름 변경 금지(원본 이름 유지) ③ **폰트 자체를 단독으로 판매 금지**.
현재 상태는 ①② 충족, ③은 해당 없음(서비스에 내장해 사용). 서브셋(글자 일부 제거)은 OFL이 허용한다.

## 2. 소프트웨어 의존성

| 패키지 | 라이선스 | 위치 |
| --- | --- | --- |
| express ^4.19.2 | MIT | `platform/package.json` |
| cookie-parser ^1.4.6 | MIT | 동일 |
| @supabase/supabase-js ^2.57.0 | MIT | 동일 |

MIT는 저작권 고지와 허가 문구를 배포물에 포함할 것을 요구한다. 배포는 서버 사이드 번들이므로
`node_modules` 동봉이 아니라 이 파일의 기록으로 갈음한다. 빌드 산출물에 코드가 포함되는 경우
`dist/NOTICES.txt`로 함께 내보낼 것.

## 3. 이미지 자산 — 출처 확인 필요

| 파일 | 쓰임 | 크기 | 출처·라이선스 |
| --- | --- | --- | --- |
| `platform/seoul-night.webp` | 히어로 배경 | 105KB | **자체 생성(AI) — 2026-12-13 교체.** 프롬프트 기록: `documents/korual-ip-2026-12-13/` |
| `platform/service-scenes.png` | 서비스 장면 | 2.5MB | **확인 필요** |
| `platform/category-life-v2.webp` | 카테고리 카드 | 210KB | **확인 필요** |
| `platform/category-travel-v2.webp` | 카테고리 카드 | — | **확인 필요** |
| `platform/category-wellness-v2.webp` | 카테고리 카드 | — | **확인 필요** |
| `platform/category-charter-v1.webp` | 카테고리 카드 | — | **확인 필요** |
| `platform/category-business-v1.webp` | 카테고리 카드 | — | **확인 필요** |
| `platform/assets/product-13-bath-towel.jpg` | 상품 사진 | 218KB | 자체 촬영(코루알 상품) — 대표 확인 후 "자체 제작"으로 확정 |

**조치 원칙**
1. 대표가 직접 촬영·제작한 것이면 이 표에 "자체 제작"으로 확정해 기록한다(권리 관계 명확).
2. 스톡 사이트에서 받은 것이면 그 사이트의 라이선스(상업적 이용·수정·출처 표기 조건)를 여기 적고,
   조건이 맞지 않으면 교체한다.
3. 출처를 알 수 없으면 **AI 생성 이미지로 교체**하거나 직접 촬영본으로 대체한다.
   교체 시 이 표에서 해당 행을 지우고 새 파일의 출처를 적는다.

## 4. 콘텐츠·상표

- **KORUAL 상표**: 출원 여부 미확인. 10류(직물제품)·35류(판매업)로 조회 후 출원 권고.
  조회 전까지 브랜드 표기는 사용하되, 유사 상표 발견 시 표기 변경을 검토한다.
- **쿠팡파트너스 게시물**: 상품 이미지를 직접 복제해 쓰지 않고, 링크 미리보기(쿠팡 제공)만 사용한다.
  모든 게시물 첫 줄에 "쿠팡 파트너스 활동의 일환으로 수수료를 받습니다" 고지를 넣는다.
- **AI 생성 이미지**: 국내에서 창작성 판단이 불명확하므로, 타사 캐릭터·로고·브랜드를 연상시키는
  프롬프트는 쓰지 않는다.

## 5. 점검 주기
분기 1회, 새 이미지·폰트·오픈소스가 추가될 때마다 이 파일을 갱신한다. 갱신은 코루알 AI가 초안을 만들고
대표가 확인한다.
