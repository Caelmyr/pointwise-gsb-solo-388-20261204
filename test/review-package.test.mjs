import assert from 'node:assert/strict';
import test from 'node:test';
import {encodeWav} from '../src/wav.mjs';
import {makeClock} from '../src/clock.mjs';
import {backupWeight, makePlan} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {EDGE, TIGHT, buildReviewPackage, contributingFrames,
  edgeWitnesses, zeroContributionFrames} from '../src/package.mjs';
import {verifyReviewPackage} from '../src/verify.mjs';
import {importReviewPackage, listReviewPackages, reviewKey} from '../src/review-store.mjs';
import {cacheKey} from '../src/revisions.mjs';

function audio(items, channels = 1, rate = 8000, sha256 = 'sha') {
  return {rate, channels, frames: items.length / channels, samples: new Int16Array(items), sha256, name: `${sha256}.wav`};
}

// Mono, 24 frames. Backup is offset by +2. At the first fade frame the blend rounds back
// to the primary, creating a positive-weight but genuinely zero-contribution frame.
const primaryItems = [10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40,
  42, 44, 46, 48, 50, 52, 54, 56];
// At fade frame 5 the mapped backup sample (backup frame 7) equals the primary value, so
// its positive blend weight contributes nothing after rounding.
const backupItems = [0, 0, 900, 900, 900, 900, 20, 20, 900, 900, 900, 900, 900, 900, 900,
  900, 900, 900, 900, 900, 900, 900, 900, 900];
const primary = audio(primaryItems, 1, 8000, 'primary-sha');
const backup = audio(backupItems, 1, 8000, 'backup-sha');
const settings = {primaryAnchor: 2, backupAnchor: 4, start: 4, end: 20, fade: 3};
const clock = makeClock(primary, backup, settings.primaryAnchor, settings.backupAnchor);
const plan = makePlan(clock, settings, 7);
const result = mixAudio(primary, backup, plan);

async function build(tier) {
  return buildReviewPackage({tier, primary, backup, plan, settings, result, revision: 7});
}

function memory() {
  const storage = new Map();
  return {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)};
}

const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromB64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
async function sha(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

test('contribution set excludes positive-weight frames whose rounding changes nothing', () => {
  const contributed = contributingFrames(primary, result, plan).map(entry => entry.frame);
  const zero = zeroContributionFrames(primary, result, plan);
  assert.ok(zero.length > 0, 'the shaped fixture must contain a rounded-away frame');
  assert.deepEqual(zero.filter(frame => contributed.includes(frame)), []);
  assert.deepEqual(contributed.filter(frame => frame < plan.start || frame >= plan.end), []);
  // Every positive-weight window frame is either contributing or recorded as zero-contribution.
  const weightedFrames = Array.from({length: plan.end - plan.start}, (_, index) => plan.start + index)
    .filter(frame => backupWeight(plan, frame) > 0);
  assert.deepEqual([...contributed, ...zero].sort((a, b) => a - b), weightedFrames);
});

test('tight package discloses exactly the contributing backup frames and nothing more', async () => {
  const {manifest} = await build(TIGHT);
  assert.equal(manifest.tier, TIGHT);
  assert.equal(manifest.disclosure.edgeWitnessFrames, 0);
  const runs = manifest.disclosure.backupRuns;
  assert.ok(runs.every(run => run.role === 'contributing-backup'));
  const disclosedFrames = runs.reduce((sum, run) => sum + (run.backupTo - run.backupFrom), 0);
  assert.equal(disclosedFrames, manifest.disclosure.tightContributingFrames);
  assert.equal(disclosedFrames, contributingFrames(primary, result, plan).length);
  // Backup mapping follows the recorded offset on every run.
  assert.ok(runs.every(run => run.backupFrom === run.primaryFrom + clock.offset &&
    run.backupTo === run.primaryTo + clock.offset));
  // The w=0 seam frames and all rounded-away frames are absent.
  const disclosedPrimary = new Set(runs.flatMap(run =>
    Array.from({length: run.primaryTo - run.primaryFrom}, (_, index) => run.primaryFrom + index)));
  for (const frame of [plan.start, plan.end - 1, ...zeroContributionFrames(primary, result, plan)]) {
    assert.equal(disclosedPrimary.has(frame), false);
  }
});

test('edge package adds exactly one witness frame at each end and no other extra frame', async () => {
  const {manifest: tightManifest} = await build(TIGHT);
  const {manifest} = await build(EDGE);
  assert.equal(manifest.disclosure.edgeWitnessFrames, 2);
  assert.equal(manifest.disclosure.disclosedBackupFrames,
    tightManifest.disclosure.disclosedBackupFrames + 2);
  const witnesses = edgeWitnesses(plan);
  const witnessRuns = manifest.disclosure.backupRuns.filter(run => run.role === 'offset-witness');
  assert.deepEqual(witnessRuns.map(run => [run.primaryFrom, run.backupFrom]),
    witnesses.map(witness => [witness.primaryFrame, witness.backupFrame]));
  // Witnesses sit outside the repair window and are adjacent to it.
  assert.deepEqual(witnessRuns.map(run => run.primaryFrom).sort((a, b) => a - b),
    [plan.start - 1, plan.end]);
});

test('honest package verifies at every level from the primary and held source digests alone', async () => {
  const {manifest} = await build(EDGE);
  const json = JSON.stringify(manifest);
  const report = await verifyReviewPackage(json, {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, true);
  assert.equal(report.recompute.outsideErrors, 0);
  assert.equal(report.recompute.windowMismatches, 0);
  assert.equal(report.offsetAdjudication.available, true);
  assert.equal(report.offsetAdjudication.mappingPass, true);
  assert.equal(report.offsetAdjudication.sampleValues, 'pending-original-backup');
  assert.equal(report.sourceStatus.backup, 'digest-held-provenance-pending');
  assert.match(report.openQuestions.backupProvenance, /pending-original/);
});

test('tight tier reports offset adjudication as unavailable', async () => {
  const {manifest} = await build(TIGHT);
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, true);
  assert.equal(report.offsetAdjudication.available, false);
});

test('a changed contributing backup sample fails window recompute even with digests re-signed', async () => {
  const {manifest} = await build(TIGHT);
  const payload = manifest.payloads.backup[0];
  const bytes = fromB64(payload.bytes);
  new DataView(bytes.buffer).setInt16(0, bytes[0] === 0 ? 424 : bytes[0] + 424, true);
  payload.bytes = b64(bytes);
  for (const item of manifest.payloads.backup) item.sha256 = await sha(fromB64(item.bytes));
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256}});
  assert.equal(report.accepted, false);
  assert.equal(report.recompute.windowMismatches > 0, true);
  assert.ok(report.findings.some(finding => finding.kind === 'delivered-wav/window-sample'));
});

