import {backupFrame, integerFrame} from './clock.mjs';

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

export function backupWeight(plan, frame) {
  const {start, end, fade} = plan;
  if (frame < start || frame >= end) return 0;
  if (!fade) return 1;
  const edge = Math.min(frame - start, end - 1 - frame);
  if (edge >= fade - 1) return 1;
  return (1 - Math.cos(Math.PI * edge / (fade - 1))) / 2;
}
