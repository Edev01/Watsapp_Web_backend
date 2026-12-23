const test = require('node:test');
const assert = require('node:assert/strict');
const { interpretDhaSearch, areaSearchTarget, phaseSearchKeeps, parseScrapedMessageId, areaQueryKeeps, parseSmartLocationQuery } = require('../smartLocationSearch');
const { rememberPin, areaOnlyPhases } = require('../phaseTerritory');
const { collectPhaseAreaNames, isPhaseAreaLabel, isPhaseAreaChip, phasePlaceCandidates, labelsFromConfirmed, searchTermsFromConfirmed, tagsFromGooglePlaces, specificAreaTerms, areaSpellingTerms, choosePlacesArea, chipBelongsToPhase } = require('../ai/googlePhaseMap');

test('bare dha is every DHA listing, not a phase', () => {
  assert.equal(interpretDhaSearch('dha').kind, 'dha-all');
  assert.equal(interpretDhaSearch('Defence').kind, 'dha-all');
  assert.equal(interpretDhaSearch('dha karachi').kind, 'dha-all');
  assert.equal(interpretDhaSearch('dha bukhari').kind, 'area');
});

test('an area search does not pull a different phase or the khayaban twin', () => {
  const khayaban = { is_property: true, phase: 8, area: 'Khayaban-e-Khalid', vicinity: 'Phase 8' };
  const commercial = { is_property: true, phase: 7, area: 'Khalid Commercial', vicinity: 'Phase 7 Extension' };
  assert.equal(areaQueryKeeps(commercial, 'Khalid Commercial'), true);
  assert.equal(areaQueryKeeps(khayaban, 'Khalid Commercial'), false);
  assert.equal(areaQueryKeeps(commercial, 'Khayaban-e-Khalid'), false);
  assert.equal(areaQueryKeeps({ is_property: true, phase: 5, area: 'PECHS', vicinity: 'Block 2' }, 'phase 5'), false);
});

test('Khalid Commercial stays in phase 7 and Gulshan-e-Iqbal stays out of phase 8', () => {
  const commercial = { is_property: true, phase: 8, area: 'Khalid Commercial', vicinity: 'Phase 7 Extension' };
  assert.equal(phaseSearchKeeps(commercial, 8, []), false);
  assert.equal(phaseSearchKeeps(commercial, 7, []), true);
  const gulshan = { is_property: true, phase: 8, area: 'Gulshan-e-Iqbal', vicinity: 'Blk 60ft road' };
  assert.equal(phaseSearchKeeps(gulshan, 8, []), false);
  assert.equal(chipBelongsToPhase('Khalid Commercial', 7), true);
  assert.equal(chipBelongsToPhase('Khalid Commercial', 8), false);
  assert.equal(chipBelongsToPhase('Gulshan-e-Iqbal', 8), false);
});

test('dha phase 6 stays phase 6 and is not split', () => {
  const six = interpretDhaSearch('dha phase 6');
  assert.equal(six.kind, 'phase');
  assert.equal(six.phaseNumber, 6);
  const five = interpretDhaSearch('DHA Phase 5');
  assert.equal(five.kind, 'phase');
  assert.equal(five.phaseNumber, 5);
  assert.equal(interpretDhaSearch('phase vi').phaseNumber, 6);
  assert.equal(interpretDhaSearch('phase 6 bukhari').kind, 'phase');
});

test('dha plus an area searches that area only', () => {
  const bukhari = interpretDhaSearch('dha bukhari');
  assert.equal(bukhari.kind, 'area');
  assert.equal(bukhari.area, 'bukhari');
  const rahat = interpretDhaSearch('defence rahat commercial');
  assert.equal(rahat.kind, 'area');
  assert.equal(rahat.area, 'rahat commercial');
});

test('dha city stays one place name', () => {
  const city = interpretDhaSearch('dha city');
  assert.equal(city.kind, 'phrase');
  assert.equal(city.area, 'dha city');
  assert.equal(interpretDhaSearch('dck').kind, 'phrase');
  assert.equal(interpretDhaSearch('dck').area, 'dha city');
});

test('defence view and clifton are not DHA phase searches', () => {
  assert.equal(interpretDhaSearch('defence view').kind, 'other');
  assert.equal(interpretDhaSearch('Clifton Block 5').kind, 'other');
  assert.equal(interpretDhaSearch('sector 5').kind, 'other');
});

test('a phase range stays on its saved phase, and a resolved phase is the only one', () => {
  const row = { phase: 5, phase_max: 7, area: 'DHA', vicinity: 'Phase 5 to 7' };
  assert.equal(phaseSearchKeeps(row, 5, []), true);
  assert.equal(phaseSearchKeeps(row, 6, []), true);
  assert.equal(phaseSearchKeeps(row, 7, []), true);
  assert.equal(phaseSearchKeeps(row, 8, []), false);
  const resolved = { phase: 6, phase_max: 6, area: 'DHA', vicinity: 'Phase 5 to 7', phase_marks: [6] };
  assert.equal(phaseSearchKeeps(resolved, 6, []), true);
  assert.equal(phaseSearchKeeps(resolved, 5, []), true);
  assert.equal(phaseSearchKeeps(resolved, 7, []), true);
  const named = { phase: 6, phase_max: 6, area: 'DHA', vicinity: 'Phase 6, Phase 7', phase_marks: [6] };
  assert.equal(phaseSearchKeeps(named, 6, []), true);
  assert.equal(phaseSearchKeeps(named, 7, []), true);
});

test('clifton and defence view stay out of a DHA phase search', () => {
  assert.equal(phaseSearchKeeps({ area: 'Clifton', vicinity: 'Block 5', phase: null }, 5, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Defence View', vicinity: 'Phase 2', phase: 2 }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA Phase 8, Clifton', vicinity: '', phase: 8 }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'DHA Phase 8, Clifton', vicinity: '', phase: 8 }, 5, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Khayaban-e-Bahria', vicinity: 'DHA Phase 7', phase: 7 }, 7, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Bahria Town Karachi', vicinity: 'Precinct 2', phase: 7 }, 7, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA City Karachi', vicinity: 'B Market', phase: 2 }, 2, []), false);
});

