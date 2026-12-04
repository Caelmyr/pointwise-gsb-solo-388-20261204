// Evidence for the strike-anchored tempo repair. The same checks run against
// both drafts: every frame outside the primary range must be bit-identical to
// the primary, and the strike block must be an exact copy of the backup block
// on every channel (a duplicated or resampled second strike fails the check).

function checkDraft(primary, backup, plan, result) {
  if (result.revision !== plan.revision || result.frames !== plan.primaryFrames ||
      result.channels !== plan.channels || result.rate !== plan.rate ||
      result.samples.length !== primary.samples.length) {
    throw new Error('The rendered sound and the tempo plan do not share a revision and layout.');
  }
  const {channels} = plan;
  let firstOutsideError = null;
  let peak = 0;
  for (let index = 0; index < result.samples.length; index++) {
    const frame = Math.floor(index / channels);
    peak = Math.max(peak, Math.abs(result.samples[index]));
    if ((frame < plan.primaryStart || frame >= plan.primaryEnd) &&
        result.samples[index] !== primary.samples[index]) {
      firstOutsideError ??= frame;
    }
  }

  let blockError = null;
  for (let frame = 0; frame < plan.block.srcLen && blockError === null; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const source = backup.samples[(plan.block.srcFrom + frame) * channels + ch];
      const landed = result.samples[(plan.block.dstFrom + frame) * channels + ch];
      if (source !== landed) {
        blockError = {frame: plan.block.dstFrom + frame, channel: ch, source, landed};
        break;
      }
    }
  }

  // The frames immediately outside the block must not carry a second copy of
  // the strike center impulse.
  const centerValue = backup.samples[plan.blockCenter * channels];
  let duplicatedStrike = false;
  if (plan.block.dstFrom > plan.primaryStart) {
    duplicatedStrike ||= result.samples[(plan.block.dstFrom - 1) * channels] === centerValue &&
      centerValue !== primary.samples[(plan.block.dstFrom - 1) * channels];
  }
  if (plan.block.dstTo < plan.primaryEnd) {
    duplicatedStrike ||= result.samples[plan.block.dstTo * channels] === centerValue &&
      centerValue !== primary.samples[plan.block.dstTo * channels];
  }

  return {
    engine: result.engine,
    peak,
    firstOutsideError,
    outsideFramesExact: firstOutsideError === null,
    blockError,
    blockExact: blockError === null,
    duplicatedStrike,
  };
}

function pieceRows(plan) {
  const piece = (label, item, ratio) => ({
    label,
    primaryFrom: item.dstFrom,
    primaryTo: item.dstTo,
    backupFrom: item.srcFrom,
    backupTo: item.srcTo,
    ratio,
  });
  return [
    piece('Pre-strike stretch', plan.pre, plan.pre.ratio),
    {
      label: 'Strike block (copied)',
      primaryFrom: plan.block.dstFrom,
      primaryTo: plan.block.dstTo,
      backupFrom: plan.block.srcFrom,
      backupTo: plan.block.srcTo,
      ratio: 1,
    },
    piece('Post-strike stretch', plan.post, plan.post.ratio),
  ];
}

export function inspectTempo(primary, backup, plan, drafts) {
  const rows = pieceRows(plan);
  const seamRows = !plan.seam ? [] : [
    {label: 'Head seam', frame: plan.primaryStart, length: plan.seam},
    {label: 'Tail seam', frame: plan.primaryEnd - plan.seam, length: plan.seam},
  ];
  return {
    revision: plan.revision,
    rows,
    seamRows,
    strike: {
      backupCenter: plan.blockCenter,
      landingCenter: plan.blockLanding,
      backupBlockFrom: plan.blockFrom,
      backupBlockTo: plan.blockTo,
      landingFrom: plan.blockLandingFrom,
      landingTo: plan.blockLandingTo,
    },
    drafts: {
      resample: checkDraft(primary, backup, plan, drafts.resample),
      wsola: checkDraft(primary, backup, plan, drafts.wsola),
    },
  };
}

const csvColumns = [
  'revision', 'segment', 'primary_from', 'primary_end_exclusive',
  'backup_from', 'backup_end_exclusive', 'dst_over_src_ratio',
];

export function tempoLedgerCsv(evidence) {
  const lines = [csvColumns.join(',')];
  for (const row of evidence.rows) {
    lines.push([
      evidence.revision, row.label, row.primaryFrom, row.primaryTo,
      row.backupFrom, row.backupTo, row.ratio.toFixed(6),
    ].join(','));
  }
  for (const seam of evidence.seamRows) {
    lines.push([evidence.revision, seam.label, seam.frame, seam.frame + seam.length, '', '', ''].join(','));
  }
  lines.push([
    evidence.revision, 'Strike center', evidence.strike.landingCenter,
    evidence.strike.landingCenter + 1, evidence.strike.backupCenter,
    evidence.strike.backupCenter + 1, '1.000000',
  ].join(','));
  return lines.join('\n') + '\n';
}
