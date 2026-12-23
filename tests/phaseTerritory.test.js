const test = require('node:test');
const assert = require('node:assert/strict');
const { assignTerritory, phasesContaining, pointInKey, applyKnownAreaPhase, phaseFromEarlierListings, isDhaKarachiPhaseListing, rememberPin, areaOnlyPhases } = require('../phaseTerritory');

test('a named commercial with no phase is pinned inside its ring', () => {
  const rahat = assignTerritory({ is_property: true, phase: null, area: 'Rahat Commercial' });
  assert.deepEqual(rahat.phases, [6]);
  assert.equal(pointInKey(rahat.lng, rahat.lat, '6'), true);
  assert.equal(phasesContaining(rahat.lng, rahat.lat).includes(5), false);

  const badar = assignTerritory({ is_property: true, phase: null, area: 'Bader Commercial' });
  assert.deepEqual(badar.phases, [5]);
  assert.equal(pointInKey(badar.lng, badar.lat, '5'), true);

  const tenth = assignTerritory({ is_property: true, phase: null, area: '10th Commercial Street' });
  assert.deepEqual(tenth.phases, [4]);
  assert.equal(pointInKey(tenth.lng, tenth.lat, '4'), true);
  const twelfth = assignTerritory({ is_property: true, phase: null, area: '12th Commercial Street' });
  assert.deepEqual(twelfth.phases, [2]);
});

test('a known place stays in its ring when the stored phase disagrees', () => {
  const row = assignTerritory({ is_property: true, phase: 8, area: 'Rahat Commercial' });
  assert.deepEqual(row.phases, [6]);
  assert.equal(pointInKey(row.lng, row.lat, '6'), true);
  assert.equal(pointInKey(row.lng, row.lat, '8'), false);
  const moved = { is_property: true, phase: 1, phase_max: 1, phase_marks: [1], area: 'Rahat Commercial', vicinity: 'Phase 1' };
  assert.equal(applyKnownAreaPhase(moved), true);
  assert.equal(moved.phase, 6);
  assert.deepEqual(moved.phase_marks, [6]);
});

test('a shared name with no phase is pinned in one ring', () => {
  const ittehad = assignTerritory({ is_property: true, phase: null, area: 'Ittehad' });
  assert.deepEqual(ittehad.phases, [6]);
  assert.equal(pointInKey(ittehad.lng, ittehad.lat, '6'), true);
  const khayaban = assignTerritory({ is_property: true, phase: null, area: 'Khayaban-e-Ittehad' });
  assert.deepEqual(khayaban.phases, [7]);
  assert.equal(pointInKey(khayaban.lng, khayaban.lat, '7'), true);
  const beach = { is_property: true, phase: 2, phase_max: 2, phase_marks: [2], area: 'AA Beachfront' };
  assert.equal(applyKnownAreaPhase(beach), true);
  assert.equal(beach.phase, 8);
  const pin = assignTerritory({ is_property: true, phase: null, area: 'AA Beachfront' });
  assert.deepEqual(pin.phases, [8]);
  assert.equal(pointInKey(pin.lng, pin.lat, '8'), true);
  const commercial = assignTerritory({ is_property: true, phase: null, area: 'Ittehad Commercial' });
  assert.deepEqual(commercial.phases, [6]);
  const seher = assignTerritory({ is_property: true, phase: null, area: 'Seher Commercial' });
  assert.deepEqual(seher.phases, [7]);
  assert.equal(pointInKey(seher.lng, seher.lat, '7'), true);
  const written = assignTerritory({ is_property: true, phase: null, area: 'Seher Commercial Phase 7' });
  assert.deepEqual(written.phases, [7]);
});

test('a street and a phone with no place or phase is not normalized', () => {
  const { messageHasPlaceOrPhase } = require('../phaseTerritory');
  const scrap = '*Plot For Sale*\n\nTariq st - 2a\nPlot #\nDemand\n\nM.ArbaZ\n0323-9206849';
  assert.equal(messageHasPlaceOrPhase(scrap), false);
  assert.equal(messageHasPlaceOrPhase('Plot for sale\nRahat Commercial\n500 yards'), true);
  assert.equal(messageHasPlaceOrPhase('DHA Phase 8\nPlot for sale'), true);
  assert.equal(messageHasPlaceOrPhase('Tariq Commercial\n200 sq yards'), true);
  assert.equal(messageHasPlaceOrPhase('Bahria precinct 10\nfor sale'), true);
});

test('scraps are not pinned', () => {
  assert.deepEqual(assignTerritory({ is_property: true, area: 'DHA' }).phases, []);
  assert.deepEqual(assignTerritory({ is_property: true, area: 'Main road' }).phases, []);
  assert.deepEqual(assignTerritory({ is_property: true, area: 'P10B' }).phases, []);
  assert.deepEqual(assignTerritory({ is_property: true, area: 'St65' }).phases, []);
});

