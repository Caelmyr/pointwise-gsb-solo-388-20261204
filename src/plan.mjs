import {backupFrame, integerFrame} from './clock.mjs';

export function makePlan(clock, {start, end, fade, windows, decision}, revision) {
  integerFrame(start, 'Start', clock.primaryFrames);
  integerFrame(end, 'End', clock.primaryFrames + 1);
  if (end <= start) throw new Error('End must follow start.');
  if (!Number.isSafeInteger(fade) || fade < 0 || fade === 1 || fade > (end - start) / 2) {
    throw new Error('Use zero or at least two frames per seam. The seams must not overlap.');
  }
  const backupStart = backupFrame(clock, start);
  const backupEnd = backupFrame(clock, end - 1) + 1;
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('The revision is invalid.');
  if (!Array.isArray(windows) || windows.length !== 2) {
    throw new Error('Two wiring verification windows are required.');
  }
  for (const [index, window] of windows.entries()) {
    if (!window || !Number.isSafeInteger(window.from) || !Number.isSafeInteger(window.to) || window.to <= window.from) {
      throw new Error(`Wiring window ${index + 1} must use whole half-open frames.`);
    }
    if (window.from < clock.first || window.to > clock.end) {
      throw new Error(`Wiring window ${index + 1} must stay inside the synchronized overlap.`);
    }
  }
  if (windows[0].from === windows[1].from ||
      (windows[0].from < windows[1].from && windows[0].to > windows[1].from) ||
      (windows[1].from < windows[0].from && windows[1].to > windows[0].from)) {
    throw new Error('The two wiring windows must be separate and ordered.');
  }
  if (!decision || !['fixed', 'segmented'].includes(decision.mode)) {
    throw new Error('A fixed or segmented wiring decision is required.');
  }
  if (decision.mode === 'segmented') {
    const {switchFrame} = decision;
    if (!Number.isSafeInteger(switchFrame) || switchFrame < start || switchFrame > end) {
      throw new Error('The recorded re-plug switch frame must lie within the repair range.');
    }
    const sides = windows.map(window => window.to <= switchFrame ? 'early' : window.from >= switchFrame ? 'late' : 'straddling');
    if (sides.includes('straddling') || new Set(sides).size !== 2) {
      throw new Error('Each healthy window must fall fully on one side of the switch frame.');
    }
  }
  return Object.freeze({clock, start, end, fade, revision, backupStart, backupEnd,
    windows: Object.freeze(windows.map(window => Object.freeze({...window}))),
    decision: Object.freeze({...decision})});
}

export function backupWeight(plan, frame) {
  const {start, end, fade} = plan;
  if (frame < start || frame >= end) return 0;
  if (!fade) return 1;
  const edge = Math.min(frame - start, end - 1 - frame);
  if (edge >= fade - 1) return 1;
  return (1 - Math.cos(Math.PI * edge / (fade - 1))) / 2;
}
