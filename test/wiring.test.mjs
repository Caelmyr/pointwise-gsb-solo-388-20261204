import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeWav, encodeWav} from '../src/wav.mjs';
import {makeClock} from '../src/clock.mjs';
import {analyzeWindow, buildWirings, decideWiring, pearson, rms, wiringById,
  DECISIVE_MARGIN, DECISIVE_R, INDISTINCT_R, SILENCE_RMS} from '../src/wiring.mjs';
import {buildTeachingVariants, withIdenticalChannels, withSilentWindow} from '../tools/variants.mjs';
import {readFileSync} from 'node:fs';

const primary = decodeWav(readFileSync(new URL('../data/teaching-primary.wav', import.meta.url)).buffer.slice(0));
const variants = buildTeachingVariants(readFileSync(new URL('../data/teaching-backup.wav', import.meta.url)).buffer.slice(0));
const clock = makeClock(primary, variants.noSwitch, 2400, 2528);
const W1 = {from: 4200, to: 4700};
const W2 = {from: 7900, to: 8400};
const bounds = {start: 4980, end: 7680};
const settingsWindows = [W1, W2];

function audio(items, channels = 2, rate = 8000) {
  return {rate, channels, frames: items.length / channels, samples: new Int16Array(items)};
}

function clockFor(a, b) {
  return makeClock(a, b, 0, 0);
}

test('stereo offers exactly the eight bijective signed wiring candidates', () => {
  const wirings = buildWirings(2);
  assert.equal(wirings.length, 8);
  const permutations = new Set(wirings.map(w => w.map.map(part => part.backupChannel).join(',')));
  assert.deepEqual([...permutations].sort(), ['0,1', '1,0']);
  assert.equal(new Set(wirings.map(w => w.label)).size, 8);
  for (const wiring of wirings) {
    const backups = wiring.map.map(part => part.backupChannel).sort();
    assert.deepEqual(backups, [0, 1]);
    assert.deepEqual(wiring.map.map(part => part.primaryChannel), [0, 1]);
  }
  assert.equal(wiringById(wirings, 'w0').label, 'PL<-BL+ PR<-BR+');
  assert.throws(() => wiringById(wirings, 'nope'), /Unknown wiring/);
});

test('mono candidates only choose polarity', () => {
  const wirings = buildWirings(1);
  assert.deepEqual(wirings.map(w => w.label), ['PL<-BL+', 'PL<-BL-']);
});

test('pearson is signed, symmetric and detects exact polarity inversion', () => {
  const x = [1, -2, 3, -4, 5, 900, -7];
  const y = x.map(v => -3 * v + 2);
  assert.ok(Math.abs(pearson(x, y) + 1) < 1e-12);
  assert.ok(Math.abs(pearson(x, x) - 1) < 1e-12);
  assert.equal(pearson(x, new Array(x.length).fill(7)), null);
});

test('rms measures signed 16-bit magnitude', () => {
  assert.equal(rms(new Int16Array([3, -4])), 2.5 * Math.sqrt(2));
  assert.equal(rms(new Int16Array([0, 0, 0])), 0);
});

test('healthy window resolves the straight wiring with high signed correlations', () => {
  const report = analyzeWindow(primary, variants.noSwitch, clock, W1.from, W1.to);
  assert.equal(report.status, 'decisive');
  assert.equal(report.best.id, 'w0');
  assert.equal(report.best.label, 'PL<-BL+ PR<-BR+');
  assert.ok(report.best.correlations.every(value => value > 0.99));
  assert.ok(report.margin > DECISIVE_MARGIN);
  const swapped = report.rows.find(row => row.id === 'w4');
  assert.ok(Math.abs(swapped.correlations[0]) < 0.2);
  const inverted = report.rows.find(row => row.id === 'w3');
  assert.ok(inverted.correlations.every(value => value < -0.99));
});

test('a post-switch window detects the swapped backup wiring', () => {
  const report = analyzeWindow(primary, variants.swap6240, clock, W2.from, W2.to);
  assert.equal(report.status, 'decisive');
  assert.equal(report.best.id, 'w4');
  assert.equal(report.best.label, 'PL<-BR+ PR<-BL+');
});

test('a post-switch window detects both-channel polarity inversion', () => {
  const report = analyzeWindow(primary, variants.polarity6240, clock, W2.from, W2.to);
  assert.equal(report.best.id, 'w3');
  assert.ok(report.best.label.includes('PL<-BL-'));
  assert.ok(report.best.label.includes('PR<-BR-'));
});

test('single-channel inversion is attributed to exactly one microphone', () => {
  const report = analyzeWindow(primary, variants.polarityOne6240, clock, W2.from, W2.to);
  assert.equal(report.best.id, 'w1');
  assert.match(report.best.label, /PL<-BL-/);
  assert.match(report.best.label, /PR<-BR\+/);
});

test('a switch frame cutting through a window makes the window ambiguous rather than averaged away', () => {
  const report = analyzeWindow(primary, variants.swap4450, clock, W1.from, W1.to);
  assert.equal(report.status, 'ambiguous');
  assert.equal(report.decisive, false);
  assert.ok(report.best.score < DECISIVE_R || report.margin < DECISIVE_MARGIN);
  assert.match(report.reason, /correlation|gap/);
});

