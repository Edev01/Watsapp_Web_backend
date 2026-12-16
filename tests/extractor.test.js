const test = require('node:test');
const assert = require('node:assert/strict');
const { extractMessage, extractMessages, buildRows, validate, LLM_PROVIDERS, NORMALIZE_AI_BATCH } = require('../ai/extract/extractor');
const { EXTRACTION_SCHEMA, toGeminiSchema } = require('../ai/extract/schema');

const ctx = (text) => ({
  messageId: 1, chatJid: 'g@g.us', sender: 'x', senderPhone: '03001234567',
  messageText: text, userId: 4, model: 'mock'
});

test('LLM phase 6 and price are stored as returned, not rewritten', () => {
  const text = '*500 YARDS BUNGALOW FOR RENT*\n\nPHASE 6\nDEMAND 4.50';
  const [row] = buildRows({
    is_property: true, language: 'en',
    listings: [{
      listing_excerpt: text, kind: 'OFFER', purpose: 'RENT', property_type: 'BUNGALOW',
      area: 'DHA', vicinity: 'Phase 6', phase: 6,
      place_tags: ['DHA', 'Phase 6'],
      size: '500 YARDS', size_value: 500, size_unit: 'SQ_YD',
      price: '4.50', price_value: 450000, price_basis: 'PER_MONTH', confidence: 0.9
    }]
  }, ctx(text));
  assert.equal(row.phase, 6);
  assert.equal(row.vicinity, 'Phase 6');
  assert.equal(row.area, 'DHA');
  assert.deepEqual(row.place_tags, ['DHA', 'Phase 6']);
  assert.equal(row.price_value, 450000);
  assert.equal(row.price, '4.50');
  assert.equal(row.price_basis, 'PER_MONTH');
  assert.equal(row.size_value, 500);
  assert.equal(row.size_unit, 'Sq. Yd.');
  assert.equal(row.purpose, 'RENT');
  assert.equal(row.society_key, null);
});

test('place tags stay the phrases the model returned', () => {
  const text = '500 Sqy\n33rd Street\nPhase 6';
  const [row] = buildRows({
    is_property: true, listings: [{
      listing_excerpt: text, kind: 'OFFER', purpose: 'SALE', property_type: 'PLOT',
      area: 'DHA', vicinity: 'Phase 6, 33rd Street', phase: 6,
      street_text: '33rd Street',
      place_tags: ['DHA', 'Phase 6', '33rd Street']
    }]
  }, ctx(text));
  assert.equal(row.phase, 6);
  assert.equal(row.vicinity, 'Phase 6, 33rd Street');
  assert.deepEqual(row.place_tags, ['DHA', 'Phase 6', '33rd Street']);
  assert.ok(!row.place_tags.includes('phase-5'));
  assert.ok(!row.place_tags.includes('phase-4'));
});

test('city and location are saved exactly as the model returned them', () => {
  const text = 'OFFICE FOR SALE\nBadar Commercial\nDemand: 4 Crore/floor';
  const [row] = buildRows({
    is_property: true, listings: [{
      listing_excerpt: text, kind: 'OFFER', purpose: 'SALE', property_type: 'OFFICE',
      city: 'Islamabad', area: null, vicinity: 'Badar Commercial', phase: null,
      location_text: 'Badar Commercial',
      price: '4 Crore/floor', price_value: 40000000, price_basis: 'PER_FLOOR'
    }]
  }, ctx(text));
  assert.equal(row.city, 'Islamabad');
  assert.equal(row.city_source, 'llm');
  assert.equal(row.vicinity, 'Badar Commercial');
  assert.equal(row.phase, null);
  assert.equal(row.place_tags, null);
  assert.equal(row.price_value, 40000000);
  assert.equal(row.price_basis, 'PER_FLOOR');
});

test('listing fields beside the message id are saved as a listing', () => {
  const text = 'STUDIO APARTMENT FOR RENT in Muslim Commercial Floor 2nd';
  const [row] = buildRows(validate({
    id: 194667,
    area: 'Muslim Commercial',
    city: 'Karachi',
    purpose: 'RENT',
    summary: 'Studio apartment for rent in Muslim Commercial',
    size: 'N/A',
    phase: null,
    price: null
  }), ctx(text));
  assert.equal(row.is_property, true);
  assert.equal(row.purpose, 'RENT');
  assert.equal(row.area, 'Muslim Commercial');
  const refused = buildRows(validate({
    is_property_listing_or_inquiry: false,
    area: 'Muslim Commercial',
    purpose: 'RENT',
    listings: []
  }), ctx(text));
  assert.equal(refused[0].is_property, false);
});

