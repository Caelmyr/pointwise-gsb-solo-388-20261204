import {backupFrame, integerFrame} from './clock.mjs';
import {coversRange, evaluateAt, segmentAt} from './warp.mjs';
import {coordinatesFor} from './resample.mjs';

export function makePlan(clock, {start, end, fade}, revision) {
  integerFrame(start, 'Start', clock.primaryFrames);
  integerFrame(end, 'End', clock.primaryFrames + 1);
  if (end <= start) throw new Error('End must follow start.');
  if (!Number.isSafeInteger(fade) || fade < 0 || fade === 1 || fade > (end - start) / 2) {
    throw new Error('Use zero or at least two frames per seam. The seams must not overlap.');
  }
  const backupStart = backupFrame(clock, start);
  const backupEnd = backupFrame(clock, end - 1) + 1;
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('The revision is invalid.');
  return Object.freeze({clock, start, end, fade, revision, backupStart, backupEnd});
}

function validateWindow(start, end, fade, primaryFrames) {
  integerFrame(start, 'Start', primaryFrames);
  integerFrame(end, 'End', primaryFrames + 1);
  if (end <= start) throw new Error('End must follow start.');
  if (!Number.isSafeInteger(fade) || fade < 0 || fade === 1 || fade > (end - start) / 2) {
    throw new Error('Use zero or at least two frames per seam. The seams must not overlap.');
  }
}

// Multi-anchor repair plan. The warp is checked against the real backup length
// before anything is rendered, so a repair that would read past the backup is
// rejected with the failing coordinate.
export function makeRepairPlan(warp, {start, end, fade, tolerance, mode}, primary, backup, revision) {
  validateWindow(start, end, fade, primary.frames);
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('The revision is invalid.');
  if (mode !== warp.kind) {
    throw new Error(`The chosen method "${mode}" does not match the ${warp.kind} synchronization map. Re-audit the anchors and choose a valid method.`);
  }
  const coverage = coversRange(warp, start, end, backup.frames);
  if (!coverage.ok) {
    throw new Error(`The repair would run past the actual backup track: ${coverage.reason}`);
  }
  const coordinates = coordinatesFor(warp, start, end);
  return Object.freeze({
    warp, mode, tolerance,
    start, end, fade, revision,
    primaryFrames: primary.frames,
    backupFrames: backup.frames,
    rate: primary.rate,
    channels: primary.channels,
    backupStart: coverage.first,
    backupEnd: coverage.last,
    coordinates,
  });
}

export function backupWeight(plan, frame) {
  const {start, end, fade} = plan;
  if (frame < start || frame >= end) return 0;
  if (!fade) return 1;
  const edge = Math.min(frame - start, end - 1 - frame);
  if (edge >= fade - 1) return 1;
  return (1 - Math.cos(Math.PI * edge / (fade - 1))) / 2;
}

export function backupCoordinate(plan, frame) {
  if (plan.warp) return plan.coordinates.get(frame);
  return frame + plan.clock.offset;
}

export {evaluateAt, segmentAt};
