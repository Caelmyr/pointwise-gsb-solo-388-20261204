import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import {decodeWav} from '../src/wav.mjs';
import {backupWeight, makePlan} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {makeClock} from '../src/clock.mjs';
import {
  makePolicy, makeBan, isBanned, isAuthorized, policyWithBan, policyWithoutBan,
  parsePolicy, policyToJSON, AuthorizationError, BACKUP1, BACKUP2, ROOM, PRIMARY,
} from '../src/policy.mjs';
import {
  makeEnsemble, makeSeamPlan, weightsAt, mixEnsemble, verifyEnsemble,
  ledgerCsvEnsemble, SeamPlanError,
} from '../src/ensemble.mjs';
import {routeRepair, renderRouted} from '../src/router.mjs';
import {synthesizeRoomTone} from '../src/roomtone.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(here, '..', 'data');

function audio(items, channels = 1, rate = 8000) {
  return {rate, channels, frames: items.length / channels, samples: new Int16Array(items)};
}

// Tiny deterministic ensemble: 64 primary frames, B1 offset +2, B2 offset -4,
// room bed at offset 0.
function tinyEnsemble() {
  const primary = audio(Array.from({length: 64}, (_, f) => 1000 + f));
  const backup1 = audio(Array.from({length: 96}, (_, f) => 2000 + f));
  const backup2 = audio(Array.from({length: 80}, (_, f) => 3000 + f));
  const room = synthesizeRoomTone({frames: 64, channels: 1, rate: 8000, seed: 1, level: 300});
  const ensemble = makeEnsemble(primary, [
    {id: BACKUP1, audio: backup1, primaryAnchor: 8, sourceAnchor: 10},
    {id: BACKUP2, audio: backup2, primaryAnchor: 8, sourceAnchor: 4},
    {id: ROOM, audio: room, offset: 0},
  ]);
  return {ensemble, primary, backup1, backup2, room};
}

function explicitOrder(overrides = {}) {
  return {
    start: 8, end: 40,
    steps: [
      {source: BACKUP1, from: 8, to: 16},
      {source: BACKUP2, from: 16, to: 40},
    ],
    seams: [
      {at: 8, left: PRIMARY, right: BACKUP1, fade: 2, placement: 'right'},
      {at: 16, left: BACKUP1, right: BACKUP2, fade: 4, placement: 'left'},
      {at: 40, left: BACKUP2, right: PRIMARY, fade: 4, placement: 'left'},
    ],
    policy: makePolicy([{source: BACKUP1, from: 16, to: 24}]),
    ...overrides,
  };
}

// ---------------------------------------------------------------- policy

test('policy treats bans as half-open primary ranges per source', () => {
  const policy = makePolicy([
    {source: BACKUP1, from: 5120, to: 5600},
    {source: BACKUP2, from: 5120, to: 5600},
  ]);
  assert.equal(isBanned(policy, BACKUP1, 5120), true);
  assert.equal(isBanned(policy, BACKUP1, 5599), true);
  assert.equal(isBanned(policy, BACKUP1, 5600), false);
  assert.equal(isBanned(policy, BACKUP2, 5120), true);
  assert.equal(isBanned(policy, ROOM, 5120), false);
  assert.equal(isAuthorized(policy, BACKUP1, 5600), true);
});

test('overlapping bans for one source merge for lookup but keep records', () => {
  const policy = makePolicy([
    {source: BACKUP1, from: 10, to: 20},
    {source: BACKUP1, from: 15, to: 30},
  ]);
  assert.equal(policy.bans.length, 2);
  assert.equal(policy.intervals.backup1.length, 1);
  assert.deepEqual(policy.intervals.backup1[0], {id: policy.bans[0].id, source: BACKUP1, from: 10, to: 30, reason: ''});
});

test('policy rejects bad intervals and unknown sources', () => {
  assert.throws(() => makeBan({source: 'tape', from: 0, to: 4}), /Unknown authorization source/);
  assert.throws(() => makeBan({source: BACKUP1, from: 4, to: 4}), /end must follow/);
  assert.throws(() => makeBan({source: BACKUP1, from: -1, to: 4}), /whole primary frame/);
  assert.throws(() => makePolicy([{source: BACKUP1, from: 0, to: 100}], {primaryFrames: 64}), /past the 64-frame/);
});

