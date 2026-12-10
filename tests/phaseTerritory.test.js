const test = require('node:test');
const assert = require('node:assert/strict');
const { assignTerritory, phasesContaining, pointInKey, applyKnownAreaPhase, isDhaKarachiPhaseListing, rememberPin, areaOnlyPhases } = require('../phaseTerritory');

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

test('a written phase beats the area ring', () => {
  const row = assignTerritory({ is_property: true, phase: 8, area: 'Rahat Commercial' });
  assert.deepEqual(row.phases, [8]);
  assert.equal(pointInKey(row.lng, row.lat, '8'), true);
  assert.equal(pointInKey(row.lng, row.lat, '6'), false);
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

test('phase 7 extension places sit in the extension ring and search as phase 7', () => {
  const tariq = assignTerritory({ is_property: true, phase: null, area: 'Tariq Commercial' });
  assert.deepEqual(tariq.phases, [7]);
  assert.equal(pointInKey(tariq.lng, tariq.lat, '7e'), true);
});
