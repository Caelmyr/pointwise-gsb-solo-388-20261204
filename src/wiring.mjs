import {integerFrame} from './clock.mjs';

export const SILENCE_RMS = 16;
export const MIN_WINDOW_FRAMES = 4;
export const INDISTINCT_R = 0.98;
export const DECISIVE_R = 0.9;
export const DECISIVE_MARGIN = 0.15;
const NO_SCORE = -2;

const channelTag = index => index === 0 ? 'L' : index === 1 ? 'R' : `ch${index}`;

function signPermutations(channels) {
  if (channels === 1) return [[1], [-1]];
  return [[1, 1], [-1, 1], [1, -1], [-1, -1]];
}

function channelPermutations(channels) {
  if (channels === 1) return [[0]];
  return [[0, 1], [1, 0]];
}

export function buildWirings(channels) {
  const wirings = [];
  for (const perm of channelPermutations(channels)) {
    for (const signs of signPermutations(channels)) {
      const map = perm.map((backupChannel, primaryChannel) =>
        ({primaryChannel, backupChannel, sign: signs[primaryChannel]}));
      const label = map.map(part =>
        `P${channelTag(part.primaryChannel)}<-B${channelTag(part.backupChannel)}${part.sign > 0 ? '+' : '-'}`).join(' ');
      wirings.push(Object.freeze({id: `w${wirings.length}`, channels, label,
        map: Object.freeze(map)}));
    }
  }
  return Object.freeze(wirings);
}

export function wiringById(wirings, id) {
  const found = wirings.find(wiring => wiring.id === id);
  if (!found) throw new Error(`Unknown wiring ${id}.`);
  return found;
}

export function rms(samples) {
  let total = 0;
  for (const value of samples) total += value * value;
  return Math.sqrt(total / samples.length);
}

