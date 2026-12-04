import {backupWeight} from './plan.mjs';
import {buildWirings, wiringById} from './wiring.mjs';

export function wiringForFrame(plan, frame) {
  const wirings = buildWirings(plan.clock.channels);
  const {decision} = plan;
  const id = decision.mode === 'fixed' || frame < decision.switchFrame
    ? decision.wiringId ?? decision.earlyWiringId
    : decision.lateWiringId;
  return wiringById(wirings, id);
}

export function wiredBackupSample(plan, frame, primaryChannel, backup) {
  const wiring = wiringForFrame(plan, frame);
  const part = wiring.map.find(part => part.primaryChannel === primaryChannel);
  const alternate = frame + plan.clock.offset;
  const raw = backup.samples[alternate * backup.channels + part.backupChannel];
  return part.sign > 0 ? raw : -raw;
}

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
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      const alternateSample = wiredBackupSample(plan, frame, ch, backup);
      const value = (1 - weight) * primary.samples[index] + weight * alternateSample;
      samples[index] = Math.max(-32768, Math.min(32767, Math.round(value)));
    }
  }
  return {channels, frames, rate, samples, revision:plan.revision};
}
