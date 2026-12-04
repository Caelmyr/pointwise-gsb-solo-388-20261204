export function integerFrame(value, name, limit) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= limit) {
    throw new Error(`${name} must be a whole frame from 0 through ${limit - 1}.`);
  }
  return value;
}

export function makeClock(primary, backup, primaryAnchor, backupAnchor) {
  if (primary.rate !== backup.rate || primary.channels !== backup.channels) {
    throw new Error('Both sources must use the same sample rate and channel layout.');
  }
  integerFrame(primaryAnchor, 'Primary sync', primary.frames);
  integerFrame(backupAnchor, 'Backup sync', backup.frames);
  const offset = backupAnchor - primaryAnchor;
  return Object.freeze({offset, rate:primary.rate, channels:primary.channels,
    primaryAnchor, backupAnchor, primaryFrames:primary.frames, backupFrames:backup.frames,
    first:Math.max(0, -offset), end:Math.min(primary.frames, backup.frames - offset)});
}

export function backupFrame(clock, frame) {
  if (!Number.isSafeInteger(frame) || frame < clock.first || frame >= clock.end) {
    throw new Error('The primary frame has no matching backup frame.');
  }
  return frame + clock.offset;
}
