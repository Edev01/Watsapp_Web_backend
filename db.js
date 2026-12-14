const { Pool } = require('pg');
const dns = require('dns');
require('dotenv').config();

// Render free tier has no IPv6 — force DNS to return IPv4 addresses only.
dns.setDefaultResultOrder('ipv4first');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || '')
    ? false
    : { rejectUnauthorized: false },
  // Supabase Transaction-mode pooler: keep max connections low to avoid ECHECKOUTTIMEOUT.
  max: parseInt(process.env.DB_POOL_MAX || '4', 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 20000
});

const MIGRATION_LOCK_KEY = 839274651;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withMigrationLock(client, fn) {
  const maxWaitMs = 120000;
  const started = Date.now();

  while (Date.now() - started < maxWaitMs) {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [
      MIGRATION_LOCK_KEY
    ]);
    if (rows[0]?.acquired) {
      try {
        return await fn();
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      }
    }
    await sleep(1500 + Math.floor(Math.random() * 1000));
  }

  throw new Error('Timed out waiting for database migration lock');
}

async function runMigrationSteps(client) {
  const steps = [
    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(50) DEFAULT 'user',
      is_first_login BOOLEAN DEFAULT TRUE,
      name VARCHAR(255),
      phone_number VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS name VARCHAR(255)`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_number VARCHAR(50)`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS bound_whatsapp_jid TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS bound_whatsapp_phone VARCHAR(32)`,
    `INSERT INTO users (id, email, password_hash, role, name)
     VALUES (1, 'default_admin@whatsapp.com', '$2a$10$defaultadminhash123456789', 'admin', 'Default Admin')
     ON CONFLICT (id) DO NOTHING`,
    `SELECT setval('users_id_seq', GREATEST((SELECT MAX(id) FROM users), 1))`,
    `CREATE TABLE IF NOT EXISTS qr_codes (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE DEFAULT 1,
      url TEXT NOT NULL,
      source VARCHAR(255) DEFAULT 'whatsapp',
      page_url TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `ALTER TABLE qr_codes ADD COLUMN IF NOT EXISTS page_url TEXT`,
    `ALTER TABLE qr_codes ADD COLUMN IF NOT EXISTS user_id INTEGER`,
    `CREATE TABLE IF NOT EXISTS whatsapp_chats (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE DEFAULT 1,
      jid VARCHAR(255) NOT NULL,
      name VARCHAR(255),
      avatar TEXT,
      is_monitored BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT unique_user_chat UNIQUE (user_id, jid)
    )`,
    `ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS user_id INTEGER`,
    `ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS monitored_at TIMESTAMPTZ`,
    `ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS last_scraped_at TIMESTAMPTZ`,
    `ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS monitor_letter VARCHAR(8)`,
    `UPDATE whatsapp_chats
     SET monitored_at = COALESCE(monitored_at, created_at, NOW())
     WHERE is_monitored = TRUE AND monitored_at IS NULL`,
    `ALTER TABLE whatsapp_chats DROP CONSTRAINT IF EXISTS whatsapp_chats_jid_key`,
    `ALTER TABLE whatsapp_chats DROP CONSTRAINT IF EXISTS unique_user_chat`,
    `DO $$ BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM pg_constraint WHERE conname = 'unique_user_chat'
       ) THEN
         ALTER TABLE whatsapp_chats ADD CONSTRAINT unique_user_chat UNIQUE (user_id, jid);
       END IF;
     END $$`,
    `CREATE INDEX IF NOT EXISTS idx_whatsapp_chats_user_monitored ON whatsapp_chats (user_id, is_monitored)`,
    `CREATE INDEX IF NOT EXISTS idx_whatsapp_chats_user_name ON whatsapp_chats (user_id, name)`,
    `CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE DEFAULT 1,
      chat_jid VARCHAR(255) NOT NULL,
      sender VARCHAR(255),
      timestamp VARCHAR(255),
      message TEXT,
      from_me BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT unique_user_message UNIQUE (user_id, chat_jid, sender, timestamp, message)
    )`,
    `ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS user_id INTEGER`,
    `ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS from_me BOOLEAN DEFAULT FALSE`,
    `ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS seq_in_chat TEXT`,
    // Legacy installs had INTEGER seq_in_chat — cast to text labels (a-1, b-2, …)
    `DO $$ BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_name = 'whatsapp_messages' AND column_name = 'seq_in_chat'
           AND data_type = 'integer'
       ) THEN
         ALTER TABLE whatsapp_messages
           ALTER COLUMN seq_in_chat TYPE TEXT USING seq_in_chat::text;
       END IF;
     END $$`,
    `CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_chat_seq
       ON whatsapp_messages (user_id, chat_jid, seq_in_chat)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uniq_whatsapp_messages_chat_seq
       ON whatsapp_messages (user_id, chat_jid, seq_in_chat)
       WHERE seq_in_chat IS NOT NULL`,
    `ALTER TABLE whatsapp_messages DROP CONSTRAINT IF EXISTS unique_message`,
    `ALTER TABLE whatsapp_messages DROP CONSTRAINT IF EXISTS unique_user_message`,
    `DO $$ BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM pg_constraint WHERE conname = 'unique_user_message'
       ) THEN
         ALTER TABLE whatsapp_messages
           ADD CONSTRAINT unique_user_message UNIQUE (user_id, chat_jid, sender, timestamp, message);
       END IF;
     END $$`,
    `ALTER TABLE qr_codes DROP CONSTRAINT IF EXISTS qr_codes_user_id_fkey`,
    `DO $$ BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM pg_constraint WHERE conname = 'qr_codes_user_id_fkey'
       ) THEN
         ALTER TABLE qr_codes
           ADD CONSTRAINT qr_codes_user_id_fkey
           FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
       END IF;
     END $$`,
    `ALTER TABLE whatsapp_chats DROP CONSTRAINT IF EXISTS whatsapp_chats_user_id_fkey`,
    `DO $$ BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_chats_user_id_fkey'
       ) THEN
         ALTER TABLE whatsapp_chats
           ADD CONSTRAINT whatsapp_chats_user_id_fkey
           FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
       END IF;
     END $$`,
    `ALTER TABLE whatsapp_messages DROP CONSTRAINT IF EXISTS whatsapp_messages_user_id_fkey`,
    `DO $$ BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_messages_user_id_fkey'
       ) THEN
         ALTER TABLE whatsapp_messages
           ADD CONSTRAINT whatsapp_messages_user_id_fkey
           FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
       END IF;
     END $$`,
    `CREATE TABLE IF NOT EXISTS whatsapp_link_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status VARCHAR(50) DEFAULT 'waiting',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `ALTER TABLE whatsapp_link_sessions ADD COLUMN IF NOT EXISTS whatsapp_jid TEXT`,
    `DO $$ BEGIN
       IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'normalized_messages') THEN
         BEGIN
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS property_status VARCHAR(32) DEFAULT 'AVAILABLE';
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS listing_index INTEGER DEFAULT 0;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS listing_excerpt TEXT;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS content_fingerprint TEXT;
           CREATE INDEX IF NOT EXISTS idx_normalized_messages_property_status ON normalized_messages (property_status);
           CREATE INDEX IF NOT EXISTS idx_nm_message_listing ON normalized_messages (whatsapp_message_id, listing_index);
           CREATE INDEX IF NOT EXISTS idx_nm_content_fingerprint
             ON normalized_messages (content_fingerprint)
             WHERE content_fingerprint IS NOT NULL;
         EXCEPTION WHEN insufficient_privilege THEN
           RAISE NOTICE 'skip normalized_messages DDL: not table owner';
         END;
       END IF;
     END $$`,
    `DO $$ BEGIN
       IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'whatsapp_messages') THEN
         BEGIN
           ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS content_fingerprint TEXT;
           ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS sender_phone TEXT;
           ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS wa_key_id TEXT;
           CREATE INDEX IF NOT EXISTS idx_wm_user_content_fp
             ON whatsapp_messages (user_id, content_fingerprint)
             WHERE content_fingerprint IS NOT NULL;
           CREATE INDEX IF NOT EXISTS idx_wm_chat_wa_key
             ON whatsapp_messages (user_id, chat_jid, wa_key_id)
             WHERE wa_key_id IS NOT NULL;
         EXCEPTION WHEN insufficient_privilege THEN
           RAISE NOTICE 'skip whatsapp_messages fingerprint DDL: not table owner';
         END;
       END IF;
     END $$`,
    `CREATE INDEX IF NOT EXISTS idx_link_sessions_updated ON whatsapp_link_sessions (updated_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_link_sessions_wa_jid ON whatsapp_link_sessions (whatsapp_jid)`,
    `CREATE TABLE IF NOT EXISTS whatsapp_scrape_health (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      worker_status VARCHAR(32) DEFAULT 'unknown',
      scrape_ok BOOLEAN DEFAULT FALSE,
      warning TEXT,
      last_heartbeat_at TIMESTAMPTZ,
      last_inbound_at TIMESTAMPTZ,
      last_posted_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS normalize_jobs (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      status VARCHAR(32) NOT NULL DEFAULT 'idle',
      model_used VARCHAR(64) DEFAULT 'qwen2.5:7b',
      embed BOOLEAN DEFAULT TRUE,
      batch_size INTEGER DEFAULT 50,
      processed_this_run INTEGER DEFAULT 0,
      started_at TIMESTAMP,
      finished_at TIMESTAMP,
      last_error TEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_normalize_jobs_status ON normalize_jobs (status)`,
    `CREATE TABLE IF NOT EXISTS normalize_fail_batches (
      id SERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      model TEXT,
      attempt SMALLINT,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      message_ids INTEGER[] NOT NULL DEFAULT '{}',
      missing_ids INTEGER[] NOT NULL DEFAULT '{}',
      messages JSONB NOT NULL DEFAULT '[]',
      response_json JSONB,
      response_text TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_normalize_fail_batches_created ON normalize_fail_batches (created_at DESC)`,
    `CREATE TABLE IF NOT EXISTS complaints (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL,
      phone VARCHAR(50),
      message TEXT NOT NULL,
      status VARCHAR(50) NOT NULL DEFAULT 'submitted',
      email_sent BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_complaints_user_id ON complaints (user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints (status)`,
    `CREATE INDEX IF NOT EXISTS idx_complaints_created_at ON complaints (created_at DESC)`,
    // Fuzzy location search (typos against area / vicinity text)
    `CREATE EXTENSION IF NOT EXISTS pg_trgm`,
    `DO $$ BEGIN
       IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'normalized_messages') THEN
         BEGIN
           CREATE INDEX IF NOT EXISTS idx_nm_area_trgm ON normalized_messages USING gin (area gin_trgm_ops);
           CREATE INDEX IF NOT EXISTS idx_nm_vicinity_trgm ON normalized_messages USING gin (vicinity gin_trgm_ops);
           CREATE INDEX IF NOT EXISTS idx_nm_city_trgm ON normalized_messages USING gin (city gin_trgm_ops);
         EXCEPTION WHEN insufficient_privilege THEN
           RAISE NOTICE 'skip normalized_messages trgm indexes: not table owner';
         END;
       END IF;
     END $$`,
    // Per-user private favourites on scraped property cards (normalized_messages.id)
    `CREATE TABLE IF NOT EXISTS property_favourites (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      property_id INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uniq_user_property_favourite UNIQUE (user_id, property_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_property_favourites_user
       ON property_favourites (user_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_property_favourites_property
       ON property_favourites (property_id)`,
    // Per-user private notes/comments on scraped cards (only visible to that user)
    `CREATE TABLE IF NOT EXISTS property_comments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      property_id INTEGER NOT NULL,
      comment TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_property_comments_user_property
       ON property_comments (user_id, property_id, created_at DESC)`,
    // Place hierarchy tags (background-resolved; used by search expand)
    `CREATE TABLE IF NOT EXISTS google_phase_area_sets (
      phase_number SMALLINT PRIMARY KEY,
      area_names TEXT[] NOT NULL DEFAULT '{}',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS google_phase_places (
      area_key TEXT PRIMARY KEY,
      area_name TEXT NOT NULL,
      phase_name TEXT,
      phase_number SMALLINT,
      formatted_address TEXT,
      lat DOUBLE PRECISION,
      lng DOUBLE PRECISION,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS place_regions (
      parent_key TEXT PRIMARY KEY,
      aliases TEXT[] NOT NULL DEFAULT '{}',
      children TEXT[] NOT NULL DEFAULT '{}',
      source TEXT DEFAULT 'seed',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `DO $$ BEGIN
       IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'normalized_messages') THEN
         BEGIN
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS place_tags TEXT[];
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS geo_lat DOUBLE PRECISION;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS geo_lng DOUBLE PRECISION;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS place_resolved_at TIMESTAMPTZ;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS listing_kind TEXT;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS phase_max SMALLINT;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS phase_marks SMALLINT[];
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS price_flagged BOOLEAN DEFAULT FALSE;
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS price_flag_reason TEXT;
           CREATE INDEX IF NOT EXISTS idx_nm_place_tags
             ON normalized_messages USING gin (place_tags);
         EXCEPTION WHEN insufficient_privilege THEN
           RAISE NOTICE 'skip normalized_messages place_tags DDL: not table owner';
         END;
       END IF;
     END $$`,
    // Soft-deleted duplicate rows (cron purge script moves here before DELETE)
    `CREATE TABLE IF NOT EXISTS trash (
      id BIGSERIAL PRIMARY KEY,
      run_id UUID NOT NULL,
      source_table TEXT NOT NULL,
      original_id INTEGER NOT NULL,
      user_id INTEGER,
      dup_reason TEXT NOT NULL,
      dup_key TEXT,
      kept_id INTEGER,
      payload JSONB NOT NULL,
      trashed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_trash_run ON trash (run_id)`,
    `CREATE INDEX IF NOT EXISTS idx_trash_source_orig ON trash (source_table, original_id)`,
    `CREATE INDEX IF NOT EXISTS idx_trash_trashed_at ON trash (trashed_at DESC)`,
    `CREATE TABLE IF NOT EXISTS openai_api_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      total_hits BIGINT NOT NULL DEFAULT 0,
      last_hit_at TIMESTAMPTZ
    )`,
    `INSERT INTO openai_api_counter (id, total_hits) VALUES (1, 0) ON CONFLICT (id) DO NOTHING`,
    `CREATE TABLE IF NOT EXISTS openai_api_hits (
      id BIGSERIAL PRIMARY KEY,
      hit_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      message_id INTEGER,
      user_id INTEGER,
      model TEXT,
      ok BOOLEAN NOT NULL DEFAULT FALSE,
      http_status INTEGER,
      attempt INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS idx_openai_api_hits_hit_at ON openai_api_hits (hit_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_openai_api_hits_message ON openai_api_hits (message_id)`,
    // Content-dup scrape skips still ack wa_key so reconcile does not re-push forever.
    `CREATE TABLE IF NOT EXISTS whatsapp_seen_wa_keys (
      user_id INTEGER NOT NULL,
      chat_jid TEXT NOT NULL,
      wa_key_id TEXT NOT NULL,
      content_fingerprint TEXT,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, chat_jid, wa_key_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_whatsapp_seen_wa_keys_chat
       ON whatsapp_seen_wa_keys (user_id, chat_jid)`,
    `CREATE TABLE IF NOT EXISTS subscriptions (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'unpaid',
      amount_pkr INTEGER NOT NULL DEFAULT 7000,
      current_period_start TIMESTAMPTZ,
      current_period_end TIMESTAMPTZ,
      grace_until TIMESTAMPTZ,
      last_paid_at TIMESTAMPTZ,
      safepay_subscription_id TEXT,
      safepay_customer_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      lock_emailed_at TIMESTAMPTZ
    )`,
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS lock_emailed_at TIMESTAMPTZ`,
    `CREATE TABLE IF NOT EXISTS payments (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      amount_pkr INTEGER NOT NULL DEFAULT 7000,
      status TEXT NOT NULL DEFAULT 'succeeded',
      safepay_ref TEXT,
      source TEXT NOT NULL DEFAULT 'safepay',
      payload JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_payments_user ON payments (user_id, created_at DESC)`,
    // Non-admins missing a row start unpaid with no grace (must subscribe day one).
    `INSERT INTO subscriptions (user_id, status, amount_pkr, current_period_start, current_period_end, grace_until)
     SELECT
       id,
       'unpaid',
       7000,
       NULL,
       NULL,
       NULL
     FROM users
      WHERE LOWER(COALESCE(role, 'user')) <> 'admin'
     ON CONFLICT (user_id) DO NOTHING`,
    `INSERT INTO subscriptions (user_id, status, amount_pkr)
     SELECT id, 'complimentary', 0 FROM users
      WHERE LOWER(COALESCE(role, 'user')) = 'admin'
     ON CONFLICT (user_id) DO NOTHING`,
    // Precomputed place text so area search can use a trigram index instead of
    // building CONCAT_WS for every listing on each query.
    `DO $$ BEGIN
       IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'normalized_messages') THEN
         BEGIN
           ALTER TABLE normalized_messages ADD COLUMN IF NOT EXISTS search_text TEXT;
           CREATE INDEX IF NOT EXISTS idx_nm_phase ON normalized_messages (phase);
         EXCEPTION WHEN insufficient_privilege THEN
           RAISE NOTICE 'skip normalized_messages search_text column: not table owner';
         END;
       END IF;
     END $$`,
    `CREATE OR REPLACE FUNCTION set_nm_search_text() RETURNS trigger AS $fn$
     BEGIN
       NEW.search_text := lower(concat_ws(' ',
         COALESCE(NEW.area, ''),
         COALESCE(NEW.vicinity, ''),
         COALESCE(NEW.city, ''),
         COALESCE(NEW.location_text, ''),
         COALESCE(NEW.street_text, ''),
         CASE WHEN NEW.phase IS NOT NULL THEN 'phase ' || NEW.phase::text ELSE '' END,
         COALESCE(NEW.summary, ''),
         COALESCE(NEW.listing_excerpt, ''),
         COALESCE(array_to_string(NEW.place_tags, ' '), '')
       ));
       RETURN NEW;
     END;
     $fn$ LANGUAGE plpgsql`,
    `DO $$ BEGIN
       IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'normalized_messages') THEN
         BEGIN
           DROP TRIGGER IF EXISTS trg_nm_search_text ON normalized_messages;
           CREATE TRIGGER trg_nm_search_text
             BEFORE INSERT OR UPDATE OF area, vicinity, city, location_text, street_text, phase, phase_max, summary, listing_excerpt, place_tags
             ON normalized_messages
             FOR EACH ROW EXECUTE PROCEDURE set_nm_search_text();
           UPDATE normalized_messages
              SET search_text = lower(concat_ws(' ',
                COALESCE(area, ''),
                COALESCE(vicinity, ''),
                COALESCE(city, ''),
                COALESCE(location_text, ''),
                COALESCE(street_text, ''),
                CASE WHEN phase IS NOT NULL THEN 'phase ' || phase::text ELSE '' END,
                COALESCE(summary, ''),
                COALESCE(listing_excerpt, ''),
                COALESCE(array_to_string(place_tags, ' '), '')
              ))
            WHERE search_text IS NULL;
           CREATE INDEX IF NOT EXISTS idx_nm_search_text_trgm
             ON normalized_messages USING gin (search_text gin_trgm_ops);
         EXCEPTION WHEN insufficient_privilege THEN
           RAISE NOTICE 'skip normalized_messages search_text index: not table owner';
         END;
       END IF;
     END $$`
  ];

  for (const sql of steps) {
    await client.query(sql);
  }
}

// Initialize database tables (single-flight via advisory lock on Render/multi-instance)
const initializeDb = async () => {
  const maxAttempts = 5;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = await pool.connect();
    try {
      await withMigrationLock(client, async () => {
        await runMigrationSteps(client);
      });
      console.log('Database initialized successfully (migration lock acquired).');
      return;
    } catch (err) {
      const isDeadlock =
        err.code === '40P01' ||
        /deadlock detected/i.test(String(err.message || ''));
      if (isDeadlock && attempt < maxAttempts) {
        const delay = 800 * attempt + Math.floor(Math.random() * 700);
        console.warn(
          `Migration deadlock on attempt ${attempt}/${maxAttempts}, retrying in ${delay}ms...`
        );
        await sleep(delay);
        continue;
      }
      console.error('Error initializing database table:', err.message);
      throw err;
    } finally {
      client.release();
    }
  }
};

/** Lightweight re-check for scrape columns (no heavy DDL). */
async function ensureScrapeColumns(client) {
  const dbClient = client || (await pool.connect());
  try {
    await dbClient.query(`
      ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS monitored_at TIMESTAMPTZ;
      ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS last_scraped_at TIMESTAMPTZ;
      ALTER TABLE whatsapp_chats ADD COLUMN IF NOT EXISTS monitor_letter VARCHAR(8);
    `);
  } finally {
    if (!client) dbClient.release();
  }
}

async function migrateSeqLabels() {
  try {
    const {
      backfillMonitorLetters,
      rewriteLegacySeqLabels,
      reassignMonitorLettersAndSeqs
    } = require('./seqHelper');
    // If any monitored chat is missing a letter, or Propsync-style wrong order detected,
    // do a full reassign once when legacy numeric seqs still exist; otherwise fill gaps.
    const numeric = await pool.query(
      `SELECT count(*)::int AS n FROM whatsapp_messages WHERE seq_in_chat ~ '^[0-9]+$'`
    );
    if ((numeric.rows[0] && numeric.rows[0].n > 0) || process.env.SEQ_REASSIGN === '1') {
      const r = await reassignMonitorLettersAndSeqs();
      console.log(`[seq] full reassign letters=${r.letters} rebuilt=${r.rebuilt}`);
      return;
    }
    const letters = await backfillMonitorLetters();
    const rewritten = await rewriteLegacySeqLabels();
    if (letters || rewritten) {
      console.log(`[seq] monitor letters assigned=${letters}, legacy seq rewritten=${rewritten}`);
    }
  } catch (err) {
    console.warn('[seq] label migration skipped:', err.message);
  }
}

module.exports = {
  query: (text, params) => pool.query(text, params),
  initializeDb,
  ensureScrapeColumns: () => ensureScrapeColumns(),
  migrateSeqLabels,
  pool
};
