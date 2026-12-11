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

  /* Keep in step with platform/lib/b2b-quote.mjs (CONSENT_VERSION,
   * CONSENT_PURPOSE, RETENTION_DAYS). platform/test/storefront.test.js fails if
   * they drift, because a consent line that cites a different version than the
   * row records is not consent to the text the person read. */
  const CONSENT = Object.freeze({
    version: '2026-12-11',
    purpose: 'B2B 타월 견적 안내 및 주문 상담',
    retention_days: 180
  });

  const NOTICE = Object.freeze([
    { label: '수집 항목', text: '회사명, 담당자 성명, 연락처, 납품 지역, 희망일, 요청 수량, 메모' },
    { label: '수집 목적', text: CONSENT.purpose + ' (견적 산정과 납품 일정 확인)' },
    { label: '보유 기간', text: '접수일로부터 ' + CONSENT.retention_days + '일. 기간이 지나면 파기하며, 종료·취소된 요청은 파기 대상입니다.' },
    { label: '거부 권한', text: '동의를 거부할 수 있습니다. 다만 견적 산정에 필요한 정보이므로 거부하면 견적을 드릴 수 없습니다.' },
    { label: '처리 위탁', text: '저장은 견적 접수 시스템(Supabase)에 하며, 담당자 외에는 열람하지 않습니다.' }
  ]);

  const CONSENT_SENTENCE = '위 개인정보 수집·이용 안내를 확인했으며, 견적 안내를 위한 수집·이용에 동의합니다. (보유 ' + CONSENT.retention_days + '일)';

  const PHONE = /^[0-9+()\-\s]{7,20}$/;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  function won(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) return '확인 중';
    return value.toLocaleString('ko-KR') + '원';
  }

  function unitPriceText(amount, quantity) {
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || !(quantity > 0)) return '확인 중';
    return Math.round(amount / quantity).toLocaleString('ko-KR') + '원 / 장';
  }

  /** What the availability enum means in words a customer can act on. */
  function availabilityText(availability) {
    if (availability === 'on_sale') return '판매 중';
    if (availability === 'preparing') return '판매 준비 중';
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
      return {
        sku: variant.sku,
        name: variant.name,
        quantity: variant.quantity,
        price: typeof variant.price === 'number' ? variant.price : null,
        priceText: won(variant.price),
        unitText: unitPriceText(variant.price, variant.quantity),
        availability: variant.availability,
        availabilityText: availabilityText(variant.availability),
        // The catalogue decides where a B2C price is bought; the page must not
        // invent a checkout the platform does not have.
        buyText: variant.buy_path === 'channel' ? '구매 채널에서 결제' : '아직 판매 전'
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
        unitText: unitPriceText(tier.amount, tier.quantity)
      };
    });
  }

  function tierQuantities(catalog) {
    return tierRows(catalog).map(function (row) { return row.quantity; });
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
    const consentText = document.getElementById('consentSentence');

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

    function render(payload) {
      catalog = payload;
      const state = catalogState(payload);
      if (!state.ok) {
        showMessage('error', state.message);
        setFormEnabled();
        return;
      }
      showMessage('ready', '가격 기준일 ' + (state.version || '확인 중') + ' · 재고와 배송은 채널에서 최종 확인됩니다.');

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
          [item.name, item.priceText, item.unitText, item.availabilityText].forEach(function (value) {
            line.appendChild(cell('td', value));
          });
          variantBody.appendChild(line);
        });
      }

      if (tierBody) {
        tierBody.innerHTML = '';
        tierRows(payload).forEach(function (tier) {
          const line = document.createElement('tr');
          [tier.quantity + '장', tier.amountText, tier.unitText].forEach(function (value) {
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
      }
      setFormEnabled();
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

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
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
                form.reset();
                if (consent) consent.checked = false;
                setFormEnabled();
              }
              if (submit) { submit.disabled = !outcome.ok; submit.textContent = outcome.ok ? '접수 완료' : '견적 요청 보내기'; }
            });
          })
          .catch(function () {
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
    CONSENT: CONSENT,
    NOTICE: NOTICE,
    CONSENT_SENTENCE: CONSENT_SENTENCE,
    won: won,
    unitPriceText: unitPriceText,
    availabilityText: availabilityText,
    catalogState: catalogState,
    priceRows: priceRows,
    tierRows: tierRows,
    tierQuantities: tierQuantities,
    termsLines: termsLines,
    quotePayload: quotePayload,
    quoteOutcome: quoteOutcome,
    consentBlock: consentBlock,
    mount: mount
  });

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(document); });
    else mount(document);
  }
})();
