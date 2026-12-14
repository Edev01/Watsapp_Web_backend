const fs = require('fs');
const http = require('http');
const path = require('path');
const cron = require('node-cron');
const config = require('./config');
const backend = require('./backendClient');
const log = require('./logger');
const { WebSession } = require('./webSession');

const sessions = new Map(); // userId -> WebSession
let claimPollBusy = false;

function allowedUser(userId) {
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (id === config.skipAdminUserId) return false;
  if (config.allowUserIds == null) return true;
  return config.allowUserIds.includes(id);
}

function ensureSession(userId) {
  const id = Number(userId);
  let s = sessions.get(id);
  if (!s) {
    s = new WebSession(id);
    sessions.set(id, s);
  }
  return s;
}

async function startSession(userId) {
  if (!allowedUser(userId)) {
    const err = new Error(`user ${userId} not allowed on web worker`);
    err.status = 403;
    throw err;
  }
  const live = [...sessions.values()].filter((s) => s.client || s.ready).length;
  const existing = sessions.get(Number(userId));
  if (!existing?.client && !existing?.ready && live >= config.maxLiveSessions) {
    const err = new Error(`max live sessions (${config.maxLiveSessions}) reached`);
    err.status = 429;
    throw err;
  }
  const session = ensureSession(userId);
  if (session._holdUntil > Date.now()) {
    return { userId: Number(userId), status: 'paused', retryAt: session._holdUntil };
  }
  return session.start();
}

async function stopSession(userId, { logout = false } = {}) {
  const session = sessions.get(Number(userId));
  if (!session) return { userId: Number(userId), status: 'absent' };
  return session.stop({ logout });
}

async function freshQr(userId) {
  if (!allowedUser(userId)) {
    const err = new Error(`user ${userId} not allowed on web worker`);
    err.status = 403;
    throw err;
  }
  const session = ensureSession(userId);
  return session.forceFreshQr();
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) raw = raw.slice(0, 1e6);
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        resolve({});
      }
    });
  });
}

