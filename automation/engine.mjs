import { setTimeout as sleep } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const isAmount = n => Number.isSafeInteger(n) && n >= 0;
export function analyzeFinance(data) {
  const fields = ['revenue', 'refunds', 'supplierCost', 'paymentFees', 'ads', 'shipping', 'overhead'];
  if (!data || data.source !== 'actual' || !fields.every(k => isAmount(data[k]))) {
    return { status: 'unavailable', reason: 'Verified actual KRW amounts required; no sample data used' };
  }
  const netRevenue = data.revenue - data.refunds;
  const operatingProfit = netRevenue - fields.slice(2).reduce((sum, k) => sum + data[k], 0);
  if (!Number.isSafeInteger(operatingProfit) || netRevenue < 0) return { status: 'unavailable', reason: 'Invalid financial totals' };
  return { status: 'ok', netRevenue, operatingProfit, beforeTax: true,
    margin: netRevenue > 0 ? operatingProfit / netRevenue : null,
    signals: operatingProfit < 0 ? ['LOSS_REVIEW'] : [] };
}

export async function checkHealth(base, fetcher = fetch, delay = sleep) {
  let url;
  try {
    const parsed = new URL(base);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') throw Error();
    if (!['.vercel.app', '.up.railway.app'].some(s => parsed.hostname.endsWith(s))) throw Error();
    url = new URL(parsed.hostname.endsWith('.vercel.app') ? '/api/health' : '/health', parsed);
  } catch { return { status: 'configuration_error', attempts: 0 }; }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(8000), redirect: 'manual', headers: {accept: 'application/json'} });
      const code = response.status;
      if (response.ok) {
        const contentType = response.headers.get('content-type') || '';
        const isJson = /^application\/json(?:\s*;|$)/i.test(contentType);
        if (!isJson) await response.body?.cancel();
        const data = isJson ? await response.json().catch(() => null) : null;
        if (data?.ok === true) return { status: 'http_reachable', attempts: attempt, httpStatus: code };
        return { status: 'review_required', attempts: attempt, httpStatus: code };
      }
      await response.body?.cancel();
      if (code < 500 && code !== 429) return { status: 'review_required', attempts: attempt, httpStatus: code };
    } catch { /* transient network error; do not log secrets */ }
    if (attempt < 3) await delay(1000 * 2 ** (attempt - 1));
  }
  return { status: 'review_required', attempts: 3 };
}

export function authorize(action) {
  return ['health_check', 'financial_analysis', 'internal_report'].includes(action)
    ? 'read_only_allowed' : 'owner_approval_required';
}

export async function run(env = process.env) {
  const targets = (env.KORUAL_HEALTH_TARGETS || '').split(',').map(x => x.trim()).filter(Boolean);
  const checks = [];
  for (const target of [...new Set(targets)].slice(0, 10)) {
    checks.push({ target, ...await checkHealth(target) });
  }
  let finance = { status: 'unavailable', reason: 'Actual finance input not connected' };
  if (env.KORUAL_FINANCE_FILE) {
    try { finance = analyzeFinance(JSON.parse(await readFile(env.KORUAL_FINANCE_FILE, 'utf8'))); }
    catch { finance = { status: 'unavailable', reason: 'Actual finance input could not be read' }; }
  }
  return { generatedAt: new Date().toISOString(), mode: 'read_only', checks,
    healthStatus: !checks.length ? 'not_configured' : checks.every(x => x.status === 'http_reachable') ? 'http_reachable' : 'review_required',
    finance, approvalRequired: ['payment', 'budget_change', 'public_send', 'customer_change', 'supplier_order', 'deployment_change'] };
}

async function selfTest() {
  assert.equal(analyzeFinance({}).status, 'unavailable');
  const data = { source: 'actual', revenue: 10000, refunds: 1000, supplierCost: 3000, paymentFees: 500, ads: 1000, shipping: 500, overhead: 1000 };
  assert.equal(analyzeFinance(data).operatingProfit, 3000);
  assert.equal(analyzeFinance({...data, source: 'sample'}).status, 'unavailable');
  assert.equal(analyzeFinance({...data, refunds: 11000}).status, 'unavailable');
  assert.equal(authorize('unknown'), 'owner_approval_required');
  assert.equal(authorize('payment'), 'owner_approval_required');
  assert.equal(authorize('health_check'), 'read_only_allowed');
  let calls = 0;
  const mock = async url => {
    assert.equal(url.pathname, '/api/health');
    return ++calls === 3 ? Response.json({ok:true}) : new Response(null, {status:503});
  };
  assert.deepEqual(await checkHealth('https://example.vercel.app', mock, async () => {}), {status:'http_reachable', attempts:3, httpStatus:200});
  assert.equal((await checkHealth('http://localhost', mock)).status, 'configuration_error');
  assert.equal((await checkHealth('https://example.vercel.app', async () => ({ok:false,status:403}))).attempts, 1);
  assert.equal((await run({})).healthStatus, 'not_configured');
  for (const response of [
    new Response('<html></html>', {headers:{'content-type':'text/html'}}),
    Response.json({ok:false}),
    new Response('{bad', {headers:{'content-type':'application/json'}}),
  ]) {
    assert.deepEqual(await checkHealth('https://example.vercel.app', async () => response), {status:'review_required', attempts:1, httpStatus:200});
  }
  assert.equal((await checkHealth('https://example.up.railway.app', async url => {
    assert.equal(url.pathname, '/health');
    return Response.json({ok:true});
  })).status, 'http_reachable');
  console.log('Self-tests passed');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--self-test')) await selfTest();
  else {
    const report = await run();
    console.log(JSON.stringify(report, null, 2));
    if (report.healthStatus !== 'http_reachable') process.exitCode = 1;
  }
}
