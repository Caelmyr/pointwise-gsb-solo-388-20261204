// Authorization policy for the SpliceMark broadcast repair bench.
//
// Ban intervals are zero-based, half-open ranges expressed in PRIMARY frame
// coordinates (the same clock the seam plan is written in). Every ban targets
// exactly one provider source id. A provider may contribute samples at primary
// frame `f` only when no ban for that provider contains `f`.
//
// The policy is the single source of truth for the authorization boundary:
// the planner keeps every blend weight at zero for banned frames, the mixer
// never receives a banned weight, and the frame-by-frame verifier re-checks the
// weights against the policy currently loaded for the delivery.

export const PRIMARY = 'primary';
export const BACKUP1 = 'backup1';
export const BACKUP2 = 'backup2';
export const ROOM = 'room';

export const SOURCE_IDS = Object.freeze([PRIMARY, BACKUP1, BACKUP2, ROOM]);

export const SOURCE_LABELS = Object.freeze({
  [PRIMARY]: 'Primary',
  [BACKUP1]: 'Backup 1',
  [BACKUP2]: 'Backup 2',
  [ROOM]: 'Room tone',
});

export const SOURCE_LABELS_ZH = Object.freeze({
  [PRIMARY]: '主轨',
  [BACKUP1]: '备机一',
  [BACKUP2]: '备机二',
  [ROOM]: '室内声',
});

export class AuthorizationError extends Error {
  constructor(violations, message) {
    super(message || `Authorization boundary crossed: ${violations.length} forbidden frame(s).`);
    this.name = 'AuthorizationError';
    this.violations = violations;
  }
}

let banSequence = 0;

export function makeBan(input = {}) {
  const source = input.source;
  if (!SOURCE_IDS.includes(source)) {
    throw new Error(`Unknown authorization source "${source}". Use one of ${SOURCE_IDS.join(', ')}.`);
  }
  if (!Number.isSafeInteger(input.from) || input.from < 0) {
    throw new Error('A ban start must be a whole primary frame at or after 0.');
  }
  if (!Number.isSafeInteger(input.to) || input.to <= input.from) {
    throw new Error('Ban end must follow ban start; the range is zero-based and half-open.');
  }
  return Object.freeze({
    id: typeof input.id === 'string' && input.id ? input.id : `ban-${++banSequence}`,
    source,
    from: input.from,
    to: input.to,
    reason: String(input.reason ?? ''),
  });
}

function mergeSorted(intervals) {
  const sorted = [...intervals].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.from <= last.to) {
      if (interval.to > last.to) merged[merged.length - 1] = {...last, to: interval.to};
    } else {
      merged.push({...interval});
    }
  }
  return merged;
}

// Build an immutable policy. `bans` may contain plain objects or ban records.
// When `primaryFrames` is given, every ban must stay inside the primary track.
export function makePolicy(bans = [], {primaryFrames = null} = {}) {
  if (!Array.isArray(bans)) throw new Error('A policy needs an array of ban intervals.');
  if (primaryFrames !== null && (!Number.isSafeInteger(primaryFrames) || primaryFrames <= 0)) {
    throw new Error('Primary frame count must be a positive whole number.');
  }
  const records = bans.map(makeBan);
  if (primaryFrames !== null) {
    for (const ban of records) {
      if (ban.to > primaryFrames) {
        throw new Error(`Ban on ${SOURCE_LABELS[ban.source]} [${ban.from}, ${ban.to}) reaches past the ${primaryFrames}-frame primary track.`);
      }
    }
  }
  const rawBySource = Object.fromEntries(SOURCE_IDS.map(id => [id, []]));
  for (const ban of records) rawBySource[ban.source].push(ban);
  const intervals = Object.freeze(Object.fromEntries(
    SOURCE_IDS.map(id => [id, Object.freeze(mergeSorted(rawBySource[id]))])
  ));
  return Object.freeze({
    version: 1,
    primaryFrames,
    bans: Object.freeze(records.map(ban => Object.freeze({...ban}))),
    intervals,
  });
}

export function emptyPolicy(primaryFrames = null) {
  return makePolicy([], {primaryFrames});
}

export function isBanned(policy, source, frame) {
  const intervals = policy?.intervals?.[source];
  if (!intervals) return false;
  for (const ban of intervals) {
    if (frame >= ban.from && frame < ban.to) return true;
    if (ban.from > frame) break;
  }
  return false;
}

export function isAuthorized(policy, source, frame) {
  return !isBanned(policy, source, frame);
}

// Ban records overlapping the half-open primary range [from, to).
export function bansOverlapping(policy, source, from, to) {
  const intervals = policy?.intervals?.[source] ?? [];
  return intervals.filter(ban => ban.from < to && ban.to > from);
}

// Assert that every frame of [from, to) is authorized for `source`.
export function assertRangeAuthorized(policy, source, from, to, context = 'range') {
  const overlapping = bansOverlapping(policy, source, from, to);
  if (overlapping.length === 0) return true;
  const first = overlapping[0];
  throw new AuthorizationError(
    [{source, from, to, frame: Math.max(from, first.from), bans: overlapping.map(b => ({...b}))}],
    `${SOURCE_LABELS[source]} is forbidden over ${context} [${from}, ${to}); ban [${first.from}, ${first.to}) applies.`
  );
}

export function policyWithBan(policy, ban) {
  return makePolicy([...policy.bans, makeBan(ban)], {primaryFrames: policy.primaryFrames});
}

export function policyWithoutBan(policy, banId) {
  return makePolicy(policy.bans.filter(ban => ban.id !== banId), {primaryFrames: policy.primaryFrames});
}

export function policyToJSON(policy) {
  return {version: 1, bans: policy.bans.map(({id, source, from, to, reason}) => ({id, source, from, to, reason}))};
}

export function parsePolicy(json, {primaryFrames = null} = {}) {
  const raw = typeof json === 'string' ? JSON.parse(json) : json;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.bans)) {
    throw new Error('The authorization policy format is invalid.');
  }
  return makePolicy(raw.bans, {primaryFrames: raw.primaryFrames ?? primaryFrames});
}

// Human-readable one-line summary used by the UI and reports.
export function policySummary(policy) {
  const count = policy.bans.length;
  if (count === 0) return 'No authorization bans — every loaded source is allowed.';
  return policy.bans
    .map(ban => `${SOURCE_LABELS[ban.source]} [${ban.from}, ${ban.to})${ban.reason ? ` · ${ban.reason}` : ''}`)
    .join('; ');
}
