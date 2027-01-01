import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import { readFile } from 'node:fs/promises';
import {
  INTEGRATION_GROUP_DEFS,
  integrationConfigured,
  buildIntegrationStatusView,
  emptyIntegrationStatusView,
  loadIntegrationStatusView
} from '../lib/integration-status.mjs';
import { integrationStatusView } from '../public/cc/integration-model.js';
import { createOperatorRouter } from '../lib/operator/operator-router.mjs';
import { createFakeSupabase } from '../../test/helpers/fake-supabase.mjs';

const NOW = Date.parse('2027-01-01T00:00:00.000Z');
const ORIGIN = 'https://admin.example';
const allowHit = async () => ({ allowed: true, remaining: 10, retryAfterSeconds: 0, limit: 100, windowMs: 60000 });
const FULL_ENV = {
  OPENAI_API_KEY: 'sk-secret-openai',
  GEMINI_API_KEY: 'gm-secret-key',
  ANTHROPIC_API_KEY: 'an-secret-key',
  TELEGRAM_BOT_TOKEN: '123:telegram-secret',
  TELEGRAM_WEBHOOK_SECRET: 'tg-webhook-secret',
  WECOM_CALLBACK_TOKEN: 'wecom-token-secret',
  WECOM_ENCODING_AES_KEY: 'wecom-aes-secret',
  WECOM_ALLOWED_USERID: 'yangsookim',
  KORUAL_GAS_URL: 'https://script.google.com/macros/s/x/exec',
  KORUAL_GAS_SECRET: 'gas-secret',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SECRET_KEY: 'supabase-secret'
};

test('integration-status: full env marks all groups connected without leaking secret values', () => {
  const view = buildIntegrationStatusView(FULL_ENV, NOW);
  assert.equal(view.ok, true);
  assert.equal(view.checked_at, '2027-01-01T00:00:00.000Z');
  assert.deepEqual(view.groups.map((g) => g.id), ['ai', 'messaging', 'data']);
  assert.equal(view.summary.connected, 7);
  assert.equal(view.summary.total, 7);
  assert.equal(view.summary.not_configured, 0);
  const raw = JSON.stringify(view);
  for (const secret of ['sk-secret-openai', 'gm-secret-key', 'an-secret-key', 'telegram-secret', 'wecom-token-secret']) {
    assert.equal(raw.includes(secret), false, 'secret leaked: ' + secret);
  }
  const allItems = view.groups.flatMap((g) => g.items);
  assert.equal(allItems.every((item) => item.status === 'CONNECTED' && item.configured === true), true);
});

test('integration-status: missing keys mark only that item not configured; supabase accepts any key alias', () => {
  const view = buildIntegrationStatusView({
    OPENAI_API_KEY: '  ',
    GEMINI_API_KEY: 'ok',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'service-key'
  }, NOW);
  const items = Object.fromEntries(view.groups.flatMap((g) => g.items).map((item) => [item.id, item]));
  assert.equal(items.openai.configured, false);
  assert.equal(items.openai.status, 'NOT_CONFIGURED');
  assert.equal(items.gemini.configured, true);
  assert.equal(items.anthropic.configured, false);
  assert.equal(items.supabase.configured, true);
  assert.equal(view.summary.connected, 2);
  assert.equal(view.summary.total, INTEGRATION_GROUP_DEFS.reduce((n, g) => n + g.items.length, 0));
});

test('integration-status: integrationConfigured handles empty env, all + any requirements', () => {
  assert.equal(integrationConfigured({ all: ['A'], any: ['B', 'C'] }, { A: '1', C: '2' }), true);
  assert.equal(integrationConfigured({ all: ['A'], any: ['B', 'C'] }, { A: '1' }), false);
  assert.equal(integrationConfigured({ all: ['A'] }, { A: ' ' }), false);
  assert.equal(integrationConfigured({ all: ['A'] }, null), false);
  assert.equal(integrationConfigured(null, {}), false);
});

test('integration-status: empty view and async loader work', async () => {
  const empty = emptyIntegrationStatusView('NOPE', NOW);
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'NOPE');
  assert.deepEqual(empty.summary, { connected: 0, total: 0, not_configured: 0 });
  assert.equal(emptyIntegrationStatusView('', NOW).reason, 'INTEGRATION_STATUS_UNAVAILABLE');
  const loaded = await loadIntegrationStatusView({ env: FULL_ENV, now: NOW });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.summary.connected, 7);
});

test('integration-model: maps rows, labels, summary, and failure fallback', () => {
  const view = integrationStatusView(buildIntegrationStatusView(FULL_ENV, NOW));
  assert.equal(view.ok, true);
  assert.equal(view.rows.length, 7);
  assert.equal(view.rows[0].label, 'AI · ChatGPT (OpenAI)');
  assert.equal(view.rows[0].statusLabel, '설정됨');
  assert.equal(view.rows[0].state, 'ok');
  assert.match(view.note, /7\/7 설정됨/);
  const partial = integrationStatusView(buildIntegrationStatusView({ OPENAI_API_KEY: 'x' }, NOW));
  assert.equal(partial.rows.find((r) => r.id === 'openai').state, 'ok');
  assert.equal(partial.rows.find((r) => r.id === 'gemini').state, 'bad');
  assert.equal(partial.rows.find((r) => r.id === 'gemini').statusLabel, '미설정');
  const broken = integrationStatusView({ ok: false, reason: 'ROLE_FORBIDDEN' });
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'ROLE_FORBIDDEN');
  assert.deepEqual(broken.rows, []);
  assert.match(broken.note, /ROLE_FORBIDDEN/);
  assert.equal(integrationStatusView(null).code, 'INTEGRATION_STATUS_UNAVAILABLE');
});

