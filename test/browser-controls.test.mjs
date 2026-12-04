import assert from 'node:assert/strict';
import test from 'node:test';
import {ledgerText, readAnchorRows, readFrameSettings, readWindowSettings} from '../src/app.mjs';

function input(values) {
  return {namedItem:field => ({valueAsNumber:values[field] ?? Number.NaN, value:values[field] ?? ''})};
}

test('form uses the five native numeric settings', () => {
  const values = {primaryAnchor:0, backupAnchor:9, start:1, end:233, fade:7};
  assert.deepEqual(readFrameSettings(input(values)), values);
});

test('an empty end stays missing instead of silently becoming zero', () => {
  const state = readFrameSettings(input({start:0}));
  assert.equal(state.start, 0);
  assert.ok(Number.isNaN(state.end));
});

test('a fractional browser value is preserved for the plan validator', () => {
  assert.equal(readFrameSettings(input({fade:2.5})).fade, 2.5);
});

test('window settings include tolerance and the chosen clock method', () => {
  const values = {tolerance:2, start:4980, end:7680, fade:128, mode:'piecewise'};
  assert.deepEqual(readWindowSettings(input(values)), values);
});

test('anchor rows read primary and backup pairs in table order', () => {
  const rows = [
    {querySelector:sel => ({valueAsNumber: sel.includes('primary') ? 768 : 901})},
    {querySelector:sel => ({valueAsNumber: sel.includes('primary') ? 2400 : 2528})},
  ];
  const tbody = {querySelectorAll:() => rows};
  assert.deepEqual(readAnchorRows(tbody), [{primary:768, backup:901}, {primary:2400, backup:2528}]);
});

test('source ledger prints exclusive intervals on both clocks', () => {
  const row = {source:'Backup', from:16, to:19, backupFrom:2, backupTo:5, segment:2};
  assert.deepEqual(ledgerText(row), ['Backup', '[16, 19)', '[2, 5)', '2']);
});

test('fractional backup coordinates render with four decimals in the ledger', () => {
  const row = {source:'Backup', from:4, to:6, backupFrom:5.5, backupTo:7.25, segment:1};
  assert.deepEqual(ledgerText(row), ['Backup', '[4, 6)', '[5.5000, 7.2500)', '1']);
});

test('primary-only ledger displays a dash for an absent backup range', () => {
  assert.deepEqual(ledgerText({source:'Primary', from:0, to:9, backupFrom:null, backupTo:null, segment:null}),
    ['Primary', '[0, 9)', '—', '—']);
});
