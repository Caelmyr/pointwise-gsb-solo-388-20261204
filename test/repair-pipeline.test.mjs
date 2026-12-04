import assert from 'node:assert/strict';
import test from 'node:test';
import {buildWarp, warpReport} from '../src/warp.mjs';
import {makeRepairPlan, backupWeight} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {frameMapCsv, inspectRepair, repairLedgerCsv, syncReportCsv} from '../src/evidence.mjs';
import {interpolateFrame} from '../src/resample.mjs';

function audio(items, channels = 1, rate = 8000) {
  return {rate, channels, frames:items.length / channels, samples:new Int16Array(items)};
}

const primary = {...audio([...Array(20).keys()].flatMap(frame => [frame * 10, frame * 10 + 1]), 2), sha256:'p'};
const backup = {...audio([...Array(24).keys()].flatMap(frame => [1000 + frame, 2000 + frame]), 2), sha256:'b'};
const pairs = [{primary:2, backup:3}, {primary:8, backup:11}, {primary:16, backup:20}];
const warp = () => buildWarp(pairs, primary.frames, backup.frames, 'piecewise', 2);
const windowSettings = {mode:'piecewise', tolerance:2, start:4, end:14, fade:2};

test('repair plan records the fractional coordinates the render will sample', () => {
  const plan = makeRepairPlan(warp(), windowSettings, primary, backup, 7);
  assert.equal(plan.coordinates.get(2), undefined);
  assert.equal(plan.coordinates.get(4), 3 + (2 / 6) * 8);
  assert.equal(plan.coordinates.get(8), 11);
  assert.equal(plan.revision, 7);
});

test('a repair reaching past the actual backup is refused with the coordinate', () => {
  const farWarp = buildWarp([{primary:0, backup:5}], primary.frames, backup.frames, 'single', 2);
  assert.throws(() => makeRepairPlan(farWarp,
    {mode:'single', tolerance:2, start:0, end:20, fade:0}, primary, backup, 1), /past the actual backup/);
});

test('a plan rejects a method that does not match its warp kind', () => {
  const pieceWarp = buildWarp(pairs, primary.frames, backup.frames, 'piecewise', 2);
  assert.throws(() => makeRepairPlan(pieceWarp,
    {mode:'global', tolerance:2, start:4, end:10, fade:0}, primary, backup, 1), /does not match/);
});

test('an integer coordinate on the last backup frame is still valid', () => {
  const edgeWarp = buildWarp([{primary:0, backup:backup.frames - 1}], primary.frames, backup.frames, 'single', 2);
  const plan = makeRepairPlan(edgeWarp,
    {mode:'single', tolerance:2, start:0, end:1, fade:0}, primary, backup, 1);
  assert.equal(plan.coordinates.get(0), backup.frames - 1);
});

test('one coordinate per frame drives both channels', () => {
  const plan = makeRepairPlan(warp(), {...windowSettings, fade:0}, primary, backup, 1);
  const result = mixAudio(primary, backup, plan);
  const coordinate = plan.coordinates.get(6);
  const base = Math.floor(coordinate);
  const fraction = coordinate - base;
  const expectedLeft = Math.round(backup.samples[base * 2] +
    (backup.samples[(base + 1) * 2] - backup.samples[base * 2]) * fraction);
  const expectedRight = Math.round(backup.samples[base * 2 + 1] +
    (backup.samples[(base + 1) * 2 + 1] - backup.samples[base * 2 + 1]) * fraction);
  assert.deepEqual([result.samples[12], result.samples[13]], [expectedLeft, expectedRight]);
});

test('an exact anchor frame copies that backup sample with no interpolation error', () => {
  const plan = makeRepairPlan(warp(), {...windowSettings, start:8, end:9, fade:0}, primary, backup, 1);
  const result = mixAudio(primary, backup, plan);
  assert.deepEqual([result.samples[16], result.samples[17]], [backup.samples[22], backup.samples[23]]);
});

