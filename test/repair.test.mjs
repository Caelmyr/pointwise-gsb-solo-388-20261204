import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeWav, encodeWav, openSource} from '../src/wav.mjs';
import {backupFrame, makeClock} from '../src/clock.mjs';
import {backupWeight, makePlan} from '../src/plan.mjs';
import {mixAudio, wiringForFrame} from '../src/mix.mjs';
import {inspectMix, ledgerCsv} from '../src/evidence.mjs';
import {cacheKey, createRevision, reopenOrder, saveOrder, verifySavedOrder} from '../src/revisions.mjs';
import {analyzeWindow, decideWiring} from '../src/wiring.mjs';

function audio(items, channels = 1, rate = 8000) {
  return {rate, channels, frames: items.length / channels, samples: new Int16Array(items)};
}
const primary = {...audio([0, 10, 20, 30, 40, 50, 60, 70]), sha256: 'primary-sha'};
const backup = {...audio([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]), sha256: 'backup-sha'};
const settings = {primaryAnchor: 0, backupAnchor: 1, start: 2, end: 6, fade: 0};
const windows = [{from: 0, to: 2}, {from: 6, to: 8}];
const fixedDecision = Object.freeze({mode: 'fixed', wiringId: 'w0'});
const planOf = (patch = {}, revision = 1) =>
  makePlan(makeClock(primary, backup, 0, 1), {...settings, windows, decision: fixedDecision, ...patch}, revision);
const kept = new Int16Array([-300, 17, 2047]);

function memory() {
  const storage = new Map();
  return {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)};
}

function withJunk(buffer) {
  const out = new Uint8Array(buffer.byteLength + 10);
  const bytes = new Uint8Array(buffer);
  out.set(bytes.slice(0, 12));
  out.set(new TextEncoder().encode('JUNK'), 12);
  out.set([1, 0, 0, 0, 255, 0], 16);
  out.set(bytes.slice(12), 22);
  new DataView(out.buffer).setUint32(4, out.byteLength - 8, true);
  return out.buffer;
}

test('odd padded auxiliary RIFF chunk preserves signed samples', () => {
  const original = encodeWav(audio(kept));
  assert.deepEqual(decodeWav(withJunk(original)).samples, kept);
});

test('interleaved PCM can contain both signed end points', () => {
  const ref = audio([-32768, 32767, -1, 0], 2, 48000);
  assert.deepEqual(decodeWav(encodeWav(ref)), ref);
});

test('a mono file round trips a single frame', () => {
  assert.deepEqual(decodeWav(encodeWav(audio([-4]))), audio([-4]));
});

test('decoder rejects a truncated RIFF container', () => {
  assert.throws(() => decodeWav(encodeWav(audio([1, 2])).slice(0, -1)), /container length/);
});

test('decoder rejects a false WAVE signature', () => {
  const buf = encodeWav(audio([1, 2]));
  new DataView(buf).setUint8(8, 0);
  assert.throws(() => decodeWav(buf), /signature/);
});

test('decoder rejects an unsupported floating point declaration', () => {
  const buf = encodeWav(audio([1, 2]));
  new DataView(buf).setUint16(20, 3, true);
  assert.throws(() => decodeWav(buf), /16-bit/);
});

test('decoder rejects a false block alignment', () => {
  const buf = encodeWav(audio([1, 2]));
  new DataView(buf).setUint16(32, 4, true);
  assert.throws(() => decodeWav(buf), /16-bit/);
});

test('encoder rejects sample length not matching the stated frame count', () => {
  assert.throws(() => encodeWav({...audio([3, 4]), frames: 1}), /layout/);
});

test('opening a source identifies raw bytes rather than the display name', async () => {
  const encoded = encodeWav(audio([1, -2]));
  const old = await openSource(encoded, 'take1.wav');
  const renamed = await openSource(encoded, 'take2.wav');
  assert.equal(renamed.sha256, old.sha256);
  assert.match(old.sha256, /^[a-f0-9]{64}$/);
  assert.notEqual(renamed.name, old.name);
});

test('negative synchronization offset opens the backup at the correct frame', () => {
  const clock = makeClock(primary, backup, 3, 1);
  assert.equal(backupFrame(clock, 2), 0);
  assert.throws(() => backupFrame(clock, 1), /no matching/);
});

test('positive synchronization offset advances the backup cursor', () => {
  const clock = makeClock(primary, backup, 0, 2);
  assert.equal(backupFrame(clock, 0), 2);
  assert.equal(clock.end, primary.frames);
});

test('clock rejects different sample rates', () => {
  assert.throws(() => makeClock(primary, {...backup, rate: 16000}, 0, 0), /same sample rate/);
});

