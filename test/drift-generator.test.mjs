import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeWav, encodeWav} from '../src/wav.mjs';
import {ANCHORS, buildDriftBackup, originalCoordinateFor} from '../tools/generate-drift-backup.mjs';

function stereo(frames, fill) {
  const samples = new Int16Array(frames * 2);
  for (let frame = 0; frame < frames; frame++) {
    const [left, right] = fill(frame);
    samples[frame * 2] = left;
    samples[frame * 2 + 1] = right;
  }
  return {rate:8000, channels:2, frames, samples};
}

test('each dictated anchor is copied back from the exact original frame', () => {
  const original = stereo(16384, frame => [frame % 32000 - 16000, (frame * 7) % 1000 - 500]);
  const drift = buildDriftBackup(original);
  for (const {frame, source} of ANCHORS) {
    assert.deepEqual([drift.samples[frame * 2], drift.samples[frame * 2 + 1]],
      [original.samples[source * 2], original.samples[source * 2 + 1]]);
  }
});

test('interpolated frames follow the anchor ratio on both channels', () => {
  const original = stereo(4000, frame => [frame * 2 - 4000, 3000 - frame]);
  const anchors = [{frame:10, source:8}, {frame:30, source:24}];
  const drift = buildDriftBackup(original, anchors);
  const coordinate = originalCoordinateFor(anchors, 20);
  assert.equal(coordinate, 16);
  assert.equal(drift.samples[40], original.samples[32]);
  assert.equal(drift.samples[41], original.samples[33]);
});

test('negative head coordinates clamp to the first original frame', () => {
  const original = stereo(200, frame => [frame + 1, frame + 2]);
  const anchors = [{frame:10, source:1}, {frame:50, source:45}];
  const drift = buildDriftBackup(original, anchors);
  // extrapolated coordinate at frame 0 is negative, so it must equal frame 0.
  assert.ok(originalCoordinateFor(anchors, 0) < 0);
  assert.deepEqual([drift.samples[0], drift.samples[1]], [original.samples[0], original.samples[1]]);
});

test('the rebuilt take keeps the full frame count and round trips through WAV', () => {
  const original = decodeWav(encodeWav(stereo(300, frame => [frame, -frame])));
  const drift = buildDriftBackup(original, [{frame:5, source:4}, {frame:120, source:128}, {frame:250, source:240}]);
  const reopened = decodeWav(encodeWav(drift));
  assert.equal(reopened.frames, 300);
  assert.deepEqual(reopened.samples, drift.samples);
});

test('the coordinate map is monotonic across the whole take', () => {
  const anchors = ANCHORS;
  let previous = -Infinity;
  for (let frame = 0; frame < 16384; frame++) {
    const coordinate = Math.min(16383, Math.max(0, originalCoordinateFor(anchors, frame)));
    assert.ok(coordinate >= previous);
    previous = coordinate;
  }
});