test('header-only listing makes no card; non-property gets one stub row', () => {
  const empty = buildRows({ is_property: true, listings: [{ listing_excerpt: 'DHA PHASE 8 KARACHI', kind: 'OFFER' }] }, ctx('DHA PHASE 8 KARACHI'));
  assert.equal(empty.length, 1);
  assert.equal(empty[0].is_property, false);
  const chat = buildRows({ is_property: false, listings: [] }, ctx('Assalam o alaikum sab ko'));
  assert.equal(chat.length, 1);
  assert.equal(chat[0].is_property, false);
  assert.equal(chat[0].needs_review, false);
});

test('Req shorthand is tagged as a requirement', () => {
  const text = 'Req 500 yards plot in Phase 6';
  const [row] = buildRows({
    is_property: true, listings: [{
      listing_excerpt: text, kind: 'OFFER', property_type: 'PLOT',
      vicinity: 'Phase 6', phase: 6, size: '500 yards', size_value: 500, size_unit: 'SQ_YD'
    }]
  }, ctx(text));
  assert.equal(row.listing_kind, 'REQUIREMENT');
  assert.equal(row.category, 'INQUIRY');
});

test('phase 5 to 7 is kept for every phase in the range', () => {
  const text = 'Required 1000 yards Phase 5 to 7';
  const [row] = buildRows({
    is_property: true, listings: [{
      listing_excerpt: text, kind: 'REQUIREMENT', property_type: 'PLOT',
      vicinity: 'Phase 5 to 7', phase: 5, phase_max: 7, size: '1000 yards', size_value: 1000, size_unit: 'SQ_YD'
    }]
  }, ctx(text));
  assert.equal(row.phase, 5);
  assert.equal(row.phase_max, 7);
  assert.ok(row.place_tags.includes('Phase 6'));
});

test('a written phase 2 is kept when the model leaves phase null', () => {
  const text = '*1000 YARDS HOUSE SALE*\n*Defence 1000 yards old maintained bungalow phase 2 near baitus salam masjid 4 bedrooms*';
  const [row] = buildRows({
    is_property: true, listings: [{
      kind: 'OFFER', purpose: 'SALE', property_type: 'HOUSE',
      area: 'Defence', phase: null, size: '1000 YARDS',
      summary: 'Defence 1000 yards bungalow near mosque'
    }]
  }, ctx(text));
  assert.equal(row.phase, 2);
  assert.equal(row.area, 'Defence');
});

test('Bahria P8 does not inherit a DHA phase from an invented street', () => {
  const text = '*P8 Plot #540s Loop road with Allotment @99*';
  const [row] = buildRows({
    is_property: true, listings: [{
      kind: 'OFFER', area: 'Zulfiqar Street 8', phase: null, size: 'Plot #540s',
      summary: 'P8 Plot #540s Loop road with allotment'
    }]
  }, ctx(text));
  assert.equal(row.phase, null);
  assert.equal(row.area, 'Bahria Town Karachi');
  assert.match(String(row.vicinity), /Precinct 8/);
});

test('A Market without a written phase is Phase 2', () => {
  const text = '500 yards A Market west open';
  const [row] = buildRows({
    is_property: true, listings: [{
      listing_excerpt: text, kind: 'OFFER', property_type: 'PLOT',
      vicinity: 'A Market', phase: null, size: '500 yards', size_value: 500, size_unit: 'SQ_YD'
    }]
  }, ctx(text));
  assert.equal(row.phase, 2);
});

test('REQUIREMENT posts keep the model phase', () => {
  const text = 'REQUIRED 1000 YARDS PLOT IN PHASE 6 MUST BE 75 FRONT';
  const [row] = buildRows({
    is_property: true, listings: [{
      listing_excerpt: text, kind: 'REQUIREMENT', property_type: 'PLOT',
      vicinity: 'Phase 6', phase: 6, size: '1000 YARDS', size_value: 1000, size_unit: 'SQ_YD'
    }]
  }, ctx(text));
  assert.equal(row.listing_kind, 'REQUIREMENT');
  assert.equal(row.category, 'INQUIRY');
  assert.equal(row.phase, 6);
});

