// Policy-aware seam router.
//
// Given the repair interval, a live-source preference chain and the CURRENT
// authorization policy, walk the primary clock frame by frame, pick the first
// preferred provider that is authorized and has matching samples, compress the
// choices into maximal steps, and emit an explicit seam list whose fade windows
// are placed so a source that becomes forbidden at a boundary is always fully
// out of the mix before the ban starts (left-placed exits) or only enters
// after a ban ends (right-placed entries).

import {makePolicy, isAuthorized, PRIMARY, BACKUP1, BACKUP2, ROOM} from './policy.mjs';
import {SeamPlanError, makeSeamPlan, mixEnsemble, verifyEnsemble} from './ensemble.mjs';

export const DEFAULT_PREFERENCES = Object.freeze([BACKUP1, BACKUP2, ROOM]);

function fadeOrHard(requested, hostLength) {
  // Fade lengths must be 0 or >= 2 and must fit the host region. A clamped
  // length of exactly 1 is turned into a hard cut (a one-frame fade is invalid).
  let fade = Number.isSafeInteger(requested) ? requested : 0;
  if (fade < 0 || fade === 1) fade = 0;
  if (fade > hostLength) fade = hostLength;
  if (fade === 1) fade = 0;
  return fade;
}

// Check a provider can map primary frame f to an existing source frame.
function coverageOk(ensemble, source, f) {
  const clock = ensemble.providers[source]?.clock;
  return !!clock && f >= clock.first && f < clock.end;
}

export function routeRepair(ensemble, options = {}) {
  const {
    start, end,
    fade = 64,
    outFade = fade,
    preferences = DEFAULT_PREFERENCES,
    policy = makePolicy({primaryFrames: ensemble.primaryFrames}),
  } = options;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) {
    throw new SeamPlanError('Router needs a valid integer [start, end) interval.');
  }
  if (start < 0 || end > ensemble.primaryFrames) {
    throw new SeamPlanError('Router interval must stay inside the primary track.');
  }
  const chain = preferences.filter(id => ensemble.providers[id] && id !== PRIMARY);
  if (chain.length === 0) throw new SeamPlanError('Router needs at least one repair provider.');

  // Frame-wise choice under the current policy + clock coverage.
  const chosen = new Array(end - start);
  for (let f = start; f < end; f++) {
    let pick = null;
    for (const id of chain) {
      if (coverageOk(ensemble, id, f) && isAuthorized(policy, id, f)) {
        pick = id;
        break;
      }
    }
    if (!pick) {
      throw new SeamPlanError(
        `No authorized source covers primary frame ${f}; widen the authorization or add an unnamed room-tone bed.`
      );
    }
    chosen[f - start] = pick;
  }

  // Compress into maximal runs.
  const runs = [];
  for (let i = 0; i < chosen.length; i++) {
    const f = start + i;
    const last = runs[runs.length - 1];
    if (last && last.source === chosen[i] && last.to === f) {
      last.to = f + 1;
    } else {
      runs.push({source: chosen[i], from: f, to: f + 1});
    }
  }

  // Assign fades and seams. Every boundary gets a transition. Boundaries that
  // coincide with an authorization edge use the placement that keeps the
  // newly forbidden side out of the banned frames; ordinary boundaries use
  // right-placement entry fades (the classic repair convention).
  const steps = runs.map(run => ({source: run.source, from: run.from, to: run.to}));
  const seams = [];

  // Outer entry: Primary -> first run, right-placed inside the first step head.
  const firstIn = fadeOrHard(fade, runs[0].to - runs[0].from);
  seams.push({at: start, left: PRIMARY, right: runs[0].source, fade: firstIn, placement: 'right'});

  for (let i = 1; i < runs.length; i++) {
    const boundary = runs[i].from;
    const left = runs[i - 1].source;
    const right = runs[i].source;
    const leftBannedAtBoundary = !isAuthorized(policy, left, boundary);
    const rightWasBannedBefore = !isAuthorized(policy, right, boundary - 1);
    let placement = 'right';
    let requested = fade;
    if (leftBannedAtBoundary) {
      // The departing source is forbidden from the boundary onward: ramp it
      // out inside the left run's tail, ending at weight zero before `boundary`.
      placement = 'left';
      requested = fade;
    } else if (rightWasBannedBefore && isAuthorized(policy, right, boundary)) {
      // The arriving source was forbidden up to the boundary and becomes
      // authorized at it: ramp it in inside the right run's head.
      placement = 'right';
      requested = fade;
    }
    if (placement === 'left') {
      const hostLength = runs[i - 1].to - runs[i - 1].from;
      seams.push({at: boundary, left, right, fade: fadeOrHard(requested, hostLength), placement});
    } else {
      const hostLength = runs[i].to - runs[i].from;
      seams.push({at: boundary, left, right, fade: fadeOrHard(requested, hostLength), placement});
    }
  }

  // Outer exit: last run -> Primary, left-placed inside the last step tail.
  const lastRun = runs[runs.length - 1];
  let exit = fadeOrHard(outFade, lastRun.to - lastRun.from);
  // Keep the last step's head entry window and tail exit window disjoint.
  const lastEntry = seams[seams.length - 2];
  if (lastEntry && lastEntry.at === lastRun.from && lastEntry.placement === 'right' && lastEntry.fade > 0) {
    const headUsed = lastEntry.fade;
    const tailRoom = lastRun.to - lastRun.from - headUsed;
    if (exit > tailRoom) exit = fadeOrHard(tailRoom, tailRoom);
  }
  seams.push({at: end, left: lastRun.source, right: PRIMARY, fade: exit, placement: 'left'});

  return Object.freeze({
    start, end, fade, outFade: exit,
    policy,
    steps: Object.freeze(steps),
    seams: Object.freeze(seams),
    routed: true,
  });
}

// Convenience: route then build + mix + verify in one call.
export function renderRouted(ensemble, options, revision) {
  const order = routeRepair(ensemble, options);
  const plan = makeSeamPlan(ensemble, order, revision);
  const result = mixEnsemble(ensemble, plan);
  const report = verifyEnsemble(ensemble, result, plan);
  return {order, plan, result, report};
}
