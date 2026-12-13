import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const read = name => readFile(new URL('../'+name,import.meta.url),'utf8');
const ctx=vm.createContext({});
vm.runInContext(await read('service-discovery.js'),ctx);
const {matches,recovery}=ctx.KorualDiscovery;

test('directory matches Korean spacing, accents and multiword terms',()=>{
  assert.ok(matches('에어컨 청소','에어컨청소'));
  assert.ok(matches('공항이동','공항 이동'));
  assert.ok(matches('Dịch vụ sân bay','SAN BAY'));
  assert.ok(!matches('타월 구매','타월 견적'));
});
test('empty state offers another category, hidden matches or a fresh query',()=>{
  assert.equal(recovery(1,3,2),'');
  assert.equal(recovery(0,2,0),'all');
  assert.equal(recovery(0,11,1),'pending');
  assert.equal(recovery(0,0,0),'clear');
});
test('every service and home shortcut has a corresponding filter',async()=>{
  const html=await read('index.html');
  const ids=[...html.matchAll(/<button[^>]* data-service-category="([^"]+)"/g)].map(m=>m[1]);
  const rows=[...html.matchAll(/class="service-row" data-category="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  assert.deepEqual(new Set(ids),new Set(['all',...rows]));
  for(const [,id] of html.matchAll(/data-open-category="([^"]+)"/g))assert.ok(ids.includes(id));
  assert.ok(rows.filter(id=>id==='shop').length>=2);
});

test('directory goals have valid unique services, with booking availability first',async()=>{
  const {goals,order,goalKeys}=ctx.KorualDiscovery;
  const html=await read('index.html');
  const ids=[...html.matchAll(/data-entry="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,15);
  assert.equal(new Set(ids).size,ids.length);
  for(const group of Object.values(goals)){
    assert.equal(new Set(group).size,group.length);
    assert.ok(group.every(id=>ids.includes(id)));
  }
  assert.equal(goalKeys('constructor').length,0);
  const list=[{id:'repair',pending:true},{id:'clean',pending:false},{id:'supply',pending:false}];
  assert.equal(order(list,'hosting','ko',false).map(x=>x.id).join(','),'supply,clean,repair');
  assert.equal(list[0].id,'repair');
});
test('goal searches tolerate spacing, preserve narrower product queries and support translated labels',()=>{
  const {intent}=ctx.KorualDiscovery;
  assert.equal(intent('숙소운영'),'hosting');
  assert.equal(intent('  이사 준비 '),'moveIn');
  assert.equal(intent('이사·입주'),'moveIn');
  assert.equal(intent('Plan a TRIP'),'holiday');
  assert.equal(intent('旅行準備',{holiday:'旅行準備'}),'holiday');
  assert.equal(intent('호텔 수건'),'');
  assert.equal(intent(''),'');
});