test('commission / white-money required is not requirement inventory', () => {
  const cases = [
    '500 yards Phase 6 west open demand 5 cr. Commission required.',
    'Plot available Phase 5. Percentage % required.',
    'Bungalow for sale covering required',
    'House Phase 6 renovation required',
    'Serious buyer. Profile required.',
    'For rent Phase 8 tenant profile required',
    '500 yards available offer required',
    'Required 50% white money. 500 yards Phase 6 demand 4 cr',
  ];
  for (const text of cases) {
    const [row] = buildRows({
      is_property: true, listings: [{
        listing_excerpt: text, kind: 'REQUIREMENT', property_type: 'PLOT',
        vicinity: 'Phase 6', phase: 6, size: '500 yards', size_value: 500, size_unit: 'SQ_YD'
      }]
    }, ctx(text));
    assert.equal(row.listing_kind, 'OFFER', text);
  }
});

test('buyer-wanted inventory stays an offer, rent/purchase reqs stay requirements', () => {
  const buyers = buildRows({
    is_property: true, listings: [{
      listing_excerpt: 'Looking for serious buyers 500 yards Phase 6 demand 5 cr',
      kind: 'REQUIREMENT', property_type: 'PLOT', vicinity: 'Phase 6', phase: 6,
      size: '500 yards', size_value: 500, size_unit: 'SQ_YD'
    }]
  }, ctx('Looking for serious buyers 500 yards Phase 6 demand 5 cr'));
  assert.equal(buyers[0].listing_kind, 'OFFER');

  const rentReq = buildRows({
    is_property: true, listings: [{
      listing_excerpt: 'Looking to rent 500 yards bungalow in Phase 6',
      kind: 'OFFER', purpose: 'RENT', property_type: 'BUNGALOW', vicinity: 'Phase 6', phase: 6,
      size: '500 yards', size_value: 500, size_unit: 'SQ_YD'
    }]
  }, ctx('Looking to rent 500 yards bungalow in Phase 6'));
  assert.equal(rentReq[0].listing_kind, 'REQUIREMENT');

  const buyReq = buildRows({
    is_property: true, listings: [{
      listing_excerpt: 'Plot chahiye Phase 5 200 yards',
      kind: 'OFFER', purpose: 'SALE', property_type: 'PLOT', vicinity: 'Phase 5', phase: 5,
      size: '200 yards', size_value: 200, size_unit: 'SQ_YD'
    }]
  }, ctx('Plot chahiye Phase 5 200 yards'));
  assert.equal(buyReq[0].listing_kind, 'REQUIREMENT');
});

test('normalization calls OpenAI only', () => {
  assert.deepEqual(LLM_PROVIDERS, ['openai']);
});

test('extractMessage uses injected model and cleans the text it sends', async () => {
  let seen;
  const out = await extractMessage({ message: '*Demand:* 13.Crore', sender: 'a' }, {
    model: 'mock',
    callModel: async ({ user }) => { seen = user; return { is_property: false, listings: [] }; }
  });
  assert.match(seen, /Demand: 13 Crore/);
  assert.equal(out.extraction.is_property, false);
});

test('gemini schema matches the normalizer prompt', () => {
  const g = toGeminiSchema(EXTRACTION_SCHEMA);
  const l = g.properties.listings.items.properties;
  assert.equal(g.type, 'OBJECT');
  assert.equal(g.properties.is_property_listing_or_inquiry.type, 'BOOLEAN');
  assert.equal(l.price.type, 'STRING');
  assert.equal(l.price.nullable, true);
  assert.equal(l.price_value.type, 'NUMBER');
  assert.equal(l.vicinity.type, 'STRING');
  assert.equal(l.property_sub_type.type, 'STRING');
  assert.ok(l.size_unit.enum.includes('Marla'));
  assert.ok(!l.purpose.enum.includes(null));
  assert.equal(g.properties.listings.maxItems, '40');
  assert.ok(g.properties.category.enum.includes('SALES'));
  assert.equal(g.properties.phase.type, 'INTEGER');
  assert.equal(g.properties.phase.nullable, true);
  assert.equal(l.phase.type, 'INTEGER');
  assert.equal(l.phase.nullable, true);
});

test('extractMessage sends the normalizer prompt', async () => {
  let system;
  await extractMessage({ message: 'hello there friends', sender: 'a' }, {
    model: 'mock',
    callModel: async ({ system: prompt }) => {
      system = prompt;
      return { is_property_listing_or_inquiry: false, listings: [] };
    }
  });
  assert.match(system, /is_property_listing_or_inquiry/);
  assert.match(system, /Never BUY/);
  assert.match(system, /exactly one item/);
  assert.match(system, /one listings item for every offer/);
});