test('murtaza lane is phase 8 even when a stored phase or a nearby landmark says otherwise', () => {
  const lane = assignTerritory({ is_property: true, phase: 5, area: 'Murtaza Lane 3' });
  assert.deepEqual(lane.phases, [8]);
  assert.equal(pointInKey(lane.lng, lane.lat, '8'), true);
  const near = assignTerritory({ is_property: true, phase: null, vicinity: 'Murtaza Lane 2, Near to Shaheen' });
  assert.deepEqual(near.phases, [8]);
  const written = assignTerritory({ is_property: true, phase: 6, area: 'Murtaza Commercial', vicinity: 'Phase 6' });
  assert.deepEqual(written.phases, [8]);
});

test('DHA City, Bahria Town, and Clifton blocks do not take a Defence phase', () => {
  const market = { is_property: true, phase: 2, phase_max: 2, phase_marks: [2], area: 'DHA City Karachi', vicinity: 'DHA Phase 1 B Market' };
  assert.equal(applyKnownAreaPhase(market), true);
  assert.equal(market.phase, null);
  assert.equal(isDhaKarachiPhaseListing(market), false);

  const villa = { is_property: true, phase: 7, phase_marks: [7], area: 'Bahria Town Karachi', vicinity: 'Iqbal Villa, Ali Block' };
  assert.equal(applyKnownAreaPhase(villa), true);
  assert.equal(villa.phase, null);

  const block = { is_property: true, phase: 4, area: 'Clifton Block 5', vicinity: '' };
  assert.equal(applyKnownAreaPhase(block), true);
  assert.equal(block.phase, null);

  const sahil = { is_property: true, phase: null, area: 'Sahil st, Clifton, DHA', vicinity: '' };
  assert.equal(applyKnownAreaPhase(sahil), true);
  assert.equal(sahil.phase, 8);
  assert.equal(isDhaKarachiPhaseListing(sahil), true);

  const street = { is_property: true, phase: 7, area: 'Khayaban-e-Bahria', vicinity: 'DHA Phase 7' };
  assert.equal(isDhaKarachiPhaseListing(street), true);
  assert.equal(applyKnownAreaPhase(street), false);
  assert.equal(street.phase, 7);
});

test('a place with one older phase copies that phase', async () => {
  const db = {
    query: async () => ({ rows: [{ phase: 6, n: 9 }, { phase: 8, n: 1 }] })
  };
  const row = { is_property: true, phase: null, area: 'Beach Street', whatsapp_message_id: 5 };
  assert.equal(await phaseFromEarlierListings(db, row), true);
  assert.equal(row.phase, 6);
  assert.deepEqual(row.phase_marks, [6]);
});

test('a split older vote does not assign a phase', async () => {
  const db = {
    query: async () => ({ rows: [{ phase: 6, n: 5 }, { phase: 8, n: 4 }] })
  };
  const row = { is_property: true, phase: null, area: 'Beach Street', whatsapp_message_id: 5 };
  assert.equal(await phaseFromEarlierListings(db, row), false);
  assert.equal(row.phase, null);
});

test('a card that names two phases and a bare Gulshan block leave the phase search', () => {
  const mixed = {
    is_property: true,
    phase: 6,
    area: null,
    vicinity: 'Zulfiqar Street 5, Khalid Commercial, Main Ittehad, Al Murtaza, DHA Phase 8'
  };
  assert.equal(applyKnownAreaPhase(mixed), true);
  assert.equal(mixed.phase, null);
  const expo = { is_property: true, phase: 8, area: 'Gulshan', vicinity: 'Nearby Expo Center' };
  assert.equal(applyKnownAreaPhase(expo), true);
  assert.equal(expo.phase, null);
});

test('PECHS, Bahria Heights, and DHA VIII stay in their own places', () => {
  const pechs = { is_property: true, phase: 5, area: 'PECHS', vicinity: 'Block 2' };
  assert.equal(applyKnownAreaPhase(pechs), true);
  assert.equal(pechs.phase, null);
  const heights = { is_property: true, phase: 1, area: 'P8 Plot', vicinity: 'Near Bahria Heights' };
  assert.equal(applyKnownAreaPhase(heights), true);
  assert.equal(heights.phase, null);
  const eight = { is_property: true, phase: 7, area: 'DHA VIII', vicinity: null };
  assert.equal(applyKnownAreaPhase(eight), true);
  assert.equal(eight.phase, 8);
});

