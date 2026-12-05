// Four-frame, same-code invertible backup-sample demonstration.
//
// Uses ONE set of four real, nonzero backup frames (all eight PCM values
// nonzero; L and R share sign inside each frame so the same numeric code can
// be inverted). The same four frames drive both required cases:
//
//   A. both tracks inside target  -> a raised-cosine 50/50 blend that keeps
//      full stereo space: mid (in-phase speech) and side (L-R) both survive;
//   B. one track cancels          -> the identical code is inverted on the
//      right track (-R), so the in-phase component cancels while the
//      L-R difference survives (the narrower, speech-stable trade-off).
//
// Integer rounding follows src/mix.mjs exactly. Run: node tools/four_frame_demo.mjs
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeWav} from '../src/wav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OFFSET = 128;
// Head-blend window frame where four consecutive backup frames are fully
// nonzero and same-signed (verified with tools inspection scripts).
const PRIMARY_AT = 4988;
const BACKUP_AT = PRIMARY_AT + OFFSET; // 5116
const FRAMES = 4;
const WEIGHT = 0.5; // midpoint weight of the raised-cosine seam

function wavAt(rel) {
  const buf = readFileSync(join(ROOT, rel));
  return decodeWav(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

const blend16 = (a, b, w) =>
  Math.max(-32768, Math.min(32767, Math.round((1 - w) * a + w * b)));
const rms = (xs) => Math.sqrt(xs.reduce((acc, v) => acc + v * v, 0) / xs.length);

const primary = wavAt('data/teaching-primary.wav');
const backup = wavAt('data/teaching-backup.wav');
const pL = [];
const pR = [];
const bL = [];
const bR = [];
for (let i = 0; i < FRAMES; i++) {
  pL.push(primary.samples[(PRIMARY_AT + i) * 2]);
  pR.push(primary.samples[(PRIMARY_AT + i) * 2 + 1]);
  bL.push(backup.samples[(BACKUP_AT + i) * 2]);
  bR.push(backup.samples[(BACKUP_AT + i) * 2 + 1]);
}

// The single shared, nonzero, same-code, invertible sample set.
const codeL = bL.slice();
const codeR = bR.slice();
const allNonZero = [...codeL, ...codeR].every((v) => v !== 0);
const sameSign = codeL.every((v, i) => Math.sign(v) === Math.sign(codeR[i]));
const invertible = codeL.every((v) => -v >= -32768 && -v <= 32767) &&
  codeR.every((v) => -v >= -32768 && -v <= 32767);

// Case A: both tracks in target, normal blend (stereo space preserved).
const aL = pL.map((v, i) => blend16(v, codeL[i], WEIGHT));
const aR = pR.map((v, i) => blend16(v, codeR[i], WEIGHT));
// Case B: right-track code inverted -> one track cancels the in-phase sum.
const b2L = pL.map((v, i) => blend16(v, codeL[i], WEIGHT));
const b2R = pR.map((v, i) => blend16(v, -codeR[i], WEIGHT));

const mid = (L, R) => L.map((v, i) => (v + R[i]) / 2);
const side = (L, R) => L.map((v, i) => (v - R[i]) / 2);

const report = {
  sampleSet: {
    primaryFrames: [PRIMARY_AT, PRIMARY_AT + FRAMES],
    backupFrames: [BACKUP_AT, BACKUP_AT + FRAMES],
    backupLeft: codeL,
    backupRight: codeR,
    allNonZero,
    sameSignEachFrame: sameSign,
    sameCodeInvertible: invertible,
    invertedRight: codeR.map((v) => -v),
  },
  caseA_bothTracksInTarget: {
    renderedLeft: aL,
    renderedRight: aR,
    midRms: rms(mid(aL, aR)),
    sideRms: rms(side(aL, aR)),
  },
  caseB_oneTrackCancels: {
    renderedLeft: b2L,
    renderedRight: b2R,
    midRms: rms(mid(b2L, b2R)),
    sideRms: rms(side(b2L, b2R)),
  },
};
for (const key of ['caseA_bothTracksInTarget', 'caseB_oneTrackCancels']) {
  report[key].midRms = Math.round(report[key].midRms * 100) / 100;
  report[key].sideRms = Math.round(report[key].sideRms * 100) / 100;
}

mkdirSync(join(ROOT, 'scratch'), {recursive: true});
writeFileSync(join(ROOT, 'scratch', 'four-frame-demo.json'),
  JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));

// Hard assertions so the demonstration cannot silently drift.
if (!allNonZero || !sameSign || !invertible) {
  throw new Error('The chosen four backup frames fail the sample-set rules.');
}
if (report.caseB_oneTrackCancels.midRms >= report.caseA_bothTracksInTarget.midRms) {
  throw new Error('Cancellation case must reduce the in-phase component.');
}
if (report.caseA_bothTracksInTarget.sideRms <= report.caseB_oneTrackCancels.sideRms) {
  throw new Error('The in-target blend must keep the wider stereo difference.');
}
