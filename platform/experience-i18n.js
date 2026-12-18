/* Copy owned by the interactive home experience. Re-render on
 * korual:language-changed; changing language must never replace typed inputs. */
(function (global) {
  'use strict';

  global.KorualExperienceText = {
    ko: {
      scenesLabel: '장면으로 둘러보기',
      applyScene: '이 장면으로 요청 채우기',
      applied: '요청을 채웠어요. 조건을 확인해주세요.',
      exampleNote: '이미지는 서비스 이해를 돕기 위한 예시입니다.',
      preparation: '입력 준비',
      requestLabel: '서비스 요청',
      regionLabel: '서비스 지역',
      dateLabel: '희망일',
      budgetLabel: '예산 상한',
      scopeLabel: '선택한 작업 범위',
      filled: '입력 완료',
      missing: '미입력',
      noDate: '일정 미지정',
      noBudget: '제한 없음',
      scopeNone: '기본 요청 기준',
      ready: '비교할 준비가 됐어요.',
      needRequest: '필요한 서비스를 입력해주세요.',
      needRegion: '서비스 지역을 입력해주세요.',
      needBoth: '서비스 요청과 지역을 입력해주세요.',
      invalidDate: '오늘부터 1년 이내의 날짜를 선택해주세요.',
      invalidBudget: '예산은 1원부터 1억원 사이의 정수로 입력해주세요.',
      optionalNote: '희망일과 예산은 선택 사항입니다.',
      availabilityNote: '예약 가능 여부와 최종 금액은 견적에서 확인하세요.',
      selectionNote: '장면을 바꿔도 입력한 조건은 유지됩니다.',
      scenes: {
        life: {
          label: '생활', title: '새로운 공간, 가벼운 시작',
          description: '청소부터 이사와 설치까지, 내 공간에 필요한 일을 준비하세요.',
          prompt: '집 청소, 주방과 욕실을 중심으로 비교해줘',
          availability: '실제 가능 여부는 견적에서 확인',
          imageAlt: '햇살이 들어오는 거실과 창밖으로 보이는 서울 풍경'
        },
        travel: {
          label: '여행', title: '일상 밖으로, 나다운 여행',
          description: '항공과 숙박, 공항 이동까지 여행에 필요한 조건을 정리하세요.',
          prompt: '여행 항공과 숙박, 공항 이동 조건을 정리해줘',
          availability: '조건 정리 제공 · 예약 연동 준비 중',
          imageAlt: '여행의 휴식과 이동을 보여주는 풍경'
        },
        wellness: {
          label: '웰니스', title: '잠시 멈추고, 나를 돌보는 시간',
          description: '휴식과 일상 회복, 나에게 맞는 케어 조건을 준비하세요.',
          prompt: '휴식과 일상 회복을 위한 웰니스 서비스 조건을 정리해줘',
          availability: '조건 정리 제공 · 예약 연동 준비 중',
          imageAlt: '편안한 휴식과 웰니스 케어를 위한 공간'
        }
      }
    },
    en: {
      scenesLabel: 'Explore by scene',
      applyScene: 'Use this scene for my request',
      applied: 'Request filled. Please review your needs.',
      exampleNote: 'Images illustrate the services.',
      preparation: 'Request readiness',
      requestLabel: 'Service request',
      regionLabel: 'Service area',
      dateLabel: 'Preferred date',
      budgetLabel: 'Budget limit',
      scopeLabel: 'Selected scope',
      filled: 'Provided',
      missing: 'Not provided',
      noDate: 'Date not set',
      noBudget: 'No limit',
      scopeNone: 'Based on your request',
      ready: 'Ready to compare.',
      needRequest: 'Describe the service you need.',
      needRegion: 'Enter your service area.',
      needBoth: 'Enter a service request and area.',
      invalidDate: 'Choose a date within one year from today.',
      invalidBudget: 'Enter a whole amount from KRW 1 to KRW 100,000,000.',
      optionalNote: 'Your preferred date and budget are optional.',
      availabilityNote: 'Check availability and the final amount in your quote.',
      selectionNote: 'Switching scenes keeps the needs you have entered.',
      scenes: {
        life: {
          label: 'Living', title: 'A new space. A lighter start.',
          description: 'Prepare what your home needs, from cleaning to moving and installation.',
          prompt: 'Compare home cleaning, focusing on the kitchen and bathroom',
          availability: 'Check actual availability in your quote',
          imageAlt: 'A sunlit living room overlooking Seoul'
        },
        travel: {
          label: 'Travel', title: 'Beyond the everyday. Your kind of journey.',
          description: 'Organize your needs for flights, stays and airport transfers.',
          prompt: 'Organize my travel needs for flights, accommodation and airport transfers',
          availability: 'Planning available · Booking integration in preparation',
          imageAlt: 'A travel scene for rest and onward journeys'
        },
        wellness: {
          label: 'Wellness', title: 'Pause. Make time for yourself.',
          description: 'Prepare your needs for rest, recovery and personal care.',
          prompt: 'Organize my wellness service needs for rest and everyday recovery',
          availability: 'Planning available · Booking integration in preparation',
          imageAlt: 'A peaceful space for rest and wellness care'
        }
      }
    },
    ja: {
      scenesLabel: 'シーンから探す',
      applyScene: 'このシーンで依頼を入力',
      applied: '依頼を入力しました。条件をご確認ください。',
      exampleNote: '画像はサービスのイメージです。',
      preparation: '入力の準備',
      requestLabel: 'サービスの依頼',
      regionLabel: 'サービス地域',
      dateLabel: '希望日',
      budgetLabel: '予算上限',
      scopeLabel: '選択した作業範囲',
      filled: '入力済み',
      missing: '未入力',
      noDate: '日程未指定',
      noBudget: '上限なし',
      scopeNone: '依頼内容に基づく',
      ready: '比較の準備ができました。',
      needRequest: '必要なサービスを入力してください。',
      needRegion: 'サービス地域を入力してください。',
      needBoth: 'サービスの依頼と地域を入力してください。',
      invalidDate: '今日から1年以内の日付を選択してください。',
      invalidBudget: '予算は1〜100,000,000ウォンの整数で入力してください。',
      optionalNote: '希望日と予算は任意です。',
      availabilityNote: '予約可否と最終金額は見積もりでご確認ください。',
      selectionNote: 'シーンを変えても入力した条件は保持されます。',
      scenes: {
        life: {
          label: '暮らし', title: '新しい空間、軽やかなスタート',
          description: '清掃から引越し、設置まで、住まいに必要なことを準備しましょう。',
          prompt: '家の清掃を、キッチンと浴室を中心に比較して',
          availability: '実際の対応可否は見積もりで確認',
          imageAlt: '日差しの入るリビングと窓の外に広がるソウルの景色'
        },
        travel: {
          label: '旅行', title: '日常の外へ、自分らしい旅',
          description: '航空便、宿泊、空港送迎まで、旅に必要な条件を整理しましょう。',
          prompt: '旅行の航空便と宿泊、空港送迎の条件を整理して',
          availability: '条件整理に対応 · 予約連携は準備中',
          imageAlt: '旅先での休息と移動をイメージした風景'
        },
        wellness: {
          label: 'ウェルネス', title: 'ひと息ついて、自分をいたわる時間',
          description: '休息や日々の回復、自分に合うケアの条件を準備しましょう。',
          prompt: '休息と日々の回復に向けたウェルネスサービスの条件を整理して',
          availability: '条件整理に対応 · 予約連携は準備中',
          imageAlt: '休息とウェルネスケアのための穏やかな空間'
        }
      }
    },
    zh: {
      scenesLabel: '按场景探索',
      applyScene: '使用此场景填写需求',
      applied: '已填写需求，请确认您的条件。',
      exampleNote: '图片仅用于说明服务场景。',
      preparation: '填写进度',
      requestLabel: '服务需求',
      regionLabel: '服务地区',
      dateLabel: '期望日期',
      budgetLabel: '预算上限',
      scopeLabel: '所选服务范围',
      filled: '已填写',
      missing: '未填写',
      noDate: '未指定日期',
      noBudget: '不限',
      scopeNone: '以需求内容为准',
      ready: '已准备好进行比较。',
      needRequest: '请填写所需服务。',
      needRegion: '请填写服务地区。',
      needBoth: '请填写服务需求和地区。',
      invalidDate: '请选择今天起一年内的日期。',
      invalidBudget: '请输入1至100,000,000韩元之间的整数预算。',
      optionalNote: '期望日期和预算为选填项。',
      availabilityNote: '请在报价中确认可预约情况和最终金额。',
      selectionNote: '切换场景会保留已填写的条件。',
      scenes: {
        life: {
          label: '生活', title: '新的空间，轻松的开始',
          description: '从清洁到搬家和安装，为您的居家需求做好准备。',
          prompt: '比较家庭清洁服务，重点清洁厨房和浴室',
          availability: '实际服务情况请查看报价',
          imageAlt: '阳光明亮的客厅与窗外的首尔景色'
        },
        travel: {
          label: '旅行', title: '走出日常，开启自己的旅程',
          description: '整理机票、住宿和机场接送等旅行需求。',
          prompt: '整理旅行机票、住宿和机场接送的需求条件',
          availability: '提供条件整理 · 预约对接准备中',
          imageAlt: '展现旅途休憩与出行的风景'
        },
        wellness: {
          label: '康养', title: '停下片刻，给自己一段关怀时光',
          description: '为休息、日常恢复和适合自己的护理整理需求。',
          prompt: '整理休息和日常恢复所需的康养服务条件',
          availability: '提供条件整理 · 预约对接准备中',
          imageAlt: '适合休息和康养护理的宁静空间'
        }
      }
    },
    vi: {
      scenesLabel: 'Khám phá theo bối cảnh',
      applyScene: 'Điền yêu cầu theo bối cảnh này',
      applied: 'Đã điền yêu cầu. Hãy kiểm tra điều kiện của bạn.',
      exampleNote: 'Hình ảnh dùng để minh họa dịch vụ.',
      preparation: 'Tiến độ nhập yêu cầu',
      requestLabel: 'Yêu cầu dịch vụ',
      regionLabel: 'Khu vực dịch vụ',
      dateLabel: 'Ngày mong muốn',
      budgetLabel: 'Giới hạn ngân sách',
      scopeLabel: 'Phạm vi đã chọn',
      filled: 'Đã nhập',
      missing: 'Chưa nhập',
      noDate: 'Chưa chọn ngày',
      noBudget: 'Không giới hạn',
      scopeNone: 'Theo nội dung yêu cầu',
      ready: 'Sẵn sàng so sánh.',
      needRequest: 'Hãy nhập dịch vụ bạn cần.',
      needRegion: 'Hãy nhập khu vực dịch vụ.',
      needBoth: 'Hãy nhập yêu cầu dịch vụ và khu vực.',
      invalidDate: 'Chọn ngày trong vòng một năm kể từ hôm nay.',
      invalidBudget: 'Nhập ngân sách nguyên từ 1 đến 100.000.000 KRW.',
      optionalNote: 'Ngày mong muốn và ngân sách là tùy chọn.',
      availabilityNote: 'Kiểm tra khả năng đặt lịch và số tiền cuối cùng trong báo giá.',
      selectionNote: 'Đổi bối cảnh vẫn giữ các điều kiện bạn đã nhập.',
      scenes: {
        life: {
          label: 'Đời sống', title: 'Không gian mới, khởi đầu nhẹ nhàng',
          description: 'Chuẩn bị nhu cầu cho ngôi nhà, từ vệ sinh đến chuyển nhà và lắp đặt.',
          prompt: 'So sánh dịch vụ vệ sinh nhà, tập trung vào bếp và phòng tắm',
          availability: 'Kiểm tra khả năng cung cấp thực tế trong báo giá',
          imageAlt: 'Phòng khách ngập nắng với khung cảnh Seoul ngoài cửa sổ'
        },
        travel: {
          label: 'Du lịch', title: 'Rời nhịp thường ngày, đi theo cách của bạn',
          description: 'Sắp xếp nhu cầu vé máy bay, chỗ ở và di chuyển sân bay.',
          prompt: 'Sắp xếp điều kiện cho chuyến bay, chỗ ở và di chuyển sân bay trong chuyến du lịch',
          availability: 'Có hỗ trợ lập điều kiện · Đang chuẩn bị kết nối đặt lịch',
          imageAlt: 'Khung cảnh gợi nhắc nghỉ ngơi và di chuyển trong hành trình'
        },
        wellness: {
          label: 'Chăm sóc sức khỏe', title: 'Dừng lại một chút, dành thời gian cho mình',
          description: 'Chuẩn bị nhu cầu nghỉ ngơi, phục hồi và chăm sóc phù hợp với bạn.',
          prompt: 'Sắp xếp điều kiện dịch vụ wellness để nghỉ ngơi và phục hồi hằng ngày',
          availability: 'Có hỗ trợ lập điều kiện · Đang chuẩn bị kết nối đặt lịch',
          imageAlt: 'Không gian yên bình để nghỉ ngơi và chăm sóc sức khỏe'
        }
      }
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
