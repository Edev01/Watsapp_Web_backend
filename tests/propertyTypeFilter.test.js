const test = require('node:test');
const assert = require('node:assert/strict');
const { propertyTypeNeedles, appendPropertyTypeFilter } = require('../propertyHelper');
const { listingIsPhase8ApartmentPlace, phase8ApartmentPlaceSql } = require('../phaseSearchAreas');

test('Flat and Apartment search the same type family', () => {
  assert.deepEqual(propertyTypeNeedles('Flat'), ['flat', 'apartment', 'appartment']);
  assert.deepEqual(propertyTypeNeedles('Apartment'), ['flat', 'apartment', 'appartment']);
  assert.deepEqual(propertyTypeNeedles('Plot'), ['Plot']);
});

test('Flat SQL keeps apartment rows as well as flat rows', () => {
  const params = [];
  const sql = appendPropertyTypeFilter('WHERE n.is_property IS TRUE', params, 'Flat');
  assert.match(sql, /ILIKE \$1/);
  assert.match(sql, /ILIKE \$2/);
  assert.match(sql, /ILIKE \$3/);
  assert.deepEqual(params, ['%flat%', '%apartment%', '%appartment%']);
});

test('Phase 8 apartment places count as flats even without the word flat', () => {
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'Creek Vistas' }), true);
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'Emaar Pakistan' }), true);
  assert.equal(listingIsPhase8ApartmentPlace({ vicinity: 'HMR Waterfront' }), true);
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'The Arkadians' }), true);
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'Zulfiqar Commercial' }), false);
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'DHA Phase 8', vicinity: 'Opposite Creek Vista' }), false);
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'Coastal Street', vicinity: 'Near Emaar' }), false);
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'Emaar Oceanfront', vicinity: 'Coral Towers' }), true);
  assert.equal(listingIsPhase8ApartmentPlace({ area: 'DHA', listing_excerpt: 'Apartment at Creek Vista' }), true);
  assert.match(phase8ApartmentPlaceSql(), /creek/);
  assert.match(phase8ApartmentPlaceSql(), /emaar/);
  assert.match(phase8ApartmentPlaceSql(), /hmr/);
  assert.match(phase8ApartmentPlaceSql(), /arkadian/);
});
