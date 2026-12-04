import {encodeWav} from './wav.mjs';
import {backupWeight} from './plan.mjs';

export const TIGHT = 'tight';
export const EDGE = 'edge-evidence';
export const SOURCE_PENDING = 'pending-original-source';
export const SOURCE_VERIFIED = 'original-source-verified';

const toBase64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));

export function sha256Hex(bytes) {
  return crypto.subtle.digest('SHA-256', bytes).then(digest =>
    Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join(''));
}

// A backup frame contributes only when the rounded, clamped integer output differs from the
// primary in at least one channel. A positive blend weight is not enough: tiny weights can
// round away entirely, and equal takes can cancel the backup's contribution.
function contribution(primary, result, plan, frame) {
  const channels = plan.clock.channels;
  const changedChannels = [];
  for (let ch = 0; ch < channels; ch++) {
    const index = frame * channels + ch;
    if (result.samples[index] !== primary.samples[index]) changedChannels.push(ch);
  }
  return changedChannels;
}

function compressRuns(frames) {
  const runs = [];
  for (const frame of frames) {
    const last = runs.at(-1);
    if (last && frame === last.end) last.end = frame + 1;
    else runs.push({start: frame, end: frame + 1});
  }
  return runs;
}

function pcmForRange(backup, clock, primaryStart, primaryEnd) {
  const channels = clock.channels;
  const backupStart = primaryStart + clock.offset;
  const backupEnd = primaryEnd + clock.offset;
  const samples = backup.samples.subarray(backupStart * channels, backupEnd * channels);
  return {
    backupStart,
    backupEnd,
    bytes: new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength).slice(),
  };
}

// Frames whose backup weight is positive but whose rendered output is identical to the
// primary. Reviewers can reproduce them from the primary alone; the tight package carries
// none of their backup samples.
export function zeroContributionFrames(primary, result, plan) {
  const frames = [];
  for (let frame = plan.start; frame < plan.end; frame++) {
    if (backupWeight(plan, frame) > 0 && contribution(primary, result, plan, frame).length === 0) {
      frames.push(frame);
    }
  }
  return frames;
}

export function contributingFrames(primary, result, plan) {
  const frames = [];
  for (let frame = plan.start; frame < plan.end; frame++) {
    const channels = contribution(primary, result, plan, frame);
    if (channels.length > 0) frames.push({frame, changedChannels: channels});
  }
  return frames;
}

// The two edge witnesses are the backup frames adjacent to the repair span, one per end.
// They map to primary frames outside the repair, so they adjudicate the synchronization
// offset without disclosing any backup sample inside the repair beyond the tight set.
export function edgeWitnesses(plan) {
  const {start, end, clock} = plan;
  const before = {primaryFrame: start - 1, backupFrame: start - 1 + clock.offset};
  const after = {primaryFrame: end, backupFrame: end + clock.offset};
  if (before.primaryFrame < 0 || before.backupFrame < 0 ||
      after.primaryFrame >= clock.primaryFrames || after.backupFrame >= clock.backupFrames) {
    throw new Error('An edge witness frame is outside the available sources; an edge-evidence package cannot be built.');
  }
  return [before, after];
}

async function payload(name, bytes) {
  return {name, bytes: toBase64(bytes), byteLength: bytes.byteLength ?? bytes.length,
    sha256: await sha256Hex(bytes)};
}

