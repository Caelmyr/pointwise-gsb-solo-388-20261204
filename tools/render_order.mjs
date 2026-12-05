// Production render + acceptance for the teaching repair order.
// Uses the exact workbench modules so integer PCM handling, raised-cosine
// weights, rounding and clipping match the browser render bit-for-bit.
//
// Run from the repository root:
//   node tools/render_order.mjs
//
// Outputs (all in scratch/ so data/ is only replaced at sign-off):
//   scratch/splice-repair.wav        rendered repair (16000 frames, stereo)
//   scratch/splice-ledger.csv        source ledger for the chosen revision
//   scratch/acceptance.json          machine-readable acceptance numbers
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeWav, encodeWav} from '../src/wav.mjs';
import {makeClock} from '../src/clock.mjs';
import {makePlan} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {inspectMix, ledgerCsv} from '../src/evidence.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REVISION = 7; // branch gsb_solo_388_7; fresh revision, never a re-used output

// Locked sync points (clapperboard) and the approved repair window.
// Primary anchor 2400 / backup anchor 2528 are frozen. The chosen splice keeps
// the documented approved window [4980,7680) with the two 128-frame blends:
// it gave the lowest blend deviation from the master in the seam scan while
// keeping full stereo width (see tools/eval_splices.py output).
const SETTINGS = Object.freeze({
  primaryAnchor: 2400,
  backupAnchor: 2528,
  start: 4980,
  end: 7680,
  fade: 128,
});

function wavAt(rel) {
  const buf = readFileSync(join(ROOT, rel));
  return decodeWav(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function rms(values) {
  if (!values.length) return 0;
  return Math.sqrt(values.reduce((acc, v) => acc + v * v, 0) / values.length);
}

function acceptance(primary, result, plan) {
  const {channels, frames} = result;
  const L = (f) => result.samples[f * channels];
  const R = (f) => result.samples[f * channels + 1];
  const gap = (from, to) => {
    const mid = [];
    const side = [];
    for (let f = from; f < to; f++) {
      mid.push((L(f) + R(f)) / 2);   // in-phase speech component
      side.push((L(f) - R(f)) / 2);  // L-R stereo-difference component
    }
    return {midRms: rms(mid), sideRms: rms(side)};
  };
  const GAP = [5120, 7488];
  const head = gap(plan.start, plan.start + plan.fade);
  const tail = gap(plan.end - plan.fade, plan.end);
  const whole = gap(...GAP);
  const evidence = inspectMix(primary, result, plan);

  // Integer-exactness outside the approved window.
  let outsideChanged = 0;
  for (let i = 0; i < primary.samples.length; i++) {
    const frame = Math.floor(i / channels);
    if ((frame < plan.start || frame >= plan.end) && result.samples[i] !== primary.samples[i]) {
      outsideChanged++;
    }
  }
  return {
    revision: plan.revision,
    plan: {start: plan.start, end: plan.end, fade: plan.fade,
           backupStart: plan.backupStart, backupEnd: plan.backupEnd,
           offset: plan.clock.offset},
    frames,
    channels,
    peak: evidence.peak,
    outsideFramesExact: evidence.outsideFramesExact,
    outsideChangedSamples: outsideChanged,
    gapRange: GAP,
    gapMidRms: round2(whole.midRms),
    gapSideRms: round2(whole.sideRms),
    sideToMidRatio: round2(whole.sideRms / whole.midRms),
    headFadeMidRms: round2(head.midRms),
    headFadeSideRms: round2(head.sideRms),
    tailFadeMidRms: round2(tail.midRms),
    tailFadeSideRms: round2(tail.sideRms),
  };
}

const round2 = (x) => Math.round(x * 100) / 100;

function main() {
  const primary = wavAt('data/teaching-primary.wav');
  const backup = wavAt('data/teaching-backup.wav');
  const clock = makeClock(primary, backup, SETTINGS.primaryAnchor, SETTINGS.backupAnchor);
  const plan = makePlan(clock, SETTINGS, REVISION);
  const result = mixAudio(primary, backup, plan);
  const evidence = inspectMix(primary, result, plan);
  const report = acceptance(primary, result, plan);

  const scratch = join(ROOT, 'scratch');
  mkdirSync(scratch, {recursive: true});
  writeFileSync(join(scratch, 'splice-repair.wav'), Buffer.from(encodeWav(result)));
  writeFileSync(join(scratch, 'splice-ledger.csv'), ledgerCsv(evidence));
  writeFileSync(join(scratch, 'acceptance.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}

main();