test('policy mutations and JSON round trip preserve the current boundary', () => {
  let policy = makePolicy([{source: BACKUP1, from: 5120, to: 5600}]);
  policy = policyWithBan(policy, {source: BACKUP1, from: 5600, to: 6000, reason: 'extended'});
  assert.equal(policy.bans.length, 2);
  assert.equal(isBanned(policy, BACKUP1, 5700), true);
  const json = policyToJSON(policy);
  const restored = parsePolicy(json);
  assert.deepEqual(restored.bans.map(b => [b.source, b.from, b.to, b.reason]),
    policy.bans.map(b => [b.source, b.from, b.to, b.reason]));
  const removed = policyWithoutBan(policy, policy.bans[0].id);
  assert.equal(removed.bans.length, 1);
});

// ---------------------------------------------------------------- clocks / ensemble

test('ensemble rejects mismatched rate or channel layout', () => {
  const {primary} = tinyEnsemble();
  assert.throws(() => makeEnsemble(primary, [{id: BACKUP1, audio: {...primary, rate: 16000}, primaryAnchor: 0, sourceAnchor: 0}]),
    /sample rate/);
  assert.throws(() => makeEnsemble(primary, [{id: BACKUP1, audio: {...primary, channels: 2, samples: new Int16Array(128), frames: 64}, primaryAnchor: 0, sourceAnchor: 0}]),
    /channel layout/);
});

test('each backup keeps its own finalized clock offset', () => {
  const {ensemble} = tinyEnsemble();
  assert.equal(ensemble.providers.backup1.clock.offset, 2);
  assert.equal(ensemble.providers.backup2.clock.offset, -4);
  assert.equal(ensemble.providers.room.clock.offset, 0);
});

// ---------------------------------------------------------------- weights / legacy bridge

test('new cosine ramp matches the classic raised-cosine weights', () => {
  const {ensemble} = tinyEnsemble();
  const legacyClock = makeClock(ensemble.primary, ensemble.providers.backup1.audio, 0, 2);
  const legacyPlan = makePlan(legacyClock, {primaryAnchor: 0, backupAnchor: 2, start: 0, end: 32, fade: 4}, 1);
  const plan = makeSeamPlan(ensemble, {
    start: 0, end: 32,
    steps: [{source: BACKUP1, from: 0, to: 32}],
    seams: [
      {at: 0, left: PRIMARY, right: BACKUP1, fade: 4, placement: 'right'},
      {at: 32, left: BACKUP1, right: PRIMARY, fade: 4, placement: 'left'},
    ],
    policy: makePolicy(),
  }, 1);
  for (let f = 0; f < 32; f++) {
    const blend = weightsAt(plan, f);
    const w = blend.find(b => b.source === BACKUP1)?.weight ?? 0;
    assert.ok(Math.abs(w - backupWeight(legacyPlan, f)) < 1e-12, `frame ${f}: ${w} vs ${backupWeight(legacyPlan, f)}`);
  }
});

test('hard-cut plan copies the mapped backup exactly and leaves the rest primary', () => {
  const {ensemble} = tinyEnsemble();
  const plan = makeSeamPlan(ensemble, {
    start: 0, end: 32,
    steps: [{source: BACKUP1, from: 0, to: 32}],
    seams: [
      {at: 0, left: PRIMARY, right: BACKUP1, fade: 0, placement: 'right'},
      {at: 32, left: BACKUP1, right: PRIMARY, fade: 0, placement: 'left'},
    ],
    policy: makePolicy(),
  }, 1);
  const result = mixEnsemble(ensemble, plan);
  for (let f = 0; f < 32; f++) assert.equal(result.samples[f], 2000 + (f + 2));
  for (let f = 32; f < 64; f++) assert.equal(result.samples[f], 1000 + f);
});

// ---------------------------------------------------------------- authorization safety

test('a left-placed seam completes the forbidden source before the ban starts', () => {
  const {ensemble} = tinyEnsemble();
  const order = explicitOrder();
  const plan = makeSeamPlan(ensemble, order, 1);
  // The ban covers [16,24); B1 must have zero weight at every banned frame.
  for (let f = 16; f < 24; f++) {
    const b1 = weightsAt(plan, f).find(b => b.source === BACKUP1);
    assert.ok(!b1 || b1.weight === 0, `B1 leaked at frame ${f}`);
  }
  const result = mixEnsemble(ensemble, plan);
  const report = verifyEnsemble(ensemble, result, plan);
  assert.equal(report.passed, true);
  assert.equal(report.authorizationViolations.length, 0);
  // Pure B2 span is sample-exact at its own clock (-4).
  for (let f = 16; f < 40; f++) {
    // frames 36..40 are the exit blend; check the pure core [16,36)
    if (f < 36) assert.equal(result.samples[f], 3000 + (f - 4));
  }
});

