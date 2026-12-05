#!/usr/bin/env node
// Re-verify the finished deliverable WAV on disk against the current teaching
// sources, clocks and authorization policy. This is the staff-facing
// "frame-by-frame re-verification" command.
// Usage: node tools/verify-delivery.mjs

import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {
  loadScenarioEnsemble, renderScenario, verifyWavFile,
  ARTIFACTS, deliverDir,
} from './delivery-lib.mjs';

const wavPath = resolve(deliverDir, ARTIFACTS.wav);
if (!existsSync(wavPath)) {
  console.error(`Missing ${wavPath}. Run node tools/build-delivery.mjs first.`);
  process.exit(1);
}

const context = loadScenarioEnsemble();
const render = renderScenario(context);
const check = verifyWavFile(wavPath, context.ensemble, render.plan);
const r = check.report;

console.log(`Verifying ${ARTIFACTS.wav} (sha256 ${check.sha256.slice(0, 16)}…) against current sources/policy.`);
console.log(`  frames ${r.framesChecked} · samples ${r.samplesChecked} · peak ${r.peak}`);
console.log(`  exact replay of seam arithmetic: ${r.replayPassed ? 'yes' : `NO (${r.replayMismatches} mismatches)`}`);
console.log(`  primary outside repair unchanged: ${r.outsideFramesExact ? 'yes' : `NO (first frame ${r.firstOutsideError})`}`);
console.log(`  current authorization: ${r.authorizationPassed ? 'no forbidden positive weights' : `VIOLATIONS ${r.authorizationViolations.length}`}`);
for (const v of r.authorizationViolations.slice(0, 10)) {
  console.log(`    ! frame ${v.frame} ${v.source} weight ${v.weight}`);
}
console.log(`  provenance sign-off: ${r.provenancePassed ? 'truthful (backup/room rows not signed as Primary)' : 'MISATTRIBUTED'}`);
for (const a of r.attestations) {
  console.log(`    row ${String(a.row).padStart(2)} ${a.signOff.padEnd(28)} [${a.from}, ${a.to}) ${a.sourceLabel}`);
}
if (r.passed) {
  console.log('VERDICT: PASS — the delivered WAV matches the current authorized seam plan frame by frame.');
} else {
  console.log('VERDICT: FAIL — re-render the delivery before hand-off.');
  process.exit(1);
}