test('Khalid Commercial is phase 7 and Gulshan-e-Iqbal is not a DHA phase', () => {
  const commercial = { is_property: true, phase: 8, phase_max: 8, phase_marks: [8], area: 'Khalid Commercial', vicinity: 'Phase 7 Extension' };
  assert.equal(applyKnownAreaPhase(commercial), true);
  assert.equal(commercial.phase, 7);
  assert.equal(areaOnlyPhases(commercial)[0], 7);

  const gulshan = { is_property: true, phase: 8, phase_marks: [8], area: 'Gulshan-e-Iqbal', vicinity: 'Blk 60ft road' };
  assert.equal(applyKnownAreaPhase(gulshan), true);
  assert.equal(gulshan.phase, null);
  assert.equal(areaOnlyPhases({ area: 'Gulshan-e-Iqbal' }).length, 0);
});

test('a misspelled or unnamed place keeps its own phase, and a Bahria project is not a DHA phase', () => {
  const ethad = { is_property: true, phase: 2, phase_marks: [2], area: 'Ethad', place_tags: ['Phase 2'], listing_excerpt: 'ETHAD 300 YARDS' };
  assert.equal(applyKnownAreaPhase(ethad), true);
  assert.equal(ethad.phase, 6);
  const rizwan = { is_property: true, phase: 2, phase_marks: [2], area: 'Khy Rizwan', place_tags: ['Phase 2'], listing_excerpt: 'Bungalow at Khy Rizwan' };
  assert.equal(applyKnownAreaPhase(rizwan), true);
  assert.equal(rizwan.phase, 7);
  const hills = { is_property: true, phase: 6, phase_marks: [6], area: 'Bahria Hills', listing_excerpt: '500 YARDS CORNER' };
  assert.equal(applyKnownAreaPhase(hills), true);
  assert.equal(hills.phase, null);
  const road = { is_property: true, phase: 6, phase_marks: [6], area: 'Main Khayaban-e-Shaheen', listing_excerpt: 'DHA PHASE 8 MAIN SHAHEEN' };
  assert.equal(applyKnownAreaPhase(road), true);
  assert.equal(road.phase, 8);
  const main = { is_property: true, phase: 6, area: 'DHA', vicinity: 'Main Shaheen', listing_excerpt: 'DHA PHASE VIII MAIN SHAHEEN' };
  assert.equal(applyKnownAreaPhase(main), true);
  assert.equal(main.phase, 8);
  const commercial = { is_property: true, phase: 8, area: 'Shaheen Commercial', listing_excerpt: 'Main Shaheen comm 100 yards' };
  assert.equal(applyKnownAreaPhase(commercial), true);
  assert.equal(commercial.phase, 6);
});

test('phase 7 extension places sit in the extension ring and search as phase 7', () => {
  const tariq = assignTerritory({ is_property: true, phase: null, area: 'Tariq Commercial' });
  assert.deepEqual(tariq.phases, [7]);
  assert.equal(pointInKey(tariq.lng, tariq.lat, '7e'), true);
});

test('a known commercial uses its polygon, and a bare phase or Ittehad road keeps the written phase', () => {
  const ittehad = { is_property: true, phase: 6, area: 'DHA Phase 7', vicinity: 'Main Ittehad opposite Bilal Masjid' };
  assert.equal(applyKnownAreaPhase(ittehad), true);
  assert.equal(ittehad.phase, 7);
  const shahbaz = { is_property: true, phase: 7, phase_max: 7, phase_marks: [7], area: 'Phase 7', vicinity: 'Main Shahbaz' };
  assert.equal(applyKnownAreaPhase(shahbaz), true);
  assert.equal(shahbaz.phase, 6);
  const saba = { is_property: true, phase: 8, phase_max: 8, phase_marks: [8], area: 'DHA Phase VIII', vicinity: 'Saba Avenue' };
  assert.equal(applyKnownAreaPhase(saba), true);
  assert.equal(saba.phase, 5);
  const five = { is_property: true, phase: 6, area: 'Phase 5', vicinity: '' };
  assert.equal(applyKnownAreaPhase(five), true);
  assert.equal(five.phase, 5);
  const street = { is_property: true, phase: 2, phase_max: 2, phase_marks: [2], area: '21st commercial street', vicinity: 'Phase 2 Extension' };
  assert.equal(applyKnownAreaPhase(street), false);
  assert.equal(street.phase, 2);
  const lahore = { is_property: true, phase: 6, phase_marks: [6], area: 'DHA Lahore Phase 6' };
  assert.equal(applyKnownAreaPhase(lahore), true);
  assert.equal(lahore.phase, null);
});

