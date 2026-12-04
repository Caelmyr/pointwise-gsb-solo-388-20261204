import {resampleSegment, wsolaSegment} from './tempoStretch.mjs';
import {seamWeight} from './tempoPlan.mjs';

const engines = {
  // Control draft: constant-rate resampling changes the pitch.
  resample: resampleSegment,
  // Delivery draft: sub-sample WSOLA keeps the pitch while the duration changes.
  wsola: wsolaSegment,
};

function clamp16(value) {
  const rounded = Math.round(value);
  return Math.max(-32768, Math.min(32767, rounded));
}

function checkSources(primary, backup, plan) {
  if (primary.rate !== plan.rate || backup.rate !== plan.rate ||
      primary.channels !== plan.channels || backup.channels !== plan.channels ||
      primary.frames !== plan.primaryFrames || backup.frames !== plan.backupFrames) {
    throw new Error('The source layout changed after this plan was made.');
  }
}

function stretchPiece(engine, backup, channels, piece) {
  return engine(backup.samples, channels, piece.srcFrom, piece.srcLen, piece.dstLen);
}

// Renders one draft on the primary clock. The strike block is copied
// sample-for-sample and is excluded from every stretch and every seam.
export function tempoMix(primary, backup, plan, engineName) {
  checkSources(primary, backup, plan);
  const engine = engines[engineName];
  if (!engine) throw new Error(`Unknown tempo engine ${engineName}.`);
  const {channels} = plan;
  const {primaryStart, primaryEnd} = plan;

  const before = stretchPiece(engine, backup, channels, plan.pre);
  const after = stretchPiece(engine, backup, channels, plan.post);
  const segment = new Float64Array((primaryEnd - primaryStart) * channels);

  segment.set(before, 0);

  // Exact integer PCM block transfer: no interpolation, no rounding drift.
  const blockOffset = (plan.block.dstFrom - primaryStart) * channels;
  for (let frame = 0; frame < plan.block.srcLen; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const sourceIndex = (plan.block.srcFrom + frame) * channels + ch;
      segment[blockOffset + frame * channels + ch] = backup.samples[sourceIndex];
    }
  }

  segment.set(after, (plan.post.dstFrom - primaryStart) * channels);

  const samples = new Int16Array(primary.samples);
  for (let frame = primaryStart; frame < primaryEnd; frame++) {
    const weight = seamWeight(plan, frame);
    const offset = (frame - primaryStart) * channels;
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      const value = (1 - weight) * primary.samples[index] + weight * segment[offset + ch];
      samples[index] = clamp16(value);
    }
  }
  return {
    engine: engineName,
    channels: plan.channels,
    frames: plan.primaryFrames,
    rate: plan.rate,
    samples,
    revision: plan.revision,
  };
}

// Both drafts are rendered from the same plan so audition and download always
// refer to the same PCM, and the two drafts share one frame ledger.
export function renderTempoDrafts(primary, backup, plan) {
  return {
    resample: tempoMix(primary, backup, plan, 'resample'),
    wsola: tempoMix(primary, backup, plan, 'wsola'),
  };
}
