import {backupWeight} from './plan.mjs';
import {wiredBackupSample, wiringForFrame} from './mix.mjs';

function boundaries(plan) {
  const {start, end, fade} = plan;
  const marks = [start, end];
  if (fade) marks.push(start + fade, end - fade);
  if (plan.decision.mode === 'segmented') marks.push(plan.decision.switchFrame);
  return [...new Set(marks)].sort((a, b) => a - b);
}

function sourceLabel(plan, frame) {
  const {start, end, fade} = plan;
  if (!fade) return 'Backup';
  if (frame < start + fade) return 'Fade in';
  if (frame >= end - fade) return 'Fade out';
  return 'Backup';
}

function rowsFor(plan) {
  const {clock} = plan;
  const direct = (from, to) => ({source:'Primary', from, to, backupFrom:null, backupTo:null,
    wiringId:null, wiring:'—'});
  const rows = [direct(0, plan.start)];
  const marks = boundaries(plan);
  for (let i = 0; i < marks.length - 1; i++) {
    const from = marks[i];
    const to = marks[i + 1];
    if (to <= from) continue;
    const wiring = wiringForFrame(plan, from);
    rows.push({source: sourceLabel(plan, from), from, to,
      backupFrom: from + clock.offset, backupTo: to + clock.offset,
      wiringId: wiring.id, wiring: wiring.label});
  }
  rows.push(direct(plan.end, clock.primaryFrames));
  return rows.filter(row => row.to > row.from);
}

export function inspectMix(primary, backup, result, plan) {
  if (result.revision !== plan.revision || result.frames !== primary.frames ||
      result.channels !== primary.channels || result.rate !== primary.rate ||
      result.samples.length !== primary.samples.length) {
    throw new Error('The rendered sound and the source ledger do not share a revision and layout.');
  }
  let firstOutsideError = null;
  let firstWiringError = null;
  let peak = 0;
  for (let frame = 0; frame < result.frames; frame++) {
    const weight = backupWeight(plan, frame);
    for (let ch = 0; ch < result.channels; ch++) {
      const index = frame * result.channels + ch;
      const value = result.samples[index];
      peak = Math.max(peak, Math.abs(value));
      if (frame < plan.start || frame >= plan.end) {
        if (value !== primary.samples[index]) firstOutsideError ??= frame;
        continue;
      }
      const expected = Math.max(-32768, Math.min(32767,
        Math.round((1 - weight) * primary.samples[index] +
          weight * wiredBackupSample(plan, frame, ch, backup))));
      if (value !== expected && firstWiringError === null) firstWiringError = frame;
    }
  }
  const rows = rowsFor(plan);
  return {revision: plan.revision, frames: result.frames, peak, firstOutsideError,
    outsideFramesExact: firstOutsideError === null, firstWiringError,
    wiringExact: firstWiringError === null, rows};
}

const csvColumns = ['revision', 'source', 'primary_from', 'primary_end_exclusive',
  'backup_from', 'backup_end_exclusive', 'wiring'];

export function ledgerCsv(evidence) {
  return [csvColumns.join(','), ...evidence.rows.map(row => [evidence.revision, row.source,
    row.from, row.to, row.backupFrom, row.backupTo, `"${row.wiring}"`].join(','))].join('\n') + '\n';
}