test('phase area labels drop scraps and keep Phase 6 places', () => {
  assert.equal(isPhaseAreaLabel('off Faisal'), false);
  assert.equal(isPhaseAreaLabel('phase vi'), false);
  assert.equal(isPhaseAreaLabel('D.H.A Phase 6'), false);
  assert.equal(isPhaseAreaLabel('Rahat Commercial'), true);
  const phase5 = phasePlaceCandidates(5);
  assert.ok(phase5.some((name) => /saba commercial/i.test(name)));
  const phase2 = phasePlaceCandidates(2);
  assert.ok(phase2.some((name) => /a market/i.test(name)));
  const candidates = phasePlaceCandidates(6);
  assert.ok(candidates.some((name) => /bukhari commercial/i.test(name)));
  assert.ok(candidates.some((name) => /ittehad/i.test(name)));
  assert.equal(candidates.some((name) => /^phase 6$/i.test(name)), false);
  const labels = labelsFromConfirmed(['rahat', 'Rahat Commercial', 'khayaban-e-bukhari', 'bukhari']);
  assert.ok(labels.includes('Rahat Commercial'));
  assert.ok(labels.some((name) => /bukhari/i.test(name)));
});

test('defence area spellings collapse seher sehar and sahar', () => {
  const terms = areaSpellingTerms('Sehar Commercial Area', 'seher commercial');
  assert.ok(terms.includes('sehar commercial'));
  assert.ok(terms.includes('seher commercial'));
  assert.ok(terms.includes('sahar commercial'));
  const fromSahar = areaSpellingTerms('Sahar commercial', 'sahar commercial');
  assert.ok(fromSahar.includes('seher commercial'));
  assert.ok(fromSahar.includes('sehar commercial'));
  assert.equal(terms.includes('commercial'), false);
});

test('seher commercial prefers Seher Commercial Area over a Bukhari pin', () => {
  const chosen = choosePlacesArea([
    {
      name: 'sehar commercial',
      formatted_address: 'sehar commercial, D.H.A Phase 6 Bukhari Commercial Area Phase 6 Defence Housing Authority, Karachi, 75500'
    },
    {
      name: 'Seher Commercial Area',
      formatted_address: 'D.H.A. Phase 7 Seher Commercial Area Phase 7 Defence Housing Authority, Karachi, 75500'
    }
  ], 'seher commercial');
  assert.equal(chosen.name, 'Seher Commercial Area');
  const sahar = choosePlacesArea([
    {
      name: 'Sahar commercial',
      formatted_address: 'Sahar commercial, Plot 18 Ln 4, Defence Phase 7 Seher Commercial Area Phase 7 Defence Housing Authority, Karachi, 75500'
    }
  ], 'sahar commercial');
  assert.equal(sahar.name, 'Seher Commercial Area');
});

