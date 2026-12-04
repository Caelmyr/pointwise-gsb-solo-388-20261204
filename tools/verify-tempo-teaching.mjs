// End-to-end verification of the tempo teaching pair, mirroring the field
// procedure: seam 0 first, then seam 24, then confirm seam 3800 is refused.
import {readFileSync} from 'node:fs';
import {decodeWav} from '../src/wav.mjs';
import {makeTempoPlan} from '../src/tempoPlan.mjs';
import {renderTempoDrafts} from '../src/tempoMix.mjs';
import {inspectTempo} from '../src/tempoEvidence.mjs';

function load(name) {
  const buffer = readFileSync(new URL(`../data/${name}`, import.meta.url));
  return decodeWav(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
}

function goertzel(samples, channels, from, to, channel, frequency, rate) {
  const coeff = 2 * Math.cos((2 * Math.PI * frequency) / rate);
  let s0 = 0, s1 = 0, s2 = 0;
  for (let frame = from; frame < to; frame++) {
    s0 = samples[frame * channels + channel] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function dominant(samples, channels, from, to, channel, rate) {
  let best = NaN, bestEnergy = -Infinity;
  for (let f = 50; f < rate / 2; f += 4) {
    const energy = goertzel(samples, channels, from, to, channel, f, rate);
    if (energy > bestEnergy) { bestEnergy = energy; best = f; }
  }
  return best;
}

const primary = load('tempo-teaching-primary.wav');
const backup = load('tempo-teaching-backup.wav');
const base = {
  primaryStart: 4000, primaryEnd: 12000, backupStart: 4000, backupEnd: 16000,
  blockFrom: 9976, blockTo: 10024, blockCenter: 10000, blockLanding:7600,
};

for (const seam of [0, 24]) {
  const plan = makeTempoPlan(primary, backup, {...base, seam}, 1);
  const drafts = renderTempoDrafts(primary, backup, plan);
  const evidence = inspectTempo(primary, backup, plan, drafts);
  console.log(`--- seam ${seam} ---`);
  console.log('landing block', plan.blockLandingFrom, plan.blockLandingTo,
    'ratios', plan.pre.ratio.toFixed(4), plan.post.ratio.toFixed(4));
  console.log('wsola checks', evidence.drafts.wsola);
  for (const [label, draft] of [['delivery', drafts.wsola], ['control', drafts.resample]]) {
    for (const [from, to] of [[4600, 6600], [8800, 10800]]) {
      const left = dominant(draft.samples, 2, from, to, 0, 8000);
      const right = dominant(draft.samples, 2, from, to, 1, 8000);
      console.log(label, `[${from},${to})`, 'left', left, 'right', right);
    }
  }
}

try {
  makeTempoPlan(primary, backup, {...base, seam: 3800}, 1);
  console.error('FAIL: seam 3800 was accepted');
  process.exit(1);
} catch (error) {
  console.log('seam 3800 refused:', error.message);
}
