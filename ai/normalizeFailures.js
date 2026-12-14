const db = require('../db');
const { unresolvedIds, idsNamedByResponse, attachMissingIds } = require('./failureMatch');

async function ensureNormalizeFailTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS normalize_fail_batches (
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
    )
  `);
  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_normalize_fail_batches_created
      ON normalize_fail_batches (created_at DESC)
  `);
}

function snapshotMessage(job) {
  return {
    id: Number(job.id),
    userId: job.user_id == null ? null : Number(job.user_id),
    sender: job.sender || null,
    chatName: job.chat_name || job.chatName || null,
    text: String(job.message || '').slice(0, 8000)
  };
}

/**
 * One row for a batch the model did not finish.
 * message_ids is every message sent. missing_ids are the ones the reply did not name.
 */
async function saveNormalizeFailure({
  model = null,
  attempt = null,
  reason,
  jobs = [],
  messageIds = null,
  missingIds = null,
  responseJson = null,
  responseText = null,
  status = 'open'
} = {}) {
  try {
    await ensureNormalizeFailTable();
    const ids = (messageIds || jobs.map((job) => Number(job.id))).map(Number).filter((id) => id > 0);
    const messages = jobs.map(snapshotMessage);
    const jsonIn = attachMissingIds(messages, responseJson);
    const named = idsNamedByResponse(jsonIn);
    const missing = named.size
      ? unresolvedIds(ids, jsonIn)
      : (missingIds || ids).map(Number).filter((id) => id > 0);
    if (named.size && !missing.length) {
      await persistNamedResults(ids, jsonIn, model);
      return;
    }
    let json = jsonIn;
    if (json && typeof json === 'object') {
      json = Array.isArray(json) ? json : { ...json };
    }
    const text = responseText == null ? null : String(responseText).slice(0, 200000);
    await db.query(
      `INSERT INTO normalize_fail_batches
         (model, attempt, reason, status, message_ids, missing_ids, messages, response_json, response_text)
       VALUES ($1, $2, $3, $4, $5::int[], $6::int[], $7::jsonb, $8::jsonb, $9)`,
      [
        model || null,
        attempt == null ? null : Number(attempt),
        String(reason || 'failed').slice(0, 500),
        status,
        ids,
        missing,
        JSON.stringify(messages),
        json == null ? null : JSON.stringify(json),
        text
      ]
    );
  } catch (err) {
    console.warn(`[ai] Could not store normalize failure: ${String(err.message || err).slice(0, 180)}`);
  }
}

function listRow(row) {
  return {
    id: row.id,
    createdAt: row.created_at,
    model: row.model,
    attempt: row.attempt,
    reason: row.reason,
    status: row.status,
    messageIds: row.message_ids || [],
    missingIds: row.missing_ids || [],
    messageCount: Array.isArray(row.message_ids) ? row.message_ids.length : 0,
    missingCount: Array.isArray(row.missing_ids) ? row.missing_ids.length : 0,
    hasResponse: row.response_json != null || Boolean(row.response_text)
  };
}

async function persistNamedResults(messageIds, payload, model) {
  const { saveAssignedExtraction } = require('./normalizer');
  const allowed = new Set((messageIds || []).map(Number));
  for (const item of resultList(payload)) {
    const messageId = Number(item && item.id);
    if (!allowed.has(messageId)) continue;
    const existing = await db.query(
      `SELECT bool_or(is_property) AS has_property
         FROM normalized_messages
        WHERE whatsapp_message_id = $1`,
      [messageId]
    );
    if (existing.rows[0] && existing.rows[0].has_property) continue;
    try {
      await saveAssignedExtraction(messageId, item, model);
    } catch (err) {
      console.warn(`[ai] Save named result ${messageId} skipped: ${String(err.message || err).slice(0, 160)}`);
    }
  }
}

/**
 * A stored batch whose reply already names the message ids is not a failure.
 * Save those listings and close the batch. Ids the reply never named stay open.
 */
