# KORUAL Autonomous Operations v1

Read-only worker, separate from the production Express server. No dependency installation or paid APIs needed. Node 22.

- Run tests: `node automation/engine.mjs --self-test`.
- Set GitHub Actions repository variable `KORUAL_HEALTH_TARGETS` to comma-separated verified HTTPS Vercel/Railway production base URLs. No credentials or URL paths.
- After merging to the default branch, the workflow runs at minute 17 of each hour (UTC; scheduling can be delayed). Manual dispatch is also supported on the default branch. PR runs execute only offline self-tests.
- Reports and failing job status are recorded in Actions. GitHub notifications depend on account settings. HTTP 2xx means reachable, not confirmed database/transaction health. Up to three attempts for transient failures; 4xx except 429 is escalated immediately. Unconfigured monitoring fails visibly.
- Financial analysis can be run in a private environment with KORUAL_FINANCE_FILE pointing to a JSON file of verified actual KRW integers: source ("actual"), revenue, refunds, supplierCost, paymentFees, ads, shipping, overhead. The output is pre-tax operating profit, not net income. Do not put actual financial data in this public repository or public Actions logs. No live accounting connection is enabled; missing data is reported as unavailable.
- No automatic payments, orders, public messaging, customer changes, budgets or deployments. Unknown actions require approval. The policy is advisory for this read-only worker and must be enforced by any future write API.
- Stop scheduled execution by disabling the workflow in GitHub Actions. No production code or database modifications are required for this version.
- Next stages: authenticated private data connector, durable job store with idempotency keys, reconciliation and review queue, signed notification delivery and approved supplier integrations.

## Verified production check

Set `KORUAL_HEALTH_TARGETS` initially to `https://korual-control-center.vercel.app`. Vercel is checked at `/api/health`; Railway targets, when separately verified, are checked at `/health`. A passing response must be HTTP 2xx JSON with `ok: true`. HTML fallbacks are not healthy responses. This smoke test does not validate downstream transactions or data freshness.