test('new prompt JSON is stored as a listing row', async () => {
  const text = '5 Marla house for sale in DHA Phase 6, 2.5 crore. Call 03001234567';
  const out = await extractMessage({ message: text, sender: 'a' }, {
    model: 'mock',
    callModel: async () => ({
      is_property_listing_or_inquiry: true,
      summary: 'House for sale in DHA Phase 6.',
      category: 'SALES',
      intent: 'Selling a 5 marla house',
      sentiment: 'NEUTRAL',
      purpose: 'SALE',
      property_type: 'HOUSE',
      property_sub_type: 'Single Storey',
      city: 'Karachi',
      area: 'DHA',
      vicinity: 'Phase 6',
      size: '5 Marla',
      size_value: 5,
      size_unit: 'Marla',
      price: '2.5 crore',
      price_value: 25000000,
      contact_number: '03001234567',
      listings: [{
        purpose: 'SALE',
        property_type: 'HOUSE',
        property_sub_type: 'Single Storey',
        city: 'Karachi',
        area: 'DHA',
        vicinity: 'Phase 6',
        size: '5 Marla',
        size_value: 5,
        size_unit: 'Marla',
        price: '2.5 crore',
        price_value: 25000000,
        contact_number: '03001234567',
        summary: '5 marla house for sale in DHA Phase 6.',
        listing_excerpt: '5 Marla house for sale in DHA Phase 6'
      }],
      entities: { products: [], dates_mentioned: [], action_items: [], names: ['Ali'] },
      language: 'en',
      confidence_score: 0.86
    })
  });
  assert.equal(out.extraction.is_property, true);
  const [row] = buildRows(out.extraction, ctx(text));
  assert.equal(row.is_property, true);
  assert.equal(row.property_type, 'HOUSE');
  assert.equal(row.property_sub_type, 'Single Storey');
  assert.equal(row.area, 'DHA');
  assert.equal(row.vicinity, 'Phase 6');
  assert.equal(row.phase, 6);
  assert.equal(row.size_unit, 'Marla');
  assert.equal(row.size_value, 5);
  assert.equal(row.size_sqft, 1125);
  assert.equal(row.price_value, 25000000);
  assert.equal(row.contact_number, '03001234567');
  assert.equal(row.category, 'SALES');
  assert.equal(row.intent, 'Selling a 5 marla house');
  assert.equal(row.confidence_score, 0.86);
  assert.deepEqual(JSON.parse(row.entities).names, ['Ali']);
});

test('50 messages are one call and each result keeps its message id', async () => {
  assert.equal(NORMALIZE_AI_BATCH, 50);
  const msgs = Array.from({ length: 50 }, (_, i) => ({
    id: 1000 + i,
    sender: 'agent',
    user_id: 4,
    message: i % 2 === 0
      ? `5 marla house for sale DHA Phase 6 id ${1000 + i}`
      : `Salam thanks id ${1000 + i} ok`
  }));
  let calls = 0;
  let seenUser = '';
  const out = await extractMessages(msgs, {
    model: 'mock',
    callModel: async ({ user, batch }) => {
      calls += 1;
      seenUser = user;
      assert.equal(batch, true);
      const ids = [...user.matchAll(/id=(\d+)/g)].map((m) => Number(m[1]));
      return {
        results: ids.map((id) => ({
          id,
          is_property_listing_or_inquiry: id % 2 === 0,
          summary: `msg ${id}`,
          category: 'SALES',
          intent: '',
          sentiment: 'NEUTRAL',
          listings: [],
          entities: { products: [], dates_mentioned: [], action_items: [], names: [] },
          language: 'en',
          confidence_score: 0.5
        }))
      };
    }
  });
  assert.equal(calls, 1);
  assert.match(seenUser, /id=1000/);
  assert.match(seenUser, /id=1049/);
  assert.equal(out.byId.size, 50);
  assert.equal(out.missing.length, 0);
  assert.equal(out.byId.get(1000).is_property, true);
  assert.equal(out.byId.get(1001).is_property, false);
  assert.equal(out.byId.get(1049).summary, 'msg 1049');
});

test('a batch reply that omits an id is missing and keeps the raw JSON', async () => {
  const out = await extractMessages([
    { id: 193065, message: '350 sq ft shop for sale in Bukhari Commercial lane 8' },
    { id: 193066, message: 'hello' }
  ], {
    model: 'mock',
    callModel: async () => ({
      __batch: true,
      responseText: '{"results":[{"id":193066,"summary":"hello"}]}',
      parsed: { results: [{ id: 193066, summary: 'hello', is_property_listing_or_inquiry: false, listings: [], language: 'en' }] }
    })
  });
  assert.deepEqual(out.missing, [193065]);
  assert.equal(out.byId.get(193066).summary, 'hello');
  assert.match(out.responseText, /193066/);
  assert.equal(out.parsed.results[0].id, 193066);
});

