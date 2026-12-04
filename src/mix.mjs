import {backupWeight} from './plan.mjs';

export function mixAudio(primary, backup, plan) {
  const {channels, frames, rate} = primary;
  if (channels !== backup.channels || rate !== backup.rate ||
      frames !== plan.clock.primaryFrames || backup.frames !== plan.clock.backupFrames ||
      channels !== plan.clock.channels || rate !== plan.clock.rate) {
    throw new Error('The source layout changed after this plan was made.');
  }
  const samples = new Int16Array(primary.samples);
  for (let frame = plan.start; frame < plan.end; frame++) {
    const weight = backupWeight(plan, frame);
    const alternate = frame + plan.clock.offset;
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      const value = (1 - weight) * primary.samples[index] + weight * backup.samples[alternate * channels + ch];
      samples[index] = Math.max(-32768, Math.min(32767, Math.round(value)));
    }
  }
  return {channels, frames, rate, samples, revision:plan.revision};
}
