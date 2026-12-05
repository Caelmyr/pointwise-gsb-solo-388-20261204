// Multi-source ensemble repair engine.
//
// The classic workbench (plan.mjs / mix.mjs / evidence.mjs) repairs one interval
// with one synchronized backup. This module generalizes that pipeline to the
// public-broadcast edition:
//
//   * one primary master (the delivered program clock),
//   * any number of synchronized backup takes, each with its own anchor pair
//     and therefore its own integer clock offset,
//   * an unnamed room-tone bed, positioned on the primary clock like a source,
//   * an authorization policy (src/policy.mjs) expressed in primary frames,
//   * an explicit seam plan: contiguous source steps plus labelled seams whose
//     crossfade windows may be placed on the left or right side of a boundary.
//
// Every output frame is a deterministic weighted sum of current provider
// samples with the same integer rounding the classic mixer uses. The verifier
// replays that exact arithmetic for every sample and independently re-checks
// every positive weight against the policy currently supplied.

import {integerFrame} from './clock.mjs';
import {
  PRIMARY, SOURCE_LABELS, AuthorizationError, isAuthorized, isBanned,
} from './policy.mjs';

export class SeamPlanError extends Error {}

const clampSample = value => Math.max(-32768, Math.min(32767, Math.round(value)));

// ---------------------------------------------------------------------------
// Ensemble / clocks
// ---------------------------------------------------------------------------

function buildClock(primary, entry) {
  let offset;
  let primaryAnchor = null;
  let sourceAnchor = null;
  if (Number.isSafeInteger(entry.offset)) {
    offset = entry.offset;
  } else {
    primaryAnchor = integerFrame(entry.primaryAnchor ?? 0, 'Primary sync', primary.frames);
    sourceAnchor = integerFrame(entry.sourceAnchor, `${entry.id} sync`, entry.audio.frames);
    offset = sourceAnchor - primaryAnchor;
  }
  const first = Math.max(0, -offset);
  const end = Math.min(primary.frames, entry.audio.frames - offset);
  if (end <= first) {
    throw new SeamPlanError(`Source ${entry.id} has no frame overlapping the primary clock.`);
  }
  return Object.freeze({
    offset, primaryAnchor, sourceAnchor, first, end,
    sourceFrames: entry.audio.frames,
  });
}

// `primary` is a decoded WAV source (rate/channels/frames/samples).
// `entries` is an array of {id, audio, label?, kind?, primaryAnchor?, sourceAnchor?, offset?, sha256?}.
export function makeEnsemble(primary, entries = []) {
  if (!primary || !(primary.samples instanceof Int16Array) || !Number.isInteger(primary.frames)) {
    throw new SeamPlanError('The primary source is not a decoded PCM recording.');
  }
  const providers = {
    [PRIMARY]: Object.freeze({
      id: PRIMARY,
      label: SOURCE_LABELS[PRIMARY],
      kind: 'primary',
      audio: primary,
      sha256: primary.sha256 ?? null,
      clock: Object.freeze({offset: 0, primaryAnchor: null, sourceAnchor: null, first: 0, end: primary.frames, sourceFrames: primary.frames}),
    }),
  };
  const ids = [PRIMARY];
  for (const entry of entries) {
    if (!entry?.id || !entry.audio) throw new SeamPlanError('Every ensemble source needs an id and decoded audio.');
    if (ids.includes(entry.id)) throw new SeamPlanError(`Duplicate ensemble source id "${entry.id}".`);
    const audio = entry.audio;
    if (audio.rate !== primary.rate || audio.channels !== primary.channels) {
      throw new SeamPlanError(`Source ${entry.id} must match the primary sample rate and channel layout.`);
    }
    const clock = buildClock(primary, entry);
    providers[entry.id] = Object.freeze({
      id: entry.id,
      label: entry.label ?? SOURCE_LABELS[entry.id] ?? entry.id,
      kind: entry.kind ?? (entry.id === 'room' ? 'room' : 'backup'),
      audio,
      sha256: entry.sha256 ?? audio.sha256 ?? null,
      clock,
    });
    ids.push(entry.id);
  }
  return Object.freeze({
    primary,
    providers: Object.freeze(providers),
    ids: Object.freeze(ids),
    rate: primary.rate,
    channels: primary.channels,
    primaryFrames: primary.frames,
  });
}

