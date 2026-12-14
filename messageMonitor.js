/**
 * Admin view of where each scraped WhatsApp message is:
 * scraped → waiting / in the pipeline → normalized, failed, or skipped,
 * plus every later copy of the same text.
 */

const NOT_BEFORE = process.env.NORMALIZE_NOT_BEFORE || '2026-11-25T00:00:00+05:00';

const FAIL_MODELS = ['skip-fail', 'skip-auth', 'skip-quota', 'hit-cap'];
const SKIP_MODELS = ['dup-skip', 'scrap-skip'];

function stageSql(norm, claim, msg) {
  return `
    CASE
      WHEN ${norm}.whatsapp_message_id IS NOT NULL AND (
        ${norm}.model_used = ANY('{${FAIL_MODELS.join(',')}}'::text[])
        OR ${norm}.intent = 'extract_failed'
      ) THEN 'failed'
      WHEN ${norm}.whatsapp_message_id IS NOT NULL AND (
        ${norm}.model_used = ANY('{${SKIP_MODELS.join(',')}}'::text[])
        OR ${norm}.intent = 'duplicate'
      ) THEN 'skipped'
      WHEN ${norm}.whatsapp_message_id IS NOT NULL THEN 'normalized'
      WHEN ${claim}.whatsapp_message_id IS NOT NULL THEN 'pipeline'
      WHEN NOT (
        (${msg}.timestamp ~ '^[0-9]+$' AND to_timestamp(${msg}.timestamp::bigint) >= $1::timestamptz)
        OR (${msg}.timestamp !~ '^[0-9]+$' AND ${msg}.created_at >= $1::timestamptz)
      ) THEN 'held'
      ELSE 'waiting'
    END
  `;
}

const STAGE = stageSql('n', 'cl', 'm');

const JOINS = `
  FROM whatsapp_messages m
  LEFT JOIN users u ON u.id = m.user_id
  LEFT JOIN whatsapp_chats c ON c.user_id = m.user_id AND c.jid = m.chat_jid
  LEFT JOIN LATERAL (
    SELECT whatsapp_message_id, model_used, intent, category, summary, is_property, created_at, listing_index
      FROM normalized_messages
     WHERE whatsapp_message_id = m.id
     ORDER BY listing_index NULLS FIRST, id
     LIMIT 1
  ) n ON TRUE
  LEFT JOIN LATERAL (
    SELECT whatsapp_message_id, model_used, claimed_at
      FROM normalize_claims
     WHERE whatsapp_message_id = m.id
     ORDER BY claimed_at DESC NULLS LAST
     LIMIT 1
  ) cl ON TRUE
`;

function waIso(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1e9) return null;
  const ms = n > 1e12 ? n : n * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function preview(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function filters(query) {
  const userId = query.userId != null && query.userId !== '' ? Number(query.userId) : null;
  const stage = String(query.stage || 'all').toLowerCase();
  const allowed = new Set(['all', 'waiting', 'pipeline', 'normalized', 'failed', 'skipped', 'held']);
  const q = String(query.q || query.search || '').trim().slice(0, 120);
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const pageSize = Math.min(50, Math.max(1, parseInt(query.pageSize, 10) || 30));
  return {
    userId: Number.isFinite(userId) && userId > 0 ? userId : null,
    stage: allowed.has(stage) ? stage : 'all',
    q,
    page,
    pageSize
  };
}

function whereParts(f) {
  const params = [NOT_BEFORE];
  const clauses = ['TRUE'];
  if (f.userId) {
    params.push(f.userId);
    clauses.push(`m.user_id = $${params.length}`);
  }
  if (f.stage !== 'all') {
    clauses.push(`(${STAGE}) = '${f.stage}'`);
  } else {
    clauses.push(`(${STAGE}) <> 'held'`);
  }
  if (f.q) {
    if (/^\d+$/.test(f.q)) {
      params.push(Number(f.q));
      clauses.push(`m.id = $${params.length}`);
    } else {
      params.push(`%${f.q}%`);
      clauses.push(`m.message ILIKE $${params.length}`);
    }
  }
  return { params, where: clauses.join(' AND ') };
}

function mapRow(row, repeatCount) {
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name || row.email || (row.user_id ? `User ${row.user_id}` : 'Unknown'),
    email: row.email || null,
    chatJid: row.chat_jid,
    chatName: row.chat_name || row.chat_jid,
    sender: row.sender,
    preview: preview(row.message),
    stage: row.stage,
    scrapedAt: row.created_at,
    whatsappAt: waIso(row.timestamp),
    normalizedAt: row.normalized_at,
    modelUsed: row.model_used,
    intent: row.intent,
    summary: row.summary ? String(row.summary).slice(0, 240) : null,
    isProperty: row.is_property === true,
    claimedAt: row.claimed_at,
    repeatCount: repeatCount || 1
  };
}

