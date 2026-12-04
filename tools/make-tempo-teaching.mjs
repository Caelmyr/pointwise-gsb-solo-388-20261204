// Generates the strike-anchored tempo teaching pair.
// Run from the repository root: node --no-experimental-global-navigator tools/make-tempo-teaching.mjs
import {encodeWav} from '../src/wav.mjs';
import {writeFileSync} from 'node:fs';

const rate = 8000;
const channels = 2;
const frames = 20000;
const primaryBadFrom = 4000;
const primaryBadTo = 12000;
const backupFrom = 4000;
const backupTo = 16000;
const blockFrom = 9976;
const blockTo = 10024;
const blockCenter = 10000;

function tone(amplitude, frequency, frame) {
  return Math.round(amplitude * Math.sin((2 * Math.PI * frequency * frame) / rate));
}

const primarySamples = new Int16Array(frames * channels);
const backupSamples = new Int16Array(frames * channels);

for (let frame = 0; frame < frames; frame++) {
  const left = tone(9000, 500, frame);
  const right = tone(7000, 750, frame);
  // The primary bad interval carries no usable signal.
  if (frame < primaryBadFrom || frame >= primaryBadTo) {
    primarySamples[frame * 2] = left;
    primarySamples[frame * 2 + 1] = right;
  }
  // The backup keeps sounding through its whole source interval.
  if (frame >= backupFrom && frame < backupTo) {
    backupSamples[frame * 2] = left;
    backupSamples[frame * 2 + 1] = right;
  }
}

// The marked strike block is silence except for the single center impulse,
// different on each channel so a channel swap would be visible.
for (let frame = blockFrom; frame < blockTo; frame++) {
  backupSamples[frame * 2] = 0;
  backupSamples[frame * 2 + 1] = 0;
}
backupSamples[blockCenter * 2] = 25000;
backupSamples[blockCenter * 2 + 1] = -20000;

writeFileSync(
  new URL('../data/tempo-teaching-primary.wav', import.meta.url),
  Buffer.from(encodeWav({rate, channels, frames, samples: primarySamples})),
);
writeFileSync(
  new URL('../data/tempo-teaching-backup.wav', import.meta.url),
  Buffer.from(encodeWav({rate, channels, frames, samples: backupSamples})),
);

console.log('wrote data/tempo-teaching-primary.wav and data/tempo-teaching-backup.wav');
