/* KORUAL operator identity — profiles lookup, login audit, credential check.
 *
 * One implementation for both hosts: server.js (Express on Railway/VM) and
 * platform/api/operator/[...path].js (the Vercel function). Keeping a second
 * copy on the serverless side would let the two disagree about who may log in,
 * which is exactly the class of bug #28 was about.
 *
 * The service role client never leaves the server: only the router receives it,
 * and the router hands the browser nothing but its own session cookies.
 */

import { createClient } from '@supabase/supabase-js';

export function createOperatorService(options) {
  const config = options || {};
  const env = config.env || process.env;
  const supabaseUrl = env.SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SECRET_KEY;
  const maxFail = Number.parseInt(env.MAX_FAIL || '5', 10);
  const lockMinutes = Number.parseInt(env.LOCK_MINUTES || '15', 10);
  // Injectable so a test can watch which client signed in and which one writes.
  const makeClient = config.createClient || createClient;

  const missing = [];
  if (!supabaseUrl || !supabaseKey) missing.push('SUPABASE');
  if (!env.JWT_SECRET || env.JWT_SECRET === 'CHANGE_ME') missing.push('JWT_SECRET');

  const db = !supabaseUrl || !supabaseKey
    ? null
    : makeClient(supabaseUrl, supabaseKey, {
        auth: { autoRefreshToken: false, persistSession: false }
      });

  // supabase-js keeps the signed-in user's access token ON THE CLIENT that signed
  // in, and every later .from() call then runs as `authenticated` instead of the
  // service role. Measured 2026-12-15: the first successful /cc login answered
  // 500 LOGIN_FAILED with "permission denied for table profiles" (42501) on the
  // post-login update. Sign-in therefore gets its own client; `db` below keeps
  // the service key for every read and write.
  const authDb = !supabaseUrl || !supabaseKey
    ? null
    : makeClient(supabaseUrl, supabaseKey, {
        auth: { autoRefreshToken: false, persistSession: false }
      });

  async function getProfileByIdentifier(identifier) {
    if (!db) throw new Error('SUPABASE_NOT_CONFIGURED');
    const value = String(identifier || '').trim();
    if (!value) return null;
    const query = value.includes('@')
      ? db.from('profiles').select('*').eq('email', value).maybeSingle()
      : db.from('profiles').select('*').eq('display_name', value).maybeSingle();
    const { data, error } = await query;
    if (error) throw error;
    return data;
  }

  async function getProfileById(id) {
    if (!db) throw new Error('SUPABASE_NOT_CONFIGURED');
    const { data, error } = await db.from('profiles').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function auditLogin(entry) {
    if (!db) return;
    const { email, userId, success, ip, userAgent, reason } = entry || {};
    const { error } = await db.from('login_audit_logs').insert({
      email: email || null,
      user_id: userId || null,
      success: !!success,
      ip: ip || null,
      user_agent: userAgent || null,
      reason: reason || null
    });
    if (error) console.error('login_audit_logs insert failed:', error.message);
  }

  async function authenticate({ username, password, ip, userAgent }) {
    if (!db) return { ok: false, status: 503, code: 'SERVICE_NOT_CONFIGURED' };
    const profile = await getProfileByIdentifier(username);
    if (!profile) {
      await auditLogin({ email: username, userId: null, success: false, ip, userAgent, reason: 'NO_USER' });
      return { ok: false, status: 401, code: 'INVALID_CREDENTIALS' };
    }
    if (!profile.active) {
      await auditLogin({ email: profile.email, userId: profile.id, success: false, ip, userAgent, reason: 'INACTIVE' });
      return { ok: false, status: 403, code: 'INACTIVE_USER' };
    }
    if (profile.locked_until && new Date(profile.locked_until).getTime() > Date.now()) {
      await auditLogin({ email: profile.email, userId: profile.id, success: false, ip, userAgent, reason: 'LOCKED' });
      return { ok: false, status: 423, code: 'LOCKED', extra: { locked_until: profile.locked_until } };
    }
    const { data: authData, error: authError } = await authDb.auth.signInWithPassword({ email: profile.email, password });
    if (authError || !authData.user) {
      const newFail = (profile.fail_count || 0) + 1;
      const lockedUntil = newFail >= maxFail ? new Date(Date.now() + lockMinutes * 60 * 1000).toISOString() : null;
      await db.from('profiles').update({ fail_count: newFail, ...(lockedUntil ? { locked_until: lockedUntil } : {}) }).eq('id', profile.id);
      await auditLogin({ email: profile.email, userId: profile.id, success: false, ip, userAgent, reason: 'WRONG_PW' });
      return { ok: false, status: 401, code: 'INVALID_CREDENTIALS', extra: { fail_count: newFail, locked_until: lockedUntil } };
    }
    const { data: updated, error: updateError } = await db.from('profiles')
      .update({ last_login_at: new Date().toISOString(), last_ip: ip, fail_count: 0, locked_until: null })
      .eq('id', profile.id)
      .select('*')
      .single();
    if (updateError) throw updateError;
    await auditLogin({ email: updated.email, userId: updated.id, success: true, ip, userAgent, reason: 'OK' });
    return { ok: true, profile: updated };
  }

  return {
    db,
    configured: Boolean(db),
    missing,
    maxFail,
    lockMinutes,
    getProfileByIdentifier,
    getProfileById,
    auditLogin,
    authenticate
  };
}
