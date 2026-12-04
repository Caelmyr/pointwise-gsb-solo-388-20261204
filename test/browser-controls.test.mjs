import assert from 'node:assert/strict';
import test from 'node:test';
import {ledgerText,readFrameSettings,readTempoSettings} from '../src/app.mjs';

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

test('tempo form uses its nine native numeric settings', () => {
  const values = {
    primaryStart:4000, primaryEnd:12000, backupStart:4000, backupEnd:16000,
    blockFrom:9976, blockTo:10024, blockCenter:10000, blockLanding:7600, seam:0,
  };
  assert.deepEqual(readTempoSettings(input(values)),values);
});

test('an empty tempo marker stays missing for the plan validator', () => {
  const state = readTempoSettings(input({seam:24}));
  assert.equal(state.seam,24);
  assert.ok(Number.isNaN(state.blockLanding));
});

test('source ledger prints exclusive intervals on both clocks', () => {
  const row = {source:'Backup',from:16,to:19,backupFrom:2,backupTo:5};
  assert.deepEqual(ledgerText(row),['Backup','[16, 19)','[2, 5)']);
});

test('primary-only ledger displays a dash for an absent backup range', () => {
  assert.deepEqual(ledgerText({source:'Primary',from:0,to:9,backupFrom:null,backupTo:null}),
    ['Primary','[0, 9)','—']);
});
