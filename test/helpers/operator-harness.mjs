/* A live operator router on a real socket, for the sales-surface tests.
 *
 * Kept in one place so `operator-orders.test.js` (draft 06) and
 * `operator-console-api.test.js` (draft 07) exercise the same env, the same
 * limiter overrides and the same fake Supabase, so a change to the pipeline
 * cannot be "tested" by two harnesses that quietly differ.
 */

import path from 'node:path';
import { createRequire } from 'node:module';
// Resolve dependencies from the caller's package root so the harness runs both in
// the root test job (express in root node_modules) and in the platform-only CI job.
const requireFromCwd = createRequire(path.join(process.cwd(), 'package.json'));
const express = requireFromCwd('express');
const cookieParser = requireFromCwd('cookie-parser');
import { createOperatorRouter } from '../../platform/lib/operator/operator-router.mjs';
import { createFakeSupabase } from './fake-supabase.mjs';

export const ORIGIN = 'https://admin.example';
export const PASSWORDS = { 'admin@korual.test': 'admin-pass', 'manager@korual.test': 'manager-pass', 'guest@korual.test': 'guest-pass' };

export function seedUsers() {
  return {
    'admin@korual.test': { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true },
    'manager@korual.test': { id: 'u-manager', email: 'manager@korual.test', display_name: '매니저', role: 'MANAGER', active: true },
    'guest@korual.test': { id: 'u-guest', email: 'guest@korual.test', display_name: '게스트', role: 'GUEST', active: true }
  };
}

export function seedQuotes() {
  return [
    {
      request_code: 'BQ-20261211-AAAAAA', status: 'REQUESTED', company: '호텔오라 인천', contact_name: '김지배',
      phone: '010-1234-5678', region: '인천 중구', quantity: 30, sku: 'P000000N-B2B30', unit_amount: 8300,
      total_amount: 249000, vat: 'excluded', shipping: 'included', lead_time_business_days: 3,
      desired_date: '2026-12-20', memo: null, consent_version: '2026-12-11',
      consented_at: '2026-12-11T10:00:00Z', valid_until: '2026-12-18', purge_after: '2027-06-09',
      created_at: '2026-12-11T10:00:00Z'
    },
    {
      request_code: 'BQ-20261210-BBBBBB', status: 'QUOTED', company: '파라다이스시티', contact_name: '이구매',
      phone: '010-9876-5432', region: '인천 중구', quantity: 100, sku: 'P000000N-B2B100', unit_amount: 8000,
      total_amount: 800000, vat: 'excluded', shipping: 'included', lead_time_business_days: 3,
      desired_date: null, memo: '납품 12월 말', consent_version: '2026-12-11',
      consented_at: '2026-12-10T10:00:00Z', valid_until: '2026-12-17', purge_after: '2027-06-08',
      created_at: '2026-12-10T10:00:00Z'
    }
  ];
}

export async function startApp(options = {}) {
  const db = options.db || createFakeSupabase({ seed: options.seed || { b2b_quote_requests: seedQuotes() } });
  const users = options.users || seedUsers();
  const env = Object.assign({
    NODE_ENV: 'test',
    KORUAL_OPERATOR_BFF_ENABLED: 'true',
    ALLOWED_ORIGINS: ORIGIN
  }, options.env || {});
  const calls = [];
  // 2026-12-12 00:30 KST — the clock the generated order id is stamped with.
  const state = { now: 1_797_003_000_000 };
  const gateway = options.gateway || (async (action, payload) => {
    calls.push({ action, payload });
    return { status: 200, body: { ok: true, id: payload && payload.record && payload.record['주문ID'] }, latencyMs: 3 };
  });

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db,
    env,
    now: () => state.now,
    gateway,
    limits: Object.assign({ ip: { windowMs: 60_000, max: 10_000 }, operator: { windowMs: 60_000, max: 1_000 } }, options.limits || {}),
    authenticate: async ({ username, password }) => {
      const user = users[String(username).toLowerCase()];
      if (!user) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
      if (PASSWORDS[user.email] !== password) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
      return { ok: true, profile: user };
    },
    getProfileById: async (id) => Object.values(users).find((user) => user.id === id) || null,
    log: { error() {} }
  }));

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    db,
    calls,
    state,
    async request(path, { method = 'GET', headers = {}, body, cookie, csrf } = {}) {
      const requestHeaders = Object.assign({ 'x-korual-operator': '1', origin: ORIGIN }, headers);
      if (body !== undefined && !requestHeaders['content-type']) requestHeaders['content-type'] = 'application/json';
      if (cookie) requestHeaders.cookie = cookie;
      if (csrf) requestHeaders['x-korual-csrf'] = csrf;
      const response = await fetch(base + path, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const text = await response.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch (error) { parsed = text; }
      return { status: response.status, body: parsed, headers: response.headers, setCookies: response.headers.getSetCookie ? response.headers.getSetCookie() : [] };
    },
    async login(email, password = PASSWORDS[email]) {
      const response = await this.request('/operator/api/session', { method: 'POST', body: { username: email, password } });
      const jar = {};
      for (const header of response.setCookies) {
        const [pair] = header.split(';');
        const [name, value] = pair.split('=');
        jar[name] = value;
      }
      return { response, cookie: Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; '), jar };
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

export const SALE = {
  order_id: 'ORD-20261212-ABC123',
  ordered_at: '2026-12-12',
  channel: '자사몰',
  quantity: 1,
  amount: 42000,
  memo: '자사몰 주문'
};