test('murtaza lane stays in phase 8 when the stored phase is 5', () => {
  const stored = { phase: 5, phase_marks: [5], area: 'Murtaza Lane 3', vicinity: '' };
  assert.equal(phaseSearchKeeps(stored, 5, ['Badar Commercial']), false);
  assert.equal(phaseSearchKeeps(stored, 8, ['Badar Commercial']), false);
  const written = { phase: 6, area: 'Murtaza Commercial', vicinity: 'Phase 6' };
  assert.equal(phaseSearchKeeps(written, 6, []), true);
  assert.equal(phaseSearchKeeps(written, 8, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Murtaza Commercial', vicinity: '' }, 8, []), true);
  const near = { phase: null, phase_marks: [2], vicinity: 'Murtaza Lane 2, Near to Shaheen' };
  assert.equal(phaseSearchKeeps(near, 2, []), false);
  assert.equal(phaseSearchKeeps(near, 5, []), false);
  assert.equal(phaseSearchKeeps(near, 8, []), false);
  const both = { phase: 6, vicinity: 'Bukhari Commercial, Murtaza Commercial' };
  assert.equal(phaseSearchKeeps(both, 8, []), true);
  assert.equal(phaseSearchKeeps(both, 6, []), true);
});

test('phase 5 search drops a card whose place line says phase 8', () => {
  const phase8 = {
    phase: 5,
    area: 'Al-Murtaza Commercial',
    vicinity: 'Phase 8',
    summary: 'DHA Phase 5 Badar Commercial'
  };
  assert.equal(phaseSearchKeeps(phase8, 5, ['Badar Commercial', 'Hilal']), true);
  assert.equal(phaseSearchKeeps(phase8, 8, []), true);
  const writtenOnly = {
    phase: null,
    area: 'Al-Murtaza Commercial',
    vicinity: 'Phase 8',
    summary: 'phase 5'
  };
  assert.equal(phaseSearchKeeps(writtenOnly, 5, ['Badar Commercial']), true);
  const phase5 = {
    phase: null,
    area: 'Badar Commercial',
    vicinity: 'Phase 5'
  };
  assert.equal(phaseSearchKeeps(phase5, 5, ['Badar Commercial']), true);
  const areaOnly = {
    phase: null,
    area: 'Badar Commercial',
    vicinity: ''
  };
  assert.equal(phaseSearchKeeps(areaOnly, 5, ['Badar Commercial']), true);
  assert.equal(phaseSearchKeeps(areaOnly, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Rahat Commercial', vicinity: '' }, 2, ['Rahat Commercial']), false);
});

test('Google phase areas keep commercials in that phase', () => {
  const names = collectPhaseAreaNames([
    {
      name: 'Bukhari Commercial Area',
      formatted_address: 'Bukhari Commercial Area, DHA Phase 6, Karachi, Pakistan',
      types: ['neighborhood', 'political']
    },
    {
      name: 'Pizza Hut',
      formatted_address: 'Bukhari Commercial, DHA Phase 6, Karachi',
      types: ['restaurant', 'food']
    },
    {
      name: 'Nishat Commercial',
      formatted_address: 'Nishat Commercial, DHA Phase 5, Karachi',
      types: ['neighborhood']
    },
    {
      name: 'DHA Phase 6',
      formatted_address: 'DHA Phase 6, Karachi, Pakistan',
      types: ['sublocality', 'political']
    }
  ], 6);
  assert.ok(names.includes('Bukhari Commercial Area'));
  assert.equal(names.includes('Pizza Hut'), false);
  assert.equal(names.includes('Nishat Commercial'), false);
  assert.equal(names.includes('DHA Phase 6'), false);
});

test('phase chips keep Google areas and drop ad scraps', () => {
  assert.equal(isPhaseAreaChip('Tauheed Commercial Area'), true);
  assert.equal(isPhaseAreaChip('Badar Commercial'), true);
  assert.equal(isPhaseAreaChip('Khayaban-e-Shamsheer'), true);
  assert.equal(isPhaseAreaChip('Khadda Market'), true);
  assert.equal(isPhaseAreaChip('4 WEEKS PAYMENT TIME'), false);
  assert.equal(isPhaseAreaChip('Lane 4'), false);
  assert.equal(isPhaseAreaChip('B Street'), false);
  assert.equal(isPhaseAreaChip('Sector 9 C'), false);
  assert.equal(isPhaseAreaChip('Florida Homes'), false);
  const terms = searchTermsFromConfirmed(['Khadda Market', 'Saba Commercial', 'Badar Commercial']);
  assert.equal(terms.some((name) => name.toLowerCase() === 'market'), false);
  assert.equal(terms.some((name) => name.toLowerCase() === 'saba'), false);
  assert.ok(terms.some((name) => /badar/i.test(name)));
  const labels = labelsFromConfirmed(['4 WEEKS PAYMENT TIME', 'Lane 4', 'Tauheed Commercial Area', 'tauheed']);
  assert.ok(labels.some((name) => /tauheed commercial/i.test(name)));
  assert.equal(labels.some((name) => /payment|lane 4/i.test(name)), false);
});

test('google phase locations are the place tags, not shops or other phases', () => {
  const labels = tagsFromGooglePlaces([
    {
      name: 'Saba Commercial Area',
      formatted_address: 'Beach Ave E, DHA Phase 5 Saba Commercial Area Defence V Defence Housing Authority, Karachi',
      types: ['establishment']
    },
    {
      name: 'Kfc Badar Commercial Area',
      formatted_address: '26th Street, Badar Commercial Area Defence V Defence Housing Authority, Karachi',
      types: ['restaurant']
    },
    {
      name: 'Shahbaz Commercial',
      formatted_address: 'D.H.A Phase 6 Shahbaz Commercial Area Phase 6 Defence Housing Authority, Karachi',
      types: ['establishment']
    },
    {
      name: 'Khadda Market',
      formatted_address: 'Stadium Lane 3, DHA Phase 5 Stadium Commercial Area Defence V, Karachi',
      types: ['establishment']
    },
    {
      name: 'Hot N Spicy Khadda Market',
      formatted_address: 'Housing Badar Commercial Area, DHA Phase 5 Defence V, Karachi',
      types: ['restaurant']
    },
    {
      name: 'Tauheed Commercial Area',
      formatted_address: 'DHA Phase 5 Tauheed Commercial Area Defence V, Karachi',
      types: ['sublocality']
    },
    {
      name: 'Touheed commercial area',
      formatted_address: '28th Commercial St, DHA Phase 5 Tauheed Commercial Area Defence V, Karachi',
      types: ['bakery']
    },
    {
      name: 'Commercial Area',
      formatted_address: 'Sector 5 Gulshan e Habib, Karachi',
      types: ['shopping_mall']
    }
  ], 5);
  assert.ok(labels.includes('Saba Commercial Area'));
  assert.ok(labels.includes('Badar Commercial Area'));
  assert.ok(labels.includes('Stadium Commercial Area'));
  assert.ok(labels.includes('Khadda Market'));
  assert.ok(labels.some((name) => /tauheed commercial area/i.test(name)));
  assert.equal(labels.some((name) => /shahbaz|kfc|gulshan|hot n spicy|housing badar/i.test(name)), false);
  const phase6 = tagsFromGooglePlaces([
    {
      name: 'Rahat Commercial',
      formatted_address: 'Khayaban e Rahat, DHA Phase 6, Karachi',
      types: ['neighborhood']
    }
  ], 6);
  assert.ok(phase6.some((name) => /rahat commercial/i.test(name)));
  assert.ok(phase6.some((name) => /khayaban e rahat/i.test(name)));
});

test('phase 5 search drops other societies and unnamed scraps', () => {
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Clifton', vicinity: 'DHA' }, 5, ['Badar Commercial']), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Clifton Block 5', vicinity: '' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'DHA City Karachi' }, 5, ['Badar Commercial']), false);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Bahria Town', vicinity: '' }, 5, ['market', 'bahria']), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Florida Homes', vicinity: '' }, 5, ['Badar Commercial']), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Zamzama Commercial', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ phase: 7, area: 'Sector 14B', vicinity: 'Phase 7' }, 7, []), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Emaar Oceanfront', vicinity: '' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ phase: 8, area: 'Emaar Oceanfront', vicinity: '' }, 8, []), true);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Rahat Commercial' }, 'Bukhari Commercial'), false);
  assert.equal(areaQueryKeeps({ phase: 5, area: 'Khadda Market' }, 'Dalton Commercial'), true);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Rahat Commercial', vicinity: '' }, 6, ['Bukhari Commercial Area']), true);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'DHA', vicinity: 'Phase 5' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Badar Commercial', vicinity: '' }, 5, ['Badar Commercial']), true);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Rahat Commercial', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Rahat Commercial', vicinity: '' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ phase: 8, area: 'Rahat Commercial', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ phase: 8, area: 'Rahat Commercial', vicinity: '' }, 8, []), false);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Ittehad', vicinity: '' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Ittehad', vicinity: '' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Ittehad Commercial', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Khayaban-e-Ittehad', vicinity: '' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Khayaban-e-Ittehad', vicinity: '' }, 7, []), false);
  assert.equal(phaseSearchKeeps({ phase: 2, area: 'Khayaban-e-Ittehad', vicinity: '' }, 2, []), false);
  rememberPin('aa beachfront', 67.06647, 24.78668, [8]);
  assert.deepEqual(areaOnlyPhases({ area: 'AA Beachfront', phase: 2 }), [8]);
  assert.equal(phaseSearchKeeps({ area: 'AA Beachfront', phase: 2 }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'AA Beachfront', phase: 8 }, 8, []), false);
  assert.equal(phaseSearchKeeps({ area: 'AA Beachfront', phase: 8, listing_excerpt: 'DHA Phase 8' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'DHA', vicinity: '' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Rahat Commercial', vicinity: '' }, 2, ['Rahat Commercial', 'Bukhari']), false);
});

test('a phase chip stays only when the place belongs to that phase', () => {
  assert.equal(chipBelongsToPhase('Rahat Commercial', 2), false);
  assert.equal(chipBelongsToPhase('Rahat Commercial', 6), true);
  assert.equal(chipBelongsToPhase('10 Commercial Street', 2), false);
  assert.equal(chipBelongsToPhase('10 Commercial Street', 4), true);
  assert.equal(chipBelongsToPhase('22nd Commercial Street', 2), false);
  assert.equal(chipBelongsToPhase('22nd Commercial Street', 6), true);
  assert.equal(chipBelongsToPhase('A Market', 2), true);
  assert.equal(chipBelongsToPhase('Bader Commercial', 5), true);
  assert.equal(chipBelongsToPhase('Tuheed Commercial', 2), false);
  assert.equal(chipBelongsToPhase('Ittehad Commercial', 6), true);
  assert.equal(chipBelongsToPhase('Khayaban-e-Ittehad', 2), false);
  assert.equal(chipBelongsToPhase('Khayaban-e-Ittehad', 7), true);
  assert.equal(chipBelongsToPhase('Sehar Commercial Phase 7', 7), true);
  assert.equal(chipBelongsToPhase('Seher Commercial; Phase 4; Phase 2', 4), false);
  assert.equal(chipBelongsToPhase('Phase 2 Commercial', 2), true);
  assert.equal(chipBelongsToPhase('Commercial 3', 2), false);
  assert.equal(chipBelongsToPhase('D Cutting', 8), true);
  assert.equal(chipBelongsToPhase('Zamzama Commercial', 5), false);
});

test('a named place does not keep the neighboring commercial', () => {
  const tauheed = specificAreaTerms('Tauheed Commercial', [
    'Badar Commercial',
    'Tauheed Commercial Area',
    'Bukhari Commercial',
    'Toheed Commercial'
  ]);
  assert.ok(tauheed.areas.some((name) => /tauheed|toheed/i.test(name)));
  assert.equal(tauheed.areas.some((name) => /badar|bukhari/i.test(name)), false);
  assert.equal(tauheed.labels.some((name) => /badar|bukhari/i.test(name)), false);

  const bahria = specificAreaTerms('Bahria Town Karachi', ['Bukhari Commercial', 'Tauheed Commercial']);
  assert.ok(bahria.tokens.includes('bahria'));
  assert.equal(bahria.areas.some((name) => /bukhari|tauheed/i.test(name)), false);

  const city = specificAreaTerms('DHA City Karachi', ['Tauheed Commercial Area', 'Sector 9']);
  assert.ok(city.tokens.includes('dha city'));
  assert.equal(city.areas.some((name) => /tauheed|sector 9/i.test(name)), false);
});

test('written phase, peninsula, towers, and city sectors stay in their own search', () => {
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'DHA Phase 7', vicinity: 'Main Ittehad opposite Bilal Masjid' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'DHA Phase 7', vicinity: 'Main Ittehad opposite Bilal Masjid' }, 7, []), true);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Phase 7', vicinity: 'Main Shahbaz' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Phase 7', vicinity: 'Main Shahbaz' }, 7, []), true);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'DHA Phase VIII', vicinity: 'Saba Avenue' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'DHA Phase VIII', vicinity: 'Saba Avenue' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Phase 6 and 8', vicinity: '' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Phase 6 and 8', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Phase 6 and 8', vicinity: '' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'DHA Lahore Phase 6' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Phase 5', summary: 'Upper portion for rent, 500 yards, Phase 5' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Phase 5' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ phase: null, phase_marks: [6], area: 'Panasula' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: null, phase_marks: [6], area: 'Panasula' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Usman', listing_excerpt: 'Near beech avenue' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Usman', listing_excerpt: 'Near beech avenue' }, 8, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Beach Avenue', vicinity: '' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Costal Avenue', vicinity: '' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Khyaban E Qasim', vicinity: '' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Zone D', vicinity: 'DHA' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Creek Vista', vicinity: '', property_type: 'Plot' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Emaar Pakistan', vicinity: '' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'HMR', vicinity: '' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'The Arkadians', vicinity: '' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ area: 'DHA', listing_excerpt: 'House for sale Phase VIII' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ phase: 8, area: 'Rahat Commercial', vicinity: '' }, 8, []), false);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'Tower 8 Ground Floor' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Tower 16', vicinity: 'Tower 17 facing' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ phase: null, area: 'SECTOR 7C' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ phase: 8, area: 'Rahat Commercial', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Murtaza Commercial', vicinity: 'Phase 6' }, 8, []), false);
  assert.equal(phaseSearchKeeps({ phase: 6, area: 'Murtaza Commercial', vicinity: 'Phase 6' }, 6, []), true);
});

