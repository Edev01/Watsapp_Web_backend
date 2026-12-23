/**
 * Look up one WhatsApp message and every normalized row saved for it.
 * A single-listing message returns one row. A multi-listing message returns one row per offer.
 */

const LISTING_COLUMNS = `
  n.id,
  n.whatsapp_message_id,
  n.listing_index,
  n.is_property,
  n.listing_kind,
  n.purpose,
  n.property_type,
  n.property_sub_type,
  n.city,
  n.area,
  n.vicinity,
  n.phase,
  n.phase_max,
  n.location_text,
  n.street_text,
  n.size,
  n.size_value,
  n.size_unit,
  n.size_sqft,
  n.price,
  n.price_value,
  n.price_basis,
  n.contact_number,
  n.summary,
  n.listing_excerpt,
  n.category,
  n.intent,
  n.sentiment,
  n.property_status,
  n.place_tags,
  n.search_text,
  n.created_at
`;

function firstQueryValue(query, keys) {
  for (const key of keys) {
    const value = query?.[key];
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function parseMessageReference(query) {
  return firstQueryValue(query, [
    'referenceId',
    'reference_id',
    'messageId',
    'message_id',
    'id'
  ]);
}

function parsePositiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function mapListingRow(row) {
  return {
    id: row.id,
    listing_id: row.id,
    message_id: row.whatsapp_message_id,
    listing_index: row.listing_index == null ? 0 : Number(row.listing_index),
    is_property: Boolean(row.is_property),
    listing_kind: row.listing_kind || null,
    purpose: row.purpose || null,
    property_type: row.property_type || null,
    property_sub_type: row.property_sub_type || null,
    city: row.city || null,
    area: row.area || null,
    vicinity: row.vicinity || null,
    phase: row.phase == null ? null : Number(row.phase),
    phase_max: row.phase_max == null ? null : Number(row.phase_max),
    location_text: row.location_text || null,
    street_text: row.street_text || null,
    size: row.size || null,
    size_value: row.size_value == null ? null : Number(row.size_value),
    size_unit: row.size_unit || null,
    size_sqft: row.size_sqft == null ? null : Number(row.size_sqft),
    price: row.price || null,
    price_value: row.price_value == null ? null : Number(row.price_value),
    price_basis: row.price_basis || null,
    contact_number: row.contact_number || null,
    summary: row.summary || null,
    listing_excerpt: row.listing_excerpt || null,
    category: row.category || null,
    intent: row.intent || null,
    sentiment: row.sentiment || null,
    property_status: row.property_status || null,
    place_tags: Array.isArray(row.place_tags) ? row.place_tags : [],
    search_tags: Array.isArray(row.place_tags) ? row.place_tags : [],
    search_text: row.search_text || null,
    created_at: row.created_at || null
  };
}

async function loadMessageByReference(db, reference) {
  const numericId = parsePositiveInt(reference);
  if (numericId) {
    const { rows } = await db.query(
      `SELECT id, user_id, chat_jid, sender, sender_phone, timestamp, created_at,
              wa_key_id, message
         FROM whatsapp_messages
        WHERE id = $1
        LIMIT 1`,
      [numericId]
    );
    return rows[0] || null;
  }

  const { rows } = await db.query(
    `SELECT id, user_id, chat_jid, sender, sender_phone, timestamp, created_at,
            wa_key_id, message
       FROM whatsapp_messages
      WHERE wa_key_id = $1
      ORDER BY id DESC
      LIMIT 1`,
    [reference]
  );
  return rows[0] || null;
}

async function loadNormalizedRows(db, messageId) {
  const { rows } = await db.query(
    `SELECT ${LISTING_COLUMNS}
       FROM normalized_messages n
      WHERE n.whatsapp_message_id = $1
      ORDER BY n.listing_index ASC NULLS FIRST, n.id ASC`,
    [messageId]
  );
  return rows.map(mapListingRow);
}

async function getMessageWithNormalizedRows(db, { reference }) {
  const message = await loadMessageByReference(db, reference);
  if (!message) return null;
  const normalized = await loadNormalizedRows(db, message.id);
  return {
    reference_id: message.id,
    message_id: message.id,
    user_id: message.user_id,
    wa_key_id: message.wa_key_id || null,
    chat_jid: message.chat_jid || null,
    sender: message.sender || null,
    sender_phone: message.sender_phone || null,
    timestamp: message.timestamp || null,
    created_at: message.created_at || null,
    raw_message: message.message || '',
    listing_count: normalized.length,
    normalized
  };
}

module.exports = {
  parseMessageReference,
  parsePositiveInt,
  getMessageWithNormalizedRows
};
