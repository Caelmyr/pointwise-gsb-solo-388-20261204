import {makeClock} from './clock.mjs';
import {backupWeight} from './plan.mjs';

const labels = Object.freeze({
  leastChange: 'Least healthy change',
  lowestJump: 'Lowest seam jump',
  identical: 'Both priorities agree',
});

function whole(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} through ${max}.`);
  }
  return value;
}

function clampSample(value) {
  return Math.max(-32768, Math.min(32767, Math.round(value)));
}

function seekInputs(primary, backup, options) {
  const {primaryAnchor, backupAnchor, fade, badStart, badEnd,
    startMin, startMax, endMin, endMax} = options;
  whole(primaryAnchor, 'Primary sync', 0, primary.frames - 1);
  whole(backupAnchor, 'Backup sync', 0, backup.frames - 1);
  const clock = makeClock(primary, backup, primaryAnchor, backupAnchor);
  whole(badStart, 'Drop start', 0, primary.frames - 1);
  whole(badEnd, 'Drop end', 1, primary.frames);
  if (badEnd <= badStart) throw new Error('The drop end must follow the drop start.');
  whole(fade, 'Seam frames', 0, primary.frames);
  if (fade === 1) throw new Error('Use zero or at least two frames per seam.');
  whole(startMin, 'Window start minimum', 0, primary.frames - 1);
  whole(startMax, 'Window start maximum', startMin, primary.frames - 1);
  whole(endMin, 'Window end minimum', 1, primary.frames);
  whole(endMax, 'Window end maximum', endMin, primary.frames);
  return {clock, badStart, badEnd, fade, startMin, startMax, endMin, endMax};
}

function seamPairs(start, end, fade) {
  const left = [];
  const right = [];
  if (fade > 0) {
    for (let at = start - 1; at <= start + fade - 2; at++) left.push(at);
    for (let at = end - fade; at <= end - 1; at++) right.push(at);
  } else {
    left.push(start - 1);
    right.push(end - 1);
  }
  return {left, right};
}

function readSeam(sampleAt, channels, frames, pairs) {
  const readings = [];
  for (let ch = 0; ch < channels; ch++) {
    let max = 0;
    let from = null;
    for (const at of pairs) {
      if (at < 0 || at + 1 >= frames) continue;
      const delta = Math.abs(sampleAt(at + 1, ch) - sampleAt(at, ch));
      if (from === null || delta > max) {
        max = delta;
        from = at;
      }
    }
    readings.push(from === null
      ? Object.freeze({max:0, from:null, to:null})
      : Object.freeze({max, from, to:from + 1}));
  }
  let channel = 0;
  for (let ch = 1; ch < readings.length; ch++) {
    if (readings[ch].max > readings[channel].max) channel = ch;
  }
  const chosen = readings[channel];
  return Object.freeze({max:chosen.max, channel, from:chosen.from, to:chosen.to,
    channels:Object.freeze(readings)});
}

function measureSeams(sampleAt, channels, frames, start, end, fade) {
  const pairs = seamPairs(start, end, fade);
  const left = readSeam(sampleAt, channels, frames, pairs.left);
  const right = readSeam(sampleAt, channels, frames, pairs.right);
  const worst = right.max > left.max ? {seam:'right', reading:right}
    : {seam:'left', reading:left};
  return Object.freeze({
    left,
    right,
    worst:Object.freeze({max:worst.reading.max, seam:worst.seam,
      channel:worst.reading.channel, from:worst.reading.from, to:worst.reading.to}),
  });
}

function sampleReader(primary, backup, offset, start, end, fade) {
  const channels = primary.channels;
  const shape = {start, end, fade};
  return (frame, ch) => {
    const index = frame * channels + ch;
    if (frame < start || frame >= end) return primary.samples[index];
    const weight = backupWeight(shape, frame);
    return clampSample((1 - weight) * primary.samples[index] +
      weight * backup.samples[(frame + offset) * channels + ch]);
  };
}

function healthyFrames(start, end, badStart, badEnd) {
  return (end - start) - (Math.min(end, badEnd) - Math.max(start, badStart));
}

function candidate(primary, backup, offset, badStart, badEnd, start, end, fade) {
  const sampleAt = sampleReader(primary, backup, offset, start, end, fade);
  return Object.freeze({start, end, fade,
    healthyFrames:healthyFrames(start, end, badStart, badEnd),
    readings:measureSeams(sampleAt, primary.channels, primary.frames, start, end, fade)});
}

function compareLeastChange(a, b) {
  return a.healthyFrames - b.healthyFrames ||
    a.readings.worst.max - b.readings.worst.max ||
    a.start - b.start || a.end - b.end;
}

function compareLowestJump(a, b) {
  return a.readings.worst.max - b.readings.worst.max ||
    a.healthyFrames - b.healthyFrames ||
    a.start - b.start || a.end - b.end;
}

function winning(candidates, compare) {
  let best = null;
  for (const item of candidates) {
    if (!best || compare(item, best) < 0) best = item;
  }
  return best;
}

export function findPatches(primary, backup, options) {
  const {clock, badStart, badEnd, fade, startMin, startMax, endMin, endMax} =
    seekInputs(primary, backup, options);
  const candidates = [];
  for (let start = startMin; start <= startMax; start++) {
    for (let end = endMin; end <= endMax; end++) {
      if (start < clock.first || end > clock.end || end <= start) continue;
      if (start > badStart || end < badEnd) continue;
      // Every dropped frame must be drawn wholly from the backup, so the
      // blended seams must finish before the drop and begin after it.
      if (start + fade > badStart || end - fade < badEnd) continue;
      if (fade && fade > (end - start) / 2) continue;
      candidates.push(candidate(primary, backup, clock.offset, badStart, badEnd,
        start, end, fade));
    }
  }
  if (!candidates.length) {
    throw new Error('No window in this search range keeps the drop wholly on the backup ' +
      'inside the synchronized sources.');
  }
  const leastChange = winning(candidates, compareLeastChange);
  const lowestJump = winning(candidates, compareLowestJump);
  const same = leastChange.start === lowestJump.start && leastChange.end === lowestJump.end;
  const drafts = same
    ? [Object.freeze({...leastChange, kind:'identical', label:labels.identical})]
    : [Object.freeze({...leastChange, kind:'least-change', label:labels.leastChange}),
      Object.freeze({...lowestJump, kind:'lowest-jump', label:labels.lowestJump})];
  return Object.freeze({
    clock,
    bad:Object.freeze({start:badStart, end:badEnd, length:badEnd - badStart}),
    search:Object.freeze({startMin, startMax, endMin, endMax}),
    fade,
    candidateCount:candidates.length,
    identical:same,
    drafts:Object.freeze(drafts),
  });
}

export function seamReadings(audio, start, end, fade) {
  return measureSeams((frame, ch) => audio.samples[frame * audio.channels + ch],
    audio.channels, audio.frames, start, end, fade);
}
