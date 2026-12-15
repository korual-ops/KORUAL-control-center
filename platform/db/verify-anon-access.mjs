#!/usr/bin/env node
/* anon 키로 열리지 않는지 확인하는 표를 출력한다 — 적용 전후 모두 같은 명령.
 *
 * What it proves: with the *public* (anon) key, every table the RLS migration
 * covers answers `401`/`403`/`42501 permission denied`. That is the whole promise
 * of the migration, so it is checked from outside — through the same PostgREST
 * door a browser would use — rather than by reading pg_class as an owner.
 *
 * What it cannot prove: that RLS (not just the absence of a GRANT) is what stops
 * it. The public key also has no table privileges today. Both layers matter, so
 * when SUPABASE_ACCESS_TOKEN is present the script additionally reads
 * `relrowsecurity` from the catalogue (read-only Management API) and shows it in
 * the same table.
 *
 * Usage:
 *   SUPABASE_URL=https://<ref>.supabase.co \
 *   SUPABASE_ANON_KEY=<anon key> \
 *   node platform/db/verify-anon-access.mjs
 *
 *   ... plus SUPABASE_ACCESS_TOKEN=<personal access token>   adds the RLS column
 *
 * Exit: 0 every table blocked, 1 at least one table readable or erroring,
 *       2 the script itself is not configured.
 */

import { readFile } from 'node:fs/promises';

const MIGRATION = new URL('./migrations/20261215_enable_rls_all_tables.sql', import.meta.url);
const SAMPLE_LIMIT = 1;

function fail(message) {
  console.error(message);
  process.exit(2);
}

function tablesFromSql(sql) {
  const names = new Set();
  const re = /alter\s+table\s+(?:if\s+exists\s+)?public\.([a-z0-9_]+)\s+enable\s+row\s+level\s+security/gi;
  let match;
  while ((match = re.exec(sql)) !== null) names.add(match[1]);
  return [...names].sort();
}

function projectRef(url) {
  try {
    const host = new URL(url).hostname;
    const [ref] = host.split('.');
    return /^[a-z0-9]{16,}$/.test(ref) ? ref : null;
  } catch (error) {
    return null;
  }
}

async function rlsState(ref, token, tables) {
  // The names come from this repository's own migration and match [a-z0-9_]+,
  // so quoting them into the statement cannot carry anything else.
  const list = tables.map((name) => `'${name}'`).join(', ');
  const query = `select c.relname as name, c.relrowsecurity as rls
                   from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relkind = 'r'
                    and c.relname in (${list})
                  order by c.relname`;
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: query }),
  });
  if (!res.ok) throw new Error(`management API ${res.status}`);
  const rows = await res.json();
  const state = new Map();
  for (const row of rows) state.set(row.name, row.rls === true);
  return state;
}

async function probe(baseUrl, anonKey, table) {
  const url = `${baseUrl}/rest/v1/${table}?select=*&limit=${SAMPLE_LIMIT}`;
  let res;
  try {
    res = await fetch(url, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, Accept: 'application/json' },
      redirect: 'error',
    });
  } catch (error) {
    return { status: 'ERR', verdict: 'UNREACHABLE', detail: String(error?.message || error).slice(0, 60) };
  }
  let body = null;
  try {
    body = await res.json();
  } catch (error) {
    body = null;
  }
  const code = body && !Array.isArray(body) ? String(body.code || '') : '';
  if (res.ok) {
    const rows = Array.isArray(body) ? body.length : 0;
    return { status: String(res.status), verdict: rows ? 'EXPOSED' : 'READABLE(0행)', code, detail: `${rows} rows` };
  }
  if (res.status === 401 || res.status === 403 || code === '42501') {
    return { status: String(res.status), verdict: 'BLOCKED', code, detail: code || 'permission denied' };
  }
  if (res.status === 404 || code === 'PGRST205') {
    return { status: String(res.status), verdict: 'ABSENT', code, detail: '테이블 없음' };
  }
  return { status: String(res.status), verdict: 'UNEXPECTED', code, detail: (body && body.message ? String(body.message) : '').slice(0, 60) };
}

async function main() {
  const baseUrl = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = String(process.env.SUPABASE_ANON_KEY || '');
  if (!baseUrl || !anonKey) fail('SUPABASE_URL 과 SUPABASE_ANON_KEY 가 필요합니다.');

  const sql = await readFile(MIGRATION, 'utf8');
  const tables = tablesFromSql(sql);
  if (!tables.length) fail('마이그레이션에서 테이블 목록을 읽지 못했습니다.');

  let rls = null;
  const token = String(process.env.SUPABASE_ACCESS_TOKEN || '');
  const ref = projectRef(baseUrl);
  if (token && ref) {
    try {
      rls = await rlsState(ref, token, tables);
    } catch (error) {
      console.warn(`(RLS 상태를 읽지 못했습니다: ${error.message} — anon 응답만 표시합니다)`);
    }
  }

  const rows = [];
  for (const table of tables) {
    const result = await probe(baseUrl, anonKey, table);
    rows.push({ table, ...result, rls: rls ? (rls.has(table) ? (rls.get(table) ? 'on' : 'OFF') : '?') : '-' });
    // PostgREST 앞에서 한 번씩만, 로그를 읽을 수 있는 속도로.
    await new Promise((resolve) => setTimeout(resolve, 60));
  }

  const widths = { table: 26, status: 6, verdict: 13, rls: 3 };
  const pad = (value, width) => String(value).padEnd(width);
  console.log(`${pad('table', widths.table)} ${pad('HTTP', widths.status)} ${pad('verdict', widths.verdict)} ${pad('RLS', widths.rls)} detail`);
  console.log('-'.repeat(84));
  for (const row of rows) {
    console.log(`${pad(row.table, widths.table)} ${pad(row.status, widths.status)} ${pad(row.verdict, widths.verdict)} ${pad(row.rls, widths.rls)} ${row.detail}`);
  }

  const exposed = rows.filter((row) => row.verdict === 'EXPOSED' || row.verdict.startsWith('READABLE'));
  const absent = rows.filter((row) => row.verdict === 'ABSENT');
  const unexpected = rows.filter((row) => row.verdict === 'UNEXPECTED' || row.verdict === 'UNREACHABLE');
  const rlsOff = rows.filter((row) => row.rls === 'OFF');

  console.log('');
  console.log(`검사 ${rows.length}개 · 차단 ${rows.filter((row) => row.verdict === 'BLOCKED').length} · 노출 ${exposed.length} · 없음 ${absent.length} · 예외 ${unexpected.length}`);
  if (rls) console.log(`RLS: ${rlsOff.length ? '꺼져 있음 — ' + rlsOff.map((row) => row.table).join(', ') : '검사한 테이블 모두 켜져 있음'}`);
  if (absent.length) console.log('없는 테이블은 마이그레이션의 사전 점검이 잡아냅니다(이름 오타 또는 미적용 마이그레이션).');

  process.exit(exposed.length || unexpected.length ? 1 : 0);
}

main().catch((error) => fail(`검증 실패: ${error && error.message ? error.message : error}`));