// ---------------------------------------------------------------------------
// Fade curves (same raised cosine as src/plan.mjs)
// ---------------------------------------------------------------------------

// Ramp weight for a frame `edge` frames into a fade of length `fade`.
// Fade length 0 means a hard cut (weight 1). Length 1 is rejected upstream.
export function rampWeight(edge, fade) {
  if (fade === 0) return 1;
  if (fade < 2) throw new SeamPlanError('Fade length must be 0 or at least 2 frames.');
  if (edge >= fade - 1) return 1;
  if (edge <= 0) return 0;
  return (1 - Math.cos((Math.PI * edge) / (fade - 1))) / 2;
}

function validateFade(value, ownerLength, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value === 1) {
    throw new SeamPlanError(`${label} must be 0 or at least 2 whole frames.`);
  }
  if (value > ownerLength) {
    throw new SeamPlanError(`${label} (${value}) cannot exceed its host region (${ownerLength} frames).`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Seam plan construction
// ---------------------------------------------------------------------------

function normalizeSeams(order, steps, start, end) {
  const seams = [];
  const rawSeams = Array.isArray(order.seams) ? order.seams : [];
  for (const [index, seam] of rawSeams.entries()) {
    if (!Number.isSafeInteger(seam.at) || seam.at < start || seam.at > end) {
      throw new SeamPlanError(`Seam ${index}: "at" must be a whole frame in [${start}, ${end}].`);
    }
    const fade = seam.fade === undefined ? (order.fade ?? 0) : seam.fade;
    const placement = seam.placement === undefined ? 'right' : seam.placement;
    if (!['left', 'right'].includes(placement)) {
      throw new SeamPlanError(`Seam at ${seam.at}: placement must be "left" or "right".`);
    }
    if (!Number.isSafeInteger(fade) || fade < 0 || fade === 1) {
      throw new SeamPlanError(`Seam at ${seam.at}: fade must be 0 or at least 2 frames.`);
    }
    seams.push({...seam, fade, placement, index});
  }
  return seams;
}

// Build and validate an immutable seam plan.
//
// order: {
//   start, end, fade?, outFade?,
//   steps: [{source, from, to}],          // contiguous over [start,end)
//   seams: [{at, left, right, fade?, placement?}], // steps.length + 1 seams
//   policy: Policy,                        // authorization snapshot
// }
export function makeSeamPlan(ensemble, order, revision) {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new SeamPlanError('The revision is invalid.');
  }
  const N = ensemble.primaryFrames;
  integerFrame(order.start, 'Repair start', N);
  integerFrame(order.end, 'Repair end', N + 1);
  const {start, end} = order;
  if (end <= start) throw new SeamPlanError('Repair end must follow repair start.');
  if (order.fade !== undefined && (typeof order.fade !== 'number' || !Number.isSafeInteger(order.fade) || order.fade === 1 || order.fade < 0)) {
    throw new SeamPlanError('Default fade must be 0 or at least 2 whole frames.');
  }
  const policy = order.policy ?? null;

  const rawSteps = order.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new SeamPlanError('A seam plan needs at least one source step.');
  }
  const steps = rawSteps.map((step, index) => {
    if (!step || !ensemble.providers[step.source]) {
      throw new SeamPlanError(`Step ${index} names an unknown source "${step?.source}".`);
    }
    if (!Number.isSafeInteger(step.from) || !Number.isSafeInteger(step.to) || step.to <= step.from) {
      throw new SeamPlanError(`Step ${index} (${step.source}) needs a valid half-open [from, to).`);
    }
    return Object.freeze({source: step.source, from: step.from, to: step.to, index});
  });
  if (steps[0].from !== start) throw new SeamPlanError('The first step must begin at the repair start.');
  if (steps[steps.length - 1].to !== end) throw new SeamPlanError('The last step must end at the repair end.');
  for (let i = 1; i < steps.length; i++) {
    if (steps[i].from !== steps[i - 1].to) {
      throw new SeamPlanError(`Steps ${i - 1} and ${i} are not contiguous at frame ${steps[i - 1].to}.`);
    }
  }

  const seams = normalizeSeams(order, steps, start, end);
  const expectedSeams = steps.length + 1;
  if (seams.length !== expectedSeams) {
    throw new SeamPlanError(`A ${steps.length}-step plan needs ${expectedSeams} seams (outer edges included); received ${seams.length}.`);
  }

  // Validate seam endpoints, source ids, window placement and host lengths.
  const windows = [];
  seams.forEach((seam, i) => {
    if (!ensemble.providers[seam.left] || !ensemble.providers[seam.right]) {
      throw new SeamPlanError(`Seam at ${seam.at} references an unknown source (${seam.left} → ${seam.right}).`);
    }
    // Find the step adjacent to this boundary. Seam i sits before step i;
    // seam 0 is the outer entry at `start`; seam i (1..steps.length-1) is the
    // boundary between step i-1 and step i; the last seam is the outer exit.
    let hostLeft = null; // step whose tail hosts a 'left' window
    let hostRight = null; // step whose head hosts a 'right' window
    if (i === 0) {
      if (seam.at !== start) throw new SeamPlanError('The first seam must sit at the repair start.');
      if (seam.left !== PRIMARY) throw new SeamPlanError('The outer entry seam must start from Primary.');
      hostRight = steps[0];
    } else if (i === steps.length) {
      if (seam.at !== end) throw new SeamPlanError('The last seam must sit at the repair end.');
      if (seam.right !== PRIMARY) throw new SeamPlanError('The outer exit seam must return to Primary.');
      hostLeft = steps[steps.length - 1];
    } else {
      const leftStep = steps[i - 1];
      const rightStep = steps[i];
      if (seam.at !== leftStep.to || seam.at !== rightStep.from) {
        throw new SeamPlanError(`Seam ${i} at ${seam.at} does not match the step boundary ${leftStep.to}.`);
      }
      if (seam.left !== leftStep.source || seam.right !== rightStep.source) {
        throw new SeamPlanError(`Seam ${i} sources (${seam.left} → ${seam.right}) do not match its steps (${leftStep.source} → ${rightStep.source}).`);
      }
      hostLeft = leftStep;
      hostRight = rightStep;
    }
    if (seam.fade > 0) {
      if (seam.placement === 'right') {
        validateFade(seam.fade, hostRight.to - hostRight.from, `Seam at ${seam.at} fade`);
        const win = {from: seam.at, to: seam.at + seam.fade, seam};
        if (win.to > hostRight.to) throw new SeamPlanError(`Seam at ${seam.at} fade runs past its step end.`);
        windows.push(win);
      } else {
        validateFade(seam.fade, hostLeft.to - hostLeft.from, `Seam at ${seam.at} fade`);
        const win = {from: seam.at - seam.fade, to: seam.at, seam};
        if (win.from < hostLeft.from) throw new SeamPlanError(`Seam at ${seam.at} fade runs before its step start.`);
        windows.push(win);
      }
    }
  });

  // Fade windows must be disjoint so every frame has exactly one transition.
  const sortedWindows = [...windows].sort((a, b) => a.from - b.from);
  for (let i = 1; i < sortedWindows.length; i++) {
    if (sortedWindows[i].from < sortedWindows[i - 1].to) {
      throw new SeamPlanError(
        `Seam fade windows overlap near frames ${sortedWindows[i - 1].seam.at} and ${sortedWindows[i].seam.at}; shorten the fades.`
      );
    }
  }

  // Clock coverage: every provider frame mapped by any used frame must exist.
  const usedSources = new Set(steps.map(s => s.source));
  for (const seam of seams) {
    usedSources.add(seam.left);
    usedSources.add(seam.right);
  }
  for (const id of usedSources) {
    const clock = ensemble.providers[id].clock;
    for (const f of [start, end - 1]) {
      if (f < clock.first || f >= clock.end) {
        throw new SeamPlanError(`Primary frame ${f} has no matching ${ensemble.providers[id].label} frame (clock [${clock.first}, ${clock.end})).`);
      }
    }
  }

  const plan = Object.freeze({
    revision,
    rate: ensemble.rate,
    channels: ensemble.channels,
    primaryFrames: N,
    start, end,
    policy,
    steps: Object.freeze(steps),
    seams: Object.freeze(seams.map(s => Object.freeze({...s}))),
    windows: Object.freeze(sortedWindows.map(w => Object.freeze({from: w.from, to: w.to, seamIndex: w.seam.index}))),
    sourceChecksums: Object.freeze(Object.fromEntries(ensemble.ids.map(id => [id, ensemble.providers[id].sha256]))),
  });

  // Authorization gate: replay the weights for every repair frame against the
  // snapshot policy. A banned source with any positive weight is rejected here,
  // before audio is rendered — no seam mix-in can ever reach the output.
  if (policy) {
    const violations = [];
    for (let f = start; f < end; f++) {
      for (const blend of weightsAt(plan, f)) {
        if (blend.weight > 0 && !isAuthorized(policy, blend.source, f)) {
          violations.push({frame: f, source: blend.source, weight: blend.weight,
            bans: policy.intervals[blend.source].filter(b => f >= b.from && f < b.to).map(b => ({...b}))});
        }
      }
    }
    if (violations.length) throw new AuthorizationError(violations.slice(0, 12),
      `Seam plan crosses the authorization boundary at ${violations.length} frame(s); the first is frame ${violations[0].frame} for ${SOURCE_LABELS[violations[0].source]}.`);
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Per-frame weights
// ---------------------------------------------------------------------------

function locateStep(plan, frame) {
  const {steps} = plan;
  let lo = 0;
  let hi = steps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (steps[mid].from <= frame) lo = mid;
    else hi = mid - 1;
  }
  return steps[lo];
}

// Return the weighted providers for one primary frame as
// [{source, weight}], weights summing to 1. Outside the repair interval the
// primary master is the only provider (and the mixer copies it verbatim).
export function weightsAt(plan, frame) {
  const {start, end, seams} = plan;
  if (frame < start || frame >= end) return [{source: PRIMARY, weight: 1}];

  for (const seam of seams) {
    if (seam.fade === 0) continue;
    if (seam.placement === 'right' && frame >= seam.at && frame < seam.at + seam.fade) {
      const wRight = rampWeight(frame - seam.at, seam.fade);
      const blend = [];
      if (wRight > 0) blend.push({source: seam.right, weight: wRight});
      const wLeft = 1 - wRight;
      if (wLeft > 0) blend.push({source: seam.left, weight: wLeft});
      return blend;
    }
    if (seam.placement === 'left' && frame >= seam.at - seam.fade && frame < seam.at) {
      const wLeft = rampWeight(seam.at - 1 - frame, seam.fade);
      const blend = [];
      if (wLeft > 0) blend.push({source: seam.left, weight: wLeft});
      const wRight = 1 - wLeft;
      if (wRight > 0) blend.push({source: seam.right, weight: wRight});
      return blend;
    }
  }

  const step = locateStep(plan, frame);
  return [{source: step.source, weight: 1}];
}

// ---------------------------------------------------------------------------
// Mixing
// ---------------------------------------------------------------------------

export function mixEnsemble(ensemble, plan) {
  if (plan.rate !== ensemble.rate || plan.channels !== ensemble.channels ||
      plan.primaryFrames !== ensemble.primaryFrames) {
    throw new SeamPlanError('The ensemble layout changed after this plan was made.');
  }
  for (const id of ensemble.ids) {
    const checksum = plan.sourceChecksums?.[id];
    if (checksum && ensemble.providers[id].sha256 && checksum !== ensemble.providers[id].sha256) {
      throw new SeamPlanError(`Source ${id} checksum changed after this plan was made.`);
    }
  }
  const {channels} = ensemble;
  const samples = new Int16Array(ensemble.primary.samples);
  for (let frame = plan.start; frame < plan.end; frame++) {
    const blend = weightsAt(plan, frame);
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      let value = 0;
      for (const {source, weight} of blend) {
        const provider = ensemble.providers[source];
        const providerFrame = frame + provider.clock.offset;
        value += weight * provider.audio.samples[providerFrame * channels + ch];
      }
      samples[index] = clampSample(value);
    }
  }
  return {channels, rate: ensemble.rate, frames: ensemble.primaryFrames, samples, revision: plan.revision};
}

