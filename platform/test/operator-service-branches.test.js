/* 운영자 인증 서비스의 분기 — 설정 누락 · 비활성 · 잠금 · 실패 횟수 · 오류 전파.
 *
 * 로그인 성공/실패 경로마다 남는 감사 기록과 423/403/503 응답이 달라진다.
 * 실제 Supabase 대신 createClient 주입으로 그 결정만 확인한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createOperatorService } from '../lib/operator/operator-service.mjs';

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'service-key', JWT_SECRET: 'jwt' };
const PROFILE = {
  id: 'u-1',
  email: 'korual@example.com',
  display_name: 'korual',
  role: 'ADMIN',
  active: true,
  fail_count: 0,
  locked_until: null
};

/** A small scriptable Supabase stand-in: one profiles row plus audit capture. */
function serviceWith(overrides = {}) {
  const state = {
    profile: overrides.profile === undefined ? Object.assign({}, PROFILE) : overrides.profile,
    patch: null,
    patchHistory: [],
    audit: [],
    auditError: overrides.auditError || null,
    lookupError: overrides.lookupError || null,
    updateError: overrides.updateError || null,
    signInResults: overrides.signInResults || [{ data: { user: { id: PROFILE.id } }, error: null }],
    seenIdentifiers: [],
    makeClients: 0
  };

  const fakeClient = () => {
    state.makeClients += 1;
    const client = {
      auth: {
        async signInWithPassword() {
          const next = state.signInResults.length > 1 ? state.signInResults.shift() : state.signInResults[0];
          return next;
        }
      },
      from(table) {
        return {
          select() { return this; },
          eq(column, value) {
            if (table === 'profiles' && column !== 'id') state.seenIdentifiers.push([column, value]);
            return this;
          },
          maybeSingle() {
            if (table !== 'profiles') return Promise.resolve({ data: null, error: null });
            if (state.lookupError) return Promise.resolve({ data: null, error: state.lookupError });
            return Promise.resolve({ data: state.profile, error: null });
          },
          update(patch) {
            state.patch = patch;
            state.patchHistory.push(patch);
            return this;
          },
          single() {
            if (state.updateError) return Promise.resolve({ data: null, error: state.updateError });
            state.profile = Object.assign({}, state.profile, state.patch);
            return Promise.resolve({ data: state.profile, error: null });
          },
          insert(row) {
            if (state.auditError) return Promise.resolve({ data: null, error: state.auditError });
            state.audit.push(row);
            return Promise.resolve({ data: null, error: null });
          }
        };
      }
    };
    return client;
  };

  const service = createOperatorService({
    env: Object.assign({}, ENV, overrides.env || {}),
    createClient: fakeClient
  });
  return { service, state };
}

test('missing Supabase or JWT settings are reported and every operation degrades honestly', async () => {
  // Root CI exports SUPABASE_URL/SECRET/JWT for other tests: clear them while
  // checking what happens when the settings are actually absent.
  const ENV_KEYS = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'JWT_SECRET', 'MAX_FAIL', 'LOCK_MINUTES'];
  const saved = {};
  for (const key of ENV_KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
  try {
    const bare = createOperatorService();
    assert.equal(bare.configured, false);
    assert.ok(bare.missing.includes('SUPABASE'));

    const bareFromOptions = createOperatorService({});
    assert.equal(bareFromOptions.db, null);
    assert.deepEqual(bareFromOptions.missing.sort(), ['JWT_SECRET', 'SUPABASE']);
    assert.equal(bareFromOptions.configured, false);

    assert.equal(bare.maxFail, 5);
    assert.equal(bare.lockMinutes, 15);

    await assert.rejects(() => bareFromOptions.getProfileByIdentifier('korual'), /SUPABASE_NOT_CONFIGURED/);
    await assert.rejects(() => bareFromOptions.getProfileById('u-1'), /SUPABASE_NOT_CONFIGURED/);
    assert.equal(await bareFromOptions.auditLogin({ email: 'x' }), undefined);
    assert.deepEqual(await bareFromOptions.authenticate({ username: 'korual', password: 'x' }), {
      ok: false, status: 503, code: 'SERVICE_NOT_CONFIGURED'
    });
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }

  const noJwt = createOperatorService({
    env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'k', JWT_SECRET: 'CHANGE_ME' },
    createClient: () => ({})
  });
  assert.deepEqual(noJwt.missing, ['JWT_SECRET']);
  assert.equal(noJwt.configured, true);

  const keyOnly = createOperatorService({
    env: { SUPABASE_SECRET_KEY: 'k', JWT_SECRET: 'jwt' },
    createClient: () => ({})
  });
  assert.deepEqual(keyOnly.missing, ['SUPABASE']);

  const noJwtEnv = createOperatorService({
    env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'k' },
    createClient: () => ({})
  });
  assert.deepEqual(noJwtEnv.missing, ['JWT_SECRET']);

  // Custom limits come from env strings.
  const tuned = createOperatorService({
    env: Object.assign({}, ENV, { MAX_FAIL: '2', LOCK_MINUTES: '30' }),
    createClient: () => ({})
  });
  assert.equal(tuned.maxFail, 2);
  assert.equal(tuned.lockMinutes, 30);
});

test('the default createClient path builds a service-role client without contacting the network', () => {
  const service = createOperatorService({ env: ENV });
  assert.equal(service.configured, true);
  assert.ok(service.db);
  assert.equal(typeof service.db.from, 'function');
});

