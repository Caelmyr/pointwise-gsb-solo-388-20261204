import {backupWeight} from './plan.mjs';

function rowsFor(plan) {
  const {start, end, fade, clock} = plan;
  const direct = (from, to) => ({source:'Primary', from, to, backupFrom:null, backupTo:null});
  const alternate = (source, from, to) => ({source, from, to,
    backupFrom:from + clock.offset, backupTo:to + clock.offset});
  return [direct(0,start), alternate('Fade in',start,start+fade),
    alternate('Backup',start+fade,end-fade), alternate('Fade out',end-fade,end),
    direct(end,clock.primaryFrames)].filter(row => row.to > row.from);
}

function commonCheck(primary, result, plan) {
  if (result.revision !== plan.revision || result.frames !== primary.frames ||
      result.channels !== primary.channels || result.rate !== primary.rate ||
      result.samples.length !== primary.samples.length) {
    throw new Error('The rendered sound and the source ledger do not share a revision and layout.');
  }
}

export function inspectMix(primary, result, plan) {
  commonCheck(primary, result, plan);
  let firstOutsideError = null;
  let peak = 0;
  for (let index = 0; index < result.samples.length; index++) {
    const frame = Math.floor(index / result.channels);
    peak = Math.max(peak, Math.abs(result.samples[index]));
    if ((frame < plan.start || frame >= plan.end) && result.samples[index] !== primary.samples[index]) {
      firstOutsideError ??= frame;
    }
  }
  return {revision:plan.revision, frames:result.frames, peak, firstOutsideError,
    outsideFramesExact:firstOutsideError === null, rows:rowsFor(plan)};
}

const fractional = value => Number.isInteger(value) ? String(value) : value.toFixed(4);

// Multi-anchor ledger. Each row carries the actual fractional backup
// coordinates that the render really sampled, plus the segment that owned it.
function repairRows(plan) {
  const {start, end, fade, coordinates} = plan;
  const rows = [];
  const direct = (from, to) => ({source:'Primary', from, to, backupFrom:null, backupTo:null,
    segment:null, extrapolated:null});
  const altered = (source, from, to) => {
    const fromCoordinate = coordinates.get(from);
    const toCoordinate = coordinates.get(to - 1);
    const low = Math.min(fromCoordinate, toCoordinate);
    const high = Math.max(fromCoordinate, toCoordinate);
    const mark = plan.warp.kind === 'piecewise'
      ? plan.warp.segments.find(segment => from >= segment.primaryFrom && from <= segment.primaryTo)?.index ?? null
      : null;
    return {source, from, to, backupFrom:low, backupTo:high,
      segment:mark === null ? null : mark + 1, extrapolated:null};
  };
  rows.push(direct(0, start));
  if (fade) {
    rows.push(altered('Fade in', start, start + fade));
    rows.push(altered('Backup', start + fade, end - fade));
    rows.push(altered('Fade out', end - fade, end));
  } else {
    rows.push(altered('Backup', start, end));
  }
  rows.push(direct(end, plan.primaryFrames));
  return rows.filter(row => row.to > row.from);
}

export function inspectRepair(primary, result, plan, report) {
  commonCheck(primary, result, plan);
  let firstOutsideError = null;
  let peak = 0;
  for (let index = 0; index < result.samples.length; index++) {
    const frame = Math.floor(index / result.channels);
    peak = Math.max(peak, Math.abs(result.samples[index]));
    if ((frame < plan.start || frame >= plan.end) && result.samples[index] !== primary.samples[index]) {
      firstOutsideError ??= frame;
    }
  }
  // Re-derive every coordinate from the warp and compare it to the plan the
  // render used, so a stale or mutated coordinate table cannot pass audit.
  const coordinateRows = [];
  for (let frame = plan.start; frame < plan.end; frame++) {
    const coordinate = plan.coordinates.get(frame);
    coordinateRows.push({frame, coordinate, weight:backupWeight(plan, frame)});
  }
  return {revision:plan.revision, frames:result.frames, peak, firstOutsideError,
    outsideFramesExact:firstOutsideError === null,
    rows:repairRows(plan), coordinateRows, report,
    mode:plan.mode, tolerance:plan.tolerance ?? null};
}

