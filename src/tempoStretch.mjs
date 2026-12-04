// Pitch-preserving time stretch by sub-sample WSOLA.
//
// Analysis positions move continuously on the source clock (a floating-point
// cursor, never an accumulating integer hop), and the similarity search reads
// an interpolated, sub-sample-accurate signal. Each synthesis window is the
// source window whose continuation best matches the previous window, so the
// overlap-add output keeps the source's periodicity — and therefore its pitch
// — while synthesis hops land on the destination clock. One shared shift is
// chosen from the summed energy of every channel, keeping a stereo pair on a
// single time map with an intact stereo image.

const WINDOW = 512;
const HOP = 128;
const TOLERANCE = 96;
const SEARCH_STEP = 0.25;

function hann(index) {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (WINDOW - 1));
}

const HANN = Array.from({length: WINDOW}, (_, index) => hann(index));

function readChannel(samples, channels, frame, channel) {
  if (frame < 0 || frame * channels + channel >= samples.length) return 0;
  return samples[frame * channels + channel];
}

// Constant-rate fractional resampling. A destination ratio other than 1
// resamples the clock, which is exactly what makes the control draft shift
// pitch while it compresses or lengthens the content.
export function resampleSegment(samples, channels, from, sourceLen, destinationLen) {
  if (destinationLen <= 0) return new Float64Array(0);
  if (sourceLen === destinationLen) {
    const out = new Float64Array(destinationLen * channels);
    out.set(samples.subarray(from * channels, (from + sourceLen) * channels));
    return out;
  }
  const out = new Float64Array(destinationLen * channels);
  for (let dst = 0; dst < destinationLen; dst++) {
    const position = from + (dst * sourceLen) / destinationLen;
    const leftFrame = Math.floor(position);
    const fraction = position - leftFrame;
    for (let ch = 0; ch < channels; ch++) {
      const a = readChannel(samples, channels, leftFrame, ch);
      const b = readChannel(samples, channels, leftFrame + 1, ch);
      out[dst * channels + ch] = a + (b - a) * fraction;
    }
  }
  return out;
}

function readInterpolated(samples, channels, position, channel) {
  const frame = Math.floor(position);
  const fraction = position - frame;
  if (frame < 0 || frame * channels + channel >= samples.length) return 0;
  const a = samples[frame * channels + channel];
  const nextIndex = (frame + 1) * channels + channel;
  const b = nextIndex >= samples.length ? 0 : samples[nextIndex];
  return a + (b - a) * fraction;
}

// Cross-correlation between the tail of the previous chosen window and the
// candidate window, summed over channels so one shift serves every channel.
function correlation(samples, channels, anchor, candidate) {
  let total = 0;
  for (let ch = 0; ch < channels; ch++) {
    let sum = 0;
    for (let n = 0; n < WINDOW; n++) {
      sum += readInterpolated(samples, channels, anchor + HOP + n, ch) *
        readInterpolated(samples, channels, candidate + n, ch);
    }
    total += sum;
  }
  return total;
}

export function wsolaSegment(samples, channels, from, sourceLen, destinationLen) {
  if (destinationLen <= 0) return new Float64Array(0);
  if (sourceLen === destinationLen) {
    const out = new Float64Array(destinationLen * channels);
    out.set(samples.subarray(from * channels, (from + sourceLen) * channels));
    return out;
  }
  const factor = sourceLen / destinationLen;
  const accum = new Float64Array((destinationLen + WINDOW) * channels);
  const gain = new Float64Array(destinationLen + WINDOW);
  let cursor = from;
  let previous = from;
  let produced = 0;

  while (produced < destinationLen) {
    let best = cursor;
    if (produced > 0) {
      const low = Math.max(from, cursor - TOLERANCE);
      const high = Math.min(from + sourceLen - WINDOW, cursor + TOLERANCE);
      let bestScore = -Infinity;
      for (let candidate = low; candidate <= high + 1e-9; candidate += SEARCH_STEP) {
        const score = correlation(samples, channels, previous, candidate);
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
    }
    for (let n = 0; n < WINDOW; n++) {
      const weight = HANN[n];
      gain[produced + n] += weight * weight;
      for (let ch = 0; ch < channels; ch++) {
        accum[(produced + n) * channels + ch] +=
          readInterpolated(samples, channels, best + n, ch) * weight;
      }
    }
    previous = best;
    cursor += HOP * factor;
    produced += HOP;
  }

  const out = new Float64Array(destinationLen * channels);
  for (let frame = 0; frame < destinationLen; frame++) {
    const level = gain[frame];
    for (let ch = 0; ch < channels; ch++) {
      out[frame * channels + ch] = level > 1e-4 ? accum[frame * channels + ch] / level : 0;
    }
  }
  return out;
}
