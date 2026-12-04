function rowsFor(plan) {
  const {start, end, fade, clock} = plan;
  const direct = (from, to) => ({source:'Primary', from, to, backupFrom:null, backupTo:null});
  const alternate = (source, from, to) => ({source, from, to,
    backupFrom:from + clock.offset, backupTo:to + clock.offset});
  return [direct(0,start), alternate('Fade in',start,start+fade),
    alternate('Backup',start+fade,end-fade), alternate('Fade out',end-fade,end),
    direct(end,clock.primaryFrames)].filter(row => row.to > row.from);
}

export function inspectMix(primary, result, plan) {
  if (result.revision !== plan.revision || result.frames !== primary.frames ||
      result.channels !== primary.channels || result.rate !== primary.rate ||
      result.samples.length !== primary.samples.length) {
    throw new Error('The rendered sound and the source ledger do not share a revision and layout.');
  }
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

const csvColumns = ['revision','source','primary_from','primary_end_exclusive','backup_from','backup_end_exclusive'];

export function ledgerCsv(evidence) {
  return [csvColumns.join(','), ...evidence.rows.map(row => [evidence.revision, row.source,
    row.from, row.to, row.backupFrom, row.backupTo].join(','))].join('\n') + '\n';
}
