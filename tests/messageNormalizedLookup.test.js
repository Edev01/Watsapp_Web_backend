const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMessageReference,
  getMessageWithNormalizedRows
} = require('../messageNormalizedLookup');

test('reference id is read from the query names the portal can send', () => {
  assert.equal(parseMessageReference({ referenceId: '207781' }), '207781');
  assert.equal(parseMessageReference({ reference_id: '207781' }), '207781');
  assert.equal(parseMessageReference({ messageId: '207781' }), '207781');
  assert.equal(parseMessageReference({ message_id: '207781' }), '207781');
  assert.equal(parseMessageReference({ id: '207781' }), '207781');
  assert.equal(parseMessageReference({}), '');
});

test('single listing returns one normalized row and multi listing returns each offer', async () => {
  const messages = {
    11: {
      id: 11,
      user_id: 4,
      chat_jid: 'chat',
      sender: 'agent',
      sender_phone: '0300',
      timestamp: '1',
      created_at: '2026-12-21',
      wa_key_id: 'ABC',
      message: '500 yards phase 7'
    },
    12: {
      id: 12,
      user_id: 4,
      chat_jid: 'chat',
      sender: 'agent',
      sender_phone: '0300',
      timestamp: '2',
      created_at: '2026-12-21',
      wa_key_id: 'DEF',
      message: 'offer one\n\noffer two'
    }
  };
  const listings = {
    11: [{ id: 101, whatsapp_message_id: 11, listing_index: 0, is_property: true, purpose: 'SALE', area: 'Phase 7', place_tags: ['Phase 7'], search_text: 'phase 7' }],
    12: [
      { id: 201, whatsapp_message_id: 12, listing_index: 0, is_property: true, purpose: 'SALE', area: 'Phase 7' },
      { id: 202, whatsapp_message_id: 12, listing_index: 1, is_property: true, purpose: 'SALE', area: 'Phase 8' }
    ]
  };
  const db = {
    async query(sql, params) {
      if (sql.includes('FROM whatsapp_messages')) {
        const row = messages[params[0]];
        return { rows: row ? [row] : [] };
      }
      return { rows: listings[params[0]] || [] };
    }
  };

  const single = await getMessageWithNormalizedRows(db, { reference: '11' });
  assert.equal(single.raw_message, '500 yards phase 7');
  assert.equal(single.normalized.length, 1);
  assert.equal(single.normalized[0].listing_index, 0);
  assert.deepEqual(single.normalized[0].search_tags, ['Phase 7']);
  assert.equal(single.normalized[0].search_text, 'phase 7');

  const multi = await getMessageWithNormalizedRows(db, { reference: '12' });
  assert.equal(multi.raw_message, 'offer one\n\noffer two');
  assert.equal(multi.normalized.length, 2);
  assert.deepEqual(multi.normalized.map((row) => row.listing_index), [0, 1]);
});