// ---------------------------------------------------------------------------
// Ledger rows (truthful provenance partitions)
// ---------------------------------------------------------------------------

function providerRange(ensemble, source, from, to) {
  const offset = ensemble.providers[source].clock.offset;
  return {providerFrom: from + offset, providerTo: to + offset};
}

// Sweep the plan into ordered ledger rows. Fade windows override the source
// step they are hosted in; adjacent identical tags are merged.
export function ledgerRows(ensemble, plan) {
  const N = plan.primaryFrames;
  const bounds = new Set([0, plan.start, plan.end, N]);
  for (const step of plan.steps) { bounds.add(step.from); bounds.add(step.to); }
  for (const win of plan.windows) { bounds.add(win.from); bounds.add(win.to); }
  const points = [...bounds].filter(b => b >= 0 && b <= N).sort((a, b) => a - b);

  const tagAt = (f) => {
    if (f < plan.start || f >= plan.end) return {kind: 'pure', source: PRIMARY};
    for (const seam of plan.seams) {
      if (seam.fade === 0) continue;
      if (seam.placement === 'right' && f >= seam.at && f < seam.at + seam.fade) {
        return {kind: 'fade', left: seam.left, right: seam.right, seamAt: seam.at, fade: seam.fade, placement: 'right'};
      }
      if (seam.placement === 'left' && f >= seam.at - seam.fade && f < seam.at) {
        return {kind: 'fade', left: seam.left, right: seam.right, seamAt: seam.at, fade: seam.fade, placement: 'left'};
      }
    }
    return {kind: 'pure', source: locateStep(plan, f).source};
  };

  const rows = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i];
    const to = points[i + 1];
    if (to <= from) continue;
    const tag = tagAt(from);
    const signature = tag.kind === 'fade'
      ? `fade:${tag.left}->${tag.right}@${tag.seamAt}:${tag.placement}:${tag.fade}`
      : `pure:${tag.source}`;
    const last = rows[rows.length - 1];
    if (last && last.signature === signature) {
      last.to = to;
      continue;
    }
    const row = {signature, from, to};
    if (tag.kind === 'fade') {
      row.kind = 'fade';
      row.leftSource = tag.left;
      row.rightSource = tag.right;
      row.seamAt = tag.seamAt;
      row.fade = tag.fade;
      row.placement = tag.placement;
      row.sourceId = tag.placement === 'right' ? tag.right : tag.left;
      row.sourceLabel = `${SOURCE_LABELS[tag.left]} → ${SOURCE_LABELS[tag.right]}`;
      const leftRange = providerRange(ensemble, tag.left, from, to);
      const rightRange = providerRange(ensemble, tag.right, from, to);
      row.leftProviderFrom = leftRange.providerFrom;
      row.leftProviderTo = leftRange.providerTo;
      row.rightProviderFrom = rightRange.providerFrom;
      row.rightProviderTo = rightRange.providerTo;
      row.providerFrom = tag.placement === 'right' ? rightRange.providerFrom : leftRange.providerFrom;
      row.providerTo = tag.placement === 'right' ? rightRange.providerTo : leftRange.providerTo;
    } else {
      row.kind = 'pure';
      row.sourceId = tag.source;
      row.sourceLabel = SOURCE_LABELS[tag.source] ?? tag.source;
      const range = providerRange(ensemble, tag.source, from, to);
      row.providerFrom = range.providerFrom;
      row.providerTo = range.providerTo;
    }
    rows.push(row);
  }
  return rows.map((row, index) => Object.freeze({row: index + 1, ...row}));
}