async function repeatCounts(db, rows) {
  const fps = [...new Set(rows.map((row) => row.content_fingerprint).filter(Boolean))];
  const counts = new Map();
  if (!fps.length) return counts;
  const stored = await db.query(
    `SELECT content_fingerprint, COUNT(*)::int AS n
       FROM whatsapp_messages
      WHERE content_fingerprint = ANY($1::text[])
      GROUP BY content_fingerprint`,
    [fps]
  );
  for (const row of stored.rows) counts.set(row.content_fingerprint, row.n);
  const seen = await db.query(
    `SELECT content_fingerprint, COUNT(*)::int AS n
       FROM whatsapp_seen_wa_keys
      WHERE content_fingerprint = ANY($1::text[])
      GROUP BY content_fingerprint`,
    [fps]
  );
  for (const row of seen.rows) {
    counts.set(row.content_fingerprint, (counts.get(row.content_fingerprint) || 0) + row.n);
  }
  return counts;
}

async function stageCounts(db, f) {
  const params = [NOT_BEFORE];
  let userSql = '';
  let userNorm = '';
  if (f.userId) {
    params.push(f.userId);
    userSql = `AND m.user_id = $${params.length}`;
    userNorm = `AND m.user_id = $${params.length}`;
  }
  const { rows } = await db.query(
    `SELECT
       (SELECT COUNT(*)::int FROM whatsapp_messages m WHERE TRUE ${userSql}) AS scraped,
       (SELECT COUNT(*)::int
          FROM whatsapp_messages m
         WHERE NOT EXISTS (SELECT 1 FROM normalized_messages n WHERE n.whatsapp_message_id = m.id)
           AND NOT EXISTS (SELECT 1 FROM normalize_claims c WHERE c.whatsapp_message_id = m.id)
           AND (
             (m.timestamp ~ '^[0-9]+$' AND to_timestamp(m.timestamp::bigint) >= $1::timestamptz)
             OR (m.timestamp !~ '^[0-9]+$' AND m.created_at >= $1::timestamptz)
           )
           ${userSql}) AS waiting,
       (SELECT COUNT(*)::int
          FROM whatsapp_messages m
         WHERE NOT EXISTS (SELECT 1 FROM normalized_messages n WHERE n.whatsapp_message_id = m.id)
           AND NOT EXISTS (SELECT 1 FROM normalize_claims c WHERE c.whatsapp_message_id = m.id)
           AND NOT (
             (m.timestamp ~ '^[0-9]+$' AND to_timestamp(m.timestamp::bigint) >= $1::timestamptz)
             OR (m.timestamp !~ '^[0-9]+$' AND m.created_at >= $1::timestamptz)
           )
           ${userSql}) AS held,
       (SELECT COUNT(*)::int
          FROM normalize_claims c
          JOIN whatsapp_messages m ON m.id = c.whatsapp_message_id
         WHERE NOT EXISTS (SELECT 1 FROM normalized_messages n WHERE n.whatsapp_message_id = c.whatsapp_message_id)
           ${userSql}) AS pipeline,
       (SELECT COUNT(DISTINCT n.whatsapp_message_id)::int
          FROM normalized_messages n
          JOIN whatsapp_messages m ON m.id = n.whatsapp_message_id
         WHERE NOT (
             n.model_used = ANY('{skip-fail,skip-auth,skip-quota,hit-cap,dup-skip,scrap-skip}'::text[])
             OR n.intent IN ('extract_failed', 'duplicate')
           )
           ${userNorm}) AS normalized,
       (SELECT COUNT(DISTINCT n.whatsapp_message_id)::int
          FROM normalized_messages n
          JOIN whatsapp_messages m ON m.id = n.whatsapp_message_id
         WHERE (n.model_used = ANY('{skip-fail,skip-auth,skip-quota,hit-cap}'::text[]) OR n.intent = 'extract_failed')
           ${userNorm}) AS failed,
       (SELECT COUNT(DISTINCT n.whatsapp_message_id)::int
          FROM normalized_messages n
          JOIN whatsapp_messages m ON m.id = n.whatsapp_message_id
         WHERE (n.model_used = ANY('{dup-skip,scrap-skip}'::text[]) OR n.intent = 'duplicate')
           ${userNorm}) AS skipped`,
    params
  );
  return rows[0];
}