const USERS = {
  'admin@korual.test': { id: 'u-admin', email: 'admin@korual.test', display_name: '대표', role: 'ADMIN', active: true },
  'manager@korual.test': { id: 'u-manager', email: 'manager@korual.test', display_name: '매니저', role: 'MANAGER', active: true },
  'guest@korual.test': { id: 'u-guest', email: 'guest@korual.test', display_name: '게스트', role: 'GUEST', active: true }
};
const PASSWORDS = { 'admin@korual.test': 'admin-pass', 'manager@korual.test': 'manager-pass', 'guest@korual.test': 'guest-pass' };

async function startApp(options = {}) {
  const db = createFakeSupabase({ seed: {} });
  const env = { NODE_ENV: 'test', KORUAL_OPERATOR_BFF_ENABLED: 'true', ALLOWED_ORIGINS: ORIGIN };
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use('/operator/api', createOperatorRouter({
    db, env, now: () => NOW,
    limits: { ip: { windowMs: 60000, max: 10_000 }, operator: { windowMs: 60000, max: 1_000 } },
    limiters: { ip: { hit: allowHit }, operator: { hit: allowHit }, session: { hit: allowHit }, account: { hit: allowHit }, sync: { hit: allowHit } },
    authenticate: async ({ username, password }) => {
      const user = USERS[String(username).toLowerCase()];
      if (!user || PASSWORDS[user.email] !== password) return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
      return { ok: true, profile: user };
    },
    getProfileById: async (id) => Object.values(USERS).find((user) => user.id === id) || null,
    loadIntegrationStatus: options.loadIntegrationStatus,
    log: { error() {}, warn() {}, info() {} }
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0, () => resolve(listener)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async request(path, { method = 'GET', cookie, body, headers: extraHeaders } = {}) {
      const headers = Object.assign({ 'x-korual-operator': '1', origin: ORIGIN }, extraHeaders || {});
      if (cookie) headers.cookie = cookie;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
      return { status: res.status, body: parsed, setCookies: res.headers.getSetCookie ? res.headers.getSetCookie() : [] };
    },
    async login(email) {
      const res = await this.request('/operator/api/session', { method: 'POST', body: { username: email, password: PASSWORDS[email] } });
      const jar = {};
      for (const header of res.setCookies) {
        const [pair] = header.split(';');
        const [name, value] = pair.split('=');
        jar[name] = value;
      }
      return { response: res, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), jar };
    },
    close() { return new Promise((resolve) => server.close(resolve)); }
  };
}

test('GET /operator/api/integrations: anonymous 401, GUEST 403, ADMIN·MANAGER 200', async (t) => {
  const app = await startApp({ loadIntegrationStatus: () => loadIntegrationStatusView({ env: FULL_ENV, now: NOW }) });
  t.after(() => app.close());
  const anonymous = await app.request('/operator/api/integrations');
  assert.equal(anonymous.status, 401);
  const guest = await app.login('guest@korual.test');
  const denied = await app.request('/operator/api/integrations', { cookie: guest.cookie });
  assert.equal(denied.status, 403);
  const admin = await app.login('admin@korual.test');
  const ok = await app.request('/operator/api/integrations', { cookie: admin.cookie });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.summary.connected, 7);
  assert.equal(JSON.stringify(ok.body).includes('sk-secret-openai'), false);
  const manager = await app.login('manager@korual.test');
  const managerOk = await app.request('/operator/api/integrations', { cookie: manager.cookie });
  assert.equal(managerOk.status, 200);
});

test('GET /operator/api/integrations: missing loader and failing loader fail-safe; POST 405', async (t) => {
  const missing = await startApp();
  t.after(() => missing.close());
  const admin = await missing.login('admin@korual.test');
  const missingRes = await missing.request('/operator/api/integrations', { cookie: admin.cookie });
  assert.equal(missingRes.status, 200);
  assert.equal(missingRes.body.ok, false);
  assert.equal(missingRes.body.reason, 'INTEGRATION_STATUS_NOT_CONFIGURED');

  const broken = await startApp({ loadIntegrationStatus: async () => { throw new Error('boom'); } });
  t.after(() => broken.close());
  const admin2 = await broken.login('admin@korual.test');
  const brokenRes = await broken.request('/operator/api/integrations', { cookie: admin2.cookie });
  assert.equal(brokenRes.status, 200);
  assert.equal(brokenRes.body.ok, false);
  assert.equal(brokenRes.body.reason, 'INTEGRATION_STATUS_UNAVAILABLE');
  const post = await missing.request('/operator/api/integrations', {
    method: 'POST', cookie: admin.cookie, body: {},
    headers: { 'x-korual-csrf': admin.jar.korual_csrf_dev }
  });
  assert.equal(post.status, 405);
});

test('cc UI carries the integration block, model, route call, and menu item', async () => {
  const dashboard = await readFile(new URL('../public/cc/dashboard.html', import.meta.url), 'utf8');
  const appJs = await readFile(new URL('../public/cc/app.js', import.meta.url), 'utf8');
  const menu = await readFile(new URL('../public/cc/menu-model.js', import.meta.url), 'utf8');
  assert.match(dashboard, /data-item="integrations"/);
  assert.match(dashboard, /id="integrationList"/);
  assert.match(dashboard, /id="integrationNote"/);
  assert.match(appJs, /import \{ integrationStatusView \} from '\.\/integration-model\.js'/);
  assert.match(appJs, /function loadIntegrationStatus\(\)/);
  assert.match(appJs, /request\("\/integrations"\)/);
  assert.match(menu, /key: 'integrations'/);
});