test('fractional sync positions are unrepresentable', () => {
  assert.throws(() => makeClock(primary, backup, 2.5, 0), /whole frame/);
});

test('a sync point exactly at the end is absent', () => {
  assert.throws(() => makeClock(primary, backup, primary.frames, 0), /Primary sync/);
});

test('backup undercoverage by one frame rejects the repair', () => {
  const clock = makeClock(primary, {...backup, frames: 6}, 0, 1);
  const smallWindows = [{from: 0, to: 2}, {from: 3, to: 5}];
  assert.throws(() => makePlan(clock, {start: 2, end: 6, fade: 0, windows: smallWindows, decision: fixedDecision}, 1), /no matching/);
  assert.equal(makePlan(clock, {start: 2, end: 5, fade: 0, windows: smallWindows, decision: fixedDecision}, 1).backupEnd, 6);
});

test('one-frame and overlapping fades are rejected before render', () => {
  assert.throws(() => planOf({fade: 1}), /two frames/);
  assert.throws(() => planOf({fade: 3}), /not overlap/);
  assert.equal(planOf({fade: 0}).fade, 0);
});

test('repair may end exactly one past the last primary frame', () => {
  assert.equal(planOf({start: 0, end: 8}).end, 8);
});

test('an end equal to start has no sample range', () => {
  assert.throws(() => planOf({start: 2, end: 2}), /End must follow/);
});

test('raised cosine is symmetric and reaches each source at its boundary', () => {
  const p = planOf({start: 1, end: 7, fade: 3});
  const observed = Array.from({length: 8}, (_, frame) => backupWeight(p, frame));
  const exact = [0, 0, 0.5, 1, 1, 0.5, 0, 0];
  assert.ok(observed.every((value, index) => Math.abs(value - exact[index]) < 1e-8));
});

test('hard edit is zero outside and entirely backup inside', () => {
  const p = planOf();
  assert.deepEqual([1, 2, 5, 6].map(frame => backupWeight(p, frame)), [0, 1, 1, 0]);
});

test('stereo blend preserves both real channels and outside integers', () => {
  const L = [120, -140, 230, -260, 310, -340, 420, -450, 510, -560, 620, -660, 710, -770, 820, -880];
  const R = [905, 310, -720, 150, 1030, -2030, 1040, 480, -550, 2050, -1060, 260, 1070, -270, 380, -1080];
  const interleave = (a, b) => a.flatMap((value, index) => [value, b[index]]);
  const left = audio(interleave(L, R), 2);
  const right = audio(interleave(L.map(v => Math.round(v * 1.05 + 30)), R.map(v => Math.round(v * 0.9 - 25))), 2);
  const clock = makeClock(left, right, 0, 0);
  const win = [{from: 0, to: 8}, {from: 8, to: 16}];
  const reports = win.map(w => analyzeWindow(left, right, clock, w.from, w.to));
  const decision = decideWiring(reports, 'fixed', NaN, {start: 2, end: 12});
  const plan = makePlan(clock, {start: 2, end: 12, fade: 2, windows: win, decision}, 3);
  const out = mixAudio(left, right, plan);
  assert.equal(out.samples[0], left.samples[0]);
  assert.equal(out.samples[1], left.samples[1]);
  for (let frame = 4; frame < 10; frame++) {
    for (let ch = 0; ch < 2; ch++) assert.equal(out.samples[frame * 2 + ch], right.samples[frame * 2 + ch]);
  }
  assert.equal(out.samples[14 * 2], left.samples[14 * 2]);
  assert.equal(out.frames, 16);
});

test('hard mix uses the configured backup offset', () => {
  assert.deepEqual([...mixAudio(primary, backup, planOf()).samples], [0, 10, 300, 400, 500, 600, 60, 70]);
});

test('mix leaves both input buffers untouched', () => {
  const a = new Int16Array(primary.samples), b = new Int16Array(backup.samples);
  mixAudio(primary, backup, planOf());
  assert.deepEqual(primary.samples, a);
  assert.deepEqual(backup.samples, b);
});

test('mix cannot replay a plan after a source shape change', () => {
  assert.throws(() => mixAudio(primary, {...backup, frames: 9}, planOf()), /layout changed/);
});

test('mixed output carries the current plan revision', () => {
  assert.equal(mixAudio(primary, backup, planOf({}, 18)).revision, 18);
});

test('evidence catches the earliest out-of-window changed frame', () => {
  const p = planOf();
  const result = mixAudio(primary, backup, p);
  result.samples[7] = 9;
  result.samples[1] = 8;
  const evidence = inspectMix(primary, backup, result, p);
  assert.equal(evidence.outsideFramesExact, false);
  assert.equal(evidence.firstOutsideError, 1);
});