test('peninsula spellings, beach avenue, towers, and city sectors get their own place', () => {
  const panasula = { is_property: true, phase: null, phase_marks: [6], area: 'Panasula', listing_excerpt: '100 yds commercial any lane panasula' };
  assert.equal(applyKnownAreaPhase(panasula), true);
  assert.equal(panasula.phase, 8);
  const beach = { is_property: true, phase: 5, area: 'Usman', listing_excerpt: '100 yard plot usman Near beech avenue' };
  assert.equal(applyKnownAreaPhase(beach), true);
  assert.equal(beach.phase, 8);
  const tower = { is_property: true, phase: 5, area: 'Tower 16', vicinity: 'Tower 17 facing' };
  assert.equal(applyKnownAreaPhase(tower), true);
  assert.equal(tower.phase, null);
  const sector = { is_property: true, phase: 5, area: 'SECTOR 7C' };
  assert.equal(applyKnownAreaPhase(sector), true);
  assert.equal(sector.phase, null);
});

test('the listing commercial wins over a footer address, a road, and a boundary landmark', () => {
  const muslim = {
    is_property: true,
    phase: 2,
    phase_max: 2,
    phase_marks: [2],
    area: 'DHA Phase 2',
    vicinity: 'Muslim Commercial, Main Khayaban-e-Ittehad, Near Clock Tower',
    location_text: 'Muslim Commercial',
    street_text: 'Main Khayaban-e-Ittehad',
    listing_excerpt: 'Shop 432 Sqft, Muslim Commercial-Main Khy-Ittehad,Near Clock Tower',
    place_tags: ['DHA Phase 6', 'Muslim Commercial', 'Phase 2']
  };
  assert.equal(applyKnownAreaPhase(muslim), true);
  assert.equal(muslim.phase, 6);
  assert.equal(muslim.area, 'Muslim Commercial');
  assert.equal(muslim.place_tags.includes('Phase 2'), false);

  const tariq = {
    is_property: true,
    phase: 2,
    phase_max: 2,
    phase_marks: [2],
    area: 'Tariq Commercial',
    vicinity: 'A Market, Phase 2, 2nd Street',
    location_text: 'Tariq Commercial',
    listing_excerpt: 'Plot For Sale Tariq Commercial 100 yards 2nd Street',
    place_tags: ['Tariq Commercial', 'A Market', 'Phase 2']
  };
  assert.equal(applyKnownAreaPhase(tariq), true);
  assert.equal(tariq.phase, 7);
  assert.equal(tariq.vicinity, '2nd Street');
  assert.deepEqual(tariq.place_tags, ['Tariq Commercial']);

  const saba = {
    is_property: true,
    phase: 8,
    phase_max: 8,
    phase_marks: [8],
    area: 'Main Saba Avenue, DHA Phase VIII',
    vicinity: 'Btw Tipu & Khyber',
    listing_excerpt: 'Main Saba Avenue DHA Phase VIII Btw Tipu & Khyber'
  };
  assert.equal(applyKnownAreaPhase(saba), true);
  assert.equal(saba.phase, 5);

  const requirement = {
    is_property: true,
    phase: 5,
    phase_max: 5,
    phase_marks: [5],
    area: 'DHA',
    vicinity: 'Khayaban-e-Qasim, Khayaban-e-Roomi, Khayaban-e-Iqbal, Khayaban-e-Ghalib, Before Saba Avenue',
    listing_excerpt: 'REQUIRED 500SQYARD DHA PHASE 8 KHYABAN E QASIM. KHYABAN E ROOMI. KHYABAN E IQBAL. KHYABAN E GLAIB BEFOR SABA AVENUE'
  };
  assert.equal(applyKnownAreaPhase(requirement), true);
  assert.equal(requirement.phase, 8);

  const corner = {
    is_property: true,
    phase: 4,
    phase_max: 4,
    phase_marks: [4],
    area: 'Defence',
    vicinity: 'Phase 4, Badar Corner, Rahat Street 5',
    location_text: 'Badar Corner',
    street_text: 'Rahat Street 5',
    listing_excerpt: '5th street badar corner 90x100 old house'
  };
  assert.equal(applyKnownAreaPhase(corner), false);
  assert.equal(corner.phase, 4);

  const spelled = { is_property: true, phase: null, area: 'Almurtaza Commercial Lane 2' };
  assert.equal(applyKnownAreaPhase(spelled), true);
  assert.equal(spelled.phase, 8);
});

test('khadda, stadium commercial, and dalton are one phase 5 place', () => {
  for (const area of ['Khadda Market', 'Khada Market', 'Stadium Commercial', 'Stadium Comm', 'Delton', 'Dalton Commercial', 'Deltons Commercial', 'Daltons Commercial']) {
    assert.deepEqual(areaOnlyPhases({ is_property: true, area }), [5]);
  }
  assert.deepEqual(areaOnlyPhases({ is_property: true, area: 'Stadium' }), [5]);
});