async function settleOpenFailures() {
  await ensureNormalizeFailTable();
  const { rows } = await db.query(
    `SELECT id, model, message_ids, missing_ids, messages, response_json
       FROM normalize_fail_batches
      WHERE status = 'open'`
  );
  for (const row of rows) {
    const sent = (row.message_ids || []).map(Number).filter((id) => id > 0);
    const stamped = attachMissingIds(row.messages || [], row.response_json);
    const named = idsNamedByResponse(stamped);
    if (named.size) await persistNamedResults(sent, stamped, row.model);
    let savedIds = [];
    if (sent.length) {
      const saved = await db.query(
        `SELECT DISTINCT whatsapp_message_id
           FROM normalized_messages
          WHERE whatsapp_message_id = ANY($1::int[])
            AND is_property = true`,
        [sent]
      );
      savedIds = saved.rows.map((item) => Number(item.whatsapp_message_id));
    }
    const savedSet = new Set(savedIds);
    let liveIds = [];
    if (sent.length) {
      const live = await db.query(
        `SELECT id FROM whatsapp_messages WHERE id = ANY($1::int[])`,
        [sent]
      );
      liveIds = live.rows.map((item) => Number(item.id));
    }
    const liveSet = new Set(liveIds);
    // A batch is still failed only when a scraped message has no listing yet.
    // Ids the reply already saved, and ids whose message row is gone, are not failures.
    const missing = sent.filter((id) => liveSet.has(id) && !savedSet.has(id));
    const status = missing.length ? 'open' : 'saved';
    const previous = (row.missing_ids || []).map(Number);
    const same = previous.length === missing.length && previous.every((id) => missing.includes(id));
    if (same && status === 'open' && stamped === row.response_json) continue;
    await db.query(
      `UPDATE normalize_fail_batches
          SET missing_ids = $2::int[],
              status = $3,
              response_json = CASE WHEN $4::jsonb IS NULL THEN response_json ELSE $4::jsonb END
        WHERE id = $1`,
      [row.id, missing, status, stamped && typeof stamped === 'object' ? JSON.stringify(stamped) : null]
    );
  }
}

async function listNormalizeFailures(limit = 50) {
  await ensureNormalizeFailTable();
  await settleOpenFailures();
  const cap = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const { rows } = await db.query(
    `SELECT id, created_at, model, attempt, reason, status, message_ids, missing_ids,
            (response_json IS NOT NULL) AS has_json, (response_text IS NOT NULL) AS has_text
       FROM normalize_fail_batches
      WHERE status = 'open' AND cardinality(missing_ids) > 0
      ORDER BY id DESC
      LIMIT $1`,
    [cap]
  );
  return rows.map((row) => ({
    ...listRow(row),
    hasResponse: Boolean(row.has_json || row.has_text)
  }));
}

function resultList(payload) {
  if (Array.isArray(payload)) return payload.map((item) => (item && typeof item === 'object' ? { ...item } : item));
  if (payload && Array.isArray(payload.results)) {
    return payload.results.map((item) => (item && typeof item === 'object' ? { ...item } : item));
  }
  if (payload && payload.results && typeof payload.results === 'object') {
    return Object.values(payload.results).map((item) => (item && typeof item === 'object' ? { ...item } : item));
  }
  return [];
}

function writeResults(payload, results) {
  if (Array.isArray(payload)) return results;
  if (payload && Array.isArray(payload.results)) return { ...payload, results };
  if (payload && payload.results && typeof payload.results === 'object') {
    const next = {};
    results.forEach((item, index) => {
      const id = item && item.id != null ? item.id : index;
      next[id] = item;
    });
    return { ...payload, results: next };
  }
  return { results };
}

/**
 * Put chosen message ids onto reply objects and save those messages.
 * assignments: [{ index, messageId }]
 */
async function ownedIdSet(ids, userId) {
  const clean = [...new Set((ids || []).map(Number).filter((id) => id > 0))];
  if (!clean.length) return new Set();
  const { rows } = await db.query(
    `SELECT id FROM whatsapp_messages WHERE user_id = $2 AND id = ANY($1::int[])`,
    [clean, Number(userId)]
  );
  return new Set(rows.map((row) => Number(row.id)));
}