test('a ban overlapping a fade window is rejected before rendering', () => {
  const {ensemble} = tinyEnsemble();
  const order = explicitOrder({policy: makePolicy([{source: BACKUP1, from: 12, to: 24}])});
  assert.throws(() => makeSeamPlan(ensemble, order, 1), AuthorizationError);
  try {
    makeSeamPlan(ensemble, order, 1);
  } catch (error) {
    assert.ok(error.violations.some(v => v.source === BACKUP1 && v.frame >= 12 && v.frame < 16));
  }
});

test('widening the ban then re-routing produces a compliant new revision', () => {
  const {ensemble} = tinyEnsemble();
  const policy = makePolicy([{source: BACKUP1, from: 12, to: 24}]);
  const routed = routeRepair(ensemble, {start: 8, end: 40, fade: 2, outFade: 2, policy});
  // Runs must avoid B1 inside [12,24).
  for (const step of routed.steps) {
    if (step.source === BACKUP1) assert.ok(step.to <= 12 || step.from >= 24, `B1 run ${JSON.stringify(step)} crosses widened ban`);
  }
  const {plan, result, report} = renderRouted(ensemble, {start: 8, end: 40, fade: 2, outFade: 2, policy}, 2);
  assert.equal(plan.revision, 2);
  assert.equal(report.passed, true);
  assert.equal(report.authorizationViolations.length, 0);
  for (let f = 12; f < 24; f++) {
    const b1 = weightsAt(plan, f).find(b => b.source === BACKUP1);
    assert.ok(!b1 || b1.weight === 0);
  }
});

test('changing a backup clock invalidates the old render under re-verification', () => {
  const ctx = tinyEnsemble();
  const {ensemble} = ctx;
  const policy = makePolicy([{source: BACKUP1, from: 16, to: 24}]);
  const first = renderRouted(ensemble, {start: 8, end: 40, fade: 2, outFade: 2, policy}, 1);
  assert.equal(first.report.passed, true);

  // Simulate the finalized clock being changed: B1 anchor 10 -> 12 (offset +4).
  const ensemble2 = makeEnsemble(ctx.primary, [
    {id: BACKUP1, audio: ctx.backup1, primaryAnchor: 8, sourceAnchor: 12},
    {id: BACKUP2, audio: ctx.backup2, primaryAnchor: 8, sourceAnchor: 4},
    {id: ROOM, audio: ctx.room, offset: 0},
  ]);
  assert.equal(ensemble2.providers.backup1.clock.offset, 4);

  // The old WAV/render re-verified against the NEW clock no longer replays.
  const stale = verifyEnsemble(ensemble2, first.result, first.plan);
  assert.equal(stale.replayPassed, false);
  assert.equal(stale.passed, false);

  // A fresh render with the changed clock verifies cleanly and differs.
  const second = renderRouted(ensemble2, {start: 8, end: 40, fade: 2, outFade: 2, policy}, 2);
  assert.equal(second.report.passed, true);
  let differs = false;
  for (let i = 0; i < second.result.samples.length; i++) {
    if (second.result.samples[i] !== first.result.samples[i]) { differs = true; break; }
  }
  assert.ok(differs, 'clock change must change the repaired samples');
});

test('when every live source is banned the router fills with unnamed room tone', () => {
  const {ensemble} = tinyEnsemble();
  const policy = makePolicy([
    {source: BACKUP1, from: 8, to: 40},
    {source: BACKUP2, from: 8, to: 40},
  ]);
  const {plan, result, report} = renderRouted(ensemble, {start: 8, end: 40, fade: 2, outFade: 2, policy}, 1);
  assert.equal(report.passed, true);
  const roomRows = report.attestations.filter(a => a.sourceId === ROOM && a.kind === 'pure');
  assert.ok(roomRows.length >= 1);
  const roomRow = roomRows[0];
  assert.equal(roomRow.signOff, 'replacement:room');
  assert.equal(roomRow.primaryVerbatim, false);
  // Pure room frames are exact room samples.
  for (let f = roomRow.from; f < roomRow.to; f++) {
    assert.equal(result.samples[f], ctx_room(ensemble, f));
  }
  const csv = ledgerCsvEnsemble(report);
  assert.match(csv, /replacement:room/);
  assert.doesNotMatch(csv, /room,[^\n]*primary-verbatim/);
});

function ctx_room(ensemble, f) {
  return ensemble.providers.room.audio.samples[f]; // offset 0, mono
}

