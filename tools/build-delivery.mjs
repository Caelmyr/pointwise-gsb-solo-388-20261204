#!/usr/bin/env node
// Build the SpliceMark public-broadcast teaching deliverable into deliver/.
// Usage: node tools/build-delivery.mjs

import {buildPackage, loadScenarioEnsemble, ARTIFACTS, deliverDir} from './delivery-lib.mjs';
import {resolve} from 'node:path';

try {
  const context = loadScenarioEnsemble();
  const {render, fileCheck} = buildPackage(context);
  const r = fileCheck.report;
  console.log('SpliceMark broadcast delivery built.');
  console.log(`  sources: ${context.ensemble.ids.join(', ')}`);
  console.log(`  plan:    [${render.plan.start}, ${render.plan.end}) with ${render.plan.steps.length} steps / ${render.plan.seams.length} seams`);
  console.log(`  bans:    ${context.policy.bans.length} current authorization interval(s)`);
  console.log(`  frames:  ${r.framesChecked} @ ${r.rate} Hz ${r.channels}ch`);
  console.log(`  replay:  ${r.replayMismatches} mismatch(es); outside-primary exact: ${r.outsideFramesExact}`);
  console.log(`  auth:    ${r.authorizationViolations.length} violation(s); ${r.authorizedWeightFrames} repair frames positive-weight checked`);
  console.log(`  provenance: ${r.provenancePassed ? 'all rows truthfully attested' : 'ATTESTATION FAILURE'}`);
  console.log(`  verdict: ${r.passed ? 'PASS — deliverable verified frame by frame' : 'FAIL'}`);
  console.log(`  output:  ${resolve(deliverDir, ARTIFACTS.wav)}`);
  if (!r.passed) process.exitCode = 1;
} catch (error) {
  console.error(`build-delivery failed: ${error.message}`);
  if (error.violations) {
    for (const v of error.violations.slice(0, 10)) {
      console.error(`  frame ${v.frame} source ${v.source} weight ${v.weight}`);
    }
  }
  process.exit(1);
}