function scopedBatch(row, owned, { withBody = false } = {}) {
  const ids = (row.message_ids || []).map(Number);
  const messageIds = ids.filter((id) => owned.has(id));
  if (!messageIds.length) return null;
  const exclusive = ids.every((id) => owned.has(id));
  const missingIds = (row.missing_ids || []).map(Number).filter((id) => owned.has(id));
  const hasResponse = exclusive && Boolean(row.has_json || row.has_text || row.response_json || row.response_text);
  const batch = {
    id: row.id,
    createdAt: row.created_at,
    model: row.model,
    attempt: row.attempt,
    reason: row.reason,
    status: row.status,
    messageIds,
    missingIds,
    messageCount: messageIds.length,
    missingCount: missingIds.length,
    hasResponse
  };
  if (!withBody) return batch;
  return {
    ...batch,
    messages: (row.messages || []).filter((message) => owned.has(Number(message.id))),
    responseJson: exclusive ? row.response_json : null,
    responseText: exclusive ? row.response_text : null
  };
}

async function listNormalizeFailuresForUser(userId, limit = 50) {
  await ensureNormalizeFailTable();
  await settleOpenFailures();
  const cap = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const { rows } = await db.query(
    `SELECT id, created_at, model, attempt, reason, status, message_ids, missing_ids, messages,
            (response_json IS NOT NULL) AS has_json, (response_text IS NOT NULL) AS has_text
       FROM normalize_fail_batches
      WHERE status = 'open'
        AND cardinality(missing_ids) > 0
        AND EXISTS (
        SELECT 1 FROM whatsapp_messages wm
         WHERE wm.user_id = $1 AND wm.id = ANY(message_ids)
      )
      ORDER BY id DESC
      LIMIT $2`,
    [Number(userId), cap]
  );
  const batches = [];
  for (const row of rows) {
    const owned = await ownedIdSet(row.message_ids, userId);
    const batch = scopedBatch(row, owned);
    if (batch) batches.push(batch);
  }
  return batches;
}

async function getNormalizeFailureForUser(id, userId) {
  await ensureNormalizeFailTable();
  const { rows } = await db.query(`SELECT * FROM normalize_fail_batches WHERE id = $1`, [Number(id)]);
  if (!rows.length) return null;
  const row = rows[0];
  const owned = await ownedIdSet(row.message_ids, userId);
  return scopedBatch(
    { ...row, has_json: row.response_json != null, has_text: row.response_text != null },
    owned,
    { withBody: true }
  );
}

async function applyBatchAssignments(batchId, assignments, options = {}) {
  await ensureNormalizeFailTable();
  const { rows } = await db.query(`SELECT * FROM normalize_fail_batches WHERE id = $1`, [Number(batchId)]);
  if (!rows.length) {
    const err = new Error('Batch not found');
    err.statusCode = 404;
    throw err;
  }
  const row = rows[0];
  const results = resultList(row.response_json);
  if (!results.length) {
    const err = new Error('This batch has no reply JSON to attach ids to');
    err.statusCode = 400;
    throw err;
  }
  const missing = new Set((row.missing_ids || []).map(Number));
  const chosen = new Set();
  const clean = [];
  for (const item of assignments || []) {
    const index = Number(item.index);
    const messageId = Number(item.messageId);
    if (!Number.isInteger(index) || !results[index] || typeof results[index] !== 'object') {
      const err = new Error('Each choice needs a reply row');
      err.statusCode = 400;
      throw err;
    }
    if (!missing.has(messageId)) {
      const err = new Error(`Message ${messageId} is not one of the failed ids`);
      err.statusCode = 400;
      throw err;
    }
    if (chosen.has(messageId)) {
      const err = new Error(`Message ${messageId} is already set on another reply`);
      err.statusCode = 400;
      throw err;
    }
    chosen.add(messageId);
    clean.push({ index, messageId });
  }
  if (!clean.length) {
    const err = new Error('Choose a message id for at least one reply');
    err.statusCode = 400;
    throw err;
  }
  const ownerId = options.userId == null ? null : Number(options.userId);
  if (ownerId != null) {
    const owned = await ownedIdSet([...chosen], ownerId);
    for (const messageId of chosen) {
      if (!owned.has(messageId)) {
        const err = new Error(`Message ${messageId} is not in your account`);
        err.statusCode = 403;
        throw err;
      }
    }
  }
  const { saveAssignedExtraction } = require('./normalizer');
  for (const item of clean) {
    results[item.index] = { ...results[item.index], id: item.messageId };
    await saveAssignedExtraction(item.messageId, results[item.index], row.model);
  }
  const stillMissing = [...missing].filter((id) => !chosen.has(id));
  await db.query(
    `UPDATE normalize_fail_batches
        SET response_json = $2::jsonb, missing_ids = $3::int[], status = $4
      WHERE id = $1`,
    [
      Number(batchId),
      JSON.stringify(writeResults(row.response_json, results)),
      stillMissing,
      stillMissing.length ? 'open' : 'saved'
    ]
  );
  if (ownerId != null) return getNormalizeFailureForUser(batchId, ownerId);
  return getNormalizeFailure(batchId);
}