export function pearson(x, y) {
  const n = x.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += x[i];
    sumY += y[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let numerator = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    numerator += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  if (varianceX === 0 || varianceY === 0) return null;
  return numerator / Math.sqrt(varianceX * varianceY);
}

function channelSlice(audio, channel, from, frames) {
  const out = new Float64Array(frames);
  for (let i = 0; i < frames; i++) out[i] = audio.samples[(from + i) * audio.channels + channel];
  return out;
}

function signedSlice(slice, sign) {
  if (sign > 0) return slice;
  const out = new Float64Array(slice.length);
  for (let i = 0; i < slice.length; i++) out[i] = -slice[i];
  return out;
}

export function analyzeWindow(primary, backup, clock, from, to) {
  if (primary.channels !== backup.channels) throw new Error('Both sources must share the channel layout.');
  const channels = primary.channels;
  integerFrame(from, 'Wiring window start', clock.primaryFrames);
  integerFrame(to, 'Wiring window end', clock.primaryFrames + 1);
  if (to <= from) throw new Error('A wiring window must cover at least one frame.');
  if (from < clock.first || to > clock.end) throw new Error('A wiring window must stay inside the synchronized overlap.');
  const frames = to - from;
  if (frames < MIN_WINDOW_FRAMES) throw new Error(`A wiring window needs at least ${MIN_WINDOW_FRAMES} frames.`);

  const backupFrom = from + clock.offset;
  const primarySlices = [];
  const backupSlices = [];
  const levels = {};
  for (let ch = 0; ch < channels; ch++) {
    primarySlices.push(channelSlice(primary, ch, from, frames));
    backupSlices.push(channelSlice(backup, ch, backupFrom, frames));
    levels[`P${channelTag(ch)}`] = rms(primarySlices[ch]);
    levels[`B${channelTag(ch)}`] = rms(backupSlices[ch]);
  }

  const silentChannels = Object.entries(levels)
    .filter(([, level]) => level < SILENCE_RMS)
    .map(([name]) => name);
  const pairCorrelations = channels === 2
    ? {primary: pearson(primarySlices[0], primarySlices[1]),
      backup: pearson(backupSlices[0], backupSlices[1])}
    : null;
  const indistinctPairs = [];
  if (pairCorrelations) {
    if (pairCorrelations.primary !== null && Math.abs(pairCorrelations.primary) >= INDISTINCT_R) {
      indistinctPairs.push('primary L/R');
    }
    if (pairCorrelations.backup !== null && Math.abs(pairCorrelations.backup) >= INDISTINCT_R) {
      indistinctPairs.push('backup L/R');
    }
  }

  const wirings = buildWirings(channels);
  const rows = wirings.map(wiring => {
    const correlations = wiring.map.map(part => {
      const candidate = signedSlice(backupSlices[part.backupChannel], part.sign);
      return pearson(primarySlices[part.primaryChannel], candidate);
    });
    const finite = correlations.filter(value => value !== null);
    const score = finite.length === correlations.length
      ? finite.reduce((total, value) => total + value, 0) / finite.length
      : NO_SCORE;
    return Object.freeze({id: wiring.id, label: wiring.label,
      correlations: Object.freeze(correlations), score,
      min: finite.length ? Math.min(...finite) : null});
  }).sort((a, b) => b.score - a.score);

  const best = rows[0];
  const second = rows[1];
  const margin = second === undefined ? null : best.score - second.score;
  let status = 'decisive';
  let reason = '';
  if (silentChannels.length) {
    status = 'silent';
    reason = `Near-silent channel(s): ${silentChannels.join(', ')} (RMS < ${SILENCE_RMS}).`;
  } else if (indistinctPairs.length) {
    status = 'indistinct';
    reason = `The two channels are nearly identical on the ${indistinctPairs.join(' and ')}; left/right ownership cannot be assigned.`;
  } else if (best.score < DECISIVE_R) {
    status = 'ambiguous';
    reason = `Best mean correlation ${best.score.toFixed(3)} is below ${DECISIVE_R}.`;
  } else if (margin !== null && margin < DECISIVE_MARGIN) {
    status = 'ambiguous';
    reason = `Only a ${margin.toFixed(3)} gap separates the best and runner-up wirings (need ${DECISIVE_MARGIN}).`;
  }

  return Object.freeze({from, to, frames, levels: Object.freeze(levels),
    pairCorrelations, silentChannels: Object.freeze(silentChannels),
    indistinctPairs: Object.freeze(indistinctPairs),
    rows: Object.freeze(rows), best, second, margin, status, reason,
    decisive: status === 'decisive'});
}

export function decideWiring(reports, mode, switchFrame, bounds) {
  if (!Array.isArray(reports) || reports.length !== 2) throw new Error('Two analyzed windows are required.');
  const named = reports.map((report, index) => {
    if (!report || !report.decisive) {
      const tag = report ? `[${report.from}, ${report.to})` : `window ${index + 1}`;
      throw new Error(`Window ${tag} is not decisive${report?.reason ? `: ${report.reason}` : '. Rendering is blocked.'}`);
    }
    return report;
  });
  if (mode === 'fixed') {
    const [first, second] = named;
    if (first.best.id !== second.best.id) {
      throw new Error(`The windows disagree: [${first.from}, ${first.to}) picks ${first.best.id} (${first.best.label}) but [${second.from}, ${second.to}) picks ${second.best.id} (${second.best.label}). Use segmented mode with the recorded re-plug frame.`);
    }
    return Object.freeze({mode, wiringId: first.best.id});
  }
  if (mode !== 'segmented') throw new Error('Wiring mode must be "fixed" or "segmented".');
  if (!Number.isSafeInteger(switchFrame)) throw new Error('The re-plug switch frame must be a whole primary frame.');
  if (!bounds || switchFrame < bounds.start || switchFrame > bounds.end) {
    throw new Error(`The switch frame must lie within the repair range [${bounds?.start}, ${bounds?.end}].`);
  }
  const early = named.find(report => report.to <= switchFrame);
  const late = named.find(report => report.from >= switchFrame);
  const straddler = named.find(report => !early && !late);
  if (!early || !late || early === late) {
    const target = straddler ?? named[0];
    throw new Error(`Switch frame ${switchFrame} must leave one window fully before it and the other fully after it; window [${target.from}, ${target.to}) does not settle on one side.`);
  }
  if (early.best.id === late.best.id) {
    throw new Error('Both windows resolve to the same wiring; render in fixed mode instead.');
  }
  return Object.freeze({mode, switchFrame,
    earlyWiringId: early.best.id, lateWiringId: late.best.id,
    earlyWindow: Object.freeze([early.from, early.to]),
    lateWindow: Object.freeze([late.from, late.to])});
}
