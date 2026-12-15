/* Shared, dependency-free presentation data for the request planner.
 * This is local condition guidance, not a quote or booking engine.
 * summarize deliberately never returns the free-text request.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.KorualExperience = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const scenes = [
    {
      id: 'life', category: 'life',
      title: '공간을 돌보는 시간', titleEn: 'Make room for everyday life',
      label: '생활', labelEn: 'Living',
      image: '/category-life-v2.webp',
      imageAlt: '편안하고 정돈된 생활 공간',
      prompt: '20평 집 청소, 주방과 욕실을 중심으로 작업 범위를 비교해줘',
      description: '청소부터 이사 준비까지, 필요한 조건을 한눈에 정리하세요.',
      descriptionEn: 'Bring cleaning and moving requirements into one clear plan.',
      availability: '업체별 제공 범위와 추가 비용은 견적에서 확인하세요.',
      availabilityEn: 'Confirm each provider’s scope and extra charges in the quote.',
      steps: [
        { title: '공간과 범위', detail: '평수와 청소할 공간, 함께 필요한 작업을 정하세요.', titleEn: 'Space & scope', detailEn: 'Choose the size, rooms and any related work.' },
        { title: '지역과 일정', detail: '서비스 지역과 희망일을 정리하세요.', titleEn: 'Place & date', detailEn: 'Set the service area and your preferred date.' },
        { title: '조건 비교', detail: '가격에 포함된 작업과 추가 비용을 함께 확인하세요.', titleEn: 'Compare conditions', detailEn: 'Check included work alongside any extra charges.' }
      ]
    },
    {
      id: 'travel', category: 'travel',
      title: '다음 여행을 그리는 시간', titleEn: 'Picture your next journey',
      label: '여행', labelEn: 'Travel',
      image: '/category-travel-v2.webp',
      imageAlt: '여유로운 여행을 떠올리는 풍경',
      prompt: '3박 4일 여행의 항공과 숙박, 공항 이동을 예산에 맞춰 정리해줘',
      description: '항공, 숙박, 이동에 필요한 조건부터 차근차근 정리하세요.',
      descriptionEn: 'Plan what you need for flights, stays and transfers.',
      availability: '여행 예약은 준비 중입니다. 지금은 요청 조건을 정리할 수 있습니다.',
      availabilityEn: 'Travel booking is in preparation. You can organize your requirements now.',
      steps: [
        { title: '여행의 기준', detail: '출발지와 목적지, 인원과 여행 기간을 정하세요.', titleEn: 'Journey details', detailEn: 'Choose the origin, destination, party size and duration.' },
        { title: '예산과 동선', detail: '항공·숙박·이동에 쓸 전체 예산을 정리하세요.', titleEn: 'Budget & route', detailEn: 'Set a total budget for flights, stays and transport.' },
        { title: '준비 항목', detail: '예약 연결 전 필요한 정보와 확인할 조건을 모아보세요.', titleEn: 'Prepare the essentials', detailEn: 'Collect the details and conditions to check before booking becomes available.' }
      ]
    },
    {
      id: 'wellness', category: 'wellness',
      title: '나에게 돌아오는 시간', titleEn: 'Find your moment of rest',
      label: '웰니스', labelEn: 'Wellness',
      image: '/category-wellness-v2.webp',
      imageAlt: '차분하게 휴식할 수 있는 웰니스 공간',
      prompt: '주말에 가까운 곳에서 휴식과 가벼운 운동을 할 수 있도록 조건을 정리해줘',
      description: '휴식과 운동, 나에게 맞는 회복의 조건을 찾아보세요.',
      descriptionEn: 'Organize your preferences for rest, exercise and daily care.',
      availability: '웰니스 예약은 준비 중입니다. 지금은 요청 조건을 정리할 수 있습니다.',
      availabilityEn: 'Wellness booking is in preparation. You can organize your requirements now.',
      steps: [
        { title: '원하는 휴식', detail: '휴식·운동·생활 케어 중 필요한 도움을 정하세요.', titleEn: 'Your preferences', detailEn: 'Choose the rest, exercise or daily care you need.' },
        { title: '가능한 시간', detail: '이동 가능한 지역과 편한 날짜를 정리하세요.', titleEn: 'Time & place', detailEn: 'Set a convenient area and preferred date.' },
        { title: '이용 조건', detail: '예산과 원하는 활동, 미리 확인할 조건을 남겨두세요.', titleEn: 'Plan the details', detailEn: 'Note your budget, preferred activities and conditions to check.' }
      ]
    }
  ].map(scene => Object.freeze({ ...scene, steps: Object.freeze(scene.steps.map(step => Object.freeze(step))) }));

  const DAY = 86400000;
  const normalize = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';

  function dayNumber(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date.getTime() / DAY;
  }

  function seoulToday() {
    return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  function summarize(input = {}, options = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const settings = options && typeof options === 'object' ? options : {};
    const requestPresent = Boolean(normalize(source.request));
    const region = normalize(source.region).slice(0, 80);
    const missing = [];
    if (!requestPresent) missing.push('request');
    if (!region) missing.push('region');

    const errors = { date: null, budget: null };
    const today = dayNumber(settings.today) ?? dayNumber(seoulToday());
    const rawDate = normalize(source.date);
    let date = null;
    if (source.date != null && source.date !== '' && (typeof source.date !== 'string' || rawDate)) {
      const day = dayNumber(rawDate);
      if (day === null || day < today || day > today + 366) {
        errors.date = '오늘부터 366일 이내의 올바른 날짜를 선택해주세요.';
      } else date = rawDate;
    }

    let budget = null;
    const budgetPresent = source.budget != null && !(typeof source.budget === 'string' && !source.budget.trim());
    if (budgetPresent) {
      const rawBudget = typeof source.budget === 'string' ? source.budget.trim() : source.budget;
      const number = typeof rawBudget === 'number' || (typeof rawBudget === 'string' && /^\d+$/.test(rawBudget))
        ? Number(rawBudget) : NaN;
      if (!Number.isFinite(number) || !Number.isInteger(number) || number < 1 || number > 100000000) {
        errors.budget = '예산은 1원부터 1억원 사이의 정수로 입력해주세요.';
      } else budget = number;
    }

    const scope = Array.isArray(source.scope)
      ? [...new Set(source.scope.map(normalize).filter(Boolean).map(value => value.slice(0, 80)))].slice(0, 8)
      : [];
    const requiredReady = 2 - missing.length;
    const hasInvalidOptional = Boolean(errors.date || errors.budget);
    return {
      ready: requiredReady === 2,
      canSubmit: requiredReady === 2 && !hasInvalidOptional,
      requiredReady,
      requiredTotal: 2,
      readiness: requiredReady,
      missing,
      fields: {
        request: requestPresent ? '입력 완료' : '미입력',
        region: region || '미입력',
        date: errors.date ? '날짜 확인 필요' : date ? date.replace(/-/g, '.') : '일정 미지정',
        budget: errors.budget ? '예산 확인 필요' : budget === null ? '제한 없음' : budget.toLocaleString('ko-KR') + '원',
        scope
      },
      values: { date, budget, scope: scope.slice() },
      errors,
      hasInvalidOptional
    };
  }

  return Object.freeze({ scenes: Object.freeze(scenes), summarize });
});