test('an outside-window integer change is caught even without a held WAV digest', async () => {
  const {manifest} = await build(TIGHT);
  const wav = manifest.payloads.wav;
  const decoded = new DataView(fromB64(wav.bytes).buffer);
  const frame = 1; // frame 1 is outside [4,9)
  decoded.setInt16(44 + frame * 2, 999, true);
  wav.bytes = b64(new Uint8Array(decoded.buffer));
  wav.sha256 = await sha(fromB64(wav.bytes));
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256}});
  assert.equal(report.accepted, false);
  assert.equal(report.recompute.outsideErrors, 1);
  assert.ok(report.findings.some(finding => finding.kind === 'delivered-wav/outside-window-integer'));
});

test('a re-signed WAV digest that disagrees with the held digest is refused', async () => {
  const {manifest} = await build(TIGHT);
  const wav = manifest.payloads.wav;
  const decoded = new DataView(fromB64(wav.bytes).buffer);
  decoded.setInt16(44 + 2 * 2, -777, true);
  wav.bytes = b64(new Uint8Array(decoded.buffer));
  wav.sha256 = await sha(fromB64(wav.bytes)); // attacker recomputes the embedded digest
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: (await build(TIGHT)).manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, false);
  assert.equal(report.digestVerdict.deliveredWav.embeddedRecordedMatchesActual, true);
  assert.equal(report.digestVerdict.deliveredWav.heldMatchesActual, false);
});

test('a wrong held source SHA is a manifest finding, not something the package can talk its way out of', async () => {
  const {manifest} = await build(TIGHT);
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: 'different-held-primary', backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, false);
  assert.ok(report.sourceChecks.some(check => check.source === 'primary' && check.pass === false));
});

test('supplying the original backup verifies every disclosed fragment and the witnesses', async () => {
  const {manifest} = await build(EDGE);
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, originalBackup: backup,
    expectedDigests: {primarySha256: primary.sha256, backupSha256: backup.sha256,
      deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, true);
  assert.equal(report.originalBackupCheck.pass, true);
  assert.equal(report.originalBackupCheck.framesChecked,
    manifest.disclosure.disclosedBackupFrames * clock.channels);
  assert.equal(report.offsetAdjudication.sampleValues, 'checked-against-original-backup');
  assert.equal(report.sourceStatus.backup, 'original-source-verified');
});