test('a batch result map keyed by id still matches', async () => {
  const out = await extractMessages([
    { id: 7, message: 'plot for sale in DHA phase 8' },
    { id: 8, message: 'flat for rent in Clifton' }
  ], {
    model: 'mock',
    callModel: async () => ({
      results: {
        7: { is_property_listing_or_inquiry: true, summary: 'plot', listings: [], language: 'en' },
        8: { is_property_listing_or_inquiry: true, summary: 'flat', listings: [], language: 'en' }
      }
    })
  });
  assert.equal(out.byId.get(7).summary, 'plot');
  assert.equal(out.byId.get(8).summary, 'flat');
  assert.deepEqual(out.missing, []);
});

test('a single model listing stays one card even when the message has several blocks', () => {
  const text = [
    '*Appartment for sale*',
    '3 bed Big Bukhari',
    'DHA Phase 6',
    '',
    '*Office for rent*',
    '2nd floor'
  ].join('\n');
  const rows = buildRows({
    is_property: true,
    listings: [{
      listing_excerpt: '3 bed Big Bukhari DHA Phase 6',
      summary: 'Apartment for sale in Bukhari',
      property_type: 'APARTMENT',
      purpose: 'SALE',
      area: 'Bukhari',
      phase: 6
    }]
  }, ctx(text));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].purpose, 'SALE');
  assert.equal(rows[0].area, 'Bukhari');
  assert.equal(rows[0].phase, 6);
});

test('one ad with a blank line stays one card', () => {
  const text = '*500 YARDS BUNGALOW FOR RENT*\n\nPHASE 6\nDEMAND 4.50 LAC';
  const rows = buildRows({
    is_property: true,
    listings: [{
      listing_excerpt: text,
      summary: '500 yard bungalow for rent in phase 6',
      property_type: 'BUNGALOW',
      purpose: 'RENT',
      phase: 6,
      price: '4.50 LAC',
      price_value: 450000
    }]
  }, ctx(text));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phase, 6);
  assert.equal(rows[0].price_value, 450000);
});

test('each listing OpenAI returns for one message is saved as its own card', async () => {
  const text = '*Bungalows Rent*\nPhase 6\n500 yards\n\n*Bungalows Sale*\nPhase 8\n500 yards';
  const listings = [
    {
      listing_excerpt: 'Phase 6 500 yards Rent 4.5 Lacs',
      summary: 'Bungalow for rent in phase 6',
      purpose: 'RENT',
      property_type: 'BUNGALOW',
      phase: 6,
      price: '4.5 Lacs',
      price_value: 450000
    },
    {
      listing_excerpt: 'Phase 8 500 yards Demand 23 Cr',
      summary: 'Bungalow for sale in phase 8',
      purpose: 'SALE',
      property_type: 'BUNGALOW',
      phase: 8,
      price: '23 Cr',
      price_value: 230000000
    }
  ];
  const out = await extractMessage({ id: 200513, message: text, sender: 'a' }, {
    model: 'mock',
    callModel: async () => ({
      is_property_listing_or_inquiry: true,
      language: 'en',
      listings
    })
  });
  assert.equal(out.extraction.listings.length, 2);
  const rows = buildRows(out.extraction, ctx(text));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].purpose, 'RENT');
  assert.equal(rows[0].phase, 6);
  assert.equal(rows[1].purpose, 'SALE');
  assert.equal(rows[1].phase, 8);
  assert.equal(new Set(rows.map((row) => row.content_fingerprint)).size, 2);
});

test('more than 15 listings in the model reply are all saved', async () => {
  const listings = [];
  for (let n = 1; n <= 16; n += 1) {
    listings.push({
      listing_excerpt: `Phase 6 Street ${n} ${100 + n} yards Demand ${n} Cr`,
      summary: `Bungalow ${n} for sale`,
      purpose: 'SALE',
      property_type: 'BUNGALOW',
      phase: 6,
      price: `${n} Cr`,
      price_value: n * 10000000
    });
  }
  const out = await extractMessage({ id: 9, message: 'broadcast', sender: 'a' }, {
    model: 'mock',
    callModel: async () => ({ is_property_listing_or_inquiry: true, listings, language: 'en' })
  });
  assert.equal(out.extraction.listings.length, 16);
  const rows = buildRows(out.extraction, ctx('broadcast'));
  assert.equal(rows.length, 16);
  assert.ok(rows.every((row) => row.purpose === 'SALE' && row.property_type === 'BUNGALOW'));
});