test('evidence rejects an output from a prior revision', () => {
  const result = mixAudio(primary, backup, planOf({}, 3));
  assert.throws(() => inspectMix(primary, backup, result, planOf({}, 4)), /revision/);
});

test('evidence flags a render that ignores the documented wiring', () => {
  const p = planOf();
  const tampered = mixAudio(primary, backup, p);
  tampered.samples[2 * 1] = -tampered.samples[2 * 1];
  const evidence = inspectMix(primary, backup, tampered, p);
  assert.equal(evidence.wiringExact, false);
  assert.equal(evidence.firstWiringError, 2);
});

test('evidence splits exact exclusive ranges and records the applied wiring', () => {
  const p = planOf({start: 1, end: 7, fade: 2});
  const ledger = inspectMix(primary, backup, mixAudio(primary, backup, p), p);
  assert.deepEqual(ledger.rows.map(row => [row.source, row.from, row.to, row.backupFrom, row.backupTo, row.wiring]),
    [['Primary', 0, 1, null, null, '—'],
      ['Fade in', 1, 3, 2, 4, 'PL<-BL+'],
      ['Backup', 3, 5, 4, 6, 'PL<-BL+'],
      ['Fade out', 5, 7, 6, 8, 'PL<-BL+'],
      ['Primary', 7, 8, null, null, '—']]);
  assert.match(ledgerCsv(ledger), /1,Backup,3,5,4,6,"PL<-BL\+"\n/);
});

test('segmented ledger splits at the switch frame and names both wirings', () => {
  const L = [120, -140, 230, -260, 310, -340, 420, -450, 510, -560, 620, -660, 710, -770, 820, -880];
  const R = [905, 310, -720, 150, 1030, -2030, 1040, 480, -550, 2050, -1060, 260, 1070, -270, 380, -1080];
  const interleave = (a, b) => a.flatMap((value, index) => [value, b[index]]);
  const left = audio(interleave(L, R), 2);
  const right = audio(interleave(L.map(v => Math.round(v * 1.05 + 30)), R.map(v => Math.round(v * 0.9 - 25))), 2);
  const clock = makeClock(left, right, 0, 0);
  const win = [{from: 0, to: 6}, {from: 10, to: 16}];
  const reports = win.map(w => analyzeWindow(left, right, clock, w.from, w.to));
  const straight = reports.flatMap(r => r.rows).find(r => r.id === 'w0');
  const swapped = reports.flatMap(r => r.rows).find(r => r.id === 'w4');
  assert.ok(straight && swapped);
  const decision = Object.freeze({mode: 'segmented', switchFrame: 8,
    earlyWiringId: 'w0', lateWiringId: 'w4', earlyWindow: [0, 6], lateWindow: [10, 16]});
  const plan = makePlan(clock, {start: 2, end: 14, fade: 0, windows: win, decision}, 2);
  assert.equal(wiringForFrame(plan, 7).id, 'w0');
  assert.equal(wiringForFrame(plan, 8).id, 'w4');
  const evidence = inspectMix(left, right, mixAudio(left, right, plan), plan);
  assert.equal(evidence.wiringExact, true);
  const backupRows = evidence.rows.filter(row => row.source === 'Backup');
  assert.deepEqual(backupRows.map(row => [row.from, row.to, row.wiringId]),
    [[2, 8, 'w0'], [8, 14, 'w4']]);
  assert.match(ledgerCsv(evidence), /PL<-BR\+ PR<-BL\+/);
});

test('plan rejects a switch frame outside the repair range or straddling a window', () => {
  const clock = makeClock(primary, backup, 0, 1);
  const decision = Object.freeze({mode: 'segmented', switchFrame: 7,
    earlyWiringId: 'w0', lateWiringId: 'w1', earlyWindow: [0, 2], lateWindow: [6, 8]});
  assert.throws(() => makePlan(clock, {...settings, windows, decision}, 1), /within the repair range/);
  const straddle = Object.freeze({mode: 'segmented', switchFrame: 4,
    earlyWiringId: 'w0', lateWiringId: 'w1', earlyWindow: [0, 2], lateWindow: [6, 8]});
  assert.doesNotThrow(() => makePlan(clock, {...settings, windows, decision: straddle}, 1));
});

test('plan requires two windows and a valid decision', () => {
  const clock = makeClock(primary, backup, 0, 1);
  assert.throws(() => makePlan(clock, {...settings, windows: [windows[0]], decision: fixedDecision}, 1), /Two wiring/);
  assert.throws(() => makePlan(clock, {...settings, windows, decision: null}, 1), /wiring decision/);
});

