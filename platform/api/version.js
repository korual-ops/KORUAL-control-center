/**
 * Deployment identity probe.
 *
 * Production and `main` drifted apart for weeks without anyone noticing:
 * `/api/health` kept answering 200 from code that predated two merges. A liveness
 * check that only looks at `ok: true` cannot see that, so this endpoint publishes
 * the one fact needed to compare a deployment with a commit.
 *
 * It reads no secret, touches no upstream, and reveals nothing that is not already
 * public in the repository.
 */
export default function handler(_, res) {
  const commit = String(process.env.VERCEL_GIT_COMMIT_SHA || '').trim();
  res.setHeader?.('Cache-Control', 'no-store');
  return res.status(200).json({
    ok: true,
    service: 'korual-platform',
    commit: commit ? commit.slice(0, 7) : 'unknown',
    ref: process.env.VERCEL_GIT_COMMIT_REF || null,
    environment: process.env.VERCEL_ENV || null,
    region: String(process.env.VERCEL_REGION || '').trim() || null,
  });
}
