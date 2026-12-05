// Deterministic, unnamed room-tone bed for SpliceMark repairs.
//
// The bed is synthetic (no recording, no speech, no audience names): a low
// brown-noise room hiss with a faint mains hum and a slow level breathing.
// It is used only where no authorized live source can occupy the interval;
// every ledger row that uses it is labelled "Room tone" and attested as a
// replacement, never as Primary narration.

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function synthesizeRoomTone(options = {}) {
  const {
    frames = 16000,
    channels = 2,
    rate = 8000,
    seed = 0x53504d31, // 'SPM1'
    level = 240,
    humHz = 100,
  } = options;
  if (![1, 2].includes(channels) || rate < 8000 || frames <= 0) {
    throw new Error('Room tone needs a valid mono/stereo 8 kHz+ layout.');
  }
  const random = mulberry32(seed);
  const samples = new Int16Array(frames * channels);
  const brown = new Array(channels).fill(0);
  for (let f = 0; f < frames; f++) {
    // Slow room "breathing" (well below speech rhythm).
    const breathing = 0.82 + 0.18 * Math.sin(2 * Math.PI * f / (rate * 3.7) + 0.7);
    const hum = Math.sin(2 * Math.PI * humHz * f / rate) * level * 0.16;
    for (let ch = 0; ch < channels; ch++) {
      const white = random() * 2 - 1;
      brown[ch] = (brown[ch] + 0.02 * white) / 1.02; // leaky integrator -> brown-ish
      const hiss = white * level * 0.22;
      const value = (brown[ch] * level * 3.1 + hiss + hum) * breathing;
      samples[f * channels + ch] = Math.max(-32768, Math.min(32767, Math.round(value)));
    }
  }
  return {rate, channels, frames, samples};
}
