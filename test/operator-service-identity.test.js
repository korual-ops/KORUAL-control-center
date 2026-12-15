import test from 'node:test';
import assert from 'node:assert/strict';
import { createOperatorService } from '../platform/lib/operator/operator-service.mjs';

/* The operator service must stay on the service role while it writes.
 *
 * supabase-js keeps the signed-in user's access token on the client it signed in
 * with, so the post-login `profiles` update used to run as `authenticated` and
 * fail with "permission denied for table profiles" (42501) — measured in
 * production on the first successful /cc login (500 LOGIN_FAILED). These tests
 * pin the two-client split without a live Supabase project: a fake client that
 * turns into the signed-in role after signInWithPassword throws exactly as
 * PostgREST did.
 */

const ENV = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'service-key', JWT_SECRET: 'jwt' };
const PROFILE = {
  id: 'a8604ab3-2576-4636-9686-82f7d8da948d',
  email: 'korual@korual-platform.example.com',
  display_name: 'korual',
  role: 'ADMIN',
  active: true,
  fail_count: 0,
  locked_until: null
};

function fakeClient(store, label) {
  const client = { label, signedIn: false, dbCalls: 0, signInCalls: 0 };

  function from(table) {
    client.dbCalls += 1;
    if (client.signedIn) {
      // What PostgREST answers when the request carries the user's JWT and the
      // table has RLS on with no policy for `authenticated`.
      const error = new Error('permission denied for table ' + table);
      error.code = '42501';
      throw error;
    }
    return {
      select() { return this; },
      eq() { return this; },
      maybeSingle() { return Promise.resolve({ data: table === 'profiles' ? store.profile : null, error: null }); },
      single() {
        if (table === 'profiles') {
          const updated = Object.assign({}, store.profile, store.patch);
          store.profile = updated;
          return Promise.resolve({ data: updated, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      insert(row) {
        store.audit.push(row);
        return Promise.resolve({ data: null, error: null });
      },
      update(patch) {
        store.patch = patch;
        return this;
      }
    };
  }

  client.auth = {
    async signInWithPassword({ password }) {
      client.signInCalls += 1;
      if (password !== 'admin-pass') return { data: null, error: { message: 'invalid credentials' } };
      client.signedIn = true;      // the token now rides on this client
      return { data: { user: { id: PROFILE.id } }, error: null };
    }
  };
  client.from = from;
  return client;
}

function makeService() {
  const store = { profile: Object.assign({}, PROFILE), patch: null, audit: [] };
  const clients = [];
  const service = createOperatorService({
    env: ENV,
    createClient: () => {
      const client = fakeClient(store, 'client-' + (clients.length + 1));
      clients.push(client);
      return client;
    }
  });
  return { service, store, clients };
}

test('sign-in and DB writes use different clients so writes keep the service role', async () => {
  const { service, store, clients } = makeService();
  assert.equal(clients.length, 2, 'one client for auth, one for the DB');

  const result = await service.authenticate({
    username: 'korual', password: 'admin-pass', ip: '203.0.113.7', userAgent: 'test'
  });
  assert.equal(result.ok, true, 'a correct password signs in');
  assert.equal(result.profile.last_login_at != null, true);
  assert.equal(store.patch.fail_count, 0, 'the profile update ran on the service client');
  assert.equal(store.patch.last_ip, '203.0.113.7');
  assert.equal(store.audit.length, 1);
  assert.equal(store.audit[0].reason, 'OK');
  assert.equal(store.audit[0].success, true);

  const signedIn = clients.filter((client) => client.signedIn);
  assert.equal(signedIn.length, 1, 'exactly one client holds the user token');
  assert.equal(clients.filter((client) => client.dbCalls > 0).length, 1, 'only the DB client read or wrote rows');
});

test('a wrong password still records the attempt on the service client', async () => {
  const { service, store } = makeService();
  const result = await service.authenticate({ username: 'korual', password: 'nope', ip: '203.0.113.7', userAgent: 'test' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INVALID_CREDENTIALS');
  assert.equal(store.patch.fail_count, 1);
  assert.equal(store.audit[0].reason, 'WRONG_PW');
});

test('an unknown identifier is audited without touching auth', async () => {
  const { service, store } = makeService();
  store.profile = null;
  const result = await service.authenticate({ username: 'nobody', password: 'x', ip: '1.2.3.4', userAgent: 'test' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INVALID_CREDENTIALS');
  assert.equal(store.audit[0].reason, 'NO_USER');
});