function authOk(req) {
  if (!config.workerApiKey) return true;
  const h = req.headers['x-api-key'] || req.headers['authorization'] || '';
  const token = String(h).replace(/^Bearer\s+/i, '').trim();
  return token === config.workerApiKey;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function parseUserIdFromPath(urlPath) {
  const m = String(urlPath || '').match(/^\/sessions\/(\d+)(?:\/|$)/);
  return m ? parseInt(m[1], 10) : null;
}

async function pollClaims() {
  for (const session of sessions.values()) {
    try {
      session.recoverIfStuck();
    } catch (err) {
      log.warn({ userId: session.userId, err: err.message }, 'stuck recover failed');
    }
  }
  if (!config.autoStartFromClaims || claimPollBusy) return;
  claimPollBusy = true;
  try {
    const claims = await backend.getClaimSessions();
    const wanted = new Set();
    for (const row of claims) {
      const userId = Number(row.user_id ?? row.userId);
      if (!allowedUser(userId)) continue;
      const status = String(row.status || '').toLowerCase();
      if (status !== 'linked' && status !== 'waiting') continue;
      wanted.add(userId);
      const session = sessions.get(userId);
      if (session?._holdUntil > Date.now()) continue;
      if (session?.client || session?.ready) continue;
      const live = [...sessions.values()].filter((s) => s.client || s.ready).length;
      if (live >= config.maxLiveSessions) {
        log.warn({ userId, live, max: config.maxLiveSessions }, 'claim start skipped — at capacity');
        continue;
      }
      log.info({ userId, status }, 'claim poll starting session');
      startSession(userId).catch((err) =>
        log.error({ userId, err: err.message }, 'claim start failed')
      );
    }
    // Do not auto-stop sessions that dropped out of the 15m waiting window;
    // linked + disk restore keep them alive.
    log.debug({ claims: claims.length, wanted: wanted.size, live: sessions.size }, 'claim poll');
  } catch (err) {
    log.warn({ err: err.message }, 'claim poll failed');
  } finally {
    claimPollBusy = false;
  }
}

function restoreFromDisk() {
  try {
    if (!fs.existsSync(config.sessionsDir)) return;
    for (const ent of fs.readdirSync(config.sessionsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const m = ent.name.match(/^user_(\d+)$/);
      if (!m) continue;
      const userId = parseInt(m[1], 10);
      if (!allowedUser(userId)) continue;
      const session = ensureSession(userId);
      if (!session.hasAuthCreds()) continue;
      if (session.client || session.ready) continue;
      log.info({ userId }, 'restoring session from disk');
      startSession(userId).catch((err) =>
        log.error({ userId, err: err.message }, 'disk restore start failed')
      );
    }
  } catch (err) {
    log.warn({ err: err.message }, 'restoreFromDisk failed');
  }
}

async function main() {
  fs.mkdirSync(config.sessionsDir, { recursive: true });

  log.info(
    {
      backend: config.backendApiUrl,
      allowUserIds: config.allowUserIds,
      maxLiveSessions: config.maxLiveSessions,
      backfillHours: config.backfillHours,
      backfillCron: config.backfillCron,
      proxy: !!config.proxyUrl,
      sessionsDir: config.sessionsDir,
      port: config.port,
      claimPollMs: config.claimPollMs,
      autoStartFromClaims: config.autoStartFromClaims
    },
    'whatsapp-web-worker starting (multi-user)'
  );

  restoreFromDisk();

  if (config.autoStartFromClaims) {
    pollClaims();
    setInterval(() => pollClaims(), config.claimPollMs);
  }

  if (!cron.validate(config.backfillCron)) {
    log.error({ cron: config.backfillCron }, 'invalid BACKFILL_CRON');
  } else {
    cron.schedule(config.backfillCron, () => {
      for (const session of sessions.values()) {
        session.runReconcile('cron-backfill').catch((err) =>
          log.error({ userId: session.userId, err: err.message }, 'cron backfill failed')
        );
      }
    });
    log.info({ cron: config.backfillCron }, 'hourly reconcile/backfill scheduled');
  }

  if (config.reconcileEnabled) {
    if (!cron.validate(config.reconcileCron)) {
      log.error({ cron: config.reconcileCron }, 'invalid RECONCILE_CRON');
    } else {
      cron.schedule(config.reconcileCron, () => {
        for (const session of sessions.values()) {
          session.runReconcile('cron-reconcile').catch((err) =>
            log.error({ userId: session.userId, err: err.message }, 'cron reconcile failed')
          );
        }
      });
      log.info({ cron: config.reconcileCron }, 'reconcile catch-up scheduled');
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname === '/health' || pathname === '/') {
      send(res, 200, {
        ok: true,
        engine: 'whatsapp-web',
        multiUser: true,
        maxLiveSessions: config.maxLiveSessions,
        allowUserIds: config.allowUserIds,
        users: [...sessions.values()].map((s) => s.toPublic())
      });
      return;
    }

    if (pathname === '/backfill' && req.method === 'POST') {
      if (!authOk(req)) return send(res, 401, { error: 'unauthorized' });
      const results = [];
      for (const session of sessions.values()) {
        try {
          await session.runBackfill('manual');
          results.push({ userId: session.userId, ok: true });
        } catch (err) {
          results.push({ userId: session.userId, ok: false, error: err.message });
        }
      }
      return send(res, 200, { results });
    }

    const userId = parseUserIdFromPath(pathname);
    if (userId != null) {
      if (!authOk(req)) return send(res, 401, { error: 'unauthorized' });

      if (pathname === `/sessions/${userId}` && req.method === 'GET') {
        const s = sessions.get(userId);
        return send(res, 200, s ? s.toPublic() : { userId, status: 'absent' });
      }

      if (pathname === `/sessions/${userId}/start` && req.method === 'POST') {
        try {
          const existing = sessions.get(userId);
          if (existing) existing._holdUntil = 0;
          const out = await startSession(userId);
          return send(res, 200, out);
        } catch (err) {
          return send(res, err.status || 500, { error: err.message });
        }
      }

      if (pathname === `/sessions/${userId}/stop` && req.method === 'POST') {
        const body = await readJson(req);
        try {
          const out = await stopSession(userId, { logout: !!body.logout });
          return send(res, 200, out);
        } catch (err) {
          return send(res, err.status || 500, { error: err.message });
        }
      }

      if (
        (pathname === `/sessions/${userId}/fresh-qr` || pathname === `/sessions/${userId}/fresh_qr`) &&
        req.method === 'POST'
      ) {
        try {
          const out = await freshQr(userId);
          return send(res, 200, out);
        } catch (err) {
          return send(res, err.status || 500, { error: err.message });
        }
      }

      if (pathname === `/sessions/${userId}/backfill` && req.method === 'POST') {
        const s = sessions.get(userId);
        if (!s) return send(res, 404, { error: 'session not found' });
        try {
          const out = await s.runReconcile('manual-backfill');
          return send(res, 200, { ok: true, userId, ...out });
        } catch (err) {
          return send(res, 500, { error: err.message });
        }
      }

      if (pathname === `/sessions/${userId}/reconcile` && req.method === 'POST') {
        const s = sessions.get(userId);
        if (!s) return send(res, 404, { error: 'session not found' });
        try {
          const out = await s.runReconcile('manual-reconcile');
          return send(res, 200, { ok: true, userId, ...out });
        } catch (err) {
          return send(res, 500, { error: err.message });
        }
      }

      if (pathname === `/sessions/${userId}/count-raw` && req.method === 'POST') {
        const s = sessions.get(userId);
        if (!s) return send(res, 404, { error: 'session not found' });
        const body = await readJson(req);
        try {
          const out = await s.countRawSince({
            jids: body.jids,
            sinceEpoch: Number(body.sinceEpoch),
            fetchLimit: Number(body.fetchLimit) || 3000
          });
          return send(res, 200, out);
        } catch (err) {
          return send(res, err.status || 500, { error: err.message });
        }
      }

      if (pathname === `/sessions/${userId}/diagnose-drop` && req.method === 'POST') {
        const s = sessions.get(userId);
        if (!s) return send(res, 404, { error: 'session not found' });
        const body = await readJson(req);
        try {
          const out = await s.diagnoseDrop({
            jids: body.jids,
            sinceEpoch: Number(body.sinceEpoch),
            fetchLimit: Number(body.fetchLimit) || 5000
          });
          return send(res, 200, out);
        } catch (err) {
          return send(res, err.status || 500, { error: err.message });
        }
      }
    }

    if (pathname === '/sessions' && req.method === 'GET') {
      if (!authOk(req)) return send(res, 401, { error: 'unauthorized' });
      return send(res, 200, { users: [...sessions.values()].map((s) => s.toPublic()) });
    }

    send(res, 404, { error: 'not found' });
  });

  server.listen(config.port, '127.0.0.1', () => {
    log.info({ port: config.port }, 'worker HTTP listening');
  });

  const shutdown = async (sig) => {
    log.info({ sig }, 'shutting down');
    for (const session of sessions.values()) {
      await session.stop();
    }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  log.error({ err: err.message, stack: err.stack }, 'fatal');
  process.exit(1);
});
