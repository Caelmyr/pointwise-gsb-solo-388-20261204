import assert from 'node:assert/strict';
import test from 'node:test';
import {ledgerText, readFrameSettings, windowsFromSettings} from '../src/app.mjs';

function input(values, mode = 'fixed') {
  return {
    namedItem: field => field === 'mode'
      ? [{value: 'fixed', checked: mode === 'fixed'}, {value: 'segmented', checked: mode === 'segmented'}]
      : {valueAsNumber: values[field] ?? Number.NaN},
  };
}

const values = {primaryAnchor: 0, backupAnchor: 9, start: 1, end: 233, fade: 7,
  window1From: 10, window1To: 20, window2From: 40, window2To: 50, switchFrame: 44};

test('form exposes the frame, window and switch-frame settings plus the mode', () => {
  const read = readFrameSettings(input(values));
  assert.equal(read.mode, 'fixed');
  for (const [key, value] of Object.entries(values)) assert.equal(read[key], value);
  assert.equal(readFrameSettings(input(values, 'segmented')).mode, 'segmented');
});

test('an empty end stays missing instead of silently becoming zero', () => {
  const state = readFrameSettings(input({start: 0}));
  assert.equal(state.start, 0);
  assert.ok(Number.isNaN(state.end));
});

test('an empty switch frame stays missing until segmented mode needs it', () => {
  assert.ok(Number.isNaN(readFrameSettings(input({})).switchFrame));
});

test('a fractional browser value is preserved for the plan validator', () => {
  assert.equal(readFrameSettings(input({fade: 2.5})).fade, 2.5);
});

test('window settings map to two half-open frame ranges', () => {
  assert.deepEqual(windowsFromSettings(readFrameSettings(input(values))),
    [{from: 10, to: 20}, {from: 40, to: 50}]);
});

test('source ledger prints exclusive intervals and the applied wiring', () => {
  const row = {source: 'Backup', from: 16, to: 19, backupFrom: 2, backupTo: 5,
    wiring: 'PL<-BR+ PR<-BL-'};
  assert.deepEqual(ledgerText(row), ['Backup', '[16, 19)', '[2, 5)', 'PL<-BR+ PR<-BL-']);
});

test('primary-only ledger displays a dash for an absent backup range and wiring', () => {
  assert.deepEqual(ledgerText({source: 'Primary', from: 0, to: 9, backupFrom: null, backupTo: null,
    wiring: '—'}), ['Primary', '[0, 9)', '—', '—']);
});