async function jobs(db, userId) {
  const params = [];
  let where = '';
  if (userId) {
    params.push(userId);
    where = 'WHERE j.user_id = $1';
  }
  const { rows } = await db.query(
    `SELECT j.user_id, j.status, j.last_error, j.updated_at, j.processed_this_run,
            u.name, u.email
       FROM normalize_jobs j
       LEFT JOIN users u ON u.id = j.user_id
       ${where}
      ORDER BY j.updated_at DESC NULLS LAST
      LIMIT 20`,
    params
  );
  return rows.map((row) => ({
    userId: row.user_id,
    userName: row.name || row.email || `User ${row.user_id}`,
    status: row.status,
    lastError: row.last_error,
    updatedAt: row.updated_at,
    processedThisRun: row.processed_this_run
  }));
}

async function listMessages(db, query) {
  const f = filters(query);
  const { params, where } = whereParts(f);
  const offset = (f.page - 1) * f.pageSize;
  params.push(f.pageSize, offset);
  const limitIdx = params.length - 1;
  const offsetIdx = params.length;

  const [tally, list, jobRows] = await Promise.all([
    stageCounts(db, f),
    db.query(
      `SELECT m.id, m.user_id, m.chat_jid, m.sender, m.message, m.timestamp, m.created_at,
              m.content_fingerprint, m.wa_key_id,
              u.name AS user_name, u.email,
              c.name AS chat_name,
              n.model_used, n.intent, n.summary, n.is_property, n.created_at AS normalized_at,
              cl.claimed_at,
              (${STAGE}) AS stage
       ${JOINS}
       WHERE ${where}
       ORDER BY m.created_at DESC NULLS LAST, m.id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    ),
    jobs(db, f.userId)
  ]);

  const repeats = await repeatCounts(db, list.rows);
  const held = Number(tally.held) || 0;
  const counts = {
    scraped: Math.max(0, Number(tally.scraped) - held),
    waiting: Number(tally.waiting) || 0,
    pipeline: Number(tally.pipeline) || 0,
    normalized: Number(tally.normalized) || 0,
    failed: Number(tally.failed) || 0,
    skipped: Number(tally.skipped) || 0
  };
  const total = f.q
    ? null
    : (f.stage === 'all' ? counts.scraped : counts[f.stage]) || 0;
  return {
    counts,
    jobs: jobRows,
    cutoff: NOT_BEFORE,
    page: f.page,
    pageSize: f.pageSize,
    total,
    stage: f.stage,
    userId: f.userId,
    messages: list.rows.map((row) => mapRow(row, repeats.get(row.content_fingerprint) || 1))
  };
}

function likeBodyPrefix(fingerprint) {
  const body = String(fingerprint || '').split('|f:')[0];
  if (!body) return null;
  return `${body.replace(/[\\%_]/g, (ch) => `\\${ch}`)}|f:%`;
}

async function getMessage(db, messageId) {
  const id = Number(messageId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const { rows } = await db.query(
    `SELECT m.id, m.user_id, m.chat_jid, m.sender, m.message, m.timestamp, m.created_at,
            m.content_fingerprint, m.wa_key_id, m.from_me, m.sender_phone,
            u.name AS user_name, u.email,
            c.name AS chat_name,
            n.model_used, n.intent, n.category, n.summary, n.is_property, n.created_at AS normalized_at,
            cl.claimed_at, cl.model_used AS claim_model,
            (${STAGE}) AS stage
     ${JOINS}
     WHERE m.id = $2`,
    [NOT_BEFORE, id]
  );
  const row = rows[0];
  if (!row) return null;

  const listings = await db.query(
    `SELECT id, listing_index, is_property, purpose, property_type, area, vicinity, phase,
            price, size, summary, model_used, intent, category, created_at, listing_kind
       FROM normalized_messages
      WHERE whatsapp_message_id = $1
      ORDER BY listing_index NULLS FIRST, id`,
    [id]
  );

  const failures = await db.query(
    `SELECT id, created_at, model, attempt, reason, status, missing_ids
       FROM normalize_fail_batches
      WHERE $1 = ANY(message_ids) OR $1 = ANY(missing_ids)
      ORDER BY created_at ASC
      LIMIT 50`,
    [id]
  );

  const fp = row.content_fingerprint;
  const bodyLike = likeBodyPrefix(fp);
  const stored = fp
    ? await db.query(
        `SELECT m.id, m.chat_jid, c.name AS chat_name, m.sender, m.timestamp, m.created_at,
                m.wa_key_id, m.content_fingerprint,
                CASE WHEN m.content_fingerprint = $2 THEN 'same text' ELSE 'same body, different contact' END AS match
           FROM whatsapp_messages m
           LEFT JOIN whatsapp_chats c ON c.user_id = m.user_id AND c.jid = m.chat_jid
          WHERE m.user_id IS NOT DISTINCT FROM $1
            AND (
              m.content_fingerprint = $2
              OR ($3::text IS NOT NULL AND m.content_fingerprint LIKE $3 ESCAPE '\\')
            )
          ORDER BY m.created_at ASC NULLS LAST, m.id ASC
          LIMIT 200`,
        [row.user_id, fp, bodyLike]
      )
    : { rows: [] };

  const seen = fp
    ? await db.query(
        `SELECT k.chat_jid, c.name AS chat_name, k.wa_key_id, k.seen_at, k.content_fingerprint
           FROM whatsapp_seen_wa_keys k
           LEFT JOIN whatsapp_chats c ON c.user_id = k.user_id AND c.jid = k.chat_jid
          WHERE k.user_id IS NOT DISTINCT FROM $1
            AND k.content_fingerprint = $2
          ORDER BY k.seen_at ASC
          LIMIT 200`,
        [row.user_id, fp]
      )
    : { rows: [] };

  const storedKeys = new Set(stored.rows.map((item) => item.wa_key_id).filter(Boolean));
  const repeats = [
    ...stored.rows.map((item) => ({
      kind: 'stored',
      match: item.match,
      messageId: item.id,
      chatJid: item.chat_jid,
      chatName: item.chat_name || item.chat_jid,
      sender: item.sender,
      waKeyId: item.wa_key_id,
      at: item.created_at,
      whatsappAt: waIso(item.timestamp),
      current: item.id === id
    })),
    ...seen.rows
      .filter((item) => !storedKeys.has(item.wa_key_id))
      .map((item) => ({
        kind: 'seen_again',
        match: 'same text, not stored again',
        messageId: null,
        chatJid: item.chat_jid,
        chatName: item.chat_name || item.chat_jid,
        sender: null,
        waKeyId: item.wa_key_id,
        at: item.seen_at,
        whatsappAt: null,
        current: false
      }))
  ].sort((a, b) => new Date(a.whatsappAt || a.at || 0) - new Date(b.whatsappAt || b.at || 0));

  const timeline = [
    {
      stage: 'scraped',
      at: row.created_at,
      whatsappAt: waIso(row.timestamp),
      detail: `Saved from ${row.chat_name || row.chat_jid || 'a chat'}`
    }
  ];
  if (row.stage === 'waiting' || row.stage === 'held') {
    timeline.push({
      stage: row.stage,
      at: null,
      detail: row.stage === 'held'
        ? 'Not in the normalize queue'
        : 'Waiting for the next normalize run'
    });
  }
  if (row.claimed_at && row.stage === 'pipeline') {
    timeline.push({
      stage: 'pipeline',
      at: row.claimed_at,
      detail: 'Claimed by the normalize worker'
    });
  }
  if (row.normalized_at) {
    timeline.push({
      stage: row.stage,
      at: row.normalized_at,
      detail: row.summary || row.model_used || row.stage
    });
  }
  for (const fail of failures.rows) {
    timeline.push({
      stage: 'failed',
      at: fail.created_at,
      detail: `${fail.reason}${fail.attempt ? ` (attempt ${fail.attempt})` : ''}`
    });
  }
  timeline.sort((a, b) => new Date(a.at || 0) - new Date(b.at || 0));

  return {
    message: {
      ...mapRow(row, repeats.length || 1),
      text: row.message || '',
      fromMe: row.from_me === true,
      senderPhone: row.sender_phone,
      waKeyId: row.wa_key_id,
      category: row.category
    },
    timeline,
    listings: listings.rows.map((item) => ({
      id: item.id,
      listingIndex: item.listing_index,
      isProperty: item.is_property === true,
      purpose: item.purpose,
      propertyType: item.property_type,
      area: item.area,
      vicinity: item.vicinity,
      phase: item.phase,
      price: item.price,
      size: item.size,
      summary: item.summary,
      modelUsed: item.model_used,
      intent: item.intent,
      category: item.category,
      listingKind: item.listing_kind,
      at: item.created_at
    })),
    failures: failures.rows.map((item) => ({
      id: item.id,
      at: item.created_at,
      model: item.model,
      attempt: item.attempt,
      reason: item.reason,
      status: item.status,
      missing: Array.isArray(item.missing_ids) && item.missing_ids.map(Number).includes(id)
    })),
    repeats
  };
}

module.exports = {
  listMessages,
  getMessage
};