test('router throws when no provider covers a frame', () => {
  const {ensemble} = tinyEnsemble();
  const policy = makePolicy([
    {source: BACKUP1, from: 0, to: 64},
    {source: BACKUP2, from: 0, to: 64},
    {source: ROOM, from: 0, to: 64},
  ]);
  assert.throws(() => routeRepair(ensemble, {start: 8, end: 40, policy}), /No authorized source/);
});

// ---------------------------------------------------------------- provenance

test('backup and room replacements are attested truthfully, never signed as Primary', () => {
  const {ensemble} = tinyEnsemble();
  const order = {
    start: 8, end: 40,
    steps: [
      {source: BACKUP1, from: 8, to: 16},
      {source: BACKUP2, from: 16, to: 32},
      {source: ROOM, from: 32, to: 40},
    ],
    seams: [
      {at: 8, left: PRIMARY, right: BACKUP1, fade: 0},
      {at: 16, left: BACKUP1, right: BACKUP2, fade: 0},
      {at: 32, left: BACKUP2, right: ROOM, fade: 0},
      {at: 40, left: ROOM, right: PRIMARY, fade: 0},
    ],
    policy: makePolicy(),
  };
  const plan = makeSeamPlan(ensemble, order, 1);
  const result = mixEnsemble(ensemble, plan);
  const report = verifyEnsemble(ensemble, result, plan);
  assert.equal(report.passed, true);
  const bySource = Object.fromEntries(report.attestations.filter(a => a.kind === 'pure').map(a => [a.sourceId, a]));
  assert.equal(bySource.primary.signOff, 'primary-verbatim');
  assert.equal(bySource.primary.primaryVerbatim, true);
  assert.equal(bySource.backup1.signOff, 'replacement:backup1');
  assert.equal(bySource.backup2.signOff, 'replacement:backup2');
  assert.equal(bySource.room.signOff, 'replacement:room');
  assert.equal(bySource.backup2.primaryVerbatim, false);
  assert.equal(report.misattributed.length, 0);
  const csv = ledgerCsvEnsemble(report);
  assert.match(csv, /,Backup 2,/);
  assert.match(csv, /replacement:backup2/);
  assert.match(csv, /replacement:room/);
  // The CSV must not label a replacement row as primary-verbatim.
  for (const line of csv.trim().split('\n').slice(1)) {
    const cols = line.split(',');
    const signOff = cols[cols.length - 1];
    const sourceId = cols[3];
    if (signOff === 'primary-verbatim') assert.equal(sourceId, PRIMARY);
  }
});

test('tampering with one delivered sample is caught frame by frame', () => {
  const {ensemble} = tinyEnsemble();
  const plan = makeSeamPlan(ensemble, explicitOrder(), 1);
  const result = mixEnsemble(ensemble, plan);
  result.samples[16] = (result.samples[16] + 1234) | 0;
  const report = verifyEnsemble(ensemble, result, plan);
  assert.equal(report.replayPassed, false);
  assert.ok(report.replayMismatches >= 1);
  assert.equal(report.firstReplayMismatch.frame, 16);
  assert.equal(report.passed, false);
});

test('plan validation rejects overlapping fade windows and bad revisions', () => {
  const {ensemble} = tinyEnsemble();
  const bad = explicitOrder();
  bad.seams[0].fade = 7; // outer entry window [8,15) inside step [8,16) OK...
  bad.seams[1].fade = 7; // left window [9,16) overlaps [8,15)
  assert.throws(() => makeSeamPlan(ensemble, bad, 1), /overlap/);
  assert.throws(() => makeSeamPlan(ensemble, explicitOrder(), 0), /revision is invalid/);
  const oneFrame = explicitOrder();
  oneFrame.seams[0].fade = 1;
  assert.throws(() => makeSeamPlan(ensemble, oneFrame, 1), /at least 2/);
});

// ---------------------------------------------------------------- real teaching data