test('an edge witness tamper is invisible until the original backup arrives, then it fails', async () => {
  const {manifest} = await build(EDGE);
  const witness = manifest.payloads.backup.find(item => item.name.startsWith('edge-'));
  const bytes = fromB64(witness.bytes);
  new DataView(bytes.buffer).setInt16(0, 333, true);
  witness.bytes = b64(bytes);
  witness.sha256 = await sha(bytes);
  const json = JSON.stringify(manifest);
  const withoutBackup = await verifyReviewPackage(json, {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(withoutBackup.accepted, true);
  assert.equal(withoutBackup.offsetAdjudication.sampleValues, 'pending-original-backup');
  const withBackup = await verifyReviewPackage(json, {primary, originalBackup: backup, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(withBackup.accepted, false);
  assert.ok(withBackup.findings.some(finding => finding.kind === 'edge-evidence/offset-witness'));
});

test('a tight package containing a witness is rejected as a disclosure violation', async () => {
  const {manifest} = await build(EDGE);
  manifest.tier = TIGHT;
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, false);
  assert.ok(report.findings.some(finding => /tight package must not contain/.test(finding.message)));
});

test('imported review packages never overwrite the saved order store', async () => {
  const store = memory();
  const {manifest} = await build(TIGHT);
  const record = importReviewPackage(store, JSON.stringify(manifest), () => 'fixed-time');
  assert.equal(record.importedAt, 'fixed-time');
  assert.equal(store.getItem(cacheKey), undefined);
  assert.notEqual(store.getItem(reviewKey), null);
  const listed = listReviewPackages(store);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].tier, TIGHT);
  assert.equal(listed[0].manifest, undefined);
  // Re-importing the same id replaces rather than duplicates.
  importReviewPackage(store, JSON.stringify(manifest), () => 'later-time');
  assert.equal(listReviewPackages(store).length, 1);
});

test('a foreign JSON document cannot be imported as a review package', () => {
  const store = memory();
  assert.throws(() => importReviewPackage(store, JSON.stringify({schema: 'something-else'})),
    /not a SpliceMark review package/);
});

test('an unsupported package schema is rejected before any sample work', () => {
  assert.rejects(() => verifyReviewPackage(JSON.stringify({schema: 'nope'}), {primary}),
    /Unsupported or missing review package schema/);
});

test('the delivered WAV and PCM payloads round-trip through real WAV encoding', async () => {
  const {manifest, wavBytes} = await build(TIGHT);
  assert.equal(manifest.payloads.wav.byteLength, wavBytes.byteLength);
  const pcm = fromB64(manifest.payloads.backup[0].bytes);
  assert.equal(pcm.byteLength % (2 * clock.channels), 0);
  assert.ok(encodeWav(result).byteLength > 0);
});

test('a repair starting at frame zero cannot build an edge package without a leading witness', async () => {
  const flushPlan = makePlan(clock, {primaryAnchor: settings.primaryAnchor,
    backupAnchor: settings.backupAnchor, start: 0, end: 8, fade: 2}, 8);
  const flushResult = mixAudio(primary, backup, flushPlan);
  await assert.rejects(() => buildReviewPackage({tier: EDGE, primary, backup, plan: flushPlan,
    settings, result: flushResult, revision: 8}), /edge witness frame is outside/);
});

test('a manifest claiming frames beyond the primary cannot read out of bounds', async () => {
  const {manifest} = await build(TIGHT);
  manifest.repair.primaryTo = primary.frames + 50;
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, false);
});

test('an undecodable delivered WAV returns a refused report instead of throwing', async () => {
  const {manifest} = await build(TIGHT);
  manifest.payloads.wav.bytes = b64(new Uint8Array([1, 2, 3, 4]));
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary});
  assert.equal(report.accepted, false);
  assert.ok(report.findings.some(finding => /cannot be decoded/.test(finding.message)));
});

test('an edge package with the wrong recorded offset mapping is rejected', async () => {
  const {manifest} = await build(EDGE);
  const witness = manifest.disclosure.backupRuns.find(run => run.role === 'offset-witness');
  witness.backupFrom += 1;
  witness.backupTo += 1;
  const report = await verifyReviewPackage(JSON.stringify(manifest), {primary, expectedDigests: {
    primarySha256: primary.sha256, backupSha256: backup.sha256,
    deliveredWavSha256: manifest.payloads.wav.sha256}});
  assert.equal(report.accepted, false);
  assert.equal(report.offsetAdjudication.mappingPass, false);
});
