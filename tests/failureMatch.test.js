const test = require('node:test');
const assert = require('node:assert/strict');
const { unresolvedIds, attachMissingIds } = require('../ai/failureMatch');

test('a reply that names every message id is not a failure', () => {
  const payload = {
    results: [
      { id: 194667, area: 'Muslim Commercial', purpose: 'RENT' },
      { id: 194668, area: 'DHA Phase 07', purpose: 'RENT', phase: 7 }
    ]
  };
  assert.deepEqual(unresolvedIds([194667, 194668], payload), []);
});

test('only the id the reply left out stays unresolved', () => {
  const payload = { results: [{ id: 194667, purpose: 'RENT', area: 'Muslim Commercial' }] };
  assert.deepEqual(unresolvedIds([194667, 194669], payload), [194669]);
});

test('an error body with no ids stays unresolved', () => {
  assert.deepEqual(unresolvedIds([194667], { error: { message: 'deprecated' } }), [194667]);
});

test('one reply object per message keeps the message id when the model left it off', () => {
  const messages = [
    { id: 194667, text: 'STUDIO APARTMENT FOR RENT in Muslim Commercial Floor 2nd' },
    { id: 194668, text: '500 sq yd portion for rent Khayaban DHA Phase 7' }
  ];
  const payload = {
    results: [
      { area: 'Muslim Commercial', purpose: 'RENT', size: 'N/A' },
      { area: 'Khayaban', purpose: 'RENT', phase: 7 }
    ]
  };
  const stamped = attachMissingIds(messages, payload);
  assert.equal(stamped.results[0].id, 194667);
  assert.equal(stamped.results[1].id, 194668);
  assert.deepEqual(unresolvedIds([194667, 194668], stamped), []);
});

test('a reply is attached by its wording when the counts do not line up', () => {
  const messages = [
    { id: 10, text: 'studio apartment muslim commercial second floor' },
    { id: 11, text: 'bukhari commercial shop ground' }
  ];
  const payload = {
    results: [{ summary: 'Studio apartment in Muslim Commercial on the second floor', purpose: 'RENT' }]
  };
  const stamped = attachMissingIds(messages, payload);
  assert.equal(stamped.results[0].id, 10);
});

test('a weak overlap does not invent an id', () => {
  const messages = [
    { id: 10, text: 'studio apartment muslim commercial second floor' },
    { id: 11, text: 'studio apartment muslim commercial second floor extra' }
  ];
  const payload = { results: [{ summary: 'something else entirely', purpose: 'RENT' }] };
  const stamped = attachMissingIds(messages, payload);
  assert.equal(stamped.results[0].id, undefined);
});