test('whole-track repair has no empty ledger entries', () => {
  const p = planOf({start: 0, end: 8});
  assert.deepEqual(inspectMix(primary, backup, mixAudio(primary, backup, p), p).rows.map(row => row.source), ['Backup']);
});

test('checksum change blocks reopening even with the same length', () => {
  const store = memory();
  const reports = windows.map(w => ({from: w.from, to: w.to, status: 'decisive', best: {id: 'w0'},
    rows: [{id: 'w0', score: 1, correlations: [1]}]}));
  saveOrder(store, primary, backup, settings, {revision: 3}, reports, fixedDecision);
  assert.throws(() => reopenOrder(store, primary, {...backup, sha256: 'different'}), /source checksums/);
});

test('editing clears successful previous output and rejects a late publish', () => {
  const revisions = createRevision();
  const first = revisions.begin();
  assert.equal(revisions.publish(first, {revision: first}), true);
  const edited = revisions.begin();
  assert.equal(revisions.output(), null);
  assert.equal(revisions.publish(first, {revision: first}), false);
  assert.equal(revisions.publish(edited, {revision: first}), false);
  assert.equal(revisions.output(), null);
});

test('saved settings are copied into and back out of storage', () => {
  const store = memory();
  const reports = windows.map(w => ({from: w.from, to: w.to, status: 'decisive', best: {id: 'w0'},
    rows: [{id: 'w0', score: 1, correlations: [1]}]}));
  const altered = {...settings};
  saveOrder(store, primary, backup, altered, {revision: 1}, reports, fixedDecision);
  altered.end = 9;
  const reopened = reopenOrder(store, primary, backup);
  const {savedOrder, ...reopenedSettings} = reopened;
  assert.ok(savedOrder);
  assert.deepEqual(reopenedSettings, settings);
  reopened.start = 1;
  const {savedOrder: again, ...storedSettings} = reopenOrder(store, primary, backup);
  assert.equal(storedSettings.start, settings.start);
});

test('reopening re-verifies the saved window evidence and decision', () => {
  const store = memory();
  const reports = windows.map(w => ({from: w.from, to: w.to, status: 'decisive', reason: '',
    best: {id: 'w0'}, second: {id: 'w1'}, rows: [{id: 'w0', score: 1, correlations: [1]}]}));
  saveOrder(store, primary, backup, settings, {revision: 1}, reports, fixedDecision);
  assert.equal(verifySavedOrder(reopenOrder(store, primary, backup).savedOrder, reports, fixedDecision), true);
  const drifted = reports.map(r => ({...r, rows: [{id: 'w0', score: 1, correlations: [0.4]}]}));
  assert.throws(() => verifySavedOrder(reopenOrder(store, primary, backup).savedOrder, drifted, fixedDecision), /no longer match/);
  assert.throws(() => verifySavedOrder(reopenOrder(store, primary, backup).savedOrder, reports,
    {mode: 'fixed', wiringId: 'w1'}), /no longer matches/);
});

test('empty storage cannot invent a saved repair', () => {
  assert.throws(() => reopenOrder(memory(), primary, backup), /No saved order/);
});

test('legacy version-one orders cannot restore a prior result', () => {
  const store = memory();
  store.setItem(cacheKey, JSON.stringify({version: 1, settings}));
  assert.throws(() => reopenOrder(store, primary, backup), /invalid|predates/);
});

test('orders require rendered output, reports and decision before saving', () => {
  assert.throws(() => saveOrder(memory(), primary, backup, settings, null, [], fixedDecision), /valid repair/);
  assert.throws(() => saveOrder(memory(), primary, backup, settings, {revision: 1}, [], fixedDecision), /wiring windows/);
});

test('source evidence preserves magnitude of the most negative signed sample', () => {
  const a = audio([-32768, 120, -140, 230, 310, -340, 420, -450, 510, -560, 620, -660, 710, -770, 820, -880]);
  const b = audio(a.samples.map((value, index) => index === 0 ? -30000 : Math.round(value * 1.05 + 20)));
  const clock = makeClock(a, b, 0, 0);
  const win = [{from: 0, to: 8}, {from: 8, to: 16}];
  const reports = win.map(w => analyzeWindow(a, b, clock, w.from, w.to));
  const decision = decideWiring(reports, 'fixed', NaN, {start: 1, end: 3});
  const p = makePlan(clock, {start: 1, end: 3, fade: 0, windows: win, decision}, 1);
  assert.equal(inspectMix(a, b, mixAudio(a, b, p), p).peak, 32768);
});
