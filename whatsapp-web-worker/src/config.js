require('dotenv').config();
const path = require('path');

function parseUserIds(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isFinite(n) && n > 0);
}

/** Empty / * / all => manage every claim. Else restrict to listed ids. */
function parseAllowlist(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === '*' || s === 'all') return null;
  const ids = parseUserIds(s);
  return ids.length ? ids : null;
}

module.exports = {
  backendApiUrl: (process.env.BACKEND_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, ''),
  /** null = all claimed users; array = allowlist */
  allowUserIds: parseAllowlist(process.env.WEB_USER_IDS),
  sessionsDir: path.resolve(process.env.SESSIONS_DIR || './sessions'),
  proxyUrl: (process.env.PROXY_URL || '').trim(),
  backfillHours: parseInt(process.env.BACKFILL_HOURS || '24', 10),
  backfillFetchLimit: parseInt(process.env.BACKFILL_FETCH_LIMIT || '2500', 10),
  backfillCron: process.env.BACKFILL_CRON || '5 * * * *',
  /** Reconcile true misses by wa_key_id (default every 15 min) */
  reconcileCron: process.env.RECONCILE_CRON || '*/15 * * * *',
  reconcileEnabled: String(process.env.RECONCILE_ENABLED || '1') !== '0',
  puppeteerExecutablePath: (process.env.PUPPETEER_EXECUTABLE_PATH || '').trim() || undefined,
  /** Match former Baileys WORKER_PORT so WORKER_BASE_URL can stay on :4100 after cutover */
  port: parseInt(process.env.PORT || process.env.WORKER_PORT || '4100', 10),
  workerApiKey: (process.env.WORKER_API_KEY || '').trim(),
  logLevel: process.env.LOG_LEVEL || 'info',
  monitoredPollMs: parseInt(process.env.MONITORED_POLL_MS || '30000', 10),
  claimPollMs: parseInt(process.env.CLAIM_POLL_MS || '8000', 10),
  /** Not-ready session with no QR for this long is restarted. Auth on disk is kept. */
  qrStallMs: Math.max(30000, parseInt(process.env.QR_STALL_MS || '90000', 10) || 90000),
  autoStartFromClaims: String(process.env.AUTO_START_FROM_CLAIMS || '1') !== '0',
  maxLiveSessions: parseInt(process.env.MAX_LIVE_SESSIONS || '8', 10),
  skipAdminUserId: 1
};
