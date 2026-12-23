const test = require('node:test');
const assert = require('node:assert/strict');
const { propertyTypeNeedles, appendPropertyTypeFilter } = require('../propertyHelper');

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