test('new ensemble mixer exactly reproduces the documented teaching repair weights', () => {
  const readWav = p => {
    const buf = readFileSync(p);
    return decodeWav(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  };
  const primary = readWav(resolve(dataDir, 'teaching-primary.wav'));
  const backup = readWav(resolve(dataDir, 'teaching-backup.wav'));
  const ensemble = makeEnsemble(primary, [
    {id: BACKUP1, audio: backup, primaryAnchor: 2400, sourceAnchor: 2528},
  ]);
  // The README template: [4980,7680), fade 128, single backup at offset +128.
  const plan = makeSeamPlan(ensemble, {
    start: 4980, end: 7680,
    steps: [{source: BACKUP1, from: 4980, to: 7680}],
    seams: [
      {at: 4980, left: PRIMARY, right: BACKUP1, fade: 128, placement: 'right'},
      {at: 7680, left: BACKUP1, right: PRIMARY, fade: 128, placement: 'left'},
    ],
    policy: makePolicy(),
  }, 1);
  const legacyClock = makeClock(primary, backup, 2400, 2528);
  const legacy = makePlan(legacyClock, {primaryAnchor: 2400, backupAnchor: 2528, start: 4980, end: 7680, fade: 128}, 1);
  for (let f = 4980; f < 7680; f += 37) {
    const w = weightsAt(plan, f).find(b => b.source === BACKUP1)?.weight ?? 0;
    assert.ok(Math.abs(w - backupWeight(legacy, f)) < 1e-12);
  }
  const modern = mixEnsemble(ensemble, plan);
  // Compare against the classic mixer output sample-for-sample.
  const classic = mixAudio(primary, backup, legacy);
  assert.deepEqual([...modern.samples], [...classic.samples]);
  const report = verifyEnsemble(ensemble, modern, plan);
  assert.equal(report.passed, true);
  assert.equal(report.outsideFramesExact, true);
});

test('real teaching pair: the frame-5120 Backup-1 ban routes to a second take and verifies', {skip: !existsSync(resolve(dataDir, 'teaching-backup-2.wav'))}, async () => {
  const {loadScenarioEnsemble, renderScenario} = await import('../tools/delivery-lib.mjs');
  const context = loadScenarioEnsemble();
  // The acceptance probe: mark Backup 1 only near main frame 5120.
  const probePolicy = makePolicy([{source: BACKUP1, from: 5120, to: 5600, reason: 'probe'}],
    {primaryFrames: context.ensemble.primaryFrames});
  const routed = routeRepair(context.ensemble, {
    start: 4980, end: 7680, fade: 64, outFade: 128,
    preferences: [BACKUP1, BACKUP2, ROOM], policy: probePolicy,
  });
  const plan = makeSeamPlan(context.ensemble, routed, 1);
  const result = mixEnsemble(context.ensemble, plan);
  const report = verifyEnsemble(context.ensemble, result, plan, {policy: probePolicy});
  assert.equal(report.passed, true);
  assert.equal(report.authorizationViolations.length, 0);
  // The banned span [5120,5600) must contain no Backup 1 weight and must be
  // exactly the authorized Backup 2 mapping (offset -64) on pure frames.
  for (let f = 5120; f < 5600; f++) {
    const b1 = weightsAt(plan, f).find(b => b.source === BACKUP1);
    assert.ok(!b1 || b1.weight === 0);
  }
  const b2 = context.ensemble.providers.backup2.audio.samples;
  for (let f = 5120; f < 5600; f++) {
    const blend = weightsAt(plan, f);
    if (blend.length === 1 && blend[0].source === BACKUP2 && blend[0].weight === 1) {
      for (let ch = 0; ch < 2; ch++) {
        assert.equal(result.samples[f * 2 + ch], b2[(f - 64) * 2 + ch]);
      }
    }
  }
});

test('shipped delivery package exists and its on-disk WAV passes full verification', {skip: !existsSync(resolve(here, '..', 'deliver', 'splicemark-public-repair.wav'))}, async () => {
  const {loadScenarioEnsemble, renderScenario, verifyWavFile, ARTIFACTS, deliverDir} = await import('../tools/delivery-lib.mjs');
  const context = loadScenarioEnsemble();
  const render = renderScenario(context);
  const check = verifyWavFile(resolve(deliverDir, ARTIFACTS.wav), context.ensemble, render.plan);
  assert.equal(check.report.passed, true);
  assert.equal(check.report.authorizationViolations.length, 0);
  assert.equal(check.report.replayMismatches, 0);
});

test('room tone synthesis is silent-free but non-zero and stereo-safe', () => {
  const room = synthesizeRoomTone({frames: 1000, channels: 2, rate: 8000, seed: 7, level: 200});
  assert.equal(room.frames, 1000);
  assert.equal(room.samples.length, 2000);
  let peak = 0;
  for (const s of room.samples) peak = Math.max(peak, Math.abs(s));
  assert.ok(peak > 10 && peak < 2000);
  assert.throws(() => synthesizeRoomTone({channels: 3}), /valid mono\/stereo/);
});
