import {backupWeight} from './plan.mjs';
import {interpolateFrame} from './resample.mjs';

export function mixAudio(primary, backup, plan) {
  const {channels, frames, rate} = primary;
  if (channels !== backup.channels || rate !== backup.rate) {
    throw new Error('The source layout changed after this plan was made.');
  }
  const legacy = Boolean(plan.clock);
  if (legacy) {
    if (frames !== plan.clock.primaryFrames || backup.frames !== plan.clock.backupFrames ||
        channels !== plan.clock.channels || rate !== plan.clock.rate) {
      throw new Error('The source layout changed after this plan was made.');
    }
  } else if (frames !== plan.primaryFrames || backup.frames !== plan.backupFrames ||
             channels !== plan.channels || rate !== plan.rate) {
    throw new Error('The source layout changed after this plan was made.');
  }
  const samples = new Int16Array(primary.samples);
  for (let frame = plan.start; frame < plan.end; frame++) {
    const weight = backupWeight(plan, frame);
    let alternate;
    if (legacy) {
      const integerCoordinate = frame + plan.clock.offset;
      alternate = new Array(channels);
      for (let ch = 0; ch < channels; ch++) {
        alternate[ch] = backup.samples[integerCoordinate * channels + ch];
      }
    } else {
      // One coordinate for the frame, reused for every channel: the same
      // actual source mapping drives the whole repair window.
      const coordinate = plan.coordinates.get(frame);
      alternate = interpolateFrame(backup, coordinate, channels);
    }
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      const value = (1 - weight) * primary.samples[index] + weight * alternate[ch];
      samples[index] = Math.max(-32768, Math.min(32767, Math.round(value)));
    }
  }
  return {channels, frames, rate, samples, revision:plan.revision};
}