test('a near-silent window is reported as silent and lists the dead channels', () => {
  const quiet = withSilentWindow(variants.noSwitch, W1.from + clock.offset, W1.to + clock.offset);
  const report = analyzeWindow(primary, quiet, clock, W1.from, W1.to);
  assert.equal(report.status, 'silent');
  assert.deepEqual([...report.silentChannels].sort(), ['BL', 'BR']);
  assert.match(report.reason, new RegExp(SILENCE_RMS));
  assert.equal(report.decisive, false);
});

test('nearly identical stereo channels make left-right ownership indistinct', () => {
  const monoish = withIdenticalChannels(variants.noSwitch, W1.from + clock.offset, W1.to + clock.offset);
  const report = analyzeWindow(primary, monoish, clock, W1.from, W1.to);
  assert.ok(['indistinct', 'ambiguous'].includes(report.status));
  if (report.status === 'indistinct') {
    assert.match(report.reason, /backup L\/R/);
  }
});

test('the indistinct threshold itself is a high absolute correlation', () => {
  assert.ok(INDISTINCT_R > 0.95);
  assert.ok(DECISIVE_R > DECISIVE_MARGIN);
});

test('window ranges must be whole half-open frames inside the synchronized overlap', () => {
  assert.throws(() => analyzeWindow(primary, variants.noSwitch, clock, 4200.5, 4700), /whole/);
  assert.throws(() => analyzeWindow(primary, variants.noSwitch, clock, 4700, 4700), /at least one/);
  assert.throws(() => analyzeWindow(primary, variants.noSwitch, clock, clock.end, clock.end + 1), /whole frame/);
  const shortClock = makeClock(primary, variants.noSwitch, 0, 500);
  assert.equal(shortClock.end, 16384 - 500);
  // A window crossing the synchronized overlap is rejected after the integer-frame checks.
  assert.throws(() => analyzeWindow(primary, variants.noSwitch, shortClock, shortClock.end + 10, shortClock.end + 14), /overlap/);
  assert.throws(() => analyzeWindow(primary, variants.noSwitch, shortClock, shortClock.end - 2, shortClock.end + 4), /overlap/);
  const tiny = clock.first + 1;
  assert.throws(() => analyzeWindow(primary, variants.noSwitch, clock, tiny, tiny + 2), /at least 4/);
});

function reportsFor(variant) {
  return settingsWindows.map(window => analyzeWindow(primary, variant, clock, window.from, window.to));
}

test('fixed mode accepts two windows that support the same wiring', () => {
  const decision = decideWiring(reportsFor(variants.noSwitch), 'fixed', NaN, bounds);
  assert.deepEqual(decision, {mode: 'fixed', wiringId: 'w0'});
});

test('fixed mode refuses when the two windows disagree', () => {
  assert.throws(() => decideWiring(reportsFor(variants.swap6240), 'fixed', NaN, bounds), /disagree/);
});

test('segmented mode requires a whole switch frame inside the repair range', () => {
  const reports = reportsFor(variants.swap6240);
  assert.throws(() => decideWiring(reports, 'segmented', 4979.5, bounds), /whole primary frame/);
  assert.throws(() => decideWiring(reports, 'segmented', 4979, bounds), /within the repair range/);
  assert.throws(() => decideWiring(reports, 'segmented', 7681, bounds), /within the repair range/);
});

test('segmented mode assigns each window to the side it fully occupies', () => {
  const reports = reportsFor(variants.swap6240);
  const decision = decideWiring(reports, 'segmented', 6240, bounds);
  assert.equal(decision.mode, 'segmented');
  assert.equal(decision.switchFrame, 6240);
  assert.equal(decision.earlyWiringId, 'w0');
  assert.equal(decision.lateWiringId, 'w4');
  assert.deepEqual(decision.earlyWindow, [W1.from, W1.to]);
  assert.deepEqual(decision.lateWindow, [W2.from, W2.to]);
});

test('a switch frame inside a window is geometrically rejected, never guessed from the seam', () => {
  const reports = reportsFor(variants.swap4450);
  // Force a decisive-looking but straddling geometry by using the reported windows directly
  // with a switch frame that cuts window 1 in two, proving the check is geometric.
  assert.throws(() => decideWiring([
    {...reports[0], status: 'decisive', decisive: true},
    reports[1],
  ], 'segmented', 4450, {start: 4000, end: 8500}), /one side/);
  assert.throws(() => decideWiring(reports, 'segmented', 4700, bounds), /one side|not decisive/);
});

test('segmented mode refuses an identical wiring on both sides', () => {
  assert.throws(() => decideWiring(reportsFor(variants.noSwitch), 'segmented', 6240, bounds), /same wiring/);
});

test('an indecisive window blocks every decision', () => {
  const reports = reportsFor(variants.swap4450);
  assert.throws(() => decideWiring(reports, 'fixed', NaN, bounds), /not decisive/);
});

test('an unknown mode is rejected', () => {
  assert.throws(() => decideWiring(reportsFor(variants.noSwitch), 'wild', NaN, bounds), /fixed/);
});

test('WAV round trip keeps signed samples used by the analysis', () => {
  const a = audio([-32768, 32767, 0, -1]);
  assert.deepEqual(decodeWav(encodeWav(a)).samples, a.samples);
});
