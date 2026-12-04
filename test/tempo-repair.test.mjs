import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {decodeWav, encodeWav} from '../src/wav.mjs';
import {makeTempoPlan, RATIO_MAX, RATIO_MIN, seamWeight} from '../src/tempoPlan.mjs';
import {resampleSegment, wsolaSegment} from '../src/tempoStretch.mjs';
import {renderTempoDrafts, tempoMix} from '../src/tempoMix.mjs';
import {inspectTempo, tempoLedgerCsv} from '../src/tempoEvidence.mjs';
import {cacheKey, createRevision, reopenOrder, saveOrder} from '../src/revisions.mjs';
import {readTempoSettings} from '../src/app.mjs';

const rate = 8000;
const teachingSettings = {
  primaryStart: 4000,
  primaryEnd: 12000,
  backupStart: 4000,
  backupEnd: 16000,
  blockFrom: 9976,
  blockTo: 10024,
  blockCenter: 10000,
  blockLanding: 7600,
  seam: 0,
};

function load(name) {
  const buffer = readFileSync(new URL(`../data/${name}`, import.meta.url));
  return decodeWav(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
}

function toneAudio(frames, freqs, amplitude = 9000) {
  const channels = freqs.length;
  const samples = new Int16Array(frames * channels);
  for (let frame = 0; frame < frames; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      samples[frame * channels + ch] = Math.round(
        amplitude * Math.sin((2 * Math.PI * freqs[ch] * frame) / rate));
    }
  }
  return {rate, channels, frames, samples, sha256: `tone-${freqs.join('-')}`};
}