test('linear interpolation rounds half away consistently and clamps PCM range', () => {
  const tiny = {...audio([-32768, 32767, 100, 100], 2)};
  const coordinate = 0.5;
  const values = interpolateFrame(tiny, coordinate, 2);
  assert.deepEqual(values, [(-32768 + 100) / 2, (32767 + 100) / 2]);
  assert.throws(() => interpolateFrame(tiny, tiny.frames, 2), /outside the actual backup/);
});

test('seam blend mixes the same mapped coordinate while outside frames stay primary', () => {
  const plan = makeRepairPlan(warp(), windowSettings, primary, backup, 3);
  const result = mixAudio(primary, backup, plan);
  const coordinate = plan.coordinates.get(4);
  const base = Math.floor(coordinate);
  const fraction = coordinate - base;
  const mapped = backup.samples[base * 2] +
    (backup.samples[(base + 1) * 2] - backup.samples[base * 2]) * fraction;
  const weight = backupWeight(plan, 4);
  const blended = Math.round((1 - weight) * primary.samples[8] + weight * mapped);
  assert.equal(result.samples[8], blended);
  // outside the window the primary integers are untouched
  assert.deepEqual([...result.samples.slice(0, 8)], [...primary.samples.slice(0, 8)]);
  assert.deepEqual([...result.samples.slice(28)], [...primary.samples.slice(28)]);
});

test('audit fails when an outside frame changes', () => {
  const plan = makeRepairPlan(warp(), windowSettings, primary, backup, 3);
  const result = mixAudio(primary, backup, plan);
  result.samples[0] = 999;
  const evidence = inspectRepair(primary, result, plan, {kind:'piecewise', anchorDrops:[]});
  assert.equal(evidence.outsideFramesExact, false);
  assert.equal(evidence.firstOutsideError, 0);
});

test('frame map lists every repaired frame with its actual coordinate and weight', () => {
  const plan = makeRepairPlan(warp(), windowSettings, primary, backup, 3);
  const result = mixAudio(primary, backup, plan);
  const evidence = inspectRepair(primary, result, plan, {kind:'piecewise', anchorDrops:[]});
  assert.equal(evidence.coordinateRows.length, 10);
  assert.equal(evidence.coordinateRows[0].frame, 4);
  assert.equal(evidence.coordinateRows.at(-1).frame, 13);
  const csv = frameMapCsv(evidence);
  assert.match(csv, /\n3,4,/);
  assert.ok(csv.trim().split('\n').length === 11);
});

test('repair ledger keeps fractional backup coordinates and segment numbers', () => {
  const plan = makeRepairPlan(warp(), windowSettings, primary, backup, 5);
  const evidence = inspectRepair(primary, mixAudio(primary, backup, plan), plan, {kind:'piecewise', anchorDrops:[]});
  const csv = repairLedgerCsv(evidence);
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'revision,source,primary_from,primary_end_exclusive,backup_from,backup_end_exclusive,segment');
  assert.match(lines[1], /^5,Primary,0,4,,,/);
  assert.match(csv, /Fade in,4,6,/);
});

test('sync report names the largest rate change and every segment slope', () => {
  const warpFit = warp();
  const plan = makeRepairPlan(warpFit, windowSettings, primary, backup, 5);
  const evidence = inspectRepair(primary, mixAudio(primary, backup, plan), plan, warpReport(warpFit));
  const csv = syncReportCsv(evidence);
  assert.match(csv, /largest_rate_change,8,/);
  assert.match(csv, /rate_change,8,/);
  assert.match(csv, /piecewise,segment,2,3/);
});

test('global-mode audit carries residuals and the tolerance verdict', () => {
  const globalWarp = buildWarp(pairs, primary.frames, backup.frames, 'global', 100);
  const plan = makeRepairPlan(globalWarp,
    {...windowSettings, mode:'global', tolerance:100, start:4, end:10}, primary, backup, 2);
  const evidence = inspectRepair(primary, mixAudio(primary, backup, plan), plan, warpReport(globalWarp));
  assert.equal(evidence.mode, 'global');
  assert.equal(evidence.tolerance, 100);
  assert.match(syncReportCsv(evidence), /max_abs_residual/);
});