// ---------------------------------------------------------------------------
// Frame-by-frame verification against the CURRENT policy/ensemble
// ---------------------------------------------------------------------------

function roundExpected(value) { return clampSample(value); }

export function verifyEnsemble(ensemble, result, plan, options = {}) {
  const policy = options.policy ?? plan.policy ?? null;
  if (result.revision !== plan.revision) {
    throw new SeamPlanError('The rendered sound and the seam plan do not share a revision.');
  }
  if (result.frames !== ensemble.primaryFrames || result.channels !== ensemble.channels ||
      result.rate !== ensemble.rate || result.samples.length !== ensemble.primary.samples.length) {
    throw new SeamPlanError('The rendered sound does not share the ensemble layout.');
  }

  const {channels} = ensemble;
  let peak = 0;
  let replayMismatches = 0;
  let firstReplayMismatch = null;
  let firstOutsideError = null;
  const authViolations = [];
  let authorizedWeightFrames = 0;

  for (let frame = 0; frame < result.frames; frame++) {
    const blend = weightsAt(plan, frame);
    const expectedByChannel = [];
    for (let ch = 0; ch < channels; ch++) {
      let value = 0;
      for (const {source, weight} of blend) {
        const provider = ensemble.providers[source];
        const pf = frame + provider.clock.offset;
        value += weight * provider.audio.samples[pf * channels + ch];
      }
      expectedByChannel[ch] = roundExpected(value);
    }
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      const actual = result.samples[index];
      peak = Math.max(peak, Math.abs(actual));
      if (actual !== expectedByChannel[ch]) {
        replayMismatches++;
        if (!firstReplayMismatch) firstReplayMismatch = {frame, channel: ch, index, expected: expectedByChannel[ch], actual};
      }
      if ((frame < plan.start || frame >= plan.end) && actual !== ensemble.primary.samples[index]) {
        firstOutsideError ??= frame;
      }
    }
    if (frame >= plan.start && frame < plan.end) {
      let frameAuthorized = true;
      for (const {source, weight} of blend) {
        if (weight > 0 && policy && !isAuthorized(policy, source, frame)) {
          frameAuthorized = false;
          authViolations.push({frame, source, weight,
            bans: policy.intervals[source]?.filter(b => frame >= b.from && frame < b.to).map(b => ({id: b.id, from: b.from, to: b.to, reason: b.reason})) ?? []});
        }
      }
      if (frameAuthorized) authorizedWeightFrames++;
    }
  }

  // Provenance attestations per ledger row: exact provider reconstruction and
  // truthful sign-off. A replacement by Backup 2 or Room tone is recorded as
  // `replacement:<id>` and can never be signed off as Primary verbatim.
  const rows = ledgerRows(ensemble, plan);
  const attestations = rows.map(row => {
    let exactFrames = 0;
    let checkedFrames = 0;
    let primaryExactChannels = 0;
    for (let f = row.from; f < row.to; f++) {
      checkedFrames++;
      const probeSource = row.kind === 'pure' ? row.sourceId : (row.placement === 'right' ? row.rightSource : row.leftSource);
      const provider = ensemble.providers[probeSource];
      const offset = provider.clock.offset;
      let frameExact = true;
      for (let ch = 0; ch < channels; ch++) {
        const outIndex = f * channels + ch;
        const providerIndex = (f + offset) * channels + ch;
        if (result.samples[outIndex] !== provider.audio.samples[providerIndex]) frameExact = false;
        if (result.samples[outIndex] === ensemble.primary.samples[outIndex]) {
          primaryExactChannels++;
        }
      }
      if (frameExact) exactFrames++;
    }
    const isPrimaryRow = row.kind === 'pure' && row.sourceId === PRIMARY;
    const allPrimaryVerbatim = isPrimaryRow && primaryExactChannels === checkedFrames * channels;
    let signOff;
    if (allPrimaryVerbatim) signOff = 'primary-verbatim';
    else if (row.kind === 'pure') signOff = `replacement:${row.sourceId}`;
    else signOff = `blend:${row.leftSource}->${row.rightSource}`;
    return Object.freeze({
      row: row.row, kind: row.kind, sourceId: row.sourceId, sourceLabel: row.sourceLabel,
      from: row.from, to: row.to, frames: row.to - row.from,
      providerFrom: row.providerFrom, providerTo: row.providerTo,
      exactProviderFrames: exactFrames, checkedFrames,
      primaryVerbatim: allPrimaryVerbatim,
      signOff,
    });
  });

  const misattributed = attestations.filter(a =>
    (a.sourceId === PRIMARY && !a.primaryVerbatim) ||
    (a.signOff === 'primary-verbatim' && a.sourceId !== PRIMARY)
  );

  const authorizationPassed = authViolations.length === 0;
  const replayPassed = replayMismatches === 0;
  const outsidePassed = firstOutsideError === null;
  const provenancePassed = misattributed.length === 0 &&
    attestations.every(a => a.kind === 'fade' || a.exactProviderFrames === a.checkedFrames);

  return Object.freeze({
    revision: plan.revision,
    frames: result.frames,
    rate: result.rate,
    channels: result.channels,
    peak,
    framesChecked: result.frames,
    samplesChecked: result.samples.length,
    replayPassed,
    replayMismatches,
    firstReplayMismatch,
    outsideFramesExact: outsidePassed,
    firstOutsideError,
    authorizationPassed,
    authorizedWeightFrames,
    authorizationViolations: authViolations.slice(0, 50),
    provenancePassed,
    misattributed,
    attestations: Object.freeze(attestations),
    rows,
    policyBans: policy ? policy.bans.map(b => ({...b})) : [],
    sourceChecksums: plan.sourceChecksums,
    passed: replayPassed && outsidePassed && authorizationPassed && provenancePassed,
  });
}

