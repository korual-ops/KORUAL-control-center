/* 전환율 화면 (draft 08): the numbers that move a buyer from "expensive" to
 * "worth it", and the paper a hotel files.
 *
 * Three things must stay true or the page quietly lies:
 *  1. a saving is computed from the catalogue (server), not typed in the page;
 *  2. a buy button points at a channel that was actually opened and checked —
 *     never at a shop that does not sell 상품 13 yet;
 *  3. the 견적서 carries the amount the server stored, the issuer identity and
 *     the 7-day validity, because a hotel forwards it to its finance team.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { publicCatalog, BUY_CHANNELS, savingsAgainstSingle } from '../lib/catalog.mjs';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../storefront.js', import.meta.url), 'utf8'), context, { filename: 'storefront.js' });
const store = context.KorualStorefront;

const html = await readFile(new URL('../product.html', import.meta.url), 'utf8');
const source = await readFile(new URL('../storefront.js', import.meta.url), 'utf8');
const CATALOG = publicCatalog();

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('a larger quantity shows its saving against the single-towel price', () => {
  const tiers = plain(store.tierRows(CATALOG));
  assert.equal(tiers.length, 4);
  assert.equal(tiers[0].savingsText, '장당 33,500원 낮음 · 79.8%');
  assert.equal(tiers[1].savingsText, '장당 33,700원 낮음 · 80.2%');
  assert.equal(tiers[2].savingsText, '장당 33,900원 낮음 · 80.7%');
  assert.equal(tiers[3].savingsText, '장당 34,000원 낮음 · 81.0%');
  assert.equal(tiers[0].spec, '흰색·무자수');

  const rows = plain(store.priceRows(CATALOG));
  const two = rows.find((row) => row.sku === 'P000000N-2');
  assert.equal(two.savingsText, '장당 4,200원 낮음 · 10.0%');
  const four = rows.find((row) => row.sku === 'P000000N-4');
  assert.equal(four.savingsText, '장당 6,300원 낮음 · 15.0%');
  // 1장 is the baseline: there is no discount to show against itself.
  const one = rows.find((row) => row.sku === 'P000000N');
  assert.equal(one.savingsText, '단품가 기준');
});

test('the saving is the catalogue arithmetic, and an unknown is not a saving', () => {
  const single = CATALOG.variants.find((variant) => variant.quantity === 1).price;
  const saved = savingsAgainstSingle(CATALOG.b2b.tiers[1].amount, 30);
  assert.equal(saved.baseline_unit_price, single);
  assert.equal(saved.savings_total, single * 30 - CATALOG.b2b.tiers[1].amount);
  assert.equal(saved.savings_per_unit, single - Math.round(CATALOG.b2b.tiers[1].amount / 30));

  // Nothing to compare against itself, and nothing to compare with a broken value.
  assert.equal(savingsAgainstSingle(single, 1), null);
  assert.equal(savingsAgainstSingle(null, 10), null);
  assert.equal(savingsAgainstSingle('85000', 10), null);
  assert.equal(savingsAgainstSingle(420000, 10), null, 'a price above the single-towel total is no saving');
  assert.equal(store.savingsText(null), '단품가 기준');
});

test('only a verified channel becomes a buy button', () => {
  assert.equal(BUY_CHANNELS.length, 1);
  const shop = BUY_CHANNELS[0];
  assert.equal(shop.id, 'cafe24');
  assert.equal(shop.url, 'https://korual.cafe24.com/product/detail.html?product_no=13');
  assert.match(shop.verified_at, /^\d{4}-\d{2}-\d{2}$/);

  const rows = plain(store.priceRows(CATALOG));
  const one = rows.find((row) => row.sku === 'P000000N');
  assert.equal(one.buyState, 'sold_out');
  assert.equal(one.buyLabel, '공식 스토어에서 보기');
  assert.equal(one.buyUrl, shop.url);

  const two = rows.find((row) => row.sku === 'P000000N-2');
  assert.equal(two.buyState, 'sold_out');
  assert.equal(two.buyUrl, shop.url, 'the shop is linked, the wording says the stock is gone');
  assert.match(two.buyHint, /재고가 모두 소진/);

  // A variant that is on sale or preparing keeps its old button and wording.
  const withSale = Object.assign({}, CATALOG, {
    variants: [
      Object.assign({}, CATALOG.variants[0], { availability: 'on_sale', buy_path: 'channel', buy: { state: 'buy_now', channel_id: 'cafe24' } }),
      Object.assign({}, CATALOG.variants[1], { availability: 'preparing', buy_path: 'not_yet_on_sale', buy: { state: 'option_pending', channel_id: 'cafe24' } })
    ]
  });
  const live = plain(store.priceRows(withSale));
  assert.equal(live[0].buyState, 'buy_now');
  assert.equal(live[0].buyLabel, '공식 스토어에서 구매');
  assert.match(live[0].buyHint, /바로 결제할 수 있습니다/);
  assert.equal(live[1].buyState, 'option_pending');
  assert.equal(live[1].buyLabel, '스토어에서 구성 확인');
  assert.match(live[1].buyHint, /판매 준비 중/);

  // No verified channel → no link. A guess is worse than no button.
  const noChannel = plain(store.priceRows(Object.assign({}, CATALOG, { buy_channels: [] })));
  for (const row of noChannel) {
    assert.equal(row.buyUrl, null);
    assert.equal(row.buyLabel, '판매 채널 확인 중');
  }
  // A non-https or missing url is not a shop.
  const badUrl = plain(store.priceRows(Object.assign({}, CATALOG, {
    buy_channels: [{ id: 'cafe24', name: 'x', url: 'javascript:alert(1)', verified_at: '2026-12-12' }]
  })));
  for (const row of badUrl) assert.equal(row.buyUrl, null);
  // An unreadable catalogue offers nothing at all.
  assert.deepEqual(plain(store.priceRows(null)), []);
  assert.deepEqual(plain(store.channelBlocks(null)), []);
});

test('the shop card says which shop, and when it was checked', () => {
  const blocks = plain(store.channelBlocks(CATALOG));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].name, '코루알 공식 스토어');
  assert.equal(blocks[0].verifiedAt, BUY_CHANNELS[0].verified_at);
  // All three B2C variants are sold out: the card says so and calls it 보기, not 구매.
  assert.equal(blocks[0].label, '공식 스토어 보기');
  assert.match(blocks[0].note, /지금 바로 결제할 수 있는 구성이 없습니다/);
  assert.match(blocks[0].note, /품절/);
  assert.equal(blocks[0].note.includes('결제와 배송은 스토어에서'), false);

  // When something can be bought again, the card names it and says 구매.
  const withSale = Object.assign({}, CATALOG, {
    variants: [
      Object.assign({}, CATALOG.variants[0], { availability: 'on_sale', buy_path: 'channel', buy: { state: 'buy_now', channel_id: 'cafe24' } })
    ]
  });
  const saleBlocks = plain(store.channelBlocks(withSale));
  assert.equal(saleBlocks[0].label, '공식 스토어에서 구매');
  assert.match(saleBlocks[0].note, /결제와 배송은 스토어에서/);

  // Only a preparing variant: nothing to buy yet, and no 품절 claim.
  const withPending = Object.assign({}, CATALOG, {
    variants: [
      Object.assign({}, CATALOG.variants[1], { availability: 'preparing', buy_path: 'not_yet_on_sale', buy: { state: 'option_pending', channel_id: 'cafe24' } })
    ]
  });
  const pendingBlocks = plain(store.channelBlocks(withPending));
  assert.equal(pendingBlocks[0].label, '공식 스토어 보기');
  assert.match(pendingBlocks[0].note, /옵션 상태를 확인/);
  assert.equal(pendingBlocks[0].note.includes('품절'), false);
});

test('the quantity a hotel picks restates its saving under the form', () => {
  const thirty = plain(store.quantitySummary(CATALOG, '30'));
  assert.equal(thirty.quantity, 30);
  assert.equal(thirty.amountText, '249,000원');
  assert.equal(thirty.unitText, '8,300원 / 장');
  assert.equal(thirty.savingsText, '장당 33,700원 낮음 · 80.2%');
  assert.match(thirty.line, /30장/);
  assert.match(thirty.line, /249,000원/);
  assert.match(thirty.line, /8,300원 \/ 장/);
  assert.match(thirty.line, /80.2%/);
  assert.match(thirty.line, /흰색·무자수/);

  assert.equal(plain(store.quantitySummary(CATALOG, '25')), null, 'a quantity off the price list has nothing to restate');
  assert.equal(store.quantitySummary(null, '30'), null);
  // The line exists in the form, so the comparison is where the number is chosen.
  assert.match(html, /id="quantitySummary"/);
  assert.match(source, /quantitySelect.addEventListener\('change', updateQuantityLine\)/);
});

const QUOTE = {
  code: 'BQ-20261212-ABC123',
  status: 'REQUESTED',
  product: { id: 13, name: 'KORUAL BATH TOWEL', spec: '코마 40수 무지 180g, 백색, 텍스트 KORUAL 자수' },
  sku: 'P000000N-B2B30',
  quantity: 30,
  amount: 249000,
  unit_price: 8300,
  vat: 'excluded',
  shipping: 'included',
  lead_time_business_days: 3,
  valid_until: '2026-12-19',
  created_at: '2026-12-12T01:00:00.000Z'
};

const FORM = { company: '호텔오라 인천', contact_name: '김지배', region: '인천 중구 운서동', quantity: '30' };

test('the quotation carries the issuer, the stored amount and the validity', () => {
  const doc = plain(store.quoteDocument(QUOTE, FORM, CATALOG));
  assert.equal(doc.title, '견적서');
  assert.equal(doc.issuer.business_number, '769-46-00621');
  assert.equal(doc.issuer.representative, '김양수');
  assert.equal(doc.issuer.mail_order_number, '제2020-전남순천-3267호');

  const meta = Object.fromEntries(doc.meta.map((item) => [item.label, item.value]));
  assert.equal(meta['견적번호'], 'BQ-20261212-ABC123');
  assert.equal(meta['발행일'], '2026-12-12');
  assert.equal(meta['유효기간'], '2026-12-19 (7일)');

  const recipient = Object.fromEntries(doc.recipient.map((item) => [item.label, item.value]));
  assert.equal(recipient['수신'], '호텔오라 인천');
  assert.equal(recipient['담당자'], '김지배');

  assert.equal(doc.item.quantityText, '30장');
  assert.equal(doc.item.unitPriceText, '8,300원');
  assert.equal(doc.item.amountText, '249,000원');
  assert.match(doc.item.name, /30장/);

  const totals = Object.fromEntries(doc.totals.map((item) => [item.label, item.value]));
  assert.equal(totals['공급가액'], '249,000원');
  assert.equal(totals['부가세'], '별도 (VAT 별도)');
  assert.equal(totals['합계'], '249,000원 (VAT 별도)');
  assert.ok(doc.terms.includes('배송비 포함'));
  assert.ok(doc.terms.includes('결제 후 3영업일 출고'));
  assert.ok(doc.terms.includes('견적 유효 7일 (2026-12-19까지)'));
  assert.match(doc.note, /확정 주문이 아니/);
});

test('the quotation follows the server answer, and there is none without one', () => {
  const changed = plain(store.quoteDocument(Object.assign({}, QUOTE, { quantity: 50, amount: 405000, unit_price: 8100, sku: 'P000000N-B2B50' }), FORM, CATALOG));
  assert.equal(changed.item.amountText, '405,000원');
  assert.equal(changed.item.unitPriceText, '8,100원');

  assert.equal(store.quoteDocument(null, FORM, CATALOG), null);
  assert.equal(store.quoteDocument({ amount: 1 }, FORM, CATALOG), null, 'a quote without its code is not a quotation');
  // The surface has to survive a missing optional field without inventing one.
  const partial = plain(store.quoteDocument(Object.assign({}, QUOTE, { unit_price: undefined, created_at: undefined, valid_until: undefined }), FORM, CATALOG));
  assert.equal(partial.item.unitPriceText, '확인 중');
  assert.equal(partial.meta[1].value, '확인 중');
});

test('KST dates are the dates the customer in Korea reads', () => {
  assert.equal(store.kstDateText('2026-12-11T16:30:00.000Z'), '2026-12-12');
  assert.equal(store.kstDateText('2026-12-11T14:59:59.000Z'), '2026-12-11');
  assert.equal(store.kstDateText(null), '확인 중');
  assert.equal(store.kstDateText('not a date'), '확인 중');
});

test('the page prints the quotation and holds no price or shop URL of its own', () => {
  assert.match(html, /id="quoteDocumentPanel"/);
  assert.match(html, /id="quoteDocument"/);
  assert.match(html, /id="quotePrint"/);
  assert.match(html, /@media print/);
  assert.match(html, /body \* \{ visibility: hidden; \}/);
  assert.match(html, /id="quotePrint"/);

  // 전환율 표: 단품가 대비 열이 실제로 있다.
  assert.match(html, /단품가 대비/);
  assert.match(html, /id="buyChannel"/);

  for (const amount of ['42000', '42,000', '75600', '142800', '85000', '249000', '405000', '800000', '33500']) {
    assert.equal(source.includes(amount), false, `storefront.js hard-codes ${amount}`);
    assert.equal(html.includes(amount), false, `product.html hard-codes ${amount}`);
  }
  // The shop URL travels in the catalogue response, never in the page.
  assert.equal(source.includes('korual.cafe24.com'), false);
  assert.equal(html.includes('cafe24'), false);
  assert.match(source, /rel = 'noopener'/);
});
