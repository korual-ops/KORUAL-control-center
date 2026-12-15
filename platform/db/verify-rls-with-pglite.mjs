// RLS 마이그레이션을 진짜 PostgreSQL 엔진(PGlite 17, WASM)에서 실행해 본다.
// 운영 DB는 건드리지 않는다. 목적은 네 가지:
//   1) 마이그레이션이 그대로 실행되는가 (사전 가드 포함)
//   2) 21개 테이블 모두 relrowsecurity = true 가 되는가
//   3) GRANT가 열려 있어도 anon은 0행, service_role(BYPASSRLS)은 그대로 읽는가
//   4) 되돌리기가 같은 목록을 끄는가 / 다시 돌려도(멱등) 되는가 / 열린 테이블이
//      남아 있으면 커밋 전에 예외로 멈추는가
//
// 실행(저장소 의존성에 PGlite를 넣지 않으려고 임시로 설치한다):
//   npm i --no-save @electric-sql/pglite
//   node platform/db/verify-rls-with-pglite.mjs
//
// 2026-12-15 결과: 12/12 통과.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const ROOT = new URL('.', import.meta.url).pathname.replace(/\/$/, '');
const up = readFileSync(`${ROOT}/migrations/20261215_enable_rls_all_tables.sql`, 'utf8');
const down = readFileSync(`${ROOT}/migrations/20261215_enable_rls_all_tables_down.sql`, 'utf8');

const TABLES = [
  'bookings', 'customer_consents', 'customers', 'disputes', 'payment_transactions',
  'price_benchmarks', 'price_estimates', 'provider_quotes', 'provider_service_areas',
  'provider_services', 'providers', 'quote_items', 'quote_scorecards',
  'recommendation_runs', 'refund_requests', 'reviews', 'service_categories',
  'service_events', 'service_requests', 'settlements', 'transaction_ledger',
];

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

const db = new PGlite();
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
`);

for (const table of TABLES) {
  await db.exec(`create table public.${table} (id int primary key, note text);`);
}
// 이미 RLS가 켜져 있던 테이블 하나(운영의 19개를 대표).
await db.exec(`create table public.tg_inbox (update_id bigint primary key); alter table public.tg_inbox enable row level security;`);
await db.exec(`insert into public.customers values (1, '김고객'), (2, '이웃');`);

const openBefore = await db.query(`
  select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = false`);
check('적용 전: RLS 꺼진 테이블 21개', openBefore.rows[0].n === 21, `${openBefore.rows[0].n}개`);

// GRANT 한 줄만 있던 상태를 재현한다: anon에게 SELECT를 열어 둔다.
await db.exec(`grant select on public.customers to anon;`);
await db.exec(`set role anon;`);
const granted = await db.query(`select count(*)::int as n from public.customers;`);
await db.exec(`reset role;`);
check('적용 전: GRANT만 있으면 anon이 2행을 읽는다', granted.rows[0].n === 2, `${granted.rows[0].n}행`);

// 1) 마이그레이션 실행
let ran = true;
let error = '';
try {
  await db.exec(up);
} catch (e) {
  ran = false;
  error = e.message;
}
check('마이그레이션이 그대로 실행된다', ran, error.slice(0, 120));

// 2) 21개 전부 RLS on
const openAfter = await db.query(`
  select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = false order by 1`);
check('적용 후: RLS 꺼진 테이블 0개', openAfter.rows.length === 0, openAfter.rows.map((r) => r.relname).join(', ') || '0개');

// 3) 누군가 다시 GRANT를 열어도(대시보드의 'Enable read access' 클릭) RLS가 0행으로 막는다.
//    이 마이그레이션의 핵심 주장이다.
await db.exec(`grant select, insert on public.customers to anon;`);
await db.exec(`set role anon;`);
let anonRead = { rows: [{ n: -1 }] };
let anonReadError = '';
try {
  anonRead = await db.query(`select count(*)::int as n from public.customers;`);
} catch (e) {
  anonReadError = e.message;
}
let anonInsertBlocked = false;
try {
  await db.query(`insert into public.customers values (3, '몰래')`);
} catch (e) {
  anonInsertBlocked = true;
}
await db.exec(`reset role;`);
check('적용 후: GRANT를 다시 열어도 anon은 0행', anonRead.rows[0].n === 0, anonReadError || `${anonRead.rows[0].n}행`);
check('적용 후: anon 쓰기도 막힌다', anonInsertBlocked);

// 4) service_role(BYPASSRLS)은 그대로 읽는다 — API·BFF 경로가 죽지 않는다
await db.exec(`grant select on public.customers to service_role;`);
await db.exec(`set role service_role;`);
let serviceRead = { rows: [{ n: -1 }] };
try {
  serviceRead = await db.query(`select count(*)::int as n from public.customers;`);
} catch (e) {
  serviceRead.rows[0].n = `오류: ${e.message}`;
}
await db.exec(`reset role;`);
check('적용 후: service_role은 2행을 그대로 읽는다', serviceRead.rows[0].n === 2, `${serviceRead.rows[0].n}행`);

// 5) 멱등: 다시 돌려도 오류 없음
let rerunOk = true;
let rerunError = '';
try {
  await db.exec(up);
} catch (e) {
  rerunOk = false;
  rerunError = e.message;
}
check('같은 파일을 다시 실행해도 안전하다', rerunOk, rerunError.slice(0, 120));

// 6) 사후 가드: 목록에 없는 테이블이 열려 있으면 커밋하지 않는다
await db.exec(`create table public.new_leaky_table (id int);`);
let guardFired = false;
let guardMessage = '';
try {
  await db.exec(up);
} catch (e) {
  guardMessage = e.message;
  // PGlite/Postgres는 예외 뒤 트랜잭션을 aborted 상태로 둘다 → 롤백해서 원상복구
  guardFired = /still unprotected|current transaction is aborted/.test(e.message);
  try { await db.exec('rollback'); } catch (ignored) {}
}
const stillOpen = await db.query(`
  select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relname = 'new_leaky_table'`);
check('사후 가드: 열린 테이블이 있으면 예외로 멈춘다', guardFired, guardMessage.replace(/\s+/g, ' ').slice(0, 100));
check('사후 가드: 그 트랜잭션은 실제로 롤백된다', stillOpen.rows[0]?.relrowsecurity === false);
await db.exec(`drop table public.new_leaky_table;`);

// 7) 사전 가드: 대상 테이블이 없으면 중단
await db.exec(`create table public.kept (id int); drop table public.transaction_ledger;`);
let missingFired = false;
let missingMessage = '';
try {
  await db.exec(up);
} catch (e) {
  missingMessage = e.message;
  missingFired = /tables not found|current transaction is aborted/.test(e.message);
  try { await db.exec('rollback'); } catch (ignored) {}
}
check('사전 가드: 대상 테이블이 없으면 실행 전에 멈춘다', missingFired, missingMessage.replace(/\s+/g, ' ').slice(0, 100));
await db.exec(`create table public.transaction_ledger (id int primary key, note text); drop table public.kept;`);

// 8) 되돌리기
let downRan = true;
let downError = '';
try {
  await db.exec(down);
} catch (e) {
  downRan = false;
  downError = e.message;
}
const afterDown = await db.query(`
  select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity = false`);
check('되돌리기: 21개가 다시 꺼진다', downRan && afterDown.rows[0].n === 21, downError || `${afterDown.rows[0].n}개`);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
await db.close();
process.exit(failed.length ? 1 : 0);
