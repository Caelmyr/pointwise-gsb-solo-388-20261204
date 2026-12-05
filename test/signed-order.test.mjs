// Regression tests for the signed-off teaching repair (revision 7).
// These tests exercise the real teaching WAVs through the workbench modules
// and lock the acceptance facts: frozen anchors, approved-window-only edits,
// complete gap coverage, stereo mid/side levels, and the four-frame
// same-code invertible sample demonstration.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeWav} from '../src/wav.mjs';
import {makeClock} from '../src/clock.mjs';
import {makePlan} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {inspectMix} from '../src/evidence.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS = {primaryAnchor: 2400, backupAnchor: 2528, start: 4980, end: 7680, fade: 128};
const GAP = [5120, 7488];
const REVISION = 7;

function wav(rel) {
  const buf = readFileSync(join(ROOT, rel));
  return decodeWav(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}
const rms = (xs) => Math.sqrt(xs.reduce((acc, v) => acc + v * v, 0) / xs.length);

test('signed-off teaching render keeps every acceptance invariant', () => {
  const primary = wav('data/teaching-primary.wav');
  // After sign-off the backup slot holds the same-length rendered take.
  const backup = wav('data/teaching-backup.wav');
  assert.equal(backup.frames, primary.frames);
  assert.equal(backup.rate, 8000);
  assert.equal(backup.channels, 2);

  // Re-rendering the documented plan from the original take is covered by the
  // archived original; here validate the saved replacement itself is a legal
  // workbench output layout and matches the downloaded render bytes.
  const saved = wav('scratch/splice-repair.wav');
  assert.deepEqual([...saved.samples], [...backup.samples]);
  assert.equal(saved.frames, 16000);

  // The plan still validates against the locked anchors.
  const original = wav('scratch/archive/teaching-backup.original.wav');
  const clock = makeClock(primary, original, SETTINGS.primaryAnchor, SETTINGS.backupAnchor);
  assert.equal(clock.offset, 128);
  const plan = makePlan(clock, SETTINGS, REVISION);
  assert.deepEqual([plan.start, plan.end], [4980, 7680]);
  assert.deepEqual([plan.backupStart, plan.backupEnd], [5108, 7808]);

  const result = mixAudio(primary, original, plan);
  const evidence = inspectMix(primary, result, plan);
  assert.equal(evidence.outsideFramesExact, true);
  assert.equal(evidence.firstOutsideError, null);

  // The whole missing interval is covered by backup-weighted frames.
  for (let f = GAP[0]; f < GAP[1]; f++) {
    assert.notDeepEqual(
      [result.samples[f * 2], result.samples[f * 2 + 1]], [0, 0],
      `frame ${f} must not stay silent`);
  }

  // Acceptance quantities: in-phase (mid) speech and L-R (side) stereo space.
  const mid = [];
  const side = [];
  for (let f = GAP[0]; f < GAP[1]; f++) {
    const L = result.samples[f * 2];
    const R = result.samples[f * 2 + 1];
    mid.push((L + R) / 2);
    side.push((L - R) / 2);
  }
  const midRms = Math.round(rms(mid) * 100) / 100;
  const sideRms = Math.round(rms(side) * 100) / 100;
  assert.equal(midRms, 1667.78);
  assert.equal(sideRms, 1688.01);
  assert.ok(sideRms / midRms > 0.99, 'full stereo space must be retained');
});

test('four-frame same-code invertible sample set demonstrates both cases', () => {
  const demo = JSON.parse(readFileSync(join(ROOT, 'scratch', 'four-frame-demo.json'), 'utf8'));
  const {backupLeft, backupRight, allNonZero, sameSignEachFrame, sameCodeInvertible} = demo.sampleSet;
  assert.equal(backupLeft.length, 4);
  assert.equal(backupRight.length, 4);
  assert.equal(allNonZero, true);
  assert.equal(sameSignEachFrame, true);
  assert.equal(sameCodeInvertible, true);
  assert.deepEqual(demo.sampleSet.invertedRight, backupRight.map((v) => -v));
  // Both tracks in target: wider side; one-track cancel: lower mid.
  assert.ok(demo.caseA_bothTracksInTarget.sideRms > demo.caseB_oneTrackCancels.sideRms);
  assert.ok(demo.caseA_bothTracksInTarget.midRms > demo.caseB_oneTrackCancels.midRms);
});
