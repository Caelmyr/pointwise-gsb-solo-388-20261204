import assert from 'node:assert/strict';
import test from 'node:test';
import {buildWarp, coversRange, evaluateAt, fitGlobal, fitPiecewise, segmentAt, validateAnchors, warpReport} from '../src/warp.mjs';

const pairs = [
  {primary:768, backup:901},
  {primary:2400, backup:2528},
  {primary:6400, backup:6540},
  {primary:10400, backup:10572},
  {primary:14000, backup:14185},
];
const PRIMARY_FRAMES = 16000;
const BACKUP_FRAMES = 16384;

test('anchors must advance in primary order with the offending row named', () => {
  const bad = [...pairs.slice(0, 2), {primary:2000, backup:3000}, ...pairs.slice(2)];
  assert.throws(() => validateAnchors(bad, PRIMARY_FRAMES, BACKUP_FRAMES), /pair 3/);
});

test('one backup frame cannot serve two different primary frames', () => {
  const bad = [{primary:10, backup:20}, {primary:30, backup:20}];
  assert.throws(() => validateAnchors(bad, PRIMARY_FRAMES, BACKUP_FRAMES), /already assigned/);
});

test('backward primary frames are rejected with both row numbers', () => {
  const bad = [{primary:30, backup:40}, {primary:20, backup:50}];
  assert.throws(() => validateAnchors(bad, PRIMARY_FRAMES, BACKUP_FRAMES), /pair 2/);
});

test('a frame outside either recording names the pair and the limit', () => {
  assert.throws(() => validateAnchors([{primary:-1, backup:0}], PRIMARY_FRAMES, BACKUP_FRAMES), /primary frame -1/);
  assert.throws(() => validateAnchors([{primary:0, backup:16384}], PRIMARY_FRAMES, BACKUP_FRAMES), /backup frame 16384/);
});

test('fractional or non-numeric pair values cannot be heard', () => {
  assert.throws(() => validateAnchors([{primary:1.5, backup:2}], PRIMARY_FRAMES, BACKUP_FRAMES), /whole frames/);
  assert.throws(() => validateAnchors([{primary:1, backup:NaN}], PRIMARY_FRAMES, BACKUP_FRAMES), /whole frames/);
});

test('global least squares reproduces the documented slope and residuals', () => {
  const fit = fitGlobal(pairs);
  assert.ok(Math.abs(fit.slope - 1.0044289) < 1e-6);
  assert.ok(Math.abs(fit.maxAbsResidual - 9.8568) < 1e-3);
  assert.equal(fit.residuals.length, 5);
});

test('whole-take method is accepted inside tolerance and rejected beyond it with the worst pair', () => {
  const accepted = buildWarp(pairs, PRIMARY_FRAMES, BACKUP_FRAMES, 'global', 12);
  assert.ok(accepted.maxAbsResidual <= 12);
  assert.throws(() => buildWarp(pairs, PRIMARY_FRAMES, BACKUP_FRAMES, 'global', 2),
    error => /pair 3/.test(error.message) && /9\.8568/.test(error.message));
});

test('piecewise warp lands exactly on every heard pair', () => {
  const warp = buildWarp(pairs, PRIMARY_FRAMES, BACKUP_FRAMES, 'piecewise', 2);
  for (const {primary, backup} of pairs) {
    assert.equal(evaluateAt(warp, primary), backup);
  }
});

test('piecewise interpolation between anchors follows the anchor ratio', () => {
  const warp = fitPiecewise(pairs);
  // halfway in primary frames inside segment 2
  const frame = (2400 + 6400) / 2;
  assert.equal(evaluateAt(warp, frame), (2528 + 6540) / 2);
});

test('piecewise map extrapolates with the end segment rates', () => {
  const warp = fitPiecewise(pairs);
  const before = evaluateAt(warp, 0);
  assert.ok(before < 901);
  const lastSlope = (14185 - 10572) / (14000 - 10400);
  assert.equal(evaluateAt(warp, 15000), 14185 + lastSlope * 1000);
});

test('segment locator marks extrapolation outside the heard span', () => {
  const warp = fitPiecewise(pairs);
  assert.equal(segmentAt(warp, 2400).extrapolated, null);
  assert.equal(segmentAt(warp, 100).extrapolated, 'before');
  assert.equal(segmentAt(warp, 15000).extrapolated, 'after');
});

test('the largest rate change is the 2400 boundary between segments one and two', () => {
  const report = warpReport(fitPiecewise(pairs));
  assert.equal(report.largestRateChange.atPrimary, 2400);
  assert.equal(report.largestRateChange.fromSegment, 0);
  assert.equal(report.largestRateChange.toSegment, 1);
  assert.ok(Math.abs(report.largestRateChange.deltaPercent - 0.60637) < 1e-4);
});

test('anchor drops are reported in both clock frames', () => {
  const report = warpReport(fitPiecewise(pairs));
  assert.deepEqual(report.anchorDrops.map(row => row.drop), [133, 128, 140, 172, 185]);
});

test('single pair yields the legacy constant offset map', () => {
  const warp = buildWarp([{primary:2400, backup:2528}], PRIMARY_FRAMES, BACKUP_FRAMES, 'single', 2);
  assert.equal(evaluateAt(warp, 0), 128);
  assert.equal(evaluateAt(warp, 7680), 7808);
});

test('one pair refuses rate-fitting methods', () => {
  assert.throws(() => buildWarp([{primary:2400, backup:2528}], PRIMARY_FRAMES, BACKUP_FRAMES, 'global', 2), /single-pair/);
});

test('multiple pairs refuse the single-pair method', () => {
  assert.throws(() => buildWarp(pairs, PRIMARY_FRAMES, BACKUP_FRAMES, 'single', 2), /needs exactly one heard pair/);
});

test('coverage rejects a window whose coordinate runs past the backup', () => {
  const warp = buildWarp([{primary:0, backup:100}, {primary:100, backup:300}], PRIMARY_FRAMES, BACKUP_FRAMES, 'piecewise', 2);
  const coverage = coversRange(warp, 15900, 16000, BACKUP_FRAMES);
  assert.equal(coverage.ok, false);
  assert.match(coverage.reason, /backup ends at frame/);
});

test('coverage rejects negative coordinates before frame zero', () => {
  const warp = buildWarp([{primary:1000, backup:10}], PRIMARY_FRAMES, BACKUP_FRAMES, 'single', 2);
  const coverage = coversRange(warp, 0, 10, BACKUP_FRAMES);
  assert.equal(coverage.ok, false);
  assert.match(coverage.reason, /before frame 0/);
});

test('the documented repair window stays fully inside the drifting backup', () => {
  const warp = buildWarp(pairs, PRIMARY_FRAMES, BACKUP_FRAMES, 'piecewise', 2);
  const coverage = coversRange(warp, 4980, 7680, BACKUP_FRAMES);
  assert.equal(coverage.ok, true);
  assert.ok(Math.abs(coverage.first - 5115.74) < 1e-6);
  assert.ok(Math.abs(coverage.last - 7829.232) < 1e-6);
});
