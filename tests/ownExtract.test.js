const test = require('node:test');
const assert = require('node:assert/strict');
const { messageNeedsOwnExtract } = require('../ai/listingSplitter');

test('a single ad stays in the shared OpenAI batch', () => {
  const text = '*500 YARDS BUNGALOW FOR RENT*\n\nPHASE 6\nDEMAND 4.50 LAC';
  assert.equal(messageNeedsOwnExtract(text), false);
});

test('numbered plots with DMND and KRO get their own OpenAI call', () => {
  const text = [
    'DHA PHAS 8 ZON A (4) *4000YRDS* PLOT NMBR 229 ROMI STREET *CORNER* DMND 140 KRO',
    '',
    'DHA PHAS 8 ZON B (5) *4000YRDS* PLOT NMBR 63 SHAHEEN *CORNER* DEMND 125 KROR',
    '',
    'DHA PHAS 8 ZON D (7) *4000YRDD* PLOT NMBR 159 ARAFAAT DMND 131 KROR'
  ].join('\n');
  assert.equal(messageNeedsOwnExtract(text), true);
});

test('a broadcast with several offers gets its own OpenAI call', () => {
  const text = [
    '*Bungalows Rent*',
    'Phase 6',
    '500 yards',
    'Rent 4.5 Lacs',
    '',
    '*Bungalows Sale*',
    'Phase 8',
    '500 yards',
    'Demand 23 Cr'
  ].join('\n');
  assert.equal(messageNeedsOwnExtract(text), true);
});