// Builds a portable review package for one rendered order. The tight tier carries only the
// backup frames that have a non-zero contribution to the delivered WAV. The edge-evidence
// tier adds exactly one original backup reference frame at each end of the repair span.
export async function buildReviewPackage({tier, primary, backup, plan, settings, result, revision}) {
  if (![TIGHT, EDGE].includes(tier)) throw new Error('Choose the tight or edge-evidence tier.');
  if (result.revision !== plan.revision) throw new Error('The rendered result does not match the plan revision.');
  const {clock} = plan;
  const contributed = contributingFrames(primary, result, plan);
  const tightRanges = compressRuns(contributed.map(entry => entry.frame));
  const changedByFrame = new Map(contributed.map(entry => [entry.frame, entry.changedChannels]));

  const tightRuns = [];
  const tightPcm = [];
  for (const range of tightRanges) {
    const pcm = pcmForRange(backup, clock, range.start, range.end);
    const stored = await payload(`tight-${pcm.backupStart}-${pcm.backupEnd}.pcm`, pcm.bytes);
    tightPcm.push(stored);
    tightRuns.push({role: 'contributing-backup', primaryFrom: range.start, primaryTo: range.end,
      backupFrom: pcm.backupStart, backupTo: pcm.backupEnd,
      changedChannelsByFrame: Array.from({length: range.end - range.start}, (_, index) =>
        changedByFrame.get(range.start + index)), payload: stored.name});
  }

  const edgeRuns = [];
  const edgePayloads = [];
  if (tier === EDGE) {
    for (const witness of edgeWitnesses(plan)) {
      const pcm = pcmForRange(backup, clock, witness.primaryFrame, witness.primaryFrame + 1);
      const stored = await payload(`edge-${witness.backupFrame}.pcm`, pcm.bytes);
      edgePayloads.push(stored);
      edgeRuns.push({role: 'offset-witness', primaryFrom: witness.primaryFrame, primaryTo: witness.primaryFrame + 1,
        backupFrom: witness.backupFrame, backupTo: witness.backupFrame + 1, payload: stored.name});
    }
  }

  const wavBytes = encodeWav(result);
  const wav = await payload('delivered-repair.wav', wavBytes);
  const disclosedBackupRuns = [...tightRuns, ...edgeRuns];
  const disclosedBackupFrames = disclosedBackupRuns.reduce((sum, run) => sum + (run.backupTo - run.backupFrom), 0);

  const manifest = {
    schema: 'splice-mark/review-package/v1',
    tier,
    revision,
    settings: {...settings},
    clock: {
      offset: clock.offset,
      rate: clock.rate,
      channels: clock.channels,
      primaryAnchor: clock.primaryAnchor,
      backupAnchor: clock.backupAnchor,
      primaryFrames: clock.primaryFrames,
      backupFrames: clock.backupFrames,
      firstCoveredPrimaryFrame: clock.first,
      endCoveredPrimaryFrame: clock.end,
    },
    repair: {
      primaryFrom: plan.start,
      primaryTo: plan.end,
      fade: plan.fade,
      backupFrom: plan.backupStart,
      backupTo: plan.backupEnd,
      zeroContributionPrimaryFrames: zeroContributionFrames(primary, result, plan),
    },
    sources: {
      primary: {filename: primary.name, sha256: primary.sha256, status: SOURCE_PENDING},
      backup: {filename: backup.name, sha256: backup.sha256, status: SOURCE_PENDING,
        provenance: 'Whole-take SHA recorded from the local source. It cannot confirm the backup origin or the sync offset; require the original backup take.'},
    },
    payloads: {wav, backup: [...tightPcm, ...edgePayloads]},
    disclosure: {
      deliveredWavFrames: result.frames,
      backupRuns: disclosedBackupRuns,
      disclosedBackupFrames,
      tightContributingFrames: tightRanges.reduce((sum, run) => sum + (run.end - run.start), 0),
      edgeWitnessFrames: edgeRuns.length,
      rules: {
        tight: 'Only backup frames whose rendered integer output differs from the primary in at least one channel are included.',
        edge: 'Adds exactly one original backup frame at each end of the repair span for offset adjudication.',
      },
    },
    verificationLevels: [
      {level: 0, name: 'outside-integer-exact',
        scope: 'Every frame outside the repair window is compared sample-by-sample against the original primary the reviewer already holds.'},
      {level: 1, name: 'window-recompute',
        scope: 'Window frames are rebuilt from the primary, the disclosed backup PCM and the recorded clock, fade and weight parameters, then compared sample-by-sample with the delivered WAV.'},
      {level: 2, name: 'offset-adjudication',
        scope: tier === EDGE
          ? 'The two edge witnesses adjudicate the recorded offset against primary frames outside the repair. Full offset provenance still requires the original backup take.'
          : 'Unavailable at this tier: no backup reference frame outside the contributing set is disclosed.',
      },
    ],
    openQuestions: {
      backupProvenance: 'pending-original: locate the original backup take or confirmation photograph; the recorded whole-track SHA alone does not verify provenance.',
      offsetProvenance: tier === EDGE
        ? 'partial: edge witnesses can adjudicate the offset at both seams; the original backup take is still required to verify it across the whole span.'
        : 'pending-original: no offset witness is disclosed at the tight tier.',
    },
  };

  return {manifest, wavBytes};
}

export function packageJson(reviewPackage) {
  return JSON.stringify(reviewPackage.manifest, null, 2) + '\n';
}