export function assertVerified(report) {
  if (!report.passed) {
    const parts = [];
    if (!report.replayPassed) parts.push(`${report.replayMismatches} replay sample mismatch(es)`);
    if (!report.outsideFramesExact) parts.push(`primary outside changed at frame ${report.firstOutsideError}`);
    if (!report.authorizationPassed) parts.push(`${report.authorizationViolations.length} authorization violation(s)`);
    if (!report.provenancePassed) parts.push('provenance attestation failure');
    throw new SeamPlanError(`Delivery verification failed: ${parts.join('; ')}.`);
  }
  return report;
}

// ---------------------------------------------------------------------------
// CSV / JSON serialization
// ---------------------------------------------------------------------------

const csvEscape = value => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const ensembleCsvColumns = [
  'revision', 'row', 'kind', 'source_id', 'source_label',
  'primary_from', 'primary_to_exclusive', 'provider_from', 'provider_to_exclusive',
  'left_source', 'right_source', 'seam_at', 'fade_frames', 'placement',
  'authorization', 'exact_provider_frames', 'checked_frames', 'sign_off',
];

export function ledgerCsvEnsemble(report) {
  const attestationByRow = new Map(report.attestations.map(a => [a.row, a]));
  const lines = [ensembleCsvColumns.join(',')];
  for (const row of report.rows) {
    const attestation = attestationByRow.get(row.row);
    const authorization = report.authorizationPassed ? 'allowed' : 'VIOLATION';
    lines.push([
      report.revision, row.row, row.kind, row.sourceId ?? '', row.sourceLabel ?? '',
      row.from, row.to, row.providerFrom ?? '', row.providerTo ?? '',
      row.leftSource ?? '', row.rightSource ?? '',
      row.seamAt ?? '', row.fade ?? '', row.placement ?? '',
      authorization,
      attestation?.exactProviderFrames ?? '', attestation?.checkedFrames ?? '',
      attestation?.signOff ?? '',
    ].map(csvEscape).join(','));
  }
  return lines.join('\n') + '\n';
}

export function verificationCsv(report) {
  const columns = ['row', 'kind', 'source_id', 'source_label', 'primary_from', 'primary_to',
    'frames', 'provider_from', 'provider_to', 'exact_provider_frames', 'checked_frames',
    'primary_verbatim', 'sign_off'];
  const lines = [columns.join(',')];
  for (const a of report.attestations) {
    lines.push([a.row, a.kind, a.sourceId, a.sourceLabel, a.from, a.to, a.frames,
      a.providerFrom, a.providerTo, a.exactProviderFrames, a.checkedFrames,
      a.primaryVerbatim ? 'yes' : 'no', a.signOff].map(csvEscape).join(','));
  }
  lines.push(['SUMMARY', '', '', '', '', '', report.frames, '', '', '', '',
    report.passed ? 'PASS' : 'FAIL',
    `replay=${report.replayMismatches};auth=${report.authorizationViolations.length};outside=${report.outsideFramesExact}`]
    .map(csvEscape).join(','));
  return lines.join('\n') + '\n';
}
