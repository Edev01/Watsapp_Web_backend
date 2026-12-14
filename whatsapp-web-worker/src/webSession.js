const fs = require('fs');
const path = require('path');
const { Client, LocalAuth } = require('whatsapp-web.js');
const config = require('./config');
const backend = require('./backendClient');
const log = require('./logger');
const { mapMessage, chatIdFromMessage } = require('./messageMapper');

function isDeadPageError(err) {
  const msg = String(err?.message || err || '');
  return /detached Frame|Execution context was destroyed|Target closed|Session closed|Protocol error|page closed|page probe timeout|because of a navigation|Attempted to use detached/i.test(
    msg
  );
}

function isProfileBusyError(err) {
  const msg = String(err?.message || err || '');
  return /already running|userDataDir|SingletonLock|browser is already running/i.test(msg);
}

function isBrowserTimeout(err) {
  const msg = String(err?.message || err || '');
  return /timed out|protocolTimeout|Navigation timeout|Page\.navigate/i.test(msg);
}

const QR_GIVE_UP_MS = 15 * 60 * 1000;
const QR_HOLD_MS = 5 * 60 * 1000;

function parseProxy(proxyUrl) {
  if (!proxyUrl) return null;
  try {
    const u = new URL(proxyUrl);
    const hostPort = u.port ? `${u.hostname}:${u.port}` : u.hostname;
    return {
      hostPort,
      username: decodeURIComponent(u.username || ''),
      password: decodeURIComponent(u.password || '')
    };
  } catch (err) {
    log.warn({ err: err.message }, 'invalid PROXY_URL');
    return null;
  }
}

class WebSession {
  constructor(userId) {
    this.userId = userId;
    this.client = null;
    this.ready = false;
    this.monitored = new Map();
    this._monitorTimer = null;
    this._healthTimer = null;
    this._backfilling = false;
    this._livePosted = 0;
    this._backfillPosted = 0;
    this._stopping = false;
    this._restarting = false;
    this._restartTimer = null;
    this._backfillTimer = null;
    this._proxyAuthDone = false;
    this._lastProbeAt = null;
    this._startedAt = 0;
    this._lastQrAt = 0;
    this._qrBeganAt = 0;
    this._navFails = 0;
    this._holdUntil = 0;
    this._stallTimer = null;
  }

