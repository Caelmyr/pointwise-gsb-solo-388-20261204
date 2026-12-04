// Multi-anchor synchronization maps. A map answers one question for the whole
// repair: given a primary frame, which fractional frame of the backup plays
// for it. The same coordinate drives every channel, so the channel layout can
// never disagree with the clock.

export function validateAnchors(pairs, primaryFrames, backupFrames) {
  if (!Array.isArray(pairs) || pairs.length < 1) {
    throw new Error('Enter at least one heard synchronization pair.');
  }
  let previousPrimary = -1;
  const seenBackup = new Set();
  for (let index = 0; index < pairs.length; index++) {
    const row = index + 1;
    const pair = pairs[index];
    const {primary, backup} = pair ?? {};
    if (!Number.isSafeInteger(primary) || !Number.isSafeInteger(backup)) {
      throw new Error(`Sync pair ${row} must use whole frames on both recorders.`);
    }
    if (primary < 0 || primary >= primaryFrames) {
      throw new Error(`Sync pair ${row}: primary frame ${primary} is outside the 0..${primaryFrames - 1} recording.`);
    }
    if (backup < 0 || backup >= backupFrames) {
      throw new Error(`Sync pair ${row}: backup frame ${backup} is outside the 0..${backupFrames - 1} recording.`);
    }
    if (primary <= previousPrimary) {
      throw new Error(`Sync pair ${row}: primary frames must advance; pair ${row - 1} already used primary frame ${previousPrimary}.`);
    }
    if (seenBackup.has(backup)) {
      const earlier = pairs.findIndex(other => other.backup === backup) + 1;
      throw new Error(`Sync pair ${row}: backup frame ${backup} was already assigned to a different primary frame in pair ${earlier}.`);
    }
    previousPrimary = primary;
    seenBackup.add(backup);
  }
}

// Ordinary least squares through the heard pairs. Returns the affine fit and
// the signed residual (heard backup frame minus fitted frame) at every pair.
export function fitGlobal(pairs) {
  const n = pairs.length;
  const meanPrimary = pairs.reduce((sum, pair) => sum + pair.primary, 0) / n;
  const meanBackup = pairs.reduce((sum, pair) => sum + pair.backup, 0) / n;
  let numerator = 0;
  let denominator = 0;
  for (const {primary, backup} of pairs) {
    numerator += (primary - meanPrimary) * (backup - meanBackup);
    denominator += (primary - meanPrimary) ** 2;
  }
  if (denominator === 0) throw new Error('The synchronization pairs share one primary frame; no overall rate can be fitted.');
  const slope = numerator / denominator;
  const intercept = meanBackup - slope * meanPrimary;
  const residuals = pairs.map(({primary, backup}) => backup - (intercept + slope * primary));
  const maxAbsResidual = Math.max(...residuals.map(Math.abs));
  return Object.freeze({kind:'global', slope, intercept, residuals, maxAbsResidual,
    pairs:pairs.map(pair => Object.freeze({...pair}))});
}

// Piecewise-linear map locked through every heard pair. Outside the heard
// span the first and last segment rates continue, so every primary frame in
// the repair still receives one deterministic backup coordinate.
export function fitPiecewise(pairs) {
  const segments = pairs.slice(0, -1).map((pair, index) => {
    const next = pairs[index + 1];
    const spanPrimary = next.primary - pair.primary;
    const spanBackup = next.backup - pair.backup;
    return Object.freeze({
      index,
      primaryFrom: pair.primary,
      primaryTo: next.primary,
      backupFrom: pair.backup,
      backupTo: next.backup,
      spanPrimary,
      spanBackup,
      slope: spanBackup / spanPrimary,
    });
  });
  return Object.freeze({kind:'piecewise', segments,
    pairs:pairs.map(pair => Object.freeze({...pair}))});
}

// The legacy one-pair clock: a constant backup = primary + offset.
export function fitSingle(pair) {
  return Object.freeze({kind:'single', offset: pair.backup - pair.primary,
    pairs:[Object.freeze({...pair})]});
}

export function buildWarp(pairs, primaryFrames, backupFrames, mode, tolerance) {
  validateAnchors(pairs, primaryFrames, backupFrames);
  if (pairs.length === 1) {
    if (mode !== 'single') throw new Error('One synchronization pair only supports the single-pair method. Add more heard pairs to fit a rate.');
    return fitSingle(pairs[0]);
  }
  if (mode === 'single') {
    throw new Error(`The single sync point method needs exactly one heard pair, but ${pairs.length} pairs are listed. Remove the extra rows or choose a rate method.`);
  }
  if (mode === 'piecewise') return fitPiecewise(pairs);
  if (mode !== 'global') throw new Error(`Unknown synchronization method "${mode}".`);
  const fit = fitGlobal(pairs);
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error('The whole-take tolerance must be a non-negative frame count.');
  }
  if (fit.maxAbsResidual > tolerance) {
    const worst = fit.residuals.reduce((kept, residual, index) =>
      Math.abs(residual) > Math.abs(fit.residuals[kept]) ? index : kept, 0);
    throw new Error(`The whole-take rate cannot hold every pair within ${tolerance} frame(s): ` +
      `worst pair ${worst + 1} (primary ${pairs[worst].primary}, backup ${pairs[worst].backup}) ` +
      `misses by ${fit.residuals[worst].toFixed(4)} frames; maximum residual is ${fit.maxAbsResidual.toFixed(4)}. ` +
      `Use the per-segment method or widen the tolerance.`);
  }
  return fit;
}

