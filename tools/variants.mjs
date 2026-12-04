import {decodeWav, encodeWav} from '../src/wav.mjs';

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function applySwitch(samples, channels, switchFrame, transform) {
  const out = new Int16Array(samples);
  for (let frame = switchFrame; frame < out.length / channels; frame++) {
    transform(out, frame, channels);
  }
  return out;
}

export const swapStereo = (samples, frame) => {
  const left = samples[frame * 2];
  samples[frame * 2] = samples[frame * 2 + 1];
  samples[frame * 2 + 1] = left;
};

export const invertStereo = (samples, frame) => {
  samples[frame * 2] = -samples[frame * 2];
  samples[frame * 2 + 1] = -samples[frame * 2 + 1];
};

export function invertOne(samples, frame) {
  samples[frame * 2] = -samples[frame * 2];
}

export function buildTeachingVariants(backupWav) {
  const backup = decodeWav(backupWav);
  if (backup.channels !== 2) throw new Error('The teaching backup must be stereo.');
  const base = backup.samples;
  return {
    rate: backup.rate,
    channels: backup.channels,
    frames: backup.frames,
    noSwitch: {rate: backup.rate, channels: backup.channels, frames: backup.frames,
      samples: new Int16Array(base)},
    swap6240: {rate: backup.rate, channels: backup.channels, frames: backup.frames,
      samples: applySwitch(base, 2, 6240 + 128, swapStereo)},
    swap4450: {rate: backup.rate, channels: backup.channels, frames: backup.frames,
      samples: applySwitch(base, 2, 4450 + 128, swapStereo)},
    polarity6240: {rate: backup.rate, channels: backup.channels, frames: backup.frames,
      samples: applySwitch(base, 2, 6240 + 128, invertStereo)},
    polarityOne6240: {rate: backup.rate, channels: backup.channels, frames: backup.frames,
      samples: applySwitch(base, 2, 6240 + 128, invertOne)},
  };
}

export function variantWav(variant) {
  return encodeWav(variant);
}

export function withSilentWindow(audio, from, to) {
  const samples = new Int16Array(audio.samples);
  for (let frame = from; frame < to; frame++) {
    samples[frame * 2] = 0;
    samples[frame * 2 + 1] = 0;
  }
  return {rate: audio.rate, channels: audio.channels, frames: audio.frames, samples};
}

export function withIdenticalChannels(audio, from, to) {
  const samples = new Int16Array(audio.samples);
  for (let frame = from; frame < to; frame++) samples[frame * 2 + 1] = samples[frame * 2];
  return {rate: audio.rate, channels: audio.channels, frames: audio.frames, samples};
}

export function shiftedWindow(audio, delta, from, to) {
  const samples = new Int16Array(audio.samples);
  for (let frame = from; frame < to; frame++) {
    samples[frame * 2] = audio.samples[(frame + delta) * 2];
    samples[frame * 2 + 1] = audio.samples[(frame + delta) * 2 + 1];
  }
  return {rate: audio.rate, channels: audio.channels, frames: audio.frames, samples};
}