test('identifier lookup: empty is null, @ means email, anything else display_name', async () => {
  const { service, state } = serviceWith();
  assert.equal(await service.getProfileByIdentifier(''), null);
  assert.equal(await service.getProfileByIdentifier('   '), null);
  assert.equal(await service.getProfileByIdentifier(null), null);

  assert.equal(await service.getProfileByIdentifier('admin@korual.test'), state.profile);
  assert.equal(state.seenIdentifiers.at(-1)[0], 'email');

  assert.equal(await service.getProfileByIdentifier('korual'), state.profile);
  assert.equal(state.seenIdentifiers.at(-1)[0], 'display_name');

  assert.equal(await service.getProfileById('u-1'), state.profile);
});

test('lookup errors propagate out of getProfileByIdentifier and getProfileById', async () => {
  const failure = new Error('db down');
  const { service } = serviceWith({ lookupError: failure });
  await assert.rejects(() => service.getProfileByIdentifier('korual'), failure);
  await assert.rejects(() => service.getProfileById('u-1'), failure);
});

test('auditLogin fills absent fields with null and survives an insert failure', async () => {
  const { service, state } = serviceWith();
  await service.auditLogin();
  assert.deepEqual(state.audit[0], {
    email: null, user_id: null, success: false, ip: null, user_agent: null, reason: null
  });

  const broken = serviceWith({ auditError: { message: 'insert exploded' } });
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    await broken.service.auditLogin({ email: 'x@y', userId: 'u', success: true, ip: '1.1.1.1', userAgent: 'ua', reason: 'OK' });
  } finally {
    console.error = originalError;
  }
  assert.match(errors.join('\n'), /login_audit_logs insert failed: insert exploded/);
});

test('inactive accounts answer 403 INACTIVE_USER and are audited', async () => {
  const { service, state } = serviceWith({ profile: Object.assign({}, PROFILE, { active: false }) });
  const result = await service.authenticate({ username: 'korual@example.com', password: 'x', ip: '1.2.3.4', userAgent: 'test' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(result.code, 'INACTIVE_USER');
  assert.equal(state.audit.at(-1).reason, 'INACTIVE');
  assert.equal(state.audit.at(-1).user_id, PROFILE.id);
});

test('an active lock answers 423 LOCKED until locked_until passes', async () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  const locked = serviceWith({ profile: Object.assign({}, PROFILE, { locked_until: future }) });
  const blocked = await locked.service.authenticate({ username: 'korual', password: 'any', ip: '1.1.1.1', userAgent: 't' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 423);
  assert.equal(blocked.code, 'LOCKED');
  assert.deepEqual(blocked.extra, { locked_until: future });
  assert.equal(locked.state.audit.at(-1).reason, 'LOCKED');

  const past = new Date(Date.now() - 60_000).toISOString();
  const expired = serviceWith({ profile: Object.assign({}, PROFILE, { locked_until: past }) });
  const allowed = await expired.service.authenticate({ username: 'korual', password: 'any', ip: '1.1.1.1', userAgent: 't' });
  assert.equal(allowed.ok, true);
});

test('wrong passwords count up to maxFail, then lock the account', async () => {
  const { service, state } = serviceWith({ env: { MAX_FAIL: '2', LOCK_MINUTES: '15' } });
  state.signInResults = [{ data: null, error: { message: 'invalid' } }];

  const first = await service.authenticate({ username: 'korual', password: 'bad', ip: '1.1.1.1', userAgent: 't' });
  assert.equal(first.ok, false);
  assert.equal(first.status, 401);
  assert.equal(first.extra.fail_count, 1);
  assert.equal(first.extra.locked_until, null);
  assert.equal(state.patchHistory[0].locked_until, undefined);

  state.profile.fail_count = 1;
  const second = await service.authenticate({ username: 'korual', password: 'bad', ip: '1.1.1.1', userAgent: 't' });
  assert.equal(second.extra.fail_count, 2);
  assert.equal(typeof second.extra.locked_until, 'string');
  assert.equal(typeof state.patchHistory[1].locked_until, 'string');
  assert.equal(state.audit.at(-1).reason, 'WRONG_PW');
});

test('a sign-in answer with no user is a wrong password even without an error object', async () => {
  const { service } = serviceWith({ signInResults: [{ data: { user: null }, error: null }] });
  const result = await service.authenticate({ username: 'korual', password: 'x', ip: '1.1.1.1', userAgent: 't' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INVALID_CREDENTIALS');
});

test('a failed profile update after sign-in throws instead of reporting a login', async () => {
  const { service } = serviceWith({ updateError: new Error('update refused') });
  await assert.rejects(
    () => service.authenticate({ username: 'korual', password: 'good', ip: '1.1.1.1', userAgent: 't' }),
    /update refused/
  );
});

test('successful sign-in clears lock fields and audits the update', async () => {
  const { service, state } = serviceWith({ profile: Object.assign({}, PROFILE, { fail_count: 3, locked_until: null }) });
  const result = await service.authenticate({ username: 'korual', password: 'good', ip: '9.9.9.9', userAgent: 'ua' });
  assert.equal(result.ok, true);
  assert.equal(state.patch.fail_count, 0);
  assert.equal(state.patch.locked_until, null);
  assert.equal(state.patch.last_ip, '9.9.9.9');
  assert.equal(state.audit.at(-1).success, true);
  assert.equal(state.audit.at(-1).reason, 'OK');
  assert.equal(state.audit.at(-1).ip, '9.9.9.9');
});