// Estimates the dominant frequency with a fine Goertzel probe grid. Zero
// crossings are unreliable after a phase-vocoder stretch because harmless
// side-band ripples can split a crossing; the spectral peak is the robust
// pitch measurement and works identically on both drafts.
function dominantFrequency(samples, channels, from, to, channel) {
  const span = to - from;
  let bestFrequency = NaN;
  let bestEnergy = -Infinity;
  const probe = frequency => {
    const omega = (2 * Math.PI * frequency) / rate;
    const coeff = 2 * Math.cos(omega);
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    for (let frame = from; frame < to; frame++) {
      const value = samples[frame * channels + channel];
      s0 = value + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    return s1 * s1 + s2 * s2 - coeff * s1 * s2;
  };
  for (let frequency = 50; frequency <= rate / 2 - 50; frequency += 4) {
    const energy = probe(frequency);
    if (energy > bestEnergy) {
      bestEnergy = energy;
      bestFrequency = frequency;
    }
  }
  // Parabolic refinement around the coarse grid peak.
  const left = probe(bestFrequency - 4);
  const center = bestEnergy;
  const right = probe(bestFrequency + 4);
  const shift = (0.5 * (left - right)) / (left - 2 * center + right || 1);
  return bestFrequency + (Number.isFinite(shift) ? shift * 4 : 0);
}

const primary = toneAudio(400, [300, 420]);
const backup = toneAudio(600, [300, 420]);
const baseSettings = {
  primaryStart: 40, primaryEnd: 360,
  backupStart: 20, backupEnd: 560,
  blockFrom: 200, blockTo: 240, blockCenter: 220, blockLanding: 200, seam: 0,
};
const planOf = (patch = {}, revision = 1, p = primary, b = backup) =>
  makeTempoPlan(p, b, {...baseSettings, ...patch}, revision);

function memory() {
  const store = new Map();
  return {getItem: key => store.get(key), setItem: (key, value) => store.set(key, value)};
}

test('tempo plan splits the backup into two independently timed pieces around the block', () => {
  const plan = planOf();
  assert.deepEqual([plan.pre.srcFrom, plan.pre.srcTo, plan.pre.dstFrom, plan.pre.dstTo], [20, 200, 40, 180]);
  assert.deepEqual([plan.post.srcFrom, plan.post.srcTo, plan.post.dstFrom, plan.post.dstTo], [240, 560, 220, 360]);
  assert.equal(plan.pre.ratio, 140 / 180);
  assert.equal(plan.post.ratio, 140 / 320);
  assert.equal(plan.block.dstFrom, 180);
  assert.equal(plan.block.dstTo, 220);
  assert.notEqual(plan.pre.ratio, plan.post.ratio);
});

test('plan rejects reversed primary and backup boundaries', () => {
  assert.throws(() => planOf({primaryEnd: 40}), /out of order/);
  assert.throws(() => planOf({backupEnd: 20}), /out of order/);
  assert.throws(() => planOf({blockTo: 200}), /out of order/);
});

test('plan rejects a strike block touching either range edge', () => {
  assert.throws(() => planOf({blockFrom: 20, blockCenter: 30, blockTo: 40}), /cannot touch the edge of the backup range/);
  assert.throws(() => planOf({blockFrom: 540, blockCenter: 550, blockTo: 560}), /cannot touch the edge of the backup range/);
  const landing = teachingSettings.primaryStart + (240 - 220);
  assert.throws(() => planOf({blockLanding: landing}), /cannot touch the edge of the primary range/);
  // Block landing end exactly on primaryEnd is also refused.
  assert.throws(
    () => planOf({blockLanding: baseSettings.primaryEnd - (240 - 220)}),
    /cannot touch the edge of the primary range/,
  );
});

test('plan rejects a strike center outside its block', () => {
  assert.throws(() => planOf({blockCenter: 240}), /center must lie inside/);
  assert.throws(() => planOf({blockCenter: 199}), /center must lie inside/);
});

test('plan rejects a block outside the backup range', () => {
  assert.throws(() => planOf({blockFrom: 10, blockTo: 40, blockCenter: 20}), /inside the backup range/);
  assert.throws(() => planOf({blockFrom: 540, blockTo: 570, blockCenter: 550}), /inside the backup range/);
});

test('plan rejects a seam that would reach the strike block', () => {
  // Pre-strike destination is 140 frames; a 141-frame seam crosses it.
  assert.throws(() => planOf({seam: 141}), /cannot cover the strike block/);
  assert.doesNotThrow(() => planOf({seam: 140}));
});

test('one-frame seams are rejected, zero and long even seams are accepted', () => {
  assert.throws(() => planOf({seam: 1}), /two frames/);
  assert.equal(planOf({seam: 0}).seam, 0);
  assert.equal(planOf({seam: 12}).seam, 12);
});

test('plan rejects stretch ratios outside the supported window', () => {
  const tiny = toneAudio(100, [300]);
  const long = toneAudio(10000, [300]);
  assert.throws(() => makeTempoPlan(tiny, long, {
    primaryStart: 10, primaryEnd: 90, backupStart: 10, backupEnd: 9990,
    blockFrom: 5000, blockTo: 5010, blockCenter: 5005, blockLanding: 50, seam: 0,
  }, 1), new RegExp(`outside the supported ${RATIO_MIN}–${RATIO_MAX}`));
});

test('plan rejects mismatched source layouts', () => {
  assert.throws(() => makeTempoPlan(primary, {...backup, rate: 16000}, baseSettings, 1), /same sample rate/);
  assert.throws(() => makeTempoPlan(primary, {...backup, channels: 1}, baseSettings, 1), /channel layout/);
});

test('resampling changes pitch in proportion to the destination ratio', () => {
  const source = toneAudio(400, [500, 750]);
  const stretched = resampleSegment(source.samples, 2, 0, 400, 200);
  const squeezed = resampleSegment(source.samples, 2, 0, 400, 600);
  // 400 -> 200 compresses the clock twofold, doubling the frequency.
  const high = dominantFrequency(stretched, 2, 10, 190, 0);
  // 400 -> 600 lengthens the clock, lowering the frequency.
  const low = dominantFrequency(squeezed, 2, 10, 590, 1);
  assert.ok(Math.abs(high - 1000) < 12, `got ${high}`);
  assert.ok(Math.abs(low - 500) < 8, `got ${low}`);
});

test('WSOLA keeps the source pitch while changing the duration', () => {
  const source = toneAudio(800, [500, 750]);
  for (const destinationLen of [400, 600, 1200]) {
    const stretched = wsolaSegment(source.samples, 2, 0, 800, destinationLen);
    assert.equal(stretched.length, destinationLen * 2);
    const left = dominantFrequency(stretched, 2, 64, destinationLen - 64, 0);
    const right = dominantFrequency(stretched, 2, 64, destinationLen - 64, 1);
    assert.ok(Math.abs(left - 500) < 6, `${destinationLen}: left ${left}`);
    assert.ok(Math.abs(right - 750) < 9, `${destinationLen}: right ${right}`);
  }
});

test('WSOLA keeps the two stereo channels coherent and distinct', () => {
  const source = toneAudio(800, [500, 750]);
  const stretched = wsolaSegment(source.samples, 2, 0, 800, 500);
  const left = dominantFrequency(stretched, 2, 64, 436, 0);
  const right = dominantFrequency(stretched, 2, 64, 436, 1);
  assert.ok(Math.abs(left - 500) < 6);
  assert.ok(Math.abs(right - 750) < 9);
});

test('equal-length pieces are copied without any resampling', () => {
  const source = toneAudio(50, [300, 400]);
  assert.deepEqual(Array.from(resampleSegment(source.samples, 2, 5, 10, 10)),
    Array.from(source.samples.slice(10, 30)));
  assert.deepEqual(Array.from(wsolaSegment(source.samples, 2, 5, 10, 10)),
    Array.from(source.samples.slice(10, 30)));
});

test('the two drafts genuinely differ inside a stretched region', () => {
  const plan = planOf();
  const drafts = renderTempoDrafts(primary, backup, plan);
  // Frames inside the pre-strike region, away from seams and the block.
  const region = [60, 80, 100, 150];
  assert.ok(region.some(frame =>
    drafts.wsola.samples[frame * 2] !== drafts.resample.samples[frame * 2]));
  // The control draft equals the documented fractional-resample formula.
  const {srcFrom, srcLen, dstLen, dstFrom} = plan.pre;
  for (const frame of [60, 100, 150]) {
    const dst = frame - dstFrom;
    const position = srcFrom + (dst * srcLen) / dstLen;
    const leftFrame = Math.floor(position);
    const fraction = position - leftFrame;
    const expected = Math.round(
      backup.samples[leftFrame * 2] +
      (backup.samples[(leftFrame + 1) * 2] - backup.samples[leftFrame * 2]) * fraction);
    assert.equal(drafts.resample.samples[frame * 2], expected);
  }
});

test('both drafts leave every frame outside the primary range sample-identical', () => {
  const plan = planOf();
  const drafts = renderTempoDrafts(primary, backup, plan);
  const evidence = inspectTempo(primary, backup, plan, drafts);
  assert.equal(evidence.drafts.wsola.outsideFramesExact, true);
  assert.equal(evidence.drafts.resample.outsideFramesExact, true);
  for (const frame of [0, 39, 360, 399]) {
    for (let ch = 0; ch < 2; ch++) {
      const index = frame * 2 + ch;
      assert.equal(drafts.wsola.samples[index], primary.samples[index]);
      assert.equal(drafts.resample.samples[index], primary.samples[index]);
    }
  }
});

test('the strike block is copied whole on every channel, including its exact center', () => {
  const marked = toneAudio(600, [300, 420]);
  marked.samples[220 * 2] = 25000;
  marked.samples[220 * 2 + 1] = -20000;
  for (let frame = 200; frame < 240; frame++) {
    if (frame !== 220) {
      marked.samples[frame * 2] = 0;
      marked.samples[frame * 2 + 1] = 0;
    }
  }
  const plan = planOf({}, 1, primary, marked);
  const evidence = inspectTempo(primary, marked, plan, renderTempoDrafts(primary, marked, plan));
  assert.equal(evidence.drafts.wsola.blockExact, true);
  assert.equal(evidence.drafts.resample.blockExact, true);
  const result = tempoMix(primary, marked, plan, 'wsola');
  assert.equal(result.samples[200 * 2], 25000);
  assert.equal(result.samples[200 * 2 + 1], -20000);
  for (let frame = 180; frame < 220; frame++) {
    if (frame === 200) continue;
    assert.equal(result.samples[frame * 2], 0);
    assert.equal(result.samples[frame * 2 + 1], 0);
  }
});

test('no second strike is synthesized on the block edges', () => {
  const marked = toneAudio(600, [300, 420]);
  marked.samples[220 * 2] = 25000;
  const plan = planOf({}, 1, primary, marked);
  const evidence = inspectTempo(primary, marked, plan, renderTempoDrafts(primary, marked, plan));
  assert.equal(evidence.drafts.wsola.duplicatedStrike, false);
  assert.equal(evidence.drafts.resample.duplicatedStrike, false);
});

test('mix refuses a plan after a source shape change', () => {
  const plan = planOf();
  assert.throws(() => tempoMix(primary, {...backup, frames: 599}, plan, 'wsola'), /layout changed/);
});

test('each draft carries its engine name and the current revision', () => {
  const plan = planOf({}, 7);
  const drafts = renderTempoDrafts(primary, backup, plan);
  assert.equal(drafts.wsola.engine, 'wsola');
  assert.equal(drafts.resample.engine, 'resample');
  assert.equal(drafts.wsola.revision, 7);
  assert.equal(drafts.resample.revision, 7);
});

test('outer seams blend only against the primary, never over the strike block', () => {
  const plan = planOf({seam: 12});
  const headWeight = seamWeight(plan, plan.primaryStart);
  const tailWeight = seamWeight(plan, plan.primaryEnd - 1);
  const inside = seamWeight(plan, plan.primaryStart + 12);
  assert.ok(Math.abs(headWeight) < 1e-12);
  assert.ok(Math.abs(tailWeight) < 1e-12);
  assert.equal(inside, 1);
  const drafts = renderTempoDrafts(primary, backup, plan);
  const evidence = inspectTempo(primary, backup, plan, drafts);
  assert.equal(evidence.drafts.wsola.blockExact, true);
  assert.deepEqual(evidence.seamRows.map(row => row.frame), [40, 348]);
});

test('tempo ledger records separate ratios and the strike source and landing frames', () => {
  const plan = planOf();
  const evidence = inspectTempo(primary, backup, plan, renderTempoDrafts(primary, backup, plan));
  const csv = tempoLedgerCsv(evidence);
  assert.match(csv, /Pre-strike stretch,40,180,20,200,0\.777778/);
  assert.match(csv, /Post-strike stretch,220,360,240,560,0\.437500/);
  assert.match(csv, /Strike block \(copied\),180,220,200,240,1\.000000/);
  assert.match(csv, /Strike center,200,201,220,221/);
  assert.equal(evidence.strike.backupCenter, 220);
  assert.equal(evidence.strike.landingCenter, 200);
});

test('teaching pair: block [7576,7624) is an exact sample-for-sample transfer', () => {
  const teachingPrimary = load('tempo-teaching-primary.wav');
  const teachingBackup = load('tempo-teaching-backup.wav');
  const plan = makeTempoPlan(teachingPrimary, teachingBackup, teachingSettings, 1);
  assert.deepEqual([plan.blockLandingFrom, plan.blockLandingTo], [7576, 7624]);
  const drafts = renderTempoDrafts(teachingPrimary, teachingBackup, plan);
  for (const result of [drafts.wsola, drafts.resample]) {
    for (let frame = 7576; frame < 7624; frame++) {
      for (let ch = 0; ch < 2; ch++) {
        const sourceFrame = frame - 7576 + 9976;
        assert.equal(result.samples[frame * 2 + ch],
          teachingBackup.samples[sourceFrame * 2 + ch]);
      }
    }
    assert.equal(result.samples[7600 * 2], 25000);
    assert.equal(result.samples[7600 * 2 + 1], -20000);
  }
});

test('teaching pair: delivery keeps 500/750 Hz while the control draft shifts pitch', () => {
  const teachingPrimary = load('tempo-teaching-primary.wav');
  const teachingBackup = load('tempo-teaching-backup.wav');
  const plan = makeTempoPlan(teachingPrimary, teachingBackup, teachingSettings, 1);
  assert.equal(plan.pre.ratio, 3576 / 5976);
  assert.equal(plan.post.ratio, 4376 / 5976);
  const drafts = renderTempoDrafts(teachingPrimary, teachingBackup, plan);
  const evidence = inspectTempo(teachingPrimary, teachingBackup, plan, drafts);
  assert.equal(evidence.drafts.wsola.outsideFramesExact, true);
  assert.equal(evidence.drafts.resample.outsideFramesExact, true);

  for (const [from, to] of [[4600, 6600], [8800, 10800]]) {
    const wsolaLeft = dominantFrequency(drafts.wsola.samples, 2, from, to, 0);
    const wsolaRight = dominantFrequency(drafts.wsola.samples, 2, from, to, 1);
    assert.ok(Math.abs(wsolaLeft - 500) < 6, `wsola left ${wsolaLeft} in [${from},${to})`);
    assert.ok(Math.abs(wsolaRight - 750) < 9, `wsola right ${wsolaRight} in [${from},${to})`);

    const controlLeft = dominantFrequency(drafts.resample.samples, 2, from, to, 0);
    const controlRight = dominantFrequency(drafts.resample.samples, 2, from, to, 1);
    // The control draft runs on the per-side clock ratios, so its pitch must
    // be measurably off the original 500/750 Hz on both sides.
    assert.ok(Math.abs(controlLeft - 500) > 20, `control left ${controlLeft} in [${from},${to})`);
    assert.ok(Math.abs(controlRight - 750) > 25, `control right ${controlRight} in [${from},${to})`);
  }
});

test('teaching pair: control pitch follows each side ratio rather than one average', () => {
  const teachingPrimary = load('tempo-teaching-primary.wav');
  const teachingBackup = load('tempo-teaching-backup.wav');
  const plan = makeTempoPlan(teachingPrimary, teachingBackup, teachingSettings, 1);
  const control = tempoMix(teachingPrimary, teachingBackup, plan, 'resample').samples;
  const preLeft = dominantFrequency(control, 2, 4600, 6600, 0);
  const postLeft = dominantFrequency(control, 2, 8800, 10800, 0);
  assert.ok(Math.abs(preLeft - 500 / plan.pre.ratio) < 12, `pre ${preLeft}`);
  assert.ok(Math.abs(postLeft - 500 / plan.post.ratio) < 12, `post ${postLeft}`);
  assert.notEqual(Math.round(preLeft), Math.round(postLeft));
});

test('a 24-frame seam is renderable but a 3800-frame seam is refused before output', () => {
  const teachingPrimary = load('tempo-teaching-primary.wav');
  const teachingBackup = load('tempo-teaching-backup.wav');
  const valid = makeTempoPlan(teachingPrimary, teachingBackup, {...teachingSettings, seam: 24}, 1);
  const drafts = renderTempoDrafts(teachingPrimary, teachingBackup, valid);
  const evidence = inspectTempo(teachingPrimary, teachingBackup, valid, drafts);
  assert.equal(evidence.drafts.wsola.blockExact, true);
  assert.equal(evidence.drafts.wsola.outsideFramesExact, true);
  assert.throws(
    () => makeTempoPlan(teachingPrimary, teachingBackup, {...teachingSettings, seam: 3800}, 1),
    /cannot cover the strike block/,
  );
});

test('an invalidated revision cannot publish or be saved', () => {
  const revisions = createRevision();
  const first = revisions.begin();
  const plan = planOf({}, first);
  const output = {revision: first, mode: 'tempo', plan, drafts: renderTempoDrafts(primary, backup, plan), settings: baseSettings};
  assert.equal(revisions.publish(first, output), true);
  const second = revisions.begin();
  assert.equal(revisions.output(), null);
  assert.equal(revisions.publish(first, output), false);
  assert.throws(() => saveOrder(memory(), primary, backup, baseSettings, null, 'tempo'), /valid repair/);
  assert.equal(second, first + 1);
});

test('tempo orders save and reopen with mode and checksums', () => {
  const store = memory();
  const plan = planOf({}, 4);
  const drafts = renderTempoDrafts(primary, backup, plan);
  saveOrder(store, primary, backup, baseSettings, drafts.wsola, 'tempo');
  const reopened = reopenOrder(store, primary, backup);
  assert.equal(reopened.mode, 'tempo');
  assert.deepEqual(reopened.settings, baseSettings);
  const raw = JSON.parse(store.getItem(cacheKey));
  assert.equal(raw.version, 2);
  assert.equal(raw.mode, 'tempo');
  assert.throws(() => reopenOrder(store, primary, {...backup, sha256: 'other'}), /source checksums/);
});

test('legacy v1 orders still reopen as single-offset repairs', () => {
  const store = memory();
  const legacy = {primaryAnchor: 1, backupAnchor: 2, start: 3, end: 9, fade: 0};
  store.setItem(cacheKey, JSON.stringify({version: 1, primary: primary.sha256, backup: backup.sha256, settings: legacy}));
  const reopened = reopenOrder(store, primary, backup);
  assert.equal(reopened.mode, 'legacy');
  assert.deepEqual(reopened.settings, legacy);
});

test('tempo form reads its nine native numeric fields', () => {
  const values = {...teachingSettings};
  const read = readTempoSettings({namedItem: field => ({valueAsNumber: values[field] ?? Number.NaN})});
  assert.deepEqual(read, values);
});

test('an empty tempo field stays missing for the plan validator', () => {
  const read = readTempoSettings({namedItem: field => ({valueAsNumber: field === 'seam' ? Number.NaN : teachingSettings[field]})});
  assert.ok(Number.isNaN(read.seam));
});

test('rendered drafts are encodable 16-bit PCM with the teaching layout', () => {
  const teachingPrimary = load('tempo-teaching-primary.wav');
  const teachingBackup = load('tempo-teaching-backup.wav');
  const plan = makeTempoPlan(teachingPrimary, teachingBackup, teachingSettings, 1);
  const drafts = renderTempoDrafts(teachingPrimary, teachingBackup, plan);
  for (const draft of [drafts.wsola, drafts.resample]) {
    const bytes = encodeWav(draft);
    const decoded = decodeWav(bytes);
    assert.equal(decoded.rate, 8000);
    assert.equal(decoded.channels, 2);
    assert.equal(decoded.frames, teachingPrimary.frames);
    assert.deepEqual(decoded.samples, draft.samples);
  }
});
