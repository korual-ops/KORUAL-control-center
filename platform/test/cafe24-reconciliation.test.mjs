import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const code = readFileSync(new URL('../apps-script/Code.gs', import.meta.url),'utf8');
const row = i => ({order_id:'20261213-'+i});
function run(pages, rows=[], token='test', status=200) {
  const data = [['주문ID','채널','삭제여부','메모'], ...rows];
  const sheet = {getLastRow:()=>data.length,getLastColumn:()=>4,
    getRange:(r,c,h,w)=>({getDisplayValues:()=>data.slice(r-1,r-1+h).map(a=>a.slice(c-1,c-1+w))})};
  let offset=0;
  return runInNewContext(code+'\nreconcileCafe24_()', {
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>k==='CAFE24_ACCESS_TOKEN'?token:'mock'})},
    SpreadsheetApp:{openById:()=>({getSheetByName:()=>sheet})},
    Utilities:{formatDate:d=>d.toISOString().slice(0,10)},
    UrlFetchApp:{fetch:(url,opts)=>{
      assert.ok(url.endsWith('offset='+offset));offset+=100;
      assert.equal(opts.followRedirects,false);
      return {getResponseCode:()=>status,getContentText:()=>JSON.stringify({orders:pages.shift()})};
    }}
  });
}
test('empty source',()=>assert.equal(run([[]]).remoteOrders,0));
test('match native and external ids, exclude deleted and unrelated orders',()=>{
  const r=run([[1,2,3,4].map(row)],[
    ['internal','자사몰','','샘플 · 채널주문 20261213-1'],
    ['20261213-2','Cafe24','',''],['20261213-2','카페24','',''],
    ['20261213-3','자사몰','Y',''],['20261213-4','옥션','','']]);
  assert.equal(r.matchedOrders,2);assert.equal(r.missingOrders,2);
  assert.equal(r.additionalSheetLines,1);assert.equal(r.imported,0);
  assert.ok(!JSON.stringify(r).includes('20261213-'));
});
const full=Array.from({length:100},(_,i)=>row(i));
test('pagination and deduplication',()=>{
  const r=run([full,[row(99),row(100)]]);
  assert.equal(r.remoteOrders,101);assert.equal(r.repeatedRemoteIds,1);
});
test('repeated page',()=>assert.throws(()=>run([full,full]),/repeated_page/));
test('missing credentials',()=>assert.throws(()=>run([],[],''),/not_configured/));
for(const status of [401,429,500]) test('HTTP '+status,()=>assert.throws(()=>run([],[],'test',status),new RegExp('http_'+status)));
test('invalid response',()=>assert.throws(()=>run([]),/invalid_response/));
test('invalid ID',()=>assert.throws(()=>run([[{}]]),/invalid_order_id/));

function fixture(enabled='false') {
  const sheetRows=[['주문ID','주문일','채널','SKU','상품명','수량','결제금액','배송상태','송장번호','고객연락처','메모','삭제여부','수정일','수정자']];
  const sheet={getLastColumn:()=>14,getLastRow:()=>sheetRows.length,
    getRange:(r,c,h,w)=>({
      getDisplayValues:()=>sheetRows.slice(r-1,r-1+h).map(line=>line.slice(c-1,c-1+w)),
      setValues:lines=>{assert.equal(r,sheetRows.length+1);sheetRows.push(...lines);}
    })};
  const props={CAFE24_SINGLE_VARIANT:'P000000N000A',CAFE24_IMPORT_ENABLED:enabled,CAFE24_ACCESS_TOKEN:'mock',KORUAL_SPREADSHEET_ID:'test'};
  const order={order_id:'20261213-001',order_date:'2026-12-13T09:00:00+09:00',paid:'T',canceled:'F',currency:'KRW',
    items:[{product_no:13,quantity:1,variant_code:props.CAFE24_SINGLE_VARIANT,order_status:'N20'}],
    actual_order_amount:{order_price_amount:'42000.00',shipping_fee:'2500.00'},payment_amount:'44500.00'};
  const orders=[order];
  const context={PropertiesService:{getScriptProperties:()=>({getProperty:key=>props[key]})},
    SpreadsheetApp:{openById:()=>({getSheetByName:()=>sheet}),flush(){}},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    Utilities:{formatDate:d=>d.toISOString().slice(0,10)},
    UrlFetchApp:{fetch:()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify({orders})})}};
  const execute=(write=true)=>runInNewContext(code+'\nprocessCafe24Orders_('+write+')',{...context});
  return {execute,sheetRows,order,orders};
}
test('preview cannot write and import needs opt-in',()=>{
  const f=fixture();assert.equal(f.execute(false).eligible,1);
  assert.throws(()=>f.execute(),/write_disabled/);assert.equal(f.sheetRows.length,1);
});
test('one payment once, shipping separate, no resurrection after deletion',()=>{
  const f=fixture('true');assert.equal(f.execute().imported,1);
  assert.equal(f.sheetRows[1][6],42000);assert.equal(f.execute().imported,0);
  f.sheetRows[1][11]='Y';assert.equal(f.execute().imported,0);
});
test('exclude ambiguous, cancelled, unpaid or discounted orders',()=>{
  for(const change of [{paid:'F'},{canceled:'T'},{items:[]},{payment_amount:41500},{currency:'USD'}]){
    const f=fixture('true');Object.assign(f.order,change);assert.equal(f.execute().excluded,1);
  }
});
test('unstable duplicate source blocks entire batch',()=>{
  const f=fixture('true');f.orders.push(f.order);
  assert.throws(()=>f.execute(),/unstable_pages/);assert.equal(f.sheetRows.length,1);
});
test('schema drift blocks import',()=>{
  const f=fixture('true');f.sheetRows[0][6]='총액';assert.throws(()=>f.execute(),/schema_mismatch/);
});
