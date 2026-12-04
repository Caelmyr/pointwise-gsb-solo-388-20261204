import {integerFrame} from './clock.mjs';

export const RATIO_MIN = 0.1;
export const RATIO_MAX = 10;

function positiveFrame(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a whole frame count of at least one.`);
  }
  return value;
}

function checkLayout(primary, backup) {
  if (primary.rate !== backup.rate || primary.channels !== backup.channels) {
    throw new Error('Both sources must use the same sample rate and channel layout.');
  }
}

// Builds the geometry for a strike-anchored tempo repair.
//
// The backup interval is split into three pieces: the content before the
// strike block, the strike block itself (moved sample-for-sample, never
// stretched), and the content after it. The before/after pieces are timed
// independently so each fills its own primary range; there is deliberately no
// single interval-wide stretch ratio.
export function makeTempoPlan(primary, backup, settings, revision) {
  checkLayout(primary, backup);
  const {
    primaryStart, primaryEnd,
    backupStart, backupEnd,
    blockFrom, blockTo, blockCenter, blockLanding, seam,
  } = settings;

  integerFrame(primaryStart, 'Primary repair start', primary.frames);
  integerFrame(primaryEnd - 1, 'Primary repair end', primary.frames + 1);
  if (primaryEnd <= primaryStart) throw new Error('Primary range boundaries are out of order.');

  integerFrame(backupStart, 'Backup range start', backup.frames);
  integerFrame(backupEnd - 1, 'Backup range end', backup.frames + 1);
  if (backupEnd <= backupStart) throw new Error('Backup range boundaries are out of order.');

  integerFrame(blockFrom, 'Strike block start', backup.frames);
  integerFrame(blockTo - 1, 'Strike block end', backup.frames + 1);
  if (blockTo <= blockFrom) throw new Error('Strike block boundaries are out of order.');
  if (blockFrom < backupStart || blockTo > backupEnd) {
    throw new Error('The strike block must sit inside the backup range.');
  }
  if (blockFrom === backupStart || blockTo === backupEnd) {
    throw new Error('The strike block cannot touch the edge of the backup range; leave content on both sides.');
  }
  integerFrame(blockCenter, 'Strike center', backup.frames);
  if (blockCenter < blockFrom || blockCenter >= blockTo) {
    throw new Error('The strike center must lie inside the strike block.');
  }

  if (!Number.isSafeInteger(blockLanding) || blockLanding < 0) {
    throw new Error('Strike landing must be a whole, non-negative primary frame.');
  }
  const blockHalf = blockTo - blockCenter;
  const blockLandingFrom = blockLanding - (blockCenter - blockFrom);
  const blockLandingTo = blockLanding + blockHalf;
  if (blockLandingFrom <= primaryStart || blockLandingTo >= primaryEnd) {
    throw new Error('The strike block cannot touch the edge of the primary range; leave content on both sides.');
  }

  if (!Number.isSafeInteger(seam) || seam < 0) {
    throw new Error('Seam frames must be a non-negative whole number.');
  }
  if (seam === 1) throw new Error('Use zero or at least two frames per seam.');

  const preSrcLen = blockFrom - backupStart;
  const postSrcLen = backupEnd - blockTo;
  const preDstLen = blockLandingFrom - primaryStart;
  const postDstLen = primaryEnd - blockLandingTo;
  positiveFrame(preSrcLen, 'Backup content before the strike');
  positiveFrame(postSrcLen, 'Backup content after the strike');
  positiveFrame(preDstLen, 'Primary content before the strike');
  positiveFrame(postDstLen, 'Primary content after the strike');

  if (seam > preDstLen) {
    throw new Error('The outer seam must stay inside the content before the strike and cannot cover the strike block.');
  }

  const preRatio = preDstLen / preSrcLen;
  const postRatio = postDstLen / postSrcLen;
  for (const [label, ratio] of [['Pre-strike', preRatio], ['Post-strike', postRatio]]) {
    if (ratio < RATIO_MIN || ratio > RATIO_MAX) {
      throw new Error(`${label} stretch ratio ${ratio.toFixed(3)} is outside the supported ${RATIO_MIN}–${RATIO_MAX} range.`);
    }
  }

  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('The revision is invalid.');

  return Object.freeze({
    mode: 'tempo',
    revision,
    rate: primary.rate,
    channels: primary.channels,
    primaryFrames: primary.frames,
    backupFrames: backup.frames,
    primaryStart,
    primaryEnd,
    backupStart,
    backupEnd,
    blockFrom,
    blockTo,
    blockCenter,
    blockLanding,
    blockLandingFrom,
    blockLandingTo,
    seam,
    pre: Object.freeze({
      srcFrom: backupStart,
      srcTo: blockFrom,
      srcLen: preSrcLen,
      dstFrom: primaryStart,
      dstTo: blockLandingFrom,
      dstLen: preDstLen,
      ratio: preRatio,
    }),
    block: Object.freeze({
      srcFrom: blockFrom,
      srcTo: blockTo,
      srcLen: blockTo - blockFrom,
      dstFrom: blockLandingFrom,
      dstTo: blockLandingTo,
      dstLen: blockLandingTo - blockLandingFrom,
    }),
    post: Object.freeze({
      srcFrom: blockTo,
      srcTo: backupEnd,
      srcLen: postSrcLen,
      dstFrom: blockLandingTo,
      dstTo: primaryEnd,
      dstLen: postDstLen,
      ratio: postRatio,
    }),
  });
}

// Raised-cosine blend weight for the two outer seams. The strike region is
// never part of a seam.
export function seamWeight(plan, frame) {
  const {primaryStart, primaryEnd, seam} = plan;
  if (!seam || frame < primaryStart || frame >= primaryEnd) return 1;
  const headEdge = frame - primaryStart;
  if (headEdge < seam) return (1 - Math.cos(Math.PI * headEdge / (seam - 1))) / 2;
  const tailEdge = primaryEnd - 1 - frame;
  if (tailEdge < seam) return (1 - Math.cos(Math.PI * tailEdge / (seam - 1))) / 2;
  return 1;
}
