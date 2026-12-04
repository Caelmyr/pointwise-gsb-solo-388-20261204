import assert from 'node:assert/strict';
import test from 'node:test';
import {ledgerText,readFrameSettings} from '../src/app.mjs';

function input(values) {
  return {namedItem:field => ({valueAsNumber:values[field] ?? Number.NaN})};
}

test('form uses the five native numeric settings', () => {
  const values = {primaryAnchor:0,backupAnchor:9,start:1,end:233,fade:7};
  assert.deepEqual(readFrameSettings(input(values)),values);
});

test('an empty end stays missing instead of silently becoming zero', () => {
  const state = readFrameSettings(input({start:0}));
  assert.equal(state.start,0);
  assert.ok(Number.isNaN(state.end));
});

test('a fractional browser value is preserved for the plan validator', () => {
  assert.equal(readFrameSettings(input({fade:2.5})).fade,2.5);
});

test('source ledger prints exclusive intervals on both clocks', () => {
  const row = {source:'Backup',from:16,to:19,backupFrom:2,backupTo:5};
  assert.deepEqual(ledgerText(row),['Backup','[16, 19)','[2, 5)']);
});

test('primary-only ledger displays a dash for an absent backup range', () => {
  assert.deepEqual(ledgerText({source:'Primary',from:0,to:9,backupFrom:null,backupTo:null}),
    ['Primary','[0, 9)','—']);
});