test('area search keeps the named commercial and drops a similar word', () => {
  assert.equal(phaseSearchKeeps({
    phase: 2,
    area: 'DHA Phase 2',
    location_text: 'Muslim Commercial',
    street_text: 'Main Khayaban-e-Ittehad',
    vicinity: 'Muslim Commercial, Main Khayaban-e-Ittehad'
  }, 2, []), true);
  assert.equal(phaseSearchKeeps({
    phase: 2,
    area: 'DHA Phase 2',
    location_text: 'Muslim Commercial',
    street_text: 'Main Khayaban-e-Ittehad',
    vicinity: 'Muslim Commercial, Main Khayaban-e-Ittehad'
  }, 6, []), false);
  assert.equal(phaseSearchKeeps({
    phase: 5,
    area: 'DHA',
    vicinity: 'Khayaban-e-Qasim, Khayaban-e-Iqbal, Before Saba Avenue',
    listing_excerpt: 'DHA PHASE 8 KHYABAN E QASIM BEFOR SABA AVENUE'
  }, 5, []), false);
  assert.equal(phaseSearchKeeps({
    phase: 5,
    area: 'DHA',
    vicinity: 'Khayaban-e-Qasim, Khayaban-e-Iqbal, Before Saba Avenue',
    listing_excerpt: 'DHA PHASE 8 KHYABAN E QASIM BEFOR SABA AVENUE'
  }, 8, []), true);
  assert.equal(areaQueryKeeps({
    phase: 7,
    area: null,
    vicinity: 'Phase 7, Near Rahat Park',
    listing_excerpt: 'PHASE 7 NEAR RAHAT PARK',
    place_tags: ['Rahat Commercial']
  }, 'Rahat Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: null,
    area: 'Bahria Town Karachi',
    vicinity: 'Precinct 8',
    street_text: 'Bukhari Lane 3'
  }, 'Bukhari Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: null,
    area: 'Punjab Colony',
    vicinity: 'Near Jamiat Hospital'
  }, 'Jami Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 8,
    area: 'Phase 8',
    vicinity: 'near creek walk and shaheen'
  }, 'Shaheen Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 8,
    area: 'DHA Phase 8',
    vicinity: 'Beache street'
  }, 'Beach Avenue'), false);
  assert.equal(areaQueryKeeps({
    phase: 8,
    area: 'Creek Vistas'
  }, 'Creek Vista'), true);
  assert.equal(areaQueryKeeps({
    phase: 7,
    area: 'Phase 7 Creek Lane'
  }, 'Creek Vista'), false);
  assert.equal(areaQueryKeeps({
    phase: 4,
    area: 'Defence',
    vicinity: 'Phase 4, Badar Corner, Rahat Street 5',
    location_text: 'Badar Corner'
  }, 'Badar Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Bukhari Commercial'
  }, 'Bukhari Commercial'), true);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Khayaban-e-Bukhari' }, 'Bukhari Commercial'), false);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Bukhari Commercial' }, 'Khayaban-e-Bukhari'), false);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Khayaban-e-Bukhari' }, 'Khayaban-e-Bukhari'), true);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Bukhari Commercial' }, 'Bukhari'), true);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Khayaban-e-Bukhari' }, 'Bukhari'), true);
  assert.equal(areaQueryKeeps({ phase: 5, area: 'Saba Avenue' }, 'Saba Commercial'), false);
  assert.equal(areaQueryKeeps({ phase: 5, area: 'Saba Commercial' }, 'Saba Avenue'), false);
  assert.equal(areaQueryKeeps({ phase: 5, area: 'Saba Avenue' }, 'Saba'), true);
  assert.equal(areaQueryKeeps({ phase: 5, area: 'Saba Commercial' }, 'Saba'), true);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Khayaban-e-Muhafiz',
    vicinity: 'Near Saba Avenue'
  }, 'Saba Avenue'), false);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Khayaban-e-Seher' }, 'Seher'), true);
  assert.equal(areaQueryKeeps({ phase: 7, area: 'Seher Commercial' }, 'Seher'), true);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Khayaban-e-Seher' }, 'Seher Commercial'), false);
  assert.equal(areaQueryKeeps({ phase: 7, area: 'Seher Commercial' }, 'Khayaban-e-Seher'), false);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Ittehad Commercial' }, 'Ittehad'), true);
  assert.equal(areaQueryKeeps({ phase: 7, area: 'Khayaban-e-Ittehad' }, 'Ittehad'), true);
  assert.equal(areaQueryKeeps({ phase: 6, area: 'Ittehad Commercial' }, 'Khayaban-e-Ittehad'), false);
  assert.equal(areaQueryKeeps({ area: 'Main Kh Ittehad' }, 'Khayaban-e-Ittehad'), true);
  assert.equal(areaQueryKeeps({ area: 'Commercial', vicinity: 'Khayaban-e-Shaheen' }, 'Shaheen Commercial'), false);
  assert.equal(areaQueryKeeps({
    area: 'Commercial',
    vicinity: 'Khayaban-e-Shaheen',
    location_text: 'Commercial',
    street_text: 'Main Khayaban-e-Shaheen'
  }, 'Shaheen Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Small Bukhari',
    property_type: 'OFFICE',
    listing_excerpt: 'Office for rent in Small Bukhari'
  }, 'Bukhari Commercial'), true);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Bukhari',
    property_type: 'SHOP',
    listing_excerpt: 'Shop for rent in Bukhari'
  }, 'Bukhari Commercial'), true);
  assert.equal(areaQueryKeeps({
    phase: 5,
    area: 'Badar Com Street',
    property_type: 'SHOP'
  }, 'Badar Commercial'), true);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'DHA',
    vicinity: 'Phase 6',
    listing_excerpt: 'Office For Rent at Bukhari Commercial DHA Phase 6'
  }, 'Bukhari Commercial'), true);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Khayaban-e-Bukhari',
    property_type: 'SHOP',
    listing_excerpt: 'Shop for rent on Khayaban-e-Bukhari'
  }, 'Bukhari Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Khayaban-e-Bukhari',
    property_type: 'SHOP'
  }, 'Khayaban-e-Bukhari'), true);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Bukhari Commercial',
    property_type: 'OFFICE'
  }, 'Khayaban-e-Bukhari'), false);
  assert.equal(areaQueryKeeps({
    phase: 5,
    area: 'MAIN KHAYABAN E BADAR',
    property_type: 'SHOP',
    summary: 'Shop for rent in Badar Commercial with multiple units'
  }, 'Badar Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 5,
    area: 'MAIN KHAYABAN E BADAR',
    property_type: 'SHOP',
    summary: 'Shop for rent in Badar Commercial with multiple units'
  }, 'Khayaban-e-Badar'), true);
  assert.equal(areaQueryKeeps({
    phase: 2,
    area: 'On Khyban Jami',
    property_type: 'OFFICE'
  }, 'Jami Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 8,
    vicinity: 'Main Shaheen',
    property_type: 'OFFICE'
  }, 'Shaheen Commercial'), false);
  assert.equal(areaQueryKeeps({
    phase: 8,
    vicinity: 'Main Shaheen',
    property_type: 'OFFICE'
  }, 'Khayaban-e-Shaheen'), true);
  assert.equal(areaQueryKeeps({
    phase: 5,
    area: 'DHA Phase 5',
    vicinity: 'Main Badar 10th Commercial',
    property_type: 'SHOP'
  }, 'Badar Commercial'), true);
  assert.equal(areaQueryKeeps({
    phase: 6,
    area: 'Bukhari Commercial Building',
    vicinity: 'Main Ittehad Road',
    property_type: 'OFFICE',
    listing_excerpt: 'Office Floor Available For Rent Main Ittehad Road Bukhari Commercial Building'
  }, 'Ittehad Commercial'), false);
  assert.equal(areaQueryKeeps({
    area: 'Muslim Commercial',
    vicinity: 'Muslim Commercial',
    listing_excerpt: 'Full building Main kh Muslim'
  }, 'Khayaban-e-Muslim'), false);
  assert.equal(areaQueryKeeps({
    area: 'Badar Commercial',
    vicinity: 'Main Saba Avenue',
    property_type: 'OFFICE'
  }, 'Saba Commercial'), false);
  assert.equal(areaQueryKeeps({
    area: 'Bukhari Commercial Building',
    vicinity: 'Main Ittehad Road',
    property_type: 'OFFICE'
  }, 'Khayaban-e-Ittehad'), false);
  assert.equal(areaQueryKeeps({
    area: 'Main Ittehad Commercial',
    vicinity: 'Main Ittehad Road',
    property_type: 'OFFICE'
  }, 'Khayaban-e-Ittehad'), false);
  assert.equal(areaQueryKeeps({
    area: 'Nishat commercial',
    vicinity: 'Main Nishat',
    property_type: 'SHOP'
  }, 'Khayaban-e-Nishat'), false);
  assert.equal(areaQueryKeeps({
    area: 'Al Murtaza Commercial',
    vicinity: 'Main Shaheen Facing',
    property_type: 'OFFICE'
  }, 'Khayaban-e-Shaheen'), false);
  assert.equal(areaQueryKeeps({
    area: 'DHA Phase 8',
    vicinity: 'Khayaban-e-Shaheen',
    property_type: 'HOUSE'
  }, 'Khayaban-e-Shaheen'), true);
  assert.equal(areaQueryKeeps({
    area: 'DHA Phase VI',
    property_type: 'BUNGALOW',
    listing_excerpt: 'BUNGALOW AVAILABLE FOR RENT DHA PHASE VI ITTEHAD COMMERCIAL'
  }, 'Ittehad Commercial'), true);
  assert.equal(areaQueryKeeps({
    area: 'DHA Phase 7 Ext',
    property_type: 'SHOP',
    listing_excerpt: 'Shop for rent; Khalid Commercial Street 5'
  }, 'Khalid Commercial'), true);
  assert.equal(areaQueryKeeps({
    area: 'DHA Phase 6',
    vicinity: 'Near Big Nishat Commercial',
    property_type: 'APARTMENT'
  }, 'Nishat Commercial'), true);
  assert.equal(areaQueryKeeps({
    property_type: 'OFFICE',
    listing_excerpt: 'Fully furnished office for rent on Main Saba Avenue, Badar Commercial, DHA Phase 5'
  }, 'Badar Commercial'), true);
  assert.equal(areaQueryKeeps({
    area: 'Muslim Commercial',
    property_type: 'OFFICE',
    listing_excerpt: 'OFFICE FOR RENT MAIN MUSLIM BIG BUKHARI COMMERCIAL'
  }, 'Bukhari Commercial'), false);
  assert.equal(areaQueryKeeps({
    area: 'Badar Comm',
    property_type: 'OFFICE'
  }, 'Badar Commercial'), true);
  assert.equal(areaQueryKeeps({
    area: 'Badar Comm',
    property_type: 'OFFICE'
  }, 'Badar Comm'), true);
  assert.equal(areaQueryKeeps({
    area: 'Khy Rahat',
    property_type: 'HOUSE'
  }, 'Khayaban-e-Rahat'), true);
  assert.equal(areaQueryKeeps({
    area: 'Khy Rahat',
    property_type: 'HOUSE'
  }, 'Khy Rahat'), true);
  assert.equal(areaQueryKeeps({
    area: 'MAIN KHY SHAHBAZ',
    property_type: 'SHOP'
  }, 'Khayaban-e-Shahbaz'), true);
  assert.equal(areaQueryKeeps({
    area: 'MAIN KHY SHAHBAZ',
    property_type: 'SHOP'
  }, 'Shahbaz Commercial'), false);
  assert.equal(areaQueryKeeps({
    area: 'Phase 6',
    vicinity: 'Main Khay Ittehad',
    property_type: 'OFFICE'
  }, 'Khayaban-e-Ittehad'), true);
  assert.equal(areaQueryKeeps({
    area: 'DHA Phase 5',
    vicinity: '31 street',
    listing_excerpt: 'PORTION FOR RENT Between Khy e Rahat / Saher Phase 5'
  }, 'Khayaban-e-Rahat'), true);
  assert.equal(areaQueryKeeps({
    area: 'Nishat Commercial',
    listing_excerpt: 'Nishat Commercial near Khy E Nishat'
  }, 'Khayaban-e-Nishat'), false);
  assert.equal(areaQueryKeeps({
    vicinity: 'Defence Phase 6, 33rd Street',
    street_text: '33rd Street',
    listing_excerpt: '4000yards street 33rd off Khy e Bukhari'
  }, 'Khayaban-e-Bukhari'), true);
});