  /** Kill only the Chrome that holds this user's profile. Other accounts stay up. */
  releaseStuckBrowser() {
    const needle = `user_${this.userId}/session-portal_${this.userId}`;
    let names;
    try {
      names = fs.readdirSync('/proc');
    } catch (_) {
      return 0;
    }
    let killed = 0;
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      let cmd = '';
      try {
        cmd = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8');
      } catch (_) {
        continue;
      }
      if (!cmd.includes(needle) || !cmd.includes('chrome')) continue;
      try {
        process.kill(Number(name), 'SIGKILL');
        killed += 1;
      } catch (_) {}
    }
    if (killed) {
      log.warn({ userId: this.userId, killed }, 'killed stuck Chrome for this session');
    }
    return killed;
  }

  async destroyClient(client) {
    if (!client) return;
    await Promise.race([
      Promise.resolve()
        .then(() => client.destroy())
        .catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 8000))
    ]);
  }

  buildClient() {
    const sessionPath = path.join(config.sessionsDir, `user_${this.userId}`);
    const proxy = parseProxy(config.proxyUrl);

    const puppeteerArgs = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check'
    ];
    if (proxy?.hostPort) {
      puppeteerArgs.push(`--proxy-server=${proxy.hostPort}`);
    }

    const puppeteerOpts = {
      headless: true,
      protocolTimeout: 300000,
      timeout: 180000,
      args: puppeteerArgs
    };
    if (config.puppeteerExecutablePath) {
      puppeteerOpts.executablePath = config.puppeteerExecutablePath;
    }

    const client = new Client({
      authStrategy: new LocalAuth({
        clientId: `portal_${this.userId}`,
        dataPath: sessionPath
      }),
      puppeteer: puppeteerOpts,
      webVersionCache: { type: 'none' }
    });

    const isCurrent = () => client === this.client;

    client.on('qr', async (qr) => {
      if (!isCurrent()) return;
      const now = Date.now();
      this._lastQrAt = now;
      if (!this._qrBeganAt) this._qrBeganAt = now;
      // An unscanned code refreshes forever and keeps a Chrome alive. That load
      // makes the next user's page.navigate time out, so no QR ever appears.
      if (now - this._qrBeganAt > QR_GIVE_UP_MS) {
        log.warn({ userId: this.userId }, 'QR sat unscanned — closing this browser');
        this._holdUntil = now + QR_HOLD_MS;
        this.stop().catch(() => {});
        return;
      }
      const pairing = String(qr || '');
      if (!pairing || pairing.startsWith('data:') || pairing.length > 2000) {
        log.error({ userId: this.userId, qrLen: pairing.length }, 'refusing QR payload that is not a pairing string');
        return;
      }
      try {
        await this.ensureProxyAuth(proxy);
        await backend.postQr(this.userId, pairing);
        log.info({ userId: this.userId, qrLen: pairing.length }, 'QR posted — scan Linked Devices (WhatsApp Web)');
      } catch (err) {
        log.error({ userId: this.userId, err: err.message }, 'postQr failed');
      }
    });

    client.on('authenticated', () => {
      if (!isCurrent()) return;
      log.info({ userId: this.userId }, 'authenticated');
    });

    client.on('ready', async () => {
      if (!isCurrent()) return;
      this.ready = true;
      const wid = client.info?.wid?._serialized || null;
      log.info({ userId: this.userId, wid }, 'WhatsApp Web ready');
      try {
        await backend.postQrStatus(this.userId, 'WhatsApp Web linked', wid);
      } catch (err) {
        log.warn({ err: err.message }, 'postQrStatus failed');
      }
      await this.refreshMonitored();
      this.reportHealth().catch(() => {});
      // Let WhatsApp Web finish its post-login navigation before touching chats.
      this.scheduleBackfill('ready', client);
      if (this._monitorTimer) clearInterval(this._monitorTimer);
      this._monitorTimer = setInterval(
        () => this.refreshMonitored().catch(() => {}),
        config.monitoredPollMs
      );
      if (this._healthTimer) clearInterval(this._healthTimer);
      this._healthTimer = setInterval(() => {
        this.probePage()
          .catch((err) => log.warn({ userId: this.userId, err: err.message }, 'probe failed'))
          .finally(() => this.reportHealth().catch(() => {}));
      }, 60_000);
    });

    client.on('auth_failure', (msg) => {
      if (!isCurrent()) return;
      this.ready = false;
      log.error({ userId: this.userId, msg }, 'auth_failure');
      this.reportHealth().catch(() => {});
      if (this._stopping || this._restarting) return;
      // The saved login is dead. Wipe it and ask for a new code, otherwise the
      // portal stays on "linked" and never shows a QR.
      this.wipeAuth();
      backend.resetClaimToWaiting(this.userId).catch(() => {});
      this.scheduleRestart();
    });

    client.on('disconnected', (reason) => {
      // destroy() on a replaced client also emits this. Ignore it so one logout
      // cannot start a second browser and kill the session that just linked.
      if (!isCurrent()) return;
      this.ready = false;
      log.warn({ userId: this.userId, reason }, 'disconnected');
      this.reportHealth().catch(() => {});
      if (this._stopping || this._restarting) return;
      if (/LOGOUT|UNPAIRED|Max qrcode/i.test(String(reason || ''))) {
        this.wipeAuth();
        backend.resetClaimToWaiting(this.userId).catch(() => {});
      }
      this.scheduleRestart();
    });

    client.on('message', (msg) => this.onLiveMessage(msg));
    client.on('message_create', (msg) => {
      if (msg.fromMe) this.onLiveMessage(msg);
    });

    // Attach proxy auth as soon as puppeteer page exists
    if (proxy?.username) {
      const tryAuth = () => this.ensureProxyAuth(proxy);
      client.on('loading_screen', tryAuth);
      const poll = setInterval(() => {
        tryAuth().then((ok) => {
          if (ok) clearInterval(poll);
        });
      }, 400);
      setTimeout(() => clearInterval(poll), 90_000);
    }

    return client;
  }

  async ensureProxyAuth(proxy) {
    if (!proxy?.username || this._proxyAuthDone) return this._proxyAuthDone;
    const page = this.client?.pupPage;
    if (!page) return false;
    try {
      await page.authenticate({
        username: proxy.username,
        password: proxy.password
      });
      this._proxyAuthDone = true;
      log.info({ userId: this.userId }, 'proxy auth attached');
      return true;
    } catch (err) {
      log.warn({ err: err.message }, 'proxy auth failed');
      return false;
    }
  }

  notePageFailure(err, where) {
    if (!isDeadPageError(err)) return false;
    if (this._stopping || this._restarting) return true;
    log.warn(
      { userId: this.userId, where, err: err.message },
      'whatsapp page died — restarting this session'
    );
    this.ready = false;
    this._backfilling = false;
    this.reportHealth({
      warning: 'WhatsApp page died — restarting this session'
    }).catch(() => {});
    this.scheduleRestart();
    return true;
  }

  async probePage() {
    if (!this.ready || !this.client || this._restarting || this._stopping || this._backfilling) return;
    const page = this.client.pupPage;
    if (!page || (typeof page.isClosed === 'function' && page.isClosed())) {
      this.notePageFailure(new Error('page closed'), 'probe');
      return;
    }
    let timer;
    try {
      await Promise.race([
        page.evaluate(() => true),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('page probe timeout')), 15000);
        })
      ]);
      this._lastProbeAt = Date.now();
    } catch (err) {
      this.notePageFailure(err, 'probe');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  scheduleRestart(delayMs = 5000) {
    if (this._restartTimer || this._restarting || this._stopping) return;
    if (this._holdUntil > Date.now()) return;
    const delay = Math.max(1000, Number(delayMs) || 5000);
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      this.restart().catch((err) =>
        log.error({ userId: this.userId, err: err.message }, 'restart failed')
      );
    }, delay);
  }

  /**
   * A browser can sit in memory with ready=false and never emit a QR
   * (profile lock, hung inject). start() then keeps returning "already started".
   * Restart this session only. Saved auth is not deleted.
   */
  recoverIfStuck() {
    if (this.ready || this._stopping || this._restarting || !this.client) return false;
    const mark = this._lastQrAt || this._startedAt || 0;
    if (!mark) return false;
    const silentMs = Date.now() - mark;
    if (silentMs < config.qrStallMs) return false;
    if (this._stallTimer) return false;
    log.warn(
      { userId: this.userId, silentMs },
      'no QR while session not ready — restarting this browser'
    );
    this._stallTimer = setTimeout(() => {
      this._stallTimer = null;
      if (this.ready || this._stopping || this._restarting || !this.client) return;
      const latest = this._lastQrAt || this._startedAt || 0;
      if (!latest || Date.now() - latest < config.qrStallMs) return;
      this.restart().catch((err) =>
        log.error({ userId: this.userId, err: err.message }, 'stall restart failed')
      );
    }, 1000);
    return true;
  }

  scheduleBackfill(reason, client) {
    if (this._backfillTimer) clearTimeout(this._backfillTimer);
    this._backfillTimer = setTimeout(() => {
      this._backfillTimer = null;
      if (client !== this.client || !this.ready || this._restarting) return;
      this.runBackfill(reason).catch((err) =>
        log.error({ userId: this.userId, err: err.message }, 'backfill failed')
      );
    }, 20000);
  }

  sessionPath() {
    return path.join(config.sessionsDir, `user_${this.userId}`);
  }

  hasAuthCreds() {
    const root = this.sessionPath();
    if (!fs.existsSync(root)) return false;
    try {
      const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            if (walk(p)) return true;
          } else if (/session|creds|Default/i.test(ent.name) || ent.name.endsWith('.json')) {
            return true;
          }
        }
        return false;
      };
      return walk(root);
    } catch (_) {
      return false;
    }
  }

  wipeAuth() {
    const root = this.sessionPath();
    try {
      if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
      log.info({ userId: this.userId }, 'wiped LocalAuth session folder');
    } catch (err) {
      log.warn({ userId: this.userId, err: err.message }, 'wipeAuth failed');
    }
  }

  async start() {
    if (this.client && !this._stopping) {
      log.info({ userId: this.userId, ready: this.ready }, 'session already started');
      return { userId: this.userId, ready: this.ready, status: this.ready ? 'connected' : 'starting' };
    }
    this._stopping = false;
    this._proxyAuthDone = false;
    this.ready = false;
    this._qrBeganAt = 0;
    const client = this.buildClient();
    this.client = client;
    this._startedAt = Date.now();
    this._lastQrAt = 0;
    try {
      await client.initialize();
    } catch (err) {
      if (this.client === client) {
        this.client = null;
        await this.destroyClient(client);
        if (isProfileBusyError(err) || isBrowserTimeout(err)) this.releaseStuckBrowser();
      }
      throw err;
    }
    if (this.client !== client) {
      return { userId: this.userId, ready: this.ready, status: 'replaced' };
    }
    return { userId: this.userId, ready: this.ready, status: this.ready ? 'connected' : 'starting' };
  }

  async forceFreshQr() {
    this._holdUntil = 0;
    this._navFails = 0;
    await this.stop();
    this.wipeAuth();
    try {
      await backend.resetClaimToWaiting(this.userId);
    } catch (err) {
      log.warn({ userId: this.userId, err: err.message }, 'resetClaimToWaiting failed');
    }
    return this.start();
  }

  async restart() {
    if (this._stopping || this._restarting) return;
    this._restarting = true;
    if (this._backfillTimer) {
      clearTimeout(this._backfillTimer);
      this._backfillTimer = null;
    }
    log.info({ userId: this.userId }, 'restarting session');
    const old = this.client;
    this.client = null;
    this.ready = false;
    await this.destroyClient(old);
    this.releaseStuckBrowser();
    let failed = false;
    try {
      await this.start();
      this._navFails = 0;
    } catch (err) {
      failed = true;
      log.error({ userId: this.userId, err: err.message }, 'restart failed');
      if (isBrowserTimeout(err)) {
        this._navFails += 1;
        this.releaseStuckBrowser();
        if (this._navFails === 3) {
          log.warn({ userId: this.userId }, 'page timed out three times — wiping saved login so a QR can show');
          this.wipeAuth();
        }
        if (this._navFails >= 6) {
          this._holdUntil = Date.now() + 10 * 60 * 1000;
          failed = false;
          log.error({ userId: this.userId }, 'page keeps timing out — pausing this session for 10 minutes');
        }
      }
    } finally {
      this._restarting = false;
    }
    if (failed) {
      const delay = Math.min(5 * 60 * 1000, 15000 * (2 ** Math.min(this._navFails, 5)));
      this.scheduleRestart(delay);
    }
  }

  async refreshMonitored() {
    const rows = await backend.getMonitored(this.userId);
    const next = new Map();
    for (const row of rows) {
      const jid = String(row.chat_jid || row.jid || row.chatId || '').trim();
      if (!jid) continue;
      const name = row.chat_name || row.name || jid;
      next.set(jid, { jid, name });
    }
    this.monitored = next;
    log.info({ userId: this.userId, count: next.size }, 'monitored refreshed');
  }

  isMonitored(jid) {
    if (!jid) return false;
    if (this.monitored.has(jid)) return true;
    const head = String(jid).split('@')[0];
    for (const key of this.monitored.keys()) {
      if (key.split('@')[0] === head) return true;
    }
    return false;
  }

  monitoredMeta(jid) {
    if (this.monitored.has(jid)) return this.monitored.get(jid);
    const head = String(jid).split('@')[0];
    for (const [key, meta] of this.monitored) {
      if (key.split('@')[0] === head) return meta;
    }
    return { jid, name: jid };
  }

  async onLiveMessage(msg) {
    if (!this.ready) return;
    try {
      const chatId = chatIdFromMessage(msg);
      if (!this.isMonitored(chatId)) return;
      const mapped = mapMessage(msg);
      if (!mapped) return;
      const meta = this.monitoredMeta(chatId);
      await backend.postMessages(this.userId, {
        chatId: meta.jid,
        chatName: meta.name,
        messages: [mapped]
      });
      this._livePosted += 1;
      log.debug({ userId: this.userId, chatId: meta.jid, id: mapped.id }, 'live posted');
    } catch (err) {
      if (this.notePageFailure(err, 'live')) return;
      log.warn({ userId: this.userId, err: err.message }, 'live post failed');
    }
  }

  /**
   * Classify WA messages after sinceEpoch (filter reasons + keys for DB compare).
   */
  async diagnoseDrop({ jids, sinceEpoch, fetchLimit = 5000 } = {}) {
    if (!this.ready || !this.client) {
      const err = new Error('session not ready');
      err.status = 503;
      throw err;
    }
    const { isCommonJunkMessage } = require('./messageFilter');
    let userMessageFingerprint = null;
    let userMessageBodyFingerprint = null;
    try {
      ({ userMessageFingerprint, userMessageBodyFingerprint } = require('/home/omer/whatsapp_scrapper_backend/contentFingerprint'));
    } catch (_) {
      try {
        ({ userMessageFingerprint, userMessageBodyFingerprint } = require('../../Watsapp_Web_backend/contentFingerprint'));
      } catch (__) {}
    }
    const want = Array.isArray(jids) && jids.length ? jids.map(String) : null;
    await this.refreshMonitored();
    const targets = want
      ? want.map((jid) => ({ jid, name: this.monitoredMeta(jid).name || jid }))
      : [...this.monitored.values()];

    const results = [];
    for (const meta of targets) {
      const chat = await this.client.getChatById(meta.jid);
      if (!chat) {
        results.push({ jid: meta.jid, name: meta.name, error: 'chat not found' });
        continue;
      }
      const raw = await chat.fetchMessages({ limit: fetchLimit });
      const typeCounts = {};
      const buckets = {
        actualAfterCutoff: 0,
        emptyOrMediaOnly: 0,
        junkFiltered: 0,
        wouldIngest: 0,
        sampleJunk: [],
        sampleEmpty: [],
        sampleWouldIngest: [],
        wouldIngestKeys: []
      };

      for (const m of raw) {
        const ts = Number(m.timestamp) || 0;
        if (!ts || ts <= sinceEpoch) continue;
        buckets.actualAfterCutoff += 1;
        const t = String(m.type || 'unknown');
        typeCounts[t] = (typeCounts[t] || 0) + 1;
        const text = String(m.body || '').trim();
        const id = m.id?.id || null;
        if (!text) {
          buckets.emptyOrMediaOnly += 1;
          if (buckets.sampleEmpty.length < 6) {
            buckets.sampleEmpty.push({ id, type: t, hasMedia: !!m.hasMedia, ts });
          }
          continue;
        }
        if (isCommonJunkMessage(text)) {
          buckets.junkFiltered += 1;
          if (buckets.sampleJunk.length < 8) {
            buckets.sampleJunk.push({ id, type: t, ts, preview: text.slice(0, 100) });
          }
          continue;
        }
        buckets.wouldIngest += 1;
        const fullFp = userMessageFingerprint
          ? userMessageFingerprint(this.userId, text)
          : null;
        const bodyFp = userMessageBodyFingerprint
          ? userMessageBodyFingerprint(this.userId, text)
          : null;
        buckets.wouldIngestKeys.push({
          id,
          ts,
          fullFp,
          bodyFp,
          preview: text.slice(0, 80)
        });
        if (buckets.sampleWouldIngest.length < 5) {
          buckets.sampleWouldIngest.push({ id, type: t, ts, preview: text.slice(0, 80) });
        }
      }

      const hitFloor = raw.length >= fetchLimit;
      const oldestInFetch = raw.length
        ? Math.min(...raw.map((x) => Number(x.timestamp) || Infinity))
        : null;
      results.push({
        jid: meta.jid,
        name: meta.name || chat.name || meta.jid,
        fetchedFromWa: raw.length,
        mayBeTruncated: hitFloor && oldestInFetch != null && oldestInFetch > sinceEpoch,
        typeCounts,
        ...buckets
      });
    }
    return { userId: this.userId, sinceEpoch, results };
  }

  /**
   * Raw WhatsApp Web store count after sinceEpoch (unix sec).
   * No junk filter, no DB dedupe — what is actually in the Web session.
   */
  async countRawSince({ jids, sinceEpoch, fetchLimit = 3000 } = {}) {
    if (!this.ready || !this.client) {
      const err = new Error('session not ready');
      err.status = 503;
      throw err;
    }
    const want = Array.isArray(jids) && jids.length ? jids.map(String) : null;
    await this.refreshMonitored();
    const targets = want
      ? want.map((jid) => ({ jid, name: this.monitoredMeta(jid).name || jid }))
      : [...this.monitored.values()];

    const results = [];
    for (const meta of targets) {
      try {
        const chat = await this.client.getChatById(meta.jid);
        if (!chat) {
          results.push({ jid: meta.jid, name: meta.name, error: 'chat not found' });
          continue;
        }
        const raw = await chat.fetchMessages({ limit: fetchLimit });
        let total = 0;
        let withText = 0;
        let emptyOrMedia = 0;
        let oldestTs = null;
        let newestTs = null;
        for (const m of raw) {
          const ts = Number(m.timestamp) || 0;
          if (!ts || ts <= sinceEpoch) continue;
          total += 1;
          const text = String(m.body || '').trim();
          if (text) withText += 1;
          else emptyOrMedia += 1;
          if (oldestTs == null || ts < oldestTs) oldestTs = ts;
          if (newestTs == null || ts > newestTs) newestTs = ts;
        }
        const hitFloor = raw.length >= fetchLimit;
        const oldestInFetch = raw.length
          ? Math.min(...raw.map((m) => Number(m.timestamp) || Infinity))
          : null;
        results.push({
          jid: meta.jid,
          name: meta.name || chat.name || meta.jid,
          fetchedFromWa: raw.length,
          fetchLimit,
          mayBeTruncated: hitFloor && oldestInFetch != null && oldestInFetch > sinceEpoch,
          actualCountAfterCutoff: total,
          withTextBody: withText,
          emptyOrMediaOnly: emptyOrMedia,
          oldestAfterCutoff: oldestTs,
          newestAfterCutoff: newestTs
        });
      } catch (err) {
        results.push({ jid: meta.jid, name: meta.name, error: err.message });
      }
    }
    return {
      userId: this.userId,
      sinceEpoch,
      results
    };
  }

  /**
   * Reconcile true misses: fetch WA store, diff wa_key_id vs DB, POST only missing.
   */
  async runReconcile(reason = 'cron') {
    if (!this.ready || this._backfilling) {
      log.info({ userId: this.userId, reason, ready: this.ready }, 'reconcile skipped');
      return { skipped: true };
    }
    this._backfilling = true;
    const sinceSec = Math.floor((Date.now() - config.backfillHours * 3600 * 1000) / 1000);
    let chatsDone = 0;
    let missingFound = 0;
    let addedTotal = 0;
    let skippedTotal = 0;
    const chatResults = [];

    log.info(
      {
        userId: this.userId,
        reason,
        hours: config.backfillHours,
        monitored: this.monitored.size,
        fetchLimit: Math.min(config.backfillFetchLimit, 800)
      },
      'reconcile start'
    );

    try {
      await this.refreshMonitored();
      for (const meta of this.monitored.values()) {
        const row = {
          jid: meta.jid,
          name: meta.name,
          fetched: 0,
          inWindow: 0,
          alreadyInDb: 0,
          missing: 0,
          added: 0,
          skipped: 0
        };
        try {
          const chat = await this.client.getChatById(meta.jid);
          if (!chat) {
            row.error = 'chat not found';
            chatResults.push(row);
            log.warn({ jid: meta.jid }, 'chat not found in Web store');
            continue;
          }
          const fetchLimit = Math.min(config.backfillFetchLimit, 800);
          const raw = await chat.fetchMessages({ limit: fetchLimit });
          row.fetched = raw.length;

          const existingKeys = new Set(
            await backend.getWaKeys(this.userId, meta.jid, sinceSec)
          );
          row.alreadyInDb = existingKeys.size;

          const missing = [];
          for (const m of raw) {
            const ts = Number(m.timestamp) || 0;
            if (ts < sinceSec) continue;
            row.inWindow += 1;
            const mapped = mapMessage(m);
            if (!mapped) continue;
            const key = String(mapped.wa_key_id || mapped.id || '');
            if (!key || existingKeys.has(key)) continue;
            missing.push(mapped);
            existingKeys.add(key); // avoid dupes within this fetch
          }
          row.missing = missing.length;
          missingFound += missing.length;

          for (let i = 0; i < missing.length; i += 40) {
            const slice = missing.slice(i, i + 40);
            try {
              const res = await backend.postMessages(this.userId, {
                chatId: meta.jid,
                chatName: meta.name,
                messages: slice
              });
              const added = Number(res?.data?.addedCount || 0);
              const skipped = Number(res?.data?.skippedCount || 0);
              row.added += added;
              row.skipped += skipped;
              addedTotal += added;
              skippedTotal += skipped;
              if (added < slice.length) {
                log.info(
                  {
                    userId: this.userId,
                    jid: meta.jid,
                    batch: slice.length,
                    added,
                    skipped,
                    msg: res?.message
                  },
                  'reconcile batch result'
                );
              }
            } catch (err) {
              log.warn(
                { userId: this.userId, jid: meta.jid, err: err.message, batch: slice.length },
                'reconcile batch failed'
              );
            }
          }

          chatsDone += 1;
          chatResults.push(row);
          log.info(
            {
              userId: this.userId,
              jid: meta.jid,
              fetched: row.fetched,
              inWindow: row.inWindow,
              missing: row.missing,
              added: row.added,
              skipped: row.skipped
            },
            'reconcile chat'
          );
        } catch (err) {
          row.error = err.message;
          chatResults.push(row);
          log.warn(
            { userId: this.userId, jid: meta.jid, err: err.message },
            'reconcile chat failed'
          );
          if (this.notePageFailure(err, 'reconcile')) break;
        }
      }
      this._backfillPosted += addedTotal;
      log.info(
        {
          userId: this.userId,
          reason,
          chatsDone,
          missingFound,
          addedTotal,
          skippedTotal
        },
        'reconcile done'
      );
      await this.reportHealth({
        lastReconcile: {
          reason,
          chatsDone,
          missingFound,
          addedTotal,
          skippedTotal,
          at: new Date().toISOString()
        }
      });
      return { chatsDone, missingFound, addedTotal, skippedTotal, chats: chatResults };
    } finally {
      this._backfilling = false;
    }
  }

  async runBackfill(reason = 'cron') {
    // Backfill is now wa_key_id reconcile (true-miss catch-up).
    return this.runReconcile(reason);
  }

  async reportHealth(extra = {}) {
    try {
      const status = this.ready ? 'ready' : 'offline';
      await backend.postScrapeHealth(this.userId, {
        status,
        workerStatus: status,
        scrapeOk: this.ready === true,
        ready: this.ready,
        engine: 'whatsapp-web',
        monitored: this.monitored.size,
        livePosted: this._livePosted,
        backfillPosted: this._backfillPosted,
        proxy: !!config.proxyUrl,
        warning: this.ready ? null : 'WhatsApp Web session is down — scan the QR to link again',
        ...extra
      });
    } catch (_) {}
  }

  async stop({ logout = false } = {}) {
    this._stopping = true;
    this._restarting = false;
    if (this._restartTimer) clearTimeout(this._restartTimer);
    this._restartTimer = null;
    if (this._backfillTimer) clearTimeout(this._backfillTimer);
    this._backfillTimer = null;
    if (this._monitorTimer) clearInterval(this._monitorTimer);
    this._monitorTimer = null;
    if (this._healthTimer) clearInterval(this._healthTimer);
    this._healthTimer = null;
    if (this._stallTimer) clearTimeout(this._stallTimer);
    this._stallTimer = null;
    this.ready = false;
    const old = this.client;
    this.client = null;
    if (old) {
      try {
        if (logout && typeof old.logout === 'function') await old.logout();
      } catch (_) {}
      try {
        await old.destroy();
      } catch (_) {}
    }
    if (logout) this.wipeAuth();
    return { userId: this.userId, status: 'stopped' };
  }

  toPublic() {
    return {
      userId: this.userId,
      ready: this.ready,
      status: this.ready ? 'connected' : this.client ? 'starting' : 'stopped',
      monitored: this.monitored.size,
      livePosted: this._livePosted,
      backfillPosted: this._backfillPosted,
      hasAuth: this.hasAuthCreds(),
      lastProbeAt: this._lastProbeAt ? new Date(this._lastProbeAt).toISOString() : null
    };
  }
}

module.exports = { WebSession };