/**
 * Replies that already name a real message id were stored as empty stubs when
 * the listing fields sat beside id. Write those listings and drop the id from
 * the batch's missing list.
 */
async function repairIdentifiedFailures() {
  await ensureNormalizeFailTable();
  const { saveAssignedExtraction } = require('./normalizer');
  const { rows } = await db.query(
    `SELECT id, model, message_ids, missing_ids, response_json
       FROM normalize_fail_batches
      WHERE response_json IS NOT NULL
      ORDER BY id`
  );
  let saved = 0;
  let already = 0;
  let skipped = 0;
  for (const batch of rows) {
    const allowed = new Set((batch.message_ids || []).map(Number));
    const repaired = new Set();
    for (const item of resultList(batch.response_json)) {
      const messageId = Number(item && item.id);
      if (!allowed.has(messageId)) continue;
      const existing = await db.query(
        `SELECT bool_or(is_property) AS has_property
           FROM normalized_messages
          WHERE whatsapp_message_id = $1`,
        [messageId]
      );
      if (existing.rows[0] && existing.rows[0].has_property) {
        already += 1;
        repaired.add(messageId);
        continue;
      }
      try {
        await saveAssignedExtraction(messageId, item, batch.model);
        const check = await db.query(
          `SELECT bool_or(is_property) AS has_property
             FROM normalized_messages
            WHERE whatsapp_message_id = $1`,
          [messageId]
        );
        if (check.rows[0] && check.rows[0].has_property) {
          saved += 1;
          repaired.add(messageId);
          if (saved % 25 === 0) console.info(`[ai] Repaired ${saved} listings so far`);
        } else {
          skipped += 1;
        }
      } catch (err) {
        skipped += 1;
        console.warn(`[ai] Repair ${messageId} skipped: ${String(err.message || err).slice(0, 160)}`);
      }
    }
    const stillMissing = (batch.missing_ids || []).map(Number).filter((id) => !repaired.has(id));
    if (repaired.size) {
      await db.query(
        `UPDATE normalize_fail_batches
            SET missing_ids = $2::int[], status = $3
          WHERE id = $1`,
        [batch.id, stillMissing, stillMissing.length ? 'open' : 'saved']
      );
    }
  }
  return { batches: rows.length, saved, already, skipped };
}

async function getNormalizeFailure(id) {
  await ensureNormalizeFailTable();
  const { rows } = await db.query(
    `SELECT * FROM normalize_fail_batches WHERE id = $1`,
    [Number(id)]
  );
  if (!rows.length) return null;
  const row = rows[0];
  return {
    ...listRow(row),
    messages: row.messages || [],
    responseJson: row.response_json,
    responseText: row.response_text
  };
}

module.exports = {
  ensureNormalizeFailTable,
  saveNormalizeFailure,
  listNormalizeFailures,
  getNormalizeFailure,
  listNormalizeFailuresForUser,
  getNormalizeFailureForUser,
  applyBatchAssignments,
  repairIdentifiedFailures
};
