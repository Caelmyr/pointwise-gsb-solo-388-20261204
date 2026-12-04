// Builds the drifting-clock practice backup from the original teaching
// backup. The new take keeps 16384 frames at 8 kHz stereo; five anchor frames
// are copied back from the original take exactly, and every new frame between
// neighboring anchors is linear interpolation at the anchor ratio. Frames
// outside the anchor span continue the nearest segment and clamp to the
// original take's valid frame range.
//
// Run from the repository root:
//   node tools/generate-drift-backup.mjs \
//     data/teaching-backup.wav data/teaching-backup-drift.wav \
//     data/teaching-backup-drift.manifest.json
import {readFileSync, writeFileSync} from 'node:fs';
import {decodeWav, encodeWav} from '../src/wav.mjs';

// new backup frame -> original backup frame (the five dictated anchors)
export const ANCHORS = [
  {frame:901, source:896},
  {frame:2528, source:2528},
  {frame:6540, source:6528},
  {frame:10572, source:10528},
  {frame:14185, source:14128},
];

export function originalCoordinateFor(anchors, frame) {
  if (frame <= anchors[0].frame) {
    const a = anchors[0];
    const b = anchors[1];
    const slope = (b.source - a.source) / (b.frame - a.frame);
    return a.source + slope * (frame - a.frame);
  }
  for (let index = 0; index < anchors.length - 1; index++) {
    const a = anchors[index];
    const b = anchors[index + 1];
    if (frame <= b.frame) {
      const ratio = (frame - a.frame) / (b.frame - a.frame);
      return a.source + ratio * (b.source - a.source);
    }
  }
  const a = anchors[anchors.length - 2];
  const b = anchors[anchors.length - 1];
  const slope = (b.source - a.source) / (b.frame - a.frame);
  return b.source + slope * (frame - b.frame);
}

export function buildDriftBackup(original, anchors = ANCHORS) {
  const {channels, rate, frames} = original;
  const samples = new Int16Array(original.samples.length);
  for (let frame = 0; frame < frames; frame++) {
    let coordinate = originalCoordinateFor(anchors, frame);
    if (coordinate < 0) coordinate = 0;
    if (coordinate > frames - 1) coordinate = frames - 1;
    const base = Math.floor(coordinate);
    const fraction = coordinate - base;
    for (let ch = 0; ch < channels; ch++) {
      const low = original.samples[base * channels + ch];
      const high = base === frames - 1
        ? low
        : original.samples[(base + 1) * channels + ch];
      const value = low + (high - low) * fraction;
      samples[frame * channels + ch] = Math.round(value);
    }
  }
  return {channels, rate, frames, samples};
}

function main() {
  const [inputPath, outputPath, manifestPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    throw new Error('Usage: node tools/generate-drift-backup.mjs INPUT.wav OUTPUT.wav [MANIFEST.json]');
  }
  const bytes = readFileSync(inputPath);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const original = decodeWav(buffer);
  const drift = buildDriftBackup(original);
  writeFileSync(outputPath, Buffer.from(encodeWav(drift)));
  if (manifestPath) {
    const manifest = {
      generator:'tools/generate-drift-backup.mjs',
      input:inputPath,
      output:outputPath,
      frames:drift.frames,
      rate:drift.rate,
      channels:drift.channels,
      interpolation:'linear',
      outsideAnchorSpan:'extend nearest segment slope, clamp fractional coordinate to [0, frames-1]',
      anchors:ANCHORS,
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