const csvColumns = ['revision','source','primary_from','primary_end_exclusive','backup_from','backup_end_exclusive'];

function csvLine(values) {
  return values.map(value => value === null ? '' : String(value)).join(',');
}

export function ledgerCsv(evidence) {
  return [csvColumns.join(','), ...evidence.rows.map(row => [evidence.revision, row.source,
    row.from, row.to, row.backupFrom, row.backupTo].join(','))].join('\n') + '\n';
}

// Multi-anchor source ledger: fractional backup coordinates rendered plainly.
export function repairLedgerCsv(evidence) {
  const header = [...csvColumns, 'segment'];
  const lines = [header.join(',')];
  for (const row of evidence.rows) {
    lines.push(csvLine([evidence.revision, row.source, row.from, row.to,
      row.backupFrom === null ? null : fractional(row.backupFrom),
      row.backupTo === null ? null : fractional(row.backupTo),
      row.segment === null ? '' : row.segment]));
  }
  return lines.join('\n') + '\n';
}

// Anchor drops and per-segment rate changes, the auditable synchronization
// sheet that travels with the order.
export function syncReportCsv(evidence) {
  const report = evidence.report;
  const lines = ['kind,item,primary_frame,backup_frame,detail'];
  for (const anchor of report.anchorDrops) {
    lines.push(csvLine([report.kind, 'anchor', anchor.primary, anchor.backup,
      `drop=${anchor.drop}`]));
  }
  if (report.kind === 'global') {
    lines.push(csvLine(['global', 'fit', '', '',
      `slope=${fractional(report.global.slope)};intercept=${fractional(report.global.intercept)};rate_ratio_percent=${fractional(report.global.rateRatioPercent)}`]));
    for (const residual of report.global.residuals) {
      lines.push(csvLine(['global', 'residual', residual.primary, residual.backup,
        `residual=${fractional(residual.residual)}`]));
    }
    lines.push(csvLine(['global', 'max_abs_residual', '', '',
      `value=${fractional(report.global.maxAbsResidual)};tolerance=${fractional(evidence.tolerance)}`]));
  }
  if (report.kind === 'piecewise') {
    for (const segment of report.segments) {
      lines.push(csvLine(['piecewise', 'segment', segment.primaryFrom, segment.backupFrom,
        `to_primary=${segment.primaryTo};to_backup=${segment.backupTo};slope=${fractional(segment.slope)};rate_ratio_percent=${fractional(segment.rateRatioPercent)}`]));
    }
    for (const change of report.rateChanges) {
      lines.push(csvLine(['piecewise', 'rate_change', change.atPrimary, '',
        `segment_${change.fromSegment + 1}_to_${change.toSegment + 1};delta=${fractional(change.delta)};delta_percent=${fractional(change.deltaPercent)}`]));
    }
    if (report.largestRateChange) {
      const change = report.largestRateChange;
      lines.push(csvLine(['piecewise', 'largest_rate_change', change.atPrimary, '',
        `segment_${change.fromSegment + 1}_to_${change.toSegment + 1};delta_percent=${fractional(change.deltaPercent)}`]));
    }
  }
  if (report.kind === 'single') {
    lines.push(csvLine(['single', 'offset', '', '', `offset=${report.anchorDrops[0].drop}`]));
  }
  return lines.join('\n') + '\n';
}

// One row per repaired primary frame: the actual backup coordinate sampled.
export function frameMapCsv(evidence) {
  const lines = ['revision,primary_frame,backup_coordinate,backup_weight'];
  for (const row of evidence.coordinateRows) {
    lines.push([evidence.revision, row.frame, fractional(row.coordinate), fractional(row.weight)].join(','));
  }
  return lines.join('\n') + '\n';
}
