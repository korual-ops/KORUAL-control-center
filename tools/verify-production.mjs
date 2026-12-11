#!/usr/bin/env node
/**
 * Read-only production readiness check for the KORUAL platform deployment.
 *
 * Why this exists: on 2026-12-10 production was serving code from `5ce89ba`
 * (2026-12-06) while `main` was at `4ddcad2`. `/api/health` answered 200 the whole
 * time, so the hourly monitor stayed green, and `/api/health` was still printing the
 * spreadsheet ID. "HTTP 200" is not a deploy check.
 *
 * Every probe below is a GET except one POST that asks for a read (`listRecords`)
 * and is only sent after the response contract proves the backend is the new
 * code — on the old code that POST would be proxied to Apps Script.
 *
 * Usage:
 *   node tools/verify-production.mjs
 *   node tools/verify-production.mjs --base https://korual-control-center.vercel.app --expect-sha 4ddcad2
 *
 * Exit codes: 0 all checks passed, 1 one or more failed, 2 the deployment is old
 * code (drift) so the probing POST was skipped on purpose.
 */

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const index = args.indexOf('--' + name);
  return index !== -1 && args[index + 1] ? args[index + 1] : fallback;
}

const BASE = String(argValue('base', 'https://korual-control-center.vercel.app')).replace(/\/+$/, '');
const EXPECT_SHA = argValue('expect-sha', '');
const TIMEOUT_MS = 15_000;

const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail });
  const mark = status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL';
  console.log(`${mark}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function request(path, options = {}) {
  const response = await fetch(BASE + path, {
    ...options,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: 'application/json', ...(options.headers || {}) }
  });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON: kept as text for the message */ }
  return { status: response.status, body, text };
}

async function main() {
  console.log(`Target: ${BASE}\n`);

  let version = null;
  try {
    const res = await request('/api/version');
    if (res.status === 200 && res.body && res.body.ok === true) {
      version = res.body;
      record('deployment identity (/api/version)', 'pass', `commit ${res.body.commit} ref ${res.body.ref} env ${res.body.environment}`);
      if (EXPECT_SHA && res.body.commit && !String(res.body.commit).startsWith(EXPECT_SHA.slice(0, 7))) {
        record('deployment identity matches expected commit', 'fail', `expected ${EXPECT_SHA.slice(0, 7)}, got ${res.body.commit}`);
      }
    } else {
      const looksLikeHtml = !res.body && /<html/i.test(res.text);
      record('deployment identity (/api/version)', 'fail', looksLikeHtml
        ? 'the catch-all rewrite answered with index.html — the endpoint does not exist on this deployment, so it predates the release that adds it'
        : `/api/version returned HTTP ${res.status} ${res.text.slice(0, 120)}`);
    }
  } catch (error) {
    record('deployment identity (/api/version)', 'fail', error.message);
  }

  let health = null;
  try {
    const res = await request('/api/health');
    health = res.body;
    if (res.status !== 200 || !res.body || res.body.ok !== true) {
      record('health contract (/api/health)', 'fail', `HTTP ${res.status} ${res.text.slice(0, 160)}`);
    } else if ('spreadsheetId' in res.body) {
      record('health contract (/api/health)', 'fail', 'response still carries spreadsheetId — this is the pre-#35 handler');
    } else {
      record('health contract (/api/health)', 'pass', `upstream ${res.body.upstream}`);
    }
  } catch (error) {
    record('health contract (/api/health)', 'fail', error.message);
  }

  const gatewayIsNew = Boolean(health && !('spreadsheetId' in health));

  try {
    const res = await request('/api/korual?action=ping');
    if (res.status === 200 && res.body && res.body.service === 'korual-automation-gateway') {
      record('anonymous liveness probe (/api/korual?action=ping)', 'pass', 'edge answers locally');
    } else {
      record('anonymous liveness probe (/api/korual?action=ping)', 'fail',
        `expected the edge service name, got HTTP ${res.status} ${res.text.slice(0, 160)} — the request reached Apps Script, so the gateway is the old proxy`);
    }
  } catch (error) {
    record('anonymous liveness probe (/api/korual?action=ping)', 'fail', error.message);
  }

  try {
    const res = await request('/api/korual');
    if (res.status === 405 && res.body && res.body.error === 'POST_REQUIRED') {
      record('anonymous read without an action is refused', 'pass', 'HTTP 405 POST_REQUIRED');
    } else {
      record('anonymous read without an action is refused', 'fail', `HTTP ${res.status} ${res.text.slice(0, 160)}`);
    }
  } catch (error) {
    record('anonymous read without an action is refused', 'fail', error.message);
  }

  if (!gatewayIsNew) {
    record('anonymous automation call is refused', 'skip', 'skipped: the deployment is still the unauthenticated proxy, so this POST would be forwarded to Apps Script');
    return finish(2);
  }

  try {
    const res = await request('/api/korual', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'listRecords', payload: { entity: 'products' } })
    });
    if (res.status === 401) {
      record('anonymous automation call is refused', 'pass', 'HTTP 401 UNAUTHORIZED');
    } else if (res.status === 503 && res.body && res.body.error === 'INTERNAL_AUTH_NOT_CONFIGURED') {
      record('anonymous automation call is refused', 'fail', 'HTTP 503 INTERNAL_AUTH_NOT_CONFIGURED — set KORUAL_INTERNAL_API_TOKEN (32+ bytes) in the Vercel project');
    } else {
      record('anonymous automation call is refused', 'fail', `HTTP ${res.status} ${res.text.slice(0, 160)}`);
    }
  } catch (error) {
    record('anonymous automation call is refused', 'fail', error.message);
  }

  return finish(results.some((item) => item.status === 'fail') ? 1 : 0);
}

function finish(code) {
  const failed = results.filter((item) => item.status === 'fail').length;
  const skipped = results.filter((item) => item.status === 'skip').length;
  console.log(`\n${results.length - failed - skipped} passed, ${failed} failed, ${skipped} skipped`);
  return code;
}

const code = await main();
process.exitCode = code;