export function evaluateAt(warp, primaryFrame) {
  if (!Number.isFinite(primaryFrame)) throw new Error('The primary frame must be a number.');
  if (warp.kind === 'single') return primaryFrame + warp.offset;
  if (warp.kind === 'global') return warp.intercept + warp.slope * primaryFrame;
  const {segments} = warp;
  if (primaryFrame <= segments[0].primaryFrom) {
    const first = segments[0];
    return first.backupFrom + first.slope * (primaryFrame - first.primaryFrom);
  }
  for (const segment of segments) {
    if (primaryFrame <= segment.primaryTo) {
      const ratio = (primaryFrame - segment.primaryFrom) / segment.spanPrimary;
      return segment.backupFrom + ratio * segment.spanBackup;
    }
  }
  const last = segments[segments.length - 1];
  return last.backupTo + last.slope * (primaryFrame - last.primaryTo);
}

export function segmentAt(warp, primaryFrame) {
  if (warp.kind !== 'piecewise') return null;
  const {segments} = warp;
  if (primaryFrame < segments[0].primaryFrom) return {segment:segments[0], extrapolated:'before'};
  for (const segment of segments) {
    if (primaryFrame <= segment.primaryTo) return {segment, extrapolated:null};
  }
  return {segment:segments[segments.length - 1], extrapolated:'after'};
}

// True only when every coordinate needed by [start, end) lands on a real
// backup frame. A fractional coordinate must stay strictly below the last
// frame, because interpolation reads floor(coordinate) + 1; an integer
// coordinate equal to the last frame is still a valid direct sample.
export function coversRange(warp, start, end, backupFrames) {
  const first = evaluateAt(warp, start);
  const last = evaluateAt(warp, end - 1);
  const limit = backupFrames - 1;
  for (let frame = start; frame < end; frame++) {
    const coordinate = evaluateAt(warp, frame);
    if (coordinate < 0) {
      return {ok:false, reason:`primary frame ${frame} maps to backup coordinate ${coordinate.toFixed(4)}, before frame 0.`, first, last};
    }
    if (coordinate > limit || (coordinate === limit && !Number.isInteger(coordinate))) {
      return {ok:false, reason:`primary frame ${frame} maps to backup coordinate ${coordinate.toFixed(4)}, but the backup ends at frame ${limit} and interpolation would read past it.`, first, last};
    }
  }
  return {ok:true, first, last};
}

// Descriptive report used by the audition panel, the CSV and the saved order.
export function warpReport(warp) {
  if (warp.kind === 'single') {
    return {kind:'single', anchorDrops:[{primary:warp.pairs[0].primary, backup:warp.pairs[0].backup,
      drop:warp.offset}], segments:null, global:null};
  }
  const anchorDrops = warp.pairs.map(pair => ({primary:pair.primary, backup:pair.backup,
    drop: pair.backup - pair.primary}));
  if (warp.kind === 'global') {
    return {kind:'global', anchorDrops, segments:null,
      global:{slope:warp.slope, intercept:warp.intercept,
        rateRatioPercent:(warp.slope - 1) * 100,
        residuals:warp.residuals.map((residual, index) => ({...warp.pairs[index], residual})),
        maxAbsResidual:warp.maxAbsResidual}};
  }
  const segments = warp.segments.map(segment => ({index:segment.index,
    primaryFrom:segment.primaryFrom, primaryTo:segment.primaryTo,
    backupFrom:segment.backupFrom, backupTo:segment.backupTo,
    slope:segment.slope, rateRatioPercent:(segment.slope - 1) * 100}));
  const rateChanges = segments.slice(1).map((segment, index) => {
    const previous = segments[index];
    const delta = segment.slope - previous.slope;
    return {atPrimary:segment.primaryFrom, fromSegment:previous.index, toSegment:segment.index,
      delta, deltaPercent:delta * 100};
  });
  const largestRateChange = rateChanges.length
    ? rateChanges.reduce((kept, change) => Math.abs(change.delta) > Math.abs(kept.delta) ? change : kept)
    : null;
  return {kind:'piecewise', anchorDrops, segments, rateChanges, largestRateChange, global:null};
}
