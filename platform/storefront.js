/* KORUAL 상품 페이지 — the customer-facing surface for the one product that sells
 * (상품 13, KORUAL BATH TOWEL) and for the B2B 단가표.
 *
 * This is a draft UI, and its rules are the same as the API's:
 *  - every price shown comes from GET /api/catalog. The page holds no number of
 *    its own, so it cannot quote a price the server does not hold.
 *  - an unknown value is shown as unknown ("확인 중"), never as 0원.
 *  - the B2B quote form collects a company, a name and a phone number, so it
 *    may only be submitted with the 개인정보 수집·이용 동의 checked, and the text
 *    says where the data goes and when it is destroyed (180일).
 *  - when the server has the quote endpoint switched off (`FEATURE_DISABLED`),
 *    the page says so plainly. It does not pretend the request was taken.
 *  - payment is not here: the catalogue's B2C prices are bought in a channel
 *    that has a PG contract, and the page says that instead of showing a fake
 *    결제 button.
 *
 * No framework, no build step; the pure functions are exported on
 * `globalThis.KorualStorefront` so the Node tests can call the same code the
 * browser runs.
 */

(function () {
  'use strict';

  const CATALOG_ENDPOINT = '/api/catalog';
  const QUOTE_ENDPOINT = '/api/b2b-quote';
  const RESTOCK_ENDPOINT = '/api/restock-waitlist';
  const PRODUCT_PAGE_URL = 'https://korual-control-center.vercel.app/product';

  /* Keep in step with platform/lib/b2b-quote.mjs (CONSENT_VERSION,
   * CONSENT_PURPOSE, RETENTION_DAYS). platform/test/storefront.test.js fails if
   * they drift, because a consent line that cites a different version than the
   * row records is not consent to the text the person read. */
  const CONSENT = Object.freeze({
    version: '2026-12-20',
    purpose: 'B2B 타월 견적 안내 및 주문 상담',
    retention_days: 180
  });

  const NOTICE = Object.freeze([
    { label: '수집 항목', text: '회사·숙소명, 담당자 성명, 연락처(전화), 납품 지역, 희망 납품일(선택), 요청 수량, 요청 내용(선택)' },
    { label: '수집 목적', text: CONSENT.purpose + ' (견적 산정과 납품 일정 확인)' },
    { label: '보유 기간', text: '접수일로부터 ' + CONSENT.retention_days + '일. 기간이 지나면 상태와 관계없이 지체 없이 삭제하며, 상담이 종료·취소된 요청은 그때 바로 삭제합니다.' },
    { label: '파기 방법', text: '전자적 파일 형태로 저장된 개인정보는 복구할 수 없는 방법으로 삭제합니다.' },
    { label: '수집하지 않는 것', text: '주민등록번호, 카드·계좌 정보, 상세 주소, 여권 정보는 받지 않습니다. 결제는 이 화면에서 일어나지 않습니다.' },
    { label: '거부 권한', text: '동의를 거부할 수 있습니다. 다만 견적 산정에 필요한 정보이므로 거부하면 견적을 드릴 수 없습니다.' },
    { label: '처리 위탁', text: '저장은 견적 접수 시스템(Supabase, 클라우드 데이터베이스)에 하며, 담당자 외에는 열람하지 않습니다.' },
    { label: '문의처', text: '코루알 개인정보 보호책임자 김양수 · korual@naver.com · 0507-1342-7713' }
  ]);

  const CONSENT_SENTENCE = '위 개인정보 수집·이용 안내를 확인했으며, 견적 안내를 위한 수집·이용에 동의합니다. (보유 ' + CONSENT.retention_days + '일)';

  /* 재입고 알림 신청 — keep in step with platform/lib/restock-waitlist.mjs
   * (CONSENT_VERSION, CONSENT_PURPOSE, RETENTION_DAYS). platform/test/restock-waitlist.test.js
   * fails if they drift, because a consent line that cites a different version than the
   * row records is not consent to the text the person read. */
  const RESTOCK_CONSENT = Object.freeze({
    version: '2026-12-27',
    purpose: '재입고 알림 안내',
    retention_days: 180
  });

  const RESTOCK_NOTICE = Object.freeze([
    { label: '수집 항목', text: '연락처(이메일 또는 휴대폰 번호), 신청한 구성(SKU)' },
    { label: '수집 목적', text: RESTOCK_CONSENT.purpose },
    { label: '보유 기간', text: '접수일로부터 ' + RESTOCK_CONSENT.retention_days + '일. 기간이 지나면 지체 없이 삭제하며, 알림 발송을 마치거나 신청을 취소하면 그때 바로 삭제합니다.' },
    { label: '파기 방법', text: '전자적 파일 형태로 저장된 개인정보는 복구할 수 없는 방법으로 삭제합니다.' },
    { label: '수집하지 않는 것', text: '주민등록번호, 카드·계좌 정보, 상세 주소는 받지 않습니다. 결제는 이 화면에서 일어나지 않습니다.' },
    { label: '거부 권한', text: '동의를 거부할 수 있습니다. 다만 연락처가 없으면 재입고 알림을 보내드릴 수 없습니다.' },
    { label: '처리 위탁', text: '저장은 알림 신청 접수 시스템(Supabase, 클라우드 데이터베이스)에 하며, 담당자 외에는 열람하지 않습니다.' },
    { label: '문의처', text: '코루알 개인정보 보호책임자 김양수 · korual@naver.com · 0507-1342-7713' }
  ]);

  const RESTOCK_CONSENT_SENTENCE = '위 개인정보 수집·이용 안내를 확인했으며, 재입고 알림을 위한 수집·이용에 동의합니다. (보유 ' + RESTOCK_CONSENT.retention_days + '일)';

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const PHONE_DIGITS = /^01[016789]\d{7,8}$/;

  const PHONE = /^[0-9+()\-\s]{7,20}$/;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  /* Who the 견적서 is issued by. Identity, not price: a quote a hotel forwards
   * to its finance team has to name the seller, and a 사업자번호 that lives only
   * in someone's memory is a quote that cannot be filed. Same values the official
   * store prints (checked 2026-12-12). */
  const ISSUER = Object.freeze({
    name: '코루알 (KORUAL)',
    representative: '김양수',
    business_number: '769-46-00621',
    mail_order_number: '제2020-전남순천-3267호',
    address: '전남 순천시 해룡면 좌야로 101',
    contact: '0507-1342-7713',
    email: 'korual@naver.com'
  });

  function won(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) return '확인 중';
    return value.toLocaleString('ko-KR') + '원';
  }

  function unitPriceText(amount, quantity) {
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || !(quantity > 0)) return '확인 중';
    return Math.round(amount / quantity).toLocaleString('ko-KR') + '원 / 장';
  }

  /**
   * "What does a towel cost me if I buy more" — written from the catalogue's own
   * savings figures (server-computed), never re-derived from numbers here.
   */
  function savingsText(savings) {
    if (!savings || typeof savings !== 'object') return '단품가 기준';
    if (typeof savings.savings_per_unit !== 'number' || !(savings.savings_per_unit > 0)) return '단품가 기준';
    const pct = typeof savings.savings_pct === 'number' ? ' · ' + savings.savings_pct.toFixed(1) + '%' : '';
    return '장당 ' + won(savings.savings_per_unit) + ' 낮음' + pct;
  }

  /** The channel a variant may be bought in, or null when none is verified. */
  function buyChannel(catalog, channelId) {
    if (!catalog || !Array.isArray(catalog.buy_channels) || !channelId) return null;
    return catalog.buy_channels.find(function (channel) { return channel && channel.id === channelId; }) || null;
  }

  /**
   * The button a retail buyer clicks. A link is only offered for a shop that was
   * verified for this product; `state` says whether the price can be paid right
   * now ('buy_now'), the shop's options still have to be settled
   * ('option_pending'), or the stock is gone ('sold_out'). No link is invented
   * for a shop we did not check.
   *
   * @returns {{state:string, label:string, url:string|null, channel:string|null, hint:string}}
   */
  function buyLink(catalog, variant) {
    const buy = variant && variant.buy ? variant.buy : {};
    const state = buy.state === 'buy_now' || buy.state === 'option_pending' || buy.state === 'sold_out' ? buy.state : 'not_for_sale';
    const channel = state === 'not_for_sale' ? null : buyChannel(catalog, buy.channel_id);
    if (!channel || !/^https:\/\//.test(channel.url || '')) {
      return { state: 'not_for_sale', label: '판매 채널 확인 중', url: null, channel: null, hint: '구매 링크를 확인한 뒤 안내드립니다.' };
    }
    if (state === 'buy_now') {
      return {
        state: state,
        label: '공식 스토어에서 구매',
        url: channel.url,
        channel: channel.name,
        hint: channel.name + '에서 바로 결제할 수 있습니다.'
      };
    }
    if (state === 'sold_out') {
      return {
        state: state,
        label: '공식 스토어에서 보기',
        url: channel.url,
        channel: channel.name,
        hint: '재고가 모두 소진되어 지금은 구매할 수 없습니다. 입고되면 다시 판매합니다.'
      };
    }
    return {
      state: state,
      label: '스토어에서 구성 확인',
      url: channel.url,
      channel: channel.name,
      hint: '이 구성은 판매 준비 중입니다. ' + channel.name + '의 옵션 상태를 확인해 주세요.'
    };
  }

  /** ISO instant → the KST calendar date the customer sees (2026-12-12). */
  function kstDateText(iso) {
    if (!iso) return '확인 중';
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return '확인 중';
    const kst = new Date(parsed.getTime() + 9 * 60 * 60 * 1000);
    const month = String(kst.getUTCMonth() + 1).padStart(2, '0');
    const day = String(kst.getUTCDate()).padStart(2, '0');
    return kst.getUTCFullYear() + '-' + month + '-' + day;
  }

  function daysBetween(fromIso, toDate) {
    const from = kstDateText(fromIso);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(String(toDate || ''))) return null;
    const start = Date.parse(from + 'T00:00:00Z');
    const end = Date.parse(String(toDate) + 'T00:00:00Z');
    if (Number.isNaN(start) || Number.isNaN(end)) return null;
    return Math.round((end - start) / 86400000);
  }

  /** What the availability enum means in words a customer can act on. */
  /* schema.org ItemAvailability for the catalogue's state. Only states we can
   * state plainly are mapped; anything else leaves availability out rather
   * than guess InStock. */
  function availabilityUrl(availability) {
    if (availability === 'on_sale') return 'https://schema.org/InStock';
    if (availability === 'sold_out') return 'https://schema.org/OutOfStock';
    return null;
  }

  /* The Product JSON-LD offers block, built from the catalogue that the page's
   * price table already uses. product.html holds no price of its own (see
   * catalog.mjs), so the static JSON-LD carries no price and this fills it in
   * once /api/catalog answers — the structured data cannot disagree with the
   * price table or go stale when the catalogue changes. */
  function productOffer(catalog) {
    if (!catalogState(catalog).ok) return null;
    const variants = Array.isArray(catalog.variants) ? catalog.variants : [];
    const single = variants.find(function (variant) { return variant && variant.quantity === 1; }) || variants[0] || null;
    if (!single) return null;
    const offer = { '@type': 'Offer', url: PRODUCT_PAGE_URL, priceCurrency: 'KRW' };
    if (typeof single.price === 'number' && isFinite(single.price)) offer.price = single.price;
    const availability = availabilityUrl(single.availability);
    if (availability) offer.availability = availability;
    return (offer.price !== undefined || offer.availability !== undefined) ? offer : null;
  }

  /* Writes the catalogue's offer into the page's Product JSON-LD (#productJsonLd). */
  function applyProductJsonLd(doc, catalog) {
    if (!doc || typeof doc.getElementById !== 'function') return null;
    const script = doc.getElementById('productJsonLd');
    if (!script) return null;
    let data;
    try {
      data = JSON.parse(script.textContent);
    } catch (error) {
      return null;
    }
    const offer = productOffer(catalog);
    if (!offer) return null;
    data.offers = Object.assign({}, data.offers || {}, offer);
    script.textContent = JSON.stringify(data);
    return data;
  }

  function availabilityText(availability) {
    if (availability === 'on_sale') return '판매 중';
    if (availability === 'preparing') return '판매 준비 중';
    if (availability === 'sold_out') return '품절';
    if (availability === 'quote_only') return '견적 전용';
    return '확인 중';
  }

  /** Is this a catalogue we can render, or an error page that happened to say 200? */
  function catalogState(payload) {
    if (!payload || typeof payload !== 'object' || payload.ok !== true) {
      return { ok: false, code: 'CATALOG_UNAVAILABLE', message: '가격표를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요. 지금은 가격을 표시하지 않습니다.' };
    }
    if (!Array.isArray(payload.variants) || !payload.b2b || !Array.isArray(payload.b2b.tiers)) {
      return { ok: false, code: 'CATALOG_MALFORMED', message: '가격표 형식이 예상과 다릅니다. 가격을 표시하지 않습니다.' };
    }
    return { ok: true, version: payload.catalog_version || null, product: payload.product || null };
  }

  /** One row per B2C variant, using only what the public payload carries. */
  function priceRows(catalog) {
    const state = catalogState(catalog);
    if (!state.ok) return [];
    return catalog.variants.map(function (variant) {
      const link = buyLink(catalog, variant);
      return {
        sku: variant.sku,
        name: variant.name,
        quantity: variant.quantity,
        price: typeof variant.price === 'number' ? variant.price : null,
        priceText: won(variant.price),
        unitText: unitPriceText(variant.price, variant.quantity),
        availability: variant.availability,
        availabilityText: availabilityText(variant.availability),
        savingsText: savingsText(variant.savings),
        // The catalogue decides where a B2C price is bought; the page must not
        // invent a checkout the platform does not have.
        buyText: variant.buy_path === 'channel' ? '구매 채널에서 결제'
          : (variant.buy_path === 'sold_out' ? '품절' : '아직 판매 전'),
        buyLabel: link.label,
        buyUrl: link.url,
        buyState: link.state,
        buyHint: link.hint
      };
    });
  }

  function tierRows(catalog) {
    const state = catalogState(catalog);
    if (!state.ok) return [];
    return catalog.b2b.tiers.map(function (tier) {
      return {
        quantity: tier.quantity,
        amount: tier.amount,
        amountText: won(tier.amount),
        unitText: unitPriceText(tier.amount, tier.quantity),
        unitPrice: typeof tier.unit_price === 'number' ? tier.unit_price : null,
        spec: tier.spec || '흰색·무자수',
        savingsText: savingsText(tier.savings)
      };
    });
  }

  /** The store card in the 구매 채널 block, from the verified channel list. */
  function channelBlocks(catalog) {
    if (!catalogState(catalog).ok) return [];
    const channels = Array.isArray(catalog.buy_channels) ? catalog.buy_channels : [];
    return channels.filter(function (channel) {
      return channel && /^https:\/\//.test(String(channel.url || ''));
    }).map(function (channel) {
      const rows = priceRows(catalog);
      const onSale = rows.filter(function (row) { return row.buyState === 'buy_now'; });
      const soldOut = rows.filter(function (row) { return row.buyState === 'sold_out'; });
      return {
        id: channel.id,
        name: channel.name,
        url: channel.url,
        verifiedAt: channel.verified_at || '확인 중',
        label: onSale.length ? '공식 스토어에서 구매' : '공식 스토어 보기',
        note: onSale.length
          ? onSale.map(function (row) { return row.name; }).join(', ') + ' — 결제와 배송은 스토어에서 진행됩니다.'
          : (soldOut.length
            ? '지금 바로 결제할 수 있는 구성이 없습니다. 재고가 모두 소진되어 품절 상태이며, 입고되면 다시 판매합니다.'
            : '지금 바로 결제할 수 있는 구성이 없습니다. 스토어의 옵션 상태를 확인해 주세요.')
      };
    });
  }

  /**
   * The official quotation a hotel can print or save as PDF.
   *
   * Every amount, the unit price and the validity date come from the server's
   * quote answer; the issuer's identity comes from ISSUER. Nothing here is
   * typed by the customer and nothing is recomputed, so the paper in the
   * hotel's file is the price the operator can see in the quote list.
   *
   * @returns {object|null} null when there is no stored quote to print.
   */
  function quoteDocument(quote, form, catalog) {
    if (!quote || typeof quote !== 'object' || !quote.code) return null;
    const input = form || {};
    const quantity = typeof quote.quantity === 'number' ? quote.quantity : null;
    const amount = typeof quote.amount === 'number' ? quote.amount : null;
    const amountText = won(amount);

    let name = null;
    if (catalogState(catalog).ok) {
      const variant = catalog.variants.find(function (item) { return item.sku === quote.sku; });
      const tiers = catalog.b2b.tiers;
      const tier = tiers.find(function (item) {
        return item.sku ? item.sku === quote.sku : item.quantity === quantity;
      });
      if (variant) name = variant.name;
      else if (tier) name = tier.name || 'KORUAL BATH TOWEL B2B ' + tier.quantity + '장(' + (tier.spec || '흰색·무자수') + ')';
    }
    if (!name && quote.product && quote.product.name) name = quote.product.name;

    const validDays = daysBetween(quote.created_at, quote.valid_until);
    const issuedAt = kstDateText(quote.created_at);
    const validUntil = String(quote.valid_until || '확인 중');

    const terms = [];
    terms.push(quote.shipping === 'included' ? '배송비 포함' : '배송비 별도');
    terms.push(quote.vat === 'excluded' ? '부가세(VAT) 별도' : 'VAT 포함');
    if (quote.lead_time_business_days) terms.push('결제 후 ' + quote.lead_time_business_days + '영업일 출고');
    terms.push(validDays === null ? '견적 유효기간 확인 중' : '견적 유효 ' + validDays + '일 (' + validUntil + '까지)');

    return {
      title: '견적서',
      subtitle: 'QUOTATION · VAT 별도',
      issuer: Object.assign({}, ISSUER),
      meta: [
        { label: '견적번호', value: quote.code },
        { label: '발행일', value: issuedAt },
        { label: '유효기간', value: validUntil + (validDays === null ? '' : ' (' + validDays + '일)') }
      ],
      recipient: [
        { label: '수신', value: clean(input.company, 60) || '—' },
        { label: '담당자', value: clean(input.contact_name, 30) || '—' },
        { label: '납품 지역', value: clean(input.region, 100) || '—' }
      ],
      item: {
        sku: quote.sku || null,
        name: name || '확인 중',
        quantity: quantity,
        quantityText: quantity === null ? '확인 중' : quantity + '장',
        unitPriceText: won(typeof quote.unit_price === 'number' ? quote.unit_price : null),
        amountText: amountText
      },
      totals: [
        { label: '공급가액', value: amountText, strong: true },
        { label: '부가세', value: '별도 (VAT 별도)', strong: false },
        { label: '합계', value: amountText + ' (VAT 별도)', strong: true }
      ],
      terms: terms,
      note: '본 견적서는 확정 주문이 아니며, 결제와 납품 일정은 담당자 확인 후 진행됩니다. 금액은 접수 시점의 단가표 기준입니다.'
    };
  }

  function tierQuantities(catalog) {
    return tierRows(catalog).map(function (row) { return row.quantity; });
  }

  /**
   * The line under the quantity the hotel just picked. It is the same saving
   * the table shows, restated for the number they chose — so the decision is
   * made where the form is filled in, not two sections above it.
   * @returns {{quantity:number, amountText:string, unitText:string, line:string}|null}
   */
  function quantitySummary(catalog, quantity) {
    if (!catalogState(catalog).ok) return null;
    const wanted = Number(quantity);
    const tier = catalog.b2b.tiers.find(function (item) { return Number(item.quantity) === wanted; }) || null;
    if (!tier) return null;
    const row = tierRows(catalog).find(function (item) { return item.quantity === wanted; });
    if (!row) return null;
    const parts = [wanted + '장', row.amountText, row.unitText];
    if (tier.savings) parts.push(row.savingsText);
    parts.push(row.spec + ' 구성');
    return {
      quantity: wanted,
      amountText: row.amountText,
      unitText: row.unitText,
      savingsText: row.savingsText,
      line: parts.join(' · ')
    };
  }

  function termsLines(catalog) {
    if (!catalogState(catalog).ok) return [];
    const terms = catalog.b2b.terms || {};
    const lines = [];
    lines.push(terms.vat === 'excluded' ? 'VAT 별도' : 'VAT 포함');
    lines.push(terms.shipping === 'included' ? '배송비 포함' : '배송비 별도');
    if (terms.lead_time_business_days) lines.push('결제 후 ' + terms.lead_time_business_days + '영업일 출고');
    if (terms.quote_valid_days) lines.push('견적 유효 ' + terms.quote_valid_days + '일');
    return lines;
  }

  function clean(value, max) {
    return String(value === undefined || value === null ? '' : value).trim().slice(0, max);
  }

  /**
   * Validate the form the way the server will, so the customer is not sent on a
   * round trip to be told the phone number is wrong. The server still decides.
   * @returns {{ok:true, body:object} | {ok:false, error:string, message:string}}
   */
  function quotePayload(input, catalog) {
    const form = input || {};
    const company = clean(form.company, 60);
    const contactName = clean(form.contact_name, 30);
    const phone = clean(form.phone, 20);
    const region = clean(form.region, 100);
    const memo = clean(form.memo, 300);
    const desiredDate = clean(form.desired_date, 10);
    const quantity = Number(form.quantity);

    if (company.length < 2) return { ok: false, error: 'INVALID_COMPANY', message: '회사명을 2자 이상 입력해 주세요.' };
    if (contactName.length < 2) return { ok: false, error: 'INVALID_CONTACT_NAME', message: '담당자 성명을 2자 이상 입력해 주세요.' };
    if (!PHONE.test(phone)) return { ok: false, error: 'INVALID_PHONE', message: '연락처를 숫자와 -로 입력해 주세요. (예: 010-1234-5678)' };
    if (region.length < 2) return { ok: false, error: 'INVALID_REGION', message: '납품 지역을 입력해 주세요.' };
    if (desiredDate && !DATE.test(desiredDate)) return { ok: false, error: 'INVALID_DESIRED_DATE', message: '희망일 형식이 올바르지 않습니다.' };

    const quantities = tierQuantities(catalog);
    if (!quantities.length) return { ok: false, error: 'CATALOG_UNAVAILABLE', message: '단가표를 먼저 불러와야 견적을 요청할 수 있습니다.' };
    if (!quantities.includes(quantity)) {
      return { ok: false, error: 'QUANTITY_NOT_PRICED', message: '견적 가능한 수량은 ' + quantities.join('·') + '장입니다.' };
    }
    if (form.consent !== true) return { ok: false, error: 'CONSENT_REQUIRED', message: '개인정보 수집·이용 안내를 확인하고 동의해 주세요.' };

    return {
      ok: true,
      body: {
        company: company,
        contact_name: contactName,
        phone: phone,
        region: region,
        quantity: quantity,
        desired_date: desiredDate || undefined,
        memo: memo || undefined,
        consent: true,
        consent_version: CONSENT.version
      }
    };
  }

  /** Turn whatever came back into something honest to show the customer. */
  function quoteOutcome(status, body) {
    if (status === 201 && body && body.quote) {
      const quote = body.quote;
      return {
        ok: true,
        kind: 'accepted',
        code: quote.code,
        message: '견적 요청을 접수했습니다. 요청번호 ' + quote.code + '. 담당자가 납품 일정을 확인한 뒤 연락드립니다.',
        detail: [
          { label: '수량', text: quote.quantity + '장' },
          { label: '금액', text: won(quote.amount) + (quote.vat === 'excluded' ? ' (VAT 별도)' : '') },
          { label: '출고', text: quote.lead_time_business_days ? '결제 후 ' + quote.lead_time_business_days + '영업일' : '확인 중' },
          { label: '견적 유효', text: quote.valid_until || '확인 중' }
        ]
      };
    }
    if (!body || typeof body !== 'object') {
      return { ok: false, kind: 'unavailable', message: '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요. 접수되지 않았습니다.' };
    }
    const code = String(body.error || '');
    const byCode = {
      FEATURE_DISABLED: '견적 접수 기능이 아직 열려 있지 않습니다. 담당자 준비가 끝나면 안내드립니다. 접수되지 않았습니다.',
      QUOTE_STORE_NOT_CONFIGURED: '견적 저장소가 준비되지 않아 접수할 수 없습니다. 접수되지 않았습니다.',
      RATE_LIMITED: '같은 네트워크에서 요청이 너무 많습니다. 10분 뒤 다시 시도해 주세요.',
      CONSENT_REQUIRED: '개인정보 수집·이용 동의가 확인되지 않았습니다.',
      QUANTITY_NOT_PRICED: '견적 가능한 수량이 아닙니다. 단가표의 수량 중에서 선택해 주세요.',
      QUOTE_CODE_CONFLICT: '접수에 실패했습니다. 다시 한 번 요청해 주세요.',
      INVALID_PHONE: '연락처 형식을 확인해 주세요.',
      INVALID_COMPANY: '회사명을 확인해 주세요.',
      INVALID_CONTACT_NAME: '담당자 성명을 확인해 주세요.',
      INVALID_REGION: '납품 지역을 확인해 주세요.',
      DESIRED_DATE_IN_PAST: '희망일이 오늘보다 이전입니다.',
      INVALID_DESIRED_DATE: '희망일 형식을 확인해 주세요.'
    };
    if (status === 429) return { ok: false, kind: 'rate_limited', code: code, message: byCode.RATE_LIMITED };
    return {
      ok: false,
      kind: status >= 500 ? 'unavailable' : 'rejected',
      code: code,
      message: byCode[code] || '요청을 처리하지 못했습니다. 접수되지 않았습니다.'
    };
  }

  /** The consent block a form must show before it collects anything. */
  function consentBlock() {
    return { version: CONSENT.version, retention_days: CONSENT.retention_days, sentence: CONSENT_SENTENCE, lines: NOTICE.map(function (line) { return { label: line.label, text: line.text }; }) };
  }

  /* ---- 재입고 알림 신청 (품절 SKU 대기 명단) ------------------------------- */

  /** 품절된 B2C 구성 — 재입고 알림 폼의 SKU 선택지. 카탈로그의 availability만 본다. */
  function soldOutVariants(catalog) {
    if (!catalogState(catalog).ok) return [];
    return catalog.variants.filter(function (variant) {
      return variant && variant.availability === 'sold_out';
    }).map(function (variant) { return { sku: variant.sku, name: variant.name }; });
  }

  /**
   * 연락처 정규화 — 이메일은 소문자, 휴대폰은 숫자만. 서버(restock-waitlist.mjs)와
   * 같은 규칙이다. 형식이 아니면 value는 빈 문자열.
   */
  function normalizeRestockContact(value) {
    const raw = clean(value, 254);
    if (!raw) return { type: '', value: '' };
    if (raw.indexOf('@') !== -1) {
      const email = raw.toLowerCase();
      return { type: 'email', value: email.length <= 254 && EMAIL.test(email) ? email : '' };
    }
    const digits = raw.replace(/[^0-9]/g, '');
    return { type: 'phone', value: PHONE_DIGITS.test(digits) ? digits : '' };
  }

  /**
   * 재입고 알림 신청을 서버로 보내기 전에 같은 규칙으로 검사한다.
   * @returns {{ok:true, body:object} | {ok:false, error:string, message:string}}
   */
  function restockPayload(input, catalog) {
    const form = input || {};
    const sku = clean(form.sku, 40);
    const allowed = soldOutVariants(catalog);
    if (!allowed.length) {
      return { ok: false, error: 'NO_SOLD_OUT_SKU', message: '지금은 품절된 구성이 없어 재입고 알림 신청을 받지 않습니다.' };
    }
    if (!sku || !allowed.some(function (item) { return item.sku === sku; })) {
      return { ok: false, error: 'INVALID_SKU', message: '재입고 알림을 받을 구성을 선택해 주세요.' };
    }
    const contact = normalizeRestockContact(form.contact);
    if (!contact.value) {
      return {
        ok: false,
        error: contact.type === 'phone' ? 'INVALID_PHONE' : 'INVALID_EMAIL',
        message: '이메일 주소 또는 휴대폰 번호를 정확히 입력해 주세요.'
      };
    }
    if (form.consent !== true) return { ok: false, error: 'CONSENT_REQUIRED', message: '개인정보 수집·이용 안내를 확인하고 동의해 주세요.' };
    return {
      ok: true,
      body: {
        sku: sku,
        contact: contact.value,
        contact_type: contact.type,
        consent: true,
        consent_version: RESTOCK_CONSENT.version
      }
    };
  }

  /** 재입고 알림 신청 응답을 고객에게 보여 줄 말로 바꾼다. */
  function restockOutcome(status, body) {
    if (status === 201 && body && body.ok === true) {
      return {
        ok: true,
        kind: 'accepted',
        message: '재입고 알림 신청을 접수했습니다. 재입고되면 남겨 주신 연락처로 알려드립니다.'
      };
    }
    const byCode = {
      FEATURE_DISABLED: '재입고 알림 신청 기능이 아직 열려 있지 않습니다. 접수되지 않았습니다.',
      WAITLIST_STORE_NOT_CONFIGURED: '알림 신청 저장소가 준비되지 않아 접수할 수 없습니다. 접수되지 않았습니다.',
      RATE_LIMITED: '같은 네트워크에서 요청이 너무 많습니다. 10분 뒤 다시 시도해 주세요.',
      CONSENT_REQUIRED: '개인정보 수집·이용 동의가 확인되지 않았습니다.',
      INVALID_SKU: '선택한 구성을 다시 확인해 주세요.',
      INVALID_EMAIL: '이메일 주소 형식을 확인해 주세요.',
      INVALID_PHONE: '휴대폰 번호 형식을 확인해 주세요.',
      INVALID_CONTACT: '이메일 또는 휴대폰 번호 중 하나만 입력해 주세요.',
      INVALID_CONTACT_TYPE: '연락처 종류를 다시 확인해 주세요.'
    };
    const code = body && typeof body === 'object' ? String(body.error || '') : '';
    if (status === 429) return { ok: false, kind: 'rate_limited', code: code || 'RATE_LIMITED', message: byCode.RATE_LIMITED };
    return {
      ok: false,
      kind: status >= 500 ? 'unavailable' : 'rejected',
      code: code,
      message: byCode[code] || '요청을 처리하지 못했습니다. 접수되지 않았습니다.'
    };
  }

  /** 재입고 알림 폼이 보여 주는 개인정보 안내. */
  function restockConsentBlock() {
    return {
      version: RESTOCK_CONSENT.version,
      retention_days: RESTOCK_CONSENT.retention_days,
      sentence: RESTOCK_CONSENT_SENTENCE,
      lines: RESTOCK_NOTICE.map(function (line) { return { label: line.label, text: line.text }; })
    };
  }

  /* AI 견적 도우미(/ai)가 넘긴 query(quantity, memo)를 견적 폼에 미리 채운다.
   * 값은 quote-helper.js의 허용 목록으로 다시 검증한다. 보내지 않는다 —
   * 사용자가 내용과 동의를 확인한 뒤 [견적 요청 보내기]를 직접 누른다. */
  function applyQuotePrefill(search, select, memoField, formNode) {
    const helper = globalThis.KorualQuoteHelper;
    const result = { applied: false, quantity: null, memo: null };
    if (!helper) return result;
    const prefill = helper.parseQuotePrefill(search);
    if (prefill.quantity !== null && select) {
      const exists = Array.prototype.some.call(select.options, function (option) {
        return option.value === String(prefill.quantity);
      });
      if (exists) {
        select.value = String(prefill.quantity);
        // change를 보내야 옆의 수량 요약(장당 단가·절감)이 같은 값으로 다시 계산된다.
        select.dispatchEvent(new globalThis.Event('change'));
        result.quantity = prefill.quantity;
        result.applied = true;
      }
    }
    if (prefill.memo && memoField && !memoField.value) {
      memoField.value = prefill.memo.slice(0, helper.MEMO_MAX_LENGTH);
      result.memo = prefill.memo;
      result.applied = true;
    }
    if (result.applied && formNode && typeof formNode.scrollIntoView === 'function') {
      formNode.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return result;
  }

  /* ---- DOM wiring (skipped when there is no document: Node tests) --------- */

  function cell(tag, textValue, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = textValue;
    return element;
  }

  function mount(doc) {
    const document = doc || globalThis.document;
    if (!document) return null;
    const root = document.querySelector('[data-korual-storefront]');
    if (!root) return null;

    const status = document.getElementById('catalogStatus');
    const variantBody = document.getElementById('variantRows');
    const tierBody = document.getElementById('tierRows');
    const termsList = document.getElementById('b2bTerms');
    const form = document.getElementById('quoteForm');
    const submit = document.getElementById('quoteSubmit');
    const consent = document.getElementById('quoteConsent');
    const formStatus = document.getElementById('quoteStatus');
    const quantitySelect = document.getElementById('quoteQuantity');
    const quantityLine = document.getElementById('quantitySummary');
    const consentText = document.getElementById('consentSentence');
    const buyBox = document.getElementById('buyChannel');
    const docPanel = document.getElementById('quoteDocumentPanel');
    const docBody = document.getElementById('quoteDocument');
    const printButton = document.getElementById('quotePrint');
    const restockBlock = document.getElementById('restockBlock');
    const restockForm = document.getElementById('restockForm');
    const restockSku = document.getElementById('restockSku');
    const restockContact = document.getElementById('restockContact');
    const restockConsent = document.getElementById('restockConsent');
    const restockSubmit = document.getElementById('restockSubmit');
    const restockFormStatus = document.getElementById('restockStatus');
    const restockConsentText = document.getElementById('restockConsentSentence');
    const restockNoticeBody = document.getElementById('restockPrivacyNotice');

    const block = consentBlock();
    if (consentText) consentText.textContent = block.sentence;
    // The notice is written in the HTML as well, so it is readable without
    // JavaScript; the table is only filled here when the page has none.
    const noticeBody = document.getElementById('privacyNotice');
    if (noticeBody && !noticeBody.children.length) {
      block.lines.forEach(function (line) {
        const rowNode = document.createElement('tr');
        rowNode.appendChild(cell('th', line.label));
        rowNode.appendChild(cell('td', line.text));
        noticeBody.appendChild(rowNode);
      });
    }

    let catalog = null;
    // One submission at a time: two quote rows for one click would need a phone
    // call to sort out, and the quote endpoint has no idempotency key of its own.
    let submitting = false;
    let restockSubmitting = false;
    // AI 견적 도우미(/ai)의 링크로 들어온 수량·메모는 카탈로그가 선택지를 채운 뒤
    // 한 번만 채운다. 다시 render()가 불려도 사용자가 고른 값을 덮지 않는다.
    let prefillApplied = false;

    function restockOpen() {
      return Boolean(restockForm && restockConsent && restockConsent.checked && catalogState(catalog).ok && soldOutVariants(catalog).length > 0);
    }

    function setRestockEnabled() {
      if (restockSubmit) restockSubmit.disabled = !restockOpen();
    }
    setRestockEnabled();

    /* 품절 SKU가 있을 때만 「재입고 알림 신청」 블록을 보여 준다. SKU 선택지는
     * 카탈로그의 품절 구성 그대로다. 품절이 풀리면 블록을 숨긴다. */
    function renderRestock(payload) {
      if (!restockBlock) return;
      const options = soldOutVariants(payload);
      if (!options.length) {
        restockBlock.hidden = true;
        setRestockEnabled();
        return;
      }
      restockBlock.hidden = false;
      if (restockSku) {
        const previous = restockSku.value;
        restockSku.innerHTML = '';
        options.forEach(function (item) {
          const option = document.createElement('option');
          option.value = item.sku;
          option.textContent = item.name;
          restockSku.appendChild(option);
        });
        if (previous && options.some(function (item) { return item.sku === previous; })) restockSku.value = previous;
      }
      setRestockEnabled();
    }

    function formOpen() {
      return Boolean(form && consent && consent.checked && catalogState(catalog).ok);
    }

    function setFormEnabled() {
      const enabled = formOpen();
      if (submit) submit.disabled = !enabled;
    }
    setFormEnabled();

    function showMessage(kind, message) {
      if (!status) return;
      status.textContent = message;
      status.setAttribute('data-state', kind);
      status.hidden = false;
    }

    /** The 구매 채널 block: a real button to a verified shop, or nothing. */
    function renderChannels(payload) {
      if (!buyBox) return;
      buyBox.innerHTML = '';
      const blocks = channelBlocks(payload);
      if (!blocks.length) {
        buyBox.appendChild(cell('p', '구매 가능한 공식 채널을 확인하지 못했습니다. 가격과 구성만 안내드립니다.', 'note'));
        return;
      }
      blocks.forEach(function (channel) {
        const card = document.createElement('div');
        card.className = 'channel';
        const head = document.createElement('div');
        head.appendChild(cell('strong', channel.name));
        head.appendChild(cell('span', '링크 확인 ' + channel.verifiedAt, 'channel-meta'));
        card.appendChild(head);
        card.appendChild(cell('p', channel.note, 'note'));
        const link = document.createElement('a');
        link.className = 'buy';
        link.href = channel.url;
        link.rel = 'noopener';
        link.target = '_blank';
        link.textContent = channel.label;
        card.appendChild(link);
        buyBox.appendChild(card);
      });
    }

    /** The printable quotation, built once from the server's answer. */
    function renderDocument(doc) {
      if (!docPanel || !docBody) return;
      docBody.innerHTML = '';
      if (!doc) {
        docPanel.hidden = true;
        return;
      }

      const head = document.createElement('div');
      head.className = 'doc-head';
      head.appendChild(cell('h2', doc.title));
      head.appendChild(cell('p', doc.subtitle, 'doc-sub'));
      docBody.appendChild(head);

      const issuer = document.createElement('div');
      issuer.className = 'doc-issuer';
      issuer.appendChild(cell('strong', doc.issuer.name));
      issuer.appendChild(cell('span', '대표 ' + doc.issuer.representative + ' · 사업자등록번호 ' + doc.issuer.business_number));
      issuer.appendChild(cell('span', '통신판매업 신고 ' + doc.issuer.mail_order_number));
      issuer.appendChild(cell('span', doc.issuer.address));
      issuer.appendChild(cell('span', doc.issuer.contact + ' · ' + doc.issuer.email));
      docBody.appendChild(issuer);

      function definitionList(items, className) {
        const list = document.createElement('dl');
        list.className = className || 'doc-meta';
        items.forEach(function (item) {
          list.appendChild(cell('dt', item.label));
          list.appendChild(cell('dd', item.value));
        });
        return list;
      }

      docBody.appendChild(definitionList(doc.meta));
      docBody.appendChild(definitionList(doc.recipient, 'doc-meta doc-recipient'));

      const table = document.createElement('table');
      table.className = 'doc-items';
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      ['품목', '수량', '단가', '공급가액'].forEach(function (label) { headRow.appendChild(cell('th', label)); });
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      const row = document.createElement('tr');
      row.appendChild(cell('td', doc.item.name));
      row.appendChild(cell('td', doc.item.quantityText));
      row.appendChild(cell('td', doc.item.unitPriceText));
      row.appendChild(cell('td', doc.item.amountText));
      tbody.appendChild(row);
      table.appendChild(tbody);
      docBody.appendChild(table);

      const totals = document.createElement('dl');
      totals.className = 'doc-totals';
      doc.totals.forEach(function (item) {
        const term = cell('dt', item.label);
        const value = cell('dd', item.value);
        if (item.strong) value.className = 'strong';
        totals.appendChild(term);
        totals.appendChild(value);
      });
      docBody.appendChild(totals);

      const termList = document.createElement('ul');
      termList.className = 'doc-terms';
      doc.terms.forEach(function (line) { termList.appendChild(cell('li', line)); });
      docBody.appendChild(termList);
      docBody.appendChild(cell('p', doc.note, 'doc-note'));

      docPanel.hidden = false;
    }

    function render(payload) {
      catalog = payload;
      const state = catalogState(payload);
      if (!state.ok) {
        showMessage('error', state.message);
        if (buyBox) buyBox.innerHTML = '<p class="note">가격표를 불러오지 못해 구매 채널도 표시하지 않습니다.</p>';
        if (restockBlock) restockBlock.hidden = true;
        setFormEnabled();
        return;
      }
      showMessage('ready', '가격 기준일 ' + (state.version || '확인 중') + ' · 재고와 배송은 채널에서 최종 확인됩니다.');
      applyProductJsonLd(doc, payload);
      renderChannels(payload);
      renderRestock(payload);

      if (variantBody) {
        variantBody.innerHTML = '';
        const rows = priceRows(payload);
        if (!rows.length) {
          const empty = document.createElement('tr');
          const emptyCell = cell('td', '판매 중인 구성이 없습니다.');
          emptyCell.colSpan = 4;
          empty.appendChild(emptyCell);
          variantBody.appendChild(empty);
        }
        rows.forEach(function (item) {
          const line = document.createElement('tr');
          [item.name, item.priceText, item.unitText, item.availabilityText, item.savingsText].forEach(function (value) {
            line.appendChild(cell('td', value));
          });
          const buyCell = document.createElement('td');
          if (item.buyUrl) {
            const link = document.createElement('a');
            link.className = 'buy small';
            link.href = item.buyUrl;
            link.rel = 'noopener';
            link.target = '_blank';
            link.textContent = item.buyLabel;
            buyCell.appendChild(link);
          } else {
            buyCell.appendChild(cell('span', item.buyLabel, 'muted'));
          }
          line.appendChild(buyCell);
          variantBody.appendChild(line);
        });
      }

      if (tierBody) {
        tierBody.innerHTML = '';
        tierRows(payload).forEach(function (tier) {
          const line = document.createElement('tr');
          [tier.quantity + '장', tier.amountText, tier.unitText, tier.savingsText, tier.spec].forEach(function (value) {
            line.appendChild(cell('td', value));
          });
          tierBody.appendChild(line);
        });
      }

      if (termsList) {
        termsList.innerHTML = '';
        termsLines(payload).forEach(function (line) {
          termsList.appendChild(cell('li', line));
        });
      }

      if (quantitySelect) {
        quantitySelect.innerHTML = '';
        tierQuantities(payload).forEach(function (quantity) {
          const option = document.createElement('option');
          option.value = String(quantity);
          option.textContent = quantity + '장 견적';
          quantitySelect.appendChild(option);
        });
        updateQuantityLine();
      }
      if (!prefillApplied) {
        const search = globalThis.location && typeof globalThis.location.search === 'string' ? globalThis.location.search : '';
        const memoField = form && form.elements ? form.elements.memo : null;
        const prefilled = applyQuotePrefill(search, quantitySelect, memoField, form);
        if (prefilled.applied) prefillApplied = true;
      }
      setFormEnabled();
    }

    /** 실시간 비교: 지금 고른 수량의 장당 단가와 단품가 대비 절감. */
    function updateQuantityLine() {
      if (!quantityLine) return;
      const summary = quantitySummary(catalog, quantitySelect ? quantitySelect.value : null);
      quantityLine.textContent = summary
        ? summary.line
        : '수량을 고르면 장당 단가와 단품가 대비 절감을 보여드립니다.';
    }

    function readForm() {
      if (!form) return {};
      const values = {};
      Array.prototype.forEach.call(form.elements, function (element) {
        if (!element.name) return;
        values[element.name] = element.type === 'checkbox' ? element.checked : element.value;
      });
      return values;
    }

    function loadCatalog() {
      showMessage('loading', '가격표를 불러오는 중입니다.');
      return fetch(CATALOG_ENDPOINT, { headers: { Accept: 'application/json' } })
        .then(function (response) {
          return response.text().then(function (body) {
            if (!response.ok) return { ok: false, status: response.status, body: body };
            try {
              return { ok: true, status: response.status, payload: JSON.parse(body) };
            } catch (error) {
              // The deployment answers unknown paths with the SPA's index.html:
              // HTML here means "the API is not mounted", not "no products".
              return { ok: false, status: response.status, body: body };
            }
          });
        })
        .then(function (result) {
          render(result.ok ? result.payload : null);
        })
        .catch(function () {
          render(null);
          showMessage('error', '네트워크 오류로 가격표를 불러오지 못했습니다. 가격을 표시하지 않습니다.');
        });
    }

    if (consent) consent.addEventListener('change', setFormEnabled);
    if (quantitySelect) quantitySelect.addEventListener('change', updateQuantityLine);
    if (printButton) printButton.addEventListener('click', function () { globalThis.print(); });

    if (restockConsentText) restockConsentText.textContent = RESTOCK_CONSENT_SENTENCE;
    if (restockNoticeBody && !restockNoticeBody.children.length) {
      RESTOCK_NOTICE.forEach(function (line) {
        const rowNode = document.createElement('tr');
        rowNode.appendChild(cell('th', line.label));
        rowNode.appendChild(cell('td', line.text));
        restockNoticeBody.appendChild(rowNode);
      });
    }
    if (restockConsent) restockConsent.addEventListener('change', setRestockEnabled);

    if (restockForm) {
      restockForm.addEventListener('submit', function (event) {
        event.preventDefault();
        if (restockSubmitting) return;
        const values = {};
        Array.prototype.forEach.call(restockForm.elements, function (element) {
          if (!element.name) return;
          values[element.name] = element.type === 'checkbox' ? element.checked : element.value;
        });
        const prepared = restockPayload(values, catalog);
        if (!prepared.ok) {
          if (restockFormStatus) {
            restockFormStatus.textContent = prepared.message;
            restockFormStatus.setAttribute('data-state', 'error');
            restockFormStatus.hidden = false;
          }
          return;
        }
        if (restockSubmit) { restockSubmit.disabled = true; restockSubmit.textContent = '보내는 중…'; }
        restockSubmitting = true;
        fetch(RESTOCK_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(prepared.body)
        })
          .then(function (response) {
            return response.text().then(function (raw) {
              let parsed;
              try { parsed = JSON.parse(raw); } catch (error) { parsed = { error: 'BAD_RESPONSE' }; }
              const outcome = restockOutcome(response.status, parsed);
              if (restockFormStatus) {
                restockFormStatus.textContent = outcome.message;
                restockFormStatus.setAttribute('data-state', outcome.ok ? 'accepted' : 'error');
                restockFormStatus.hidden = false;
              }
              if (outcome.ok) {
                restockForm.reset();
                if (restockConsent) restockConsent.checked = false;
                setRestockEnabled();
                if (restockSubmit) restockSubmit.textContent = '신청 완료';
              } else if (restockSubmit) {
                restockSubmit.disabled = false;
                restockSubmit.textContent = '재입고 알림 신청';
              }
              restockSubmitting = false;
            });
          })
          .catch(function () {
            restockSubmitting = false;
            if (restockFormStatus) {
              restockFormStatus.textContent = '네트워크 오류로 접수되지 않았습니다. 다시 시도해 주세요.';
              restockFormStatus.setAttribute('data-state', 'error');
              restockFormStatus.hidden = false;
            }
            if (restockSubmit) { restockSubmit.disabled = false; restockSubmit.textContent = '재입고 알림 신청'; }
          });
      });
    }

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (submitting) return;
        const prepared = quotePayload(readForm(), catalog);
        if (!prepared.ok) {
          if (formStatus) {
            formStatus.textContent = prepared.message;
            formStatus.setAttribute('data-state', 'error');
            formStatus.hidden = false;
          }
          return;
        }
        if (submit) { submit.disabled = true; submit.textContent = '보내는 중…'; }
        submitting = true;
        fetch(QUOTE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(prepared.body)
        })
          .then(function (response) {
            return response.text().then(function (raw) {
              let parsed;
              try { parsed = JSON.parse(raw); } catch (error) { parsed = { error: 'BAD_RESPONSE' }; }
              const outcome = quoteOutcome(response.status, parsed);
              if (formStatus) {
                formStatus.textContent = outcome.ok
                  ? outcome.message + ' ' + outcome.detail.map(function (item) { return item.label + ' ' + item.text; }).join(' · ')
                  : outcome.message;
                formStatus.setAttribute('data-state', outcome.ok ? 'accepted' : 'error');
                formStatus.hidden = false;
              }
              if (outcome.ok) {
                // The quotation is built from the stored quote, before the form
                // is cleared: what is printed is what the server accepted.
                renderDocument(quoteDocument(parsed.quote, readForm(), catalog));
                form.reset();
                if (consent) consent.checked = false;
                setFormEnabled();
              }
              if (submit) { submit.disabled = !outcome.ok; submit.textContent = outcome.ok ? '접수 완료' : '견적 요청 보내기'; }
              submitting = false;
            });
          })
          .catch(function () {
            submitting = false;
            if (formStatus) {
              formStatus.textContent = '네트워크 오류로 접수되지 않았습니다. 다시 시도해 주세요.';
              formStatus.setAttribute('data-state', 'error');
              formStatus.hidden = false;
            }
            if (submit) { submit.disabled = false; submit.textContent = '견적 요청 보내기'; }
          });
      });
    }

    return loadCatalog();
  }

  globalThis.KorualStorefront = Object.freeze({
    CATALOG_ENDPOINT: CATALOG_ENDPOINT,
    QUOTE_ENDPOINT: QUOTE_ENDPOINT,
    RESTOCK_ENDPOINT: RESTOCK_ENDPOINT,
    CONSENT: CONSENT,
    RESTOCK_CONSENT: RESTOCK_CONSENT,
    RESTOCK_NOTICE: RESTOCK_NOTICE,
    RESTOCK_CONSENT_SENTENCE: RESTOCK_CONSENT_SENTENCE,
    ISSUER: ISSUER,
    savingsText: savingsText,
    buyChannel: buyChannel,
    buyLink: buyLink,
    channelBlocks: channelBlocks,
    kstDateText: kstDateText,
    quoteDocument: quoteDocument,
    NOTICE: NOTICE,
    CONSENT_SENTENCE: CONSENT_SENTENCE,
    won: won,
    unitPriceText: unitPriceText,
    availabilityText: availabilityText,
    availabilityUrl: availabilityUrl,
    PRODUCT_PAGE_URL: PRODUCT_PAGE_URL,
    productOffer: productOffer,
    applyProductJsonLd: applyProductJsonLd,
    catalogState: catalogState,
    priceRows: priceRows,
    tierRows: tierRows,
    tierQuantities: tierQuantities,
    quantitySummary: quantitySummary,
    termsLines: termsLines,
    quotePayload: quotePayload,
    quoteOutcome: quoteOutcome,
    applyQuotePrefill: applyQuotePrefill,
    consentBlock: consentBlock,
    soldOutVariants: soldOutVariants,
    normalizeRestockContact: normalizeRestockContact,
    restockPayload: restockPayload,
    restockOutcome: restockOutcome,
    restockConsentBlock: restockConsentBlock,
    mount: mount
  });

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(document); });
    else mount(document);
  }
})();
