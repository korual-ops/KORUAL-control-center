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