test('khadda names search as one area and ittehad commercial includes flats and com', () => {
  const khadda = parseSmartLocationQuery('dalton commercial');
  assert.ok(khadda.mustGroups.some((group) => group.includes('khadda') && group.includes('stadium commercial') && group.includes('delton')));
  const stadium = parseSmartLocationQuery('stadium');
  assert.equal(stadium.mustGroups.some((group) => group.includes('khadda market')), false);
  const flats = parseSmartLocationQuery('ittehad commercial flats');
  assert.ok(flats.mustGroups.some((group) => group.includes('ittehad com') && group.includes('ittehad commercial')));
  assert.ok(flats.mustGroups.some((group) => group.includes('appartment') && group.includes('flats')));
});

test('a phase word is DHA and a P-code is Bahria', () => {
  for (const query of ['Phase 8', 'DHA Phase 8', 'Ph 8', 'ph8', 'phase viii']) {
    const hit = areaSearchTarget(query);
    assert.equal(hit.family, 'dha-phase', query);
    assert.equal(hit.phaseNumber, 8, query);
  }
  for (const query of ['P8', 'P 8', 'P-8', 'P.8', 'Precinct 8', 'Bahria Precinct 8', 'Pr 8']) {
    const hit = areaSearchTarget(query);
    assert.equal(hit.family, 'btk', query);
    assert.notEqual(hit.intent.kind, 'btk-all', query);
    assert.ok(hit.intent.matchPrecincts.includes('8'), query);
  }
  assert.equal(areaSearchTarget('P10A').intent.kind, 'btk-exact');
  assert.deepEqual(areaSearchTarget('P10A').intent.matchPrecincts, ['10A']);
  assert.equal(areaSearchTarget('Bahria').family, 'btk');
  assert.equal(areaSearchTarget('Bahria').intent.kind, 'btk-all');
  assert.equal(areaSearchTarget('Bahria Phase 8').family, 'btk');
  assert.equal(areaSearchTarget('Bahria Phase 8').intent.kind, 'btk-all');
  assert.equal(areaSearchTarget('Bahria Rwp Sector F3').family, 'other');
  assert.equal(interpretDhaSearch('P8').kind, 'other');
  assert.equal(interpretDhaSearch('Phase 8').phaseNumber, 8);

  const phaseCard = { is_property: true, phase: 8, area: 'DHA Phase 8', vicinity: 'Khayaban-e-Qasim' };
  const precinctCard = { is_property: true, phase: 8, area: 'Bahria Town Karachi', vicinity: 'P8', place_tags: ['P8'] };
  assert.equal(phaseSearchKeeps(phaseCard, 8, []), true);
  assert.equal(phaseSearchKeeps(precinctCard, 8, []), false);
});

