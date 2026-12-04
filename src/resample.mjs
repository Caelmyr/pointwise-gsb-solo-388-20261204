import {evaluateAt} from './warp.mjs';

// Linear interpolation at a fractional backup frame. The same coordinate is
// computed once per primary frame and handed to every channel, so all channels
// are guaranteed to follow the identical source mapping.
export function interpolateFrame(backup, coordinate, channels) {
  if (coordinate < 0 || coordinate > backup.frames - 1) {
    throw new Error(`Backup coordinate ${coordinate.toFixed(4)} is outside the actual backup track [0, ${backup.frames - 1}].`);
  }
  const base = Math.floor(coordinate);
  const fraction = coordinate - base;
  const out = new Array(channels);
  if (fraction === 0 || base === backup.frames - 1) {
    for (let ch = 0; ch < channels; ch++) out[ch] = backup.samples[base * channels + ch];
    return out;
  }
  for (let ch = 0; ch < channels; ch++) {
    const low = backup.samples[base * channels + ch];
    const high = backup.samples[(base + 1) * channels + ch];
    out[ch] = low + (high - low) * fraction;
  }
  return out;
}

// The actual source coordinate used at every repaired primary frame.
export function coordinatesFor(warp, start, end) {
  const map = new Map();
  for (let frame = start; frame < end; frame++) map.set(frame, evaluateAt(warp, frame));
  return map;
}
