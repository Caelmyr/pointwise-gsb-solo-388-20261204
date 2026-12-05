// Sign-off: validate the freshly rendered repair, archive the original backup
// once, then replace data/teaching-backup.wav with a SAME-LENGTH (16000-frame,
// 8 kHz stereo 16-bit PCM) copy of the render. Refuses to run twice, so an old
// output can never be re-signed as a new take.
//
// Run: node tools/sign_off.mjs
import {readFileSync, writeFileSync, mkdirSync, existsSync, renameSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {decodeWav, encodeWav} from '../src/wav.mjs';
import {makeClock} from '../src/clock.mjs';
import {makePlan} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {inspectMix} from '../src/evidence.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS = {primaryAnchor: 2400, backupAnchor: 2528, start: 4980, end: 7680, fade: 128};
const REVISION = 7;

const read = (rel) => {
  const buf = readFileSync(join(ROOT, rel));
  return {bytes: buf, audio: decodeWav(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))};
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function main() {
  const primary = read('data/teaching-primary.wav');
  const backup = read('data/teaching-backup.wav');
  const rendered = read('scratch/splice-repair.wav');
  const archiveDir = join(ROOT, 'scratch', 'archive');
  const archivePath = join(archiveDir, 'teaching-backup.original.wav');
  const manifestPath = join(ROOT, 'scratch', 'sign-off-manifest.json');

  if (existsSync(archivePath)) {
    throw new Error('Original backup already archived; a sign-off cannot be repeated on this take.');
  }

  // 1) Re-render from sources and prove the WAV matches bit-for-bit.
  const clock = makeClock(primary.audio, backup.audio, SETTINGS.primaryAnchor, SETTINGS.backupAnchor);
  const plan = makePlan(clock, SETTINGS, REVISION);
  const expected = mixAudio(primary.audio, backup.audio, plan);
  const expectedBytes = Buffer.from(encodeWav(expected));
  if (sha256(expectedBytes) !== sha256(rendered.bytes)) {
    throw new Error('scratch/splice-repair.wav is not the current render for these sources.');
  }

  // 2) Workbench evidence: layout and outside-window exactness.
  const evidence = inspectMix(primary.audio, expected, plan);
  if (!evidence.outsideFramesExact) {
    throw new Error(`Frame ${evidence.firstOutsideError} outside the approved window changed.`);
  }
  if (expected.frames !== primary.audio.frames || expected.rate !== primary.audio.rate ||
      expected.channels !== primary.audio.channels) {
    throw new Error('Replacement must match the primary layout exactly.');
  }
  if (rendered.audio.frames !== 16000 || rendered.audio.rate !== 8000 || rendered.audio.channels !== 2) {
    throw new Error('Replacement WAV layout is not 16000 frames / 8 kHz / stereo.');
  }

  // 3) Same-length replacement: same frame count and layout as the primary
  //    (16000 stereo frames); WAV byte length matches the primary container.
  if (expected.frames !== primary.audio.frames) {
    throw new Error(`Replacement frame count ${expected.frames} != primary ${primary.audio.frames}.`);
  }
  if (rendered.bytes.length !== primary.bytes.length) {
    throw new Error(`Replacement byte length ${rendered.bytes.length} != primary ${primary.bytes.length}.`);
  }

  // 4) Archive original backup once, then replace.
  mkdirSync(archiveDir, {recursive: true});
  renameSync(join(ROOT, 'data', 'teaching-backup.wav'), archivePath);
  writeFileSync(join(ROOT, 'data', 'teaching-backup.wav'), expectedBytes);

  const manifest = {
    revision: REVISION,
    settings: SETTINGS,
    backupFramesBefore: backup.audio.frames,
    replacementFrames: expected.frames,
    replacementBytes: expectedBytes.length,
    primarySha256: sha256(primary.bytes),
    originalBackupSha256: sha256(backup.bytes),
    replacementSha256: sha256(expectedBytes),
    archive: 'scratch/archive/teaching-backup.original.wav',
    outsideFramesExact: evidence.outsideFramesExact,
    peak: evidence.peak,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify(manifest, null, 2));
}

main();