test('listed phase search keeps given areas and listings that mention that phase', () => {
  assert.equal(phaseSearchKeeps({ area: 'Jami Commercial', vicinity: '' }, 2, []), true);
  assert.equal(phaseSearchKeeps({ area: 'A Market', vicinity: 'DHA' }, 2, []), true);
  assert.equal(phaseSearchKeeps({ area: 'B Market', vicinity: '' }, 2, []), true);
  assert.equal(phaseSearchKeeps({ area: 'DHA City Karachi', vicinity: 'B Market' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Rahat Commercial', vicinity: '' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Gizri Avenue', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Gizri Ave', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Gizri Boulevard Road', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Gizri', vicinity: '' }, 4, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Golf Course Road', vicinity: 'DHA' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Gold Course Road 2', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Nisar Shaheed Park', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Nishar Shaheed Park Road', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Phase 4 Commercial', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: '9th Commercial Street', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Commercial Street 5', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: '10 Commercial Street', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Badar Commercial Street 7', vicinity: '' }, 4, []), false);
  assert.equal(phaseSearchKeeps({ area: 'N Street', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'M St', vicinity: '' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'DHA Phase 8 Zone D', vicinity: '37th street n Ghalib Corner' }, 4, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', listing_excerpt: 'Flat for sale Phase IV' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Khy Momin', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ area: 'khyban e momin', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Toheed Comm', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Sea View Apartments', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Zamzama Park', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ area: 'A Street', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ area: 'H St', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Popular Ave', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Darakhshan Villa', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Chota Bukhari Commercial', vicinity: '' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Ayobia Comm', vicinity: '' }, 7, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Sunrise St', vicinity: '' }, 7, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Khu Muhammad Hussain Shaheed', vicinity: '' }, 7, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Phase 7 Ext', vicinity: '' }, 7, []), true);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: '', listing_excerpt: 'Flat for sale Phase II' }, 2, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Badar Commercial', vicinity: 'Phase 6' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Badar Commercial', vicinity: '' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ phase: 5, area: 'Murtaza Lane 3', vicinity: '' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Khayaban-e-Shahbaz', vicinity: '' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Saba Avenue', vicinity: '' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA Phase 8', listing_excerpt: 'DHA Phase 8 - 1 + 3 Planning' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'Phase 8', listing_excerpt: 'DHA Phase 8 - 1 bedroom' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ vicinity: 'Lane 2', place_tags: ['Phase 8'], listing_excerpt: '- 2 Bed DD' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', listing_excerpt: 'DHA ANY PHASE 2 BED DD YA STUDIO' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Clifton', vicinity: 'Block 5', place_tags: ['Phase 5'] }, 5, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', listing_excerpt: 'Anywhere DHA phase 1 to 8' }, 2, []), true);
  assert.equal(phaseSearchKeeps({ listing_excerpt: 'Phase 1 and 2 Budget' }, 2, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Bahria Phase 1 To 6' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ phase: 1, area: 'DHA 5', vicinity: 'Street A', listing_excerpt: 'SABA COMMERCIAL' }, 1, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA Phase 1' }, 1, []), true);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'Phase 6, 6E', listing_excerpt: 'DHA CITYA KARACHI 6E', summary: 'Property available in DHA City Karachi' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'Phase 6', summary: 'Dck plot for sale' }, 6, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'Phase 3, Sector B, Street 63', listing_excerpt: 'Dha 3 Sector B 10 marla' }, 3, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA Phase 8', summary: 'Office floor for rent in DHA Phase 8, 1,020 Sq. Ft.' }, 1, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA Phase 8', summary: 'Office floor for rent in DHA Phase 8, 1,020 Sq. Ft.' }, 2, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'Phase 6, 8th Street', listing_excerpt: 'DHA Phase 6 8th Street' }, 8, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'Phase 4, 11 Commercial Street', listing_excerpt: 'DHA Phase 4 - 11 commercial street' }, 8, []), false);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'Phase 4, 11 Commercial Street', listing_excerpt: 'DHA Phase 4 - 11 commercial street' }, 4, []), true);
  assert.equal(phaseSearchKeeps({ listing_excerpt: 'Required in DHA phase 2-8' }, 8, []), true);
  assert.equal(phaseSearchKeeps({ listing_excerpt: 'DHA PHASE 8, 1,000 Sq. Yards, 5 Bedrooms' }, 1, []), false);
  assert.equal(phaseSearchKeeps({ listing_excerpt: 'Phase 1, 2, 4, 6' }, 2, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Commercial', vicinity: 'Khayaban-e-Seher', location_text: 'Commercial' }, 7, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Seher Commercial', vicinity: '' }, 7, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Nishat', vicinity: 'Commercial' }, 6, []), true);
  assert.equal(phaseSearchKeeps({ area: 'Zamzama', vicinity: 'Commercial Phase V DHA' }, 5, []), true);
  assert.equal(phaseSearchKeeps({ area: 'DHA', vicinity: 'A Market Commercial Food Street', location_text: 'A Market Commercial' }, 5, []), false);
  assert.equal(phaseSearchKeeps({ area: 'Bukhari', listing_excerpt: 'House Bukhari streets ph-6 planning 2+3' }, 6, []), true);
});

test('named area searches keep that place and drop lookalike listings', () => {
  assert.equal(areaSearchTarget('Phase 7 Extension').family, 'other');
  assert.equal(areaSearchTarget('Phase 7 Ext').family, 'other');
  assert.equal(areaSearchTarget('Phase 7').family, 'dha-phase');

  assert.equal(areaQueryKeeps({ area: 'Gizri', vicinity: 'Near Bait ul Salam' }, 'Gizri'), true);
  assert.equal(areaQueryKeeps({ area: 'Bukhari Commercial' }, 'Gizri'), false);

  assert.equal(areaQueryKeeps({ area: 'Golf Course Road', vicinity: 'Phase 4' }, 'Golf Course Road'), true);
  assert.equal(areaQueryKeeps({ area: 'Bahria Town Karachi', vicinity: 'GOLF' }, 'Golf Course Road'), false);

  assert.equal(areaQueryKeeps({ area: 'DHA Phase 4', vicinity: 'Nisar Shaheed park' }, 'Nisar Shaheed Park'), true);
  assert.equal(areaQueryKeeps({ area: 'DHA', vicinity: 'Phase 4, Near Nisar Shahid Park' }, 'Nisar Shaheed Park'), true);
  assert.equal(areaQueryKeeps({ area: 'Phase VII Ext', vicinity: 'Akram Shaheed Facing Commercial' }, 'Nisar Shaheed Park'), false);
  assert.equal(areaQueryKeeps({ area: 'Popular Avenue', vicinity: 'Near Bukhari Park' }, 'Nisar Shaheed Park'), false);

  assert.equal(areaQueryKeeps({ area: 'Zamzama Commercial' }, 'Zamzama Commercial'), true);
  assert.equal(areaQueryKeeps({ area: 'Shahbaz Commercial' }, 'Zamzama Commercial'), false);
  assert.equal(areaQueryKeeps({ area: 'Phase 5', vicinity: 'Zamzama Park' }, 'Zamzama Park'), true);
  assert.equal(areaQueryKeeps({ area: 'Popular Avenue', vicinity: 'Near Bukhari Park' }, 'Zamzama Park'), false);

  assert.equal(areaQueryKeeps({ area: 'Sea View Apartments' }, 'Seaview Apartments'), true);
  assert.equal(areaQueryKeeps({ area: 'Defence Garden Apartments', vicinity: 'Phase 1' }, 'Seaview Apartments'), false);

  assert.equal(areaQueryKeeps({ area: 'DHA 5', street_text: 'Street A' }, 'A Street'), true);
  assert.equal(areaQueryKeeps({ area: 'DHA', vicinity: 'Street in DHA' }, 'A Street'), false);
  assert.equal(areaQueryKeeps({ area: 'Phase 8', vicinity: '19th Street, Kh e Qasim' }, 'H Street'), false);
  assert.equal(areaQueryKeeps({ area: 'DHA Phase 6', street_text: 'H St' }, 'H Street'), true);
  assert.equal(areaQueryKeeps({ area: 'PHASE 5', vicinity: 'B STREET' }, 'B Street'), true);
  assert.equal(areaQueryKeeps({ area: 'Phase 8, B Zone', vicinity: 'Ghalib Street' }, 'B Street'), false);
  assert.equal(areaQueryKeeps({ area: 'Bahria Town Karachi', vicinity: 'Precinct 11B' }, 'B Street'), false);
  assert.equal(areaQueryKeeps({ area: 'DHA', vicinity: 'Phase 8, Zone A, Street 22' }, 'A Street'), false);
  assert.equal(areaQueryKeeps({
    area: 'DHA',
    vicinity: 'Phase 8, Beach Street 4-A',
    place_tags: ['Phase 8', 'Zone D', 'Beach Street 4-A', 'Street 4']
  }, 'A Street'), false);
  assert.equal(areaQueryKeeps({
    area: 'DHA',
    vicinity: 'Phase 6, 6th Street',
    listing_excerpt: '6th Street b/w Badar & Hilal'
  }, 'B Street'), false);
  assert.equal(areaQueryKeeps({
    summary: 'PHASE IV 300 yds Bungalows for sale 7th com st w/o 2+3+lift+ basement B/N @19/-'
  }, 'B Street'), false);
  assert.equal(areaQueryKeeps({ area: 'DHA', vicinity: 'Phase 2, Ayubi Staff Lane 7' }, 'Ayobiya Staff Lane'), false);

  assert.equal(areaQueryKeeps({ area: 'Small Bukhari' }, 'Chota Bukhari'), true);
  assert.equal(areaQueryKeeps({ area: 'Bukhari Commercial' }, 'Chota Bukhari'), false);
  assert.equal(areaQueryKeeps({ area: 'Small Nishat Commercial' }, 'Chota Nishat'), true);
  assert.equal(areaQueryKeeps({ area: 'Nishat Commercial' }, 'Chota Nishat'), false);
  assert.equal(areaQueryKeeps({ area: 'Small Bukhari Comm. Street 3', property_type: 'SHOP' }, 'Chota Bukhari Commercial'), true);
  assert.equal(areaQueryKeeps({ area: 'Bukhari Commercial', property_type: 'OFFICE' }, 'Chota Bukhari Commercial'), false);

  assert.equal(areaQueryKeeps({ area: 'Darakshan Villa' }, 'Darakhshan Villa'), true);
  assert.equal(areaQueryKeeps({ area: 'Sports city villa', vicinity: 'street 38' }, 'Darakhshan Villa'), false);
  assert.equal(areaQueryKeeps({ area: 'Darakshan', vicinity: 'Darakshan' }, 'Darakhshan'), true);

  assert.equal(areaQueryKeeps({ area: 'Phase 7, Near Rahat Park' }, 'Rahat Park'), true);
  assert.equal(areaQueryKeeps({ area: 'Khayaban e Rahat' }, 'Rahat Park'), false);
  assert.equal(areaQueryKeeps({ area: 'Rahat Commercial' }, 'Rahat Park'), false);

  assert.equal(areaQueryKeeps({ area: 'Tariq Commercial', property_type: 'SHOP' }, 'Tariq Commercial'), true);
  assert.equal(areaQueryKeeps({ area: 'Tariq Road', vicinity: 'Dolmen Mall', property_type: 'SHOP' }, 'Tariq Commercial'), false);

  assert.equal(areaQueryKeeps({ area: 'Ayobiya Staff Lane' }, 'Ayobiya Staff Lane'), true);
  assert.equal(areaQueryKeeps({ area: 'Phase 7 Extension, Ayubi Lane 11' }, 'Ayobiya Staff Lane'), true);
  assert.equal(areaQueryKeeps({ area: 'Phase 8 staff lane' }, 'Ayobiya Staff Lane'), false);

  assert.equal(areaQueryKeeps({ area: 'DHA Phase 7 Extension' }, 'Phase 7 Extension'), true);
  assert.equal(areaQueryKeeps({ area: 'Badar Commercial', vicinity: 'Extension' }, 'Phase 7 Extension'), false);

  assert.equal(areaQueryKeeps({ area: 'Phase 7 ext', vicinity: 'Sunrise st' }, 'Sunrise Avenue'), true);
  assert.equal(areaQueryKeeps({ area: 'Khayaban-e-Akram Shaheed, Phase 7 Extension' }, 'Khy Akram Hussain Shaheed'), true);
  assert.equal(areaQueryKeeps({ area: 'Khayaban-e-Akram Shaheed' }, 'Khayaban-e-Akram Hussain Shaheed'), true);
  assert.equal(areaQueryKeeps({ area: 'Muhammad Hussain Shaheed, Phase 7 Extension' }, 'Khu Muhammad Hussain Shaheed'), true);
});

test('scraped message id search accepts id, hash, and bare digits', () => {
  assert.equal(parseScrapedMessageId('12377'), 12377);
  assert.equal(parseScrapedMessageId('#12377'), 12377);
  assert.equal(parseScrapedMessageId('id:12377'), 12377);
  assert.equal(parseScrapedMessageId('id 12377'), 12377);
  assert.equal(parseScrapedMessageId('phase 8'), null);
  assert.equal(interpretDhaSearch('12377').kind, 'message-id');
  assert.equal(interpretDhaSearch('12377').messageId, 12377);
});
