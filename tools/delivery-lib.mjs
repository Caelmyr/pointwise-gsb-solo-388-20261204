// Shared delivery pipeline for the SpliceMark public-broadcast teaching edition.
// Used by tools/build-delivery.mjs (render + package) and
// tools/verify-delivery.mjs (frame-by-frame re-verification of the WAV on disk).

import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeWav, encodeWav} from '../src/wav.mjs';
import {
  makeEnsemble, makeSeamPlan, mixEnsemble, verifyEnsemble, assertVerified,
  ledgerCsvEnsemble, verificationCsv,
} from '../src/ensemble.mjs';
import {routeRepair} from '../src/router.mjs';
import {makePolicy, policyToJSON} from '../src/policy.mjs';
import {BROADCAST_SCENARIO} from '../src/scenario.mjs';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const dataDir = resolve(root, 'data');
export const deliverDir = resolve(root, 'deliver');

export const ARTIFACTS = Object.freeze({
  wav: 'splicemark-public-repair.wav',
  plan: 'seam-plan.json',
  ledger: 'source-ledger.csv',
  reportJson: 'verification-report.json',
  reportCsv: 'verification-report.csv',
  manifest: 'manifest.json',
  readme: 'SEAM-PLAN.md',
});

export function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readWav(relativePath) {
  const path = resolve(dataDir, relativePath);
  const bytes = readFileSync(path);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const audio = decodeWav(buffer);
  return {path, name: relativePath, bytes, sha256: sha256Bytes(bytes), audio};
}

// Load the four teaching assets and build the ensemble with each backup's
// finalized ("拍板") clock alignment.
export function loadScenarioEnsemble() {
  const scenario = BROADCAST_SCENARIO;
  const loaded = {};
  for (const [id, file] of Object.entries(scenario.files)) {
    loaded[id] = readWav(file);
  }
  const {primary, backup1, backup2, room} = loaded;
  const anchors = scenario.anchors;
  const ensemble = makeEnsemble(primary.audio, [
    {id: 'backup1', audio: backup1.audio, sha256: backup1.sha256, label: 'Backup 1', ...anchors.backup1},
    {id: 'backup2', audio: backup2.audio, sha256: backup2.sha256, label: 'Backup 2', ...anchors.backup2},
    {id: 'room', audio: room.audio, sha256: room.sha256, label: 'Room tone', kind: 'room', ...anchors.room},
  ]);
  const policy = makePolicy(scenario.bans, {primaryFrames: ensemble.primaryFrames});
  return {scenario, loaded, ensemble, policy};
}

// Route under the current policy, build the explicit seam plan, mix and
// verify the in-memory render.
export function renderScenario(context, revision = 1) {
  const {ensemble, policy} = context;
  const routing = BROADCAST_SCENARIO.routing;
  const order = routeRepair(ensemble, {
    start: routing.start,
    end: routing.end,
    fade: routing.fade,
    outFade: routing.outFade,
    preferences: [...routing.preferences],
    policy,
  });
  const plan = makeSeamPlan(ensemble, order, revision);
  const result = mixEnsemble(ensemble, plan);
  const report = verifyEnsemble(ensemble, result, plan);
  return {order, plan, result, report};
}

// Decode a delivered WAV from disk and re-verify every frame against the plan
// and the policy currently passed (defaults to the plan's snapshot).
export function verifyWavFile(wavPath, ensemble, plan, policy = plan.policy) {
  const bytes = readFileSync(wavPath);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const audio = decodeWav(buffer);
  const diskResult = {
    channels: audio.channels,
    rate: audio.rate,
    frames: audio.frames,
    samples: audio.samples,
    revision: plan.revision,
  };
  const report = verifyEnsemble(ensemble, diskResult, plan, {policy});
  return {path: wavPath, sha256: sha256Bytes(bytes), bytes: bytes.length, audio, report};
}

export function planToJSON(context, render) {
  const {scenario, loaded, ensemble, policy} = context;
  const {order, plan} = render;
  return {
    format: 'splicemark-seam-plan/v1',
    scenarioId: scenario.id,
    title: scenario.title,
    revision: plan.revision,
    clock: {rate: ensemble.rate, channels: ensemble.channels, primaryFrames: ensemble.primaryFrames},
    sources: ensemble.ids.map(id => {
      const provider = ensemble.providers[id];
      const file = scenario.files[id] ? `data/${scenario.files[id]}` : null;
      const sourceFile = loaded[id];
      return {
        id,
        label: provider.label,
        kind: provider.kind,
        file,
        sha256: provider.sha256,
        frames: provider.audio.frames,
        clock: {...provider.clock},
        alignmentDecision: scenario.anchors[id] ?? null,
        fileSha256: sourceFile?.sha256 ?? null,
      };
    }),
    authorization: policyToJSON(policy),
    routing: {
      start: order.start,
      end: order.end,
      fade: order.fade,
      outFade: order.outFade,
      preferences: [...(BROADCAST_SCENARIO.routing.preferences)],
      routed: true,
    },
    steps: order.steps.map(s => ({...s})),
    seams: order.seams.map(s => ({...s})),
  };
}

export function summarizeReport(report) {
  return {
    passed: report.passed,
    framesChecked: report.framesChecked,
    samplesChecked: report.samplesChecked,
    replayPassed: report.replayPassed,
    replayMismatches: report.replayMismatches,
    firstReplayMismatch: report.firstReplayMismatch,
    outsideFramesExact: report.outsideFramesExact,
    firstOutsideError: report.firstOutsideError,
    authorizationPassed: report.authorizationPassed,
    authorizedWeightFrames: report.authorizedWeightFrames,
    authorizationViolationCount: report.authorizationViolations.length,
    authorizationViolations: report.authorizationViolations.slice(0, 20),
    provenancePassed: report.provenancePassed,
    misattributed: report.misattributed,
    attestations: report.attestations.map(a => ({
      row: a.row, kind: a.kind, sourceId: a.sourceId, sourceLabel: a.sourceLabel,
      primary_from: a.from, primary_to_exclusive: a.to, frames: a.frames,
      provider_from: a.providerFrom, provider_to_exclusive: a.providerTo,
      exactProviderFrames: a.exactProviderFrames, checkedFrames: a.checkedFrames,
      primaryVerbatim: a.primaryVerbatim, signOff: a.signOff,
    })),
    policyBans: report.policyBans,
  };
}

export function seamPlanMarkdown(context, render, fileCheck) {
  const {policy} = context;
  const {order, report} = render;
  const lines = [];
  lines.push('# SpliceMark · Public-broadcast teaching repair');
  lines.push('');
  lines.push('Seam plan: zero-based, half-open primary frames; 8 kHz stereo PCM.');
  lines.push('');
  lines.push(`- Repair interval: primary frames [${order.start}, ${order.end})`);
  lines.push(`- Default fade: ${order.fade} frames; outer exit fade: ${order.outFade} frames`);
  lines.push(`- Frame-by-frame verification of the delivered WAV: **${fileCheck.report.passed ? 'PASS' : 'FAIL'}**`);
  lines.push(`- Authorization violations: ${fileCheck.report.authorizationViolations.length}; replay mismatches: ${fileCheck.report.replayMismatches}; outside-primary exact: ${fileCheck.report.outsideFramesExact}`);
  lines.push('');
  lines.push('## Current authorization bans');
  lines.push('');
  for (const ban of policy.bans) {
    lines.push(`- \`${ban.id}\` **${ban.source}** [${ban.from}, ${ban.to}) — ${ban.reason}`);
  }
  lines.push('');
  lines.push('## Real seams (audition order)');
  lines.push('');
  lines.push('| # | Primary interval | Source | Provider interval | Kind / seam | Attestation |');
  lines.push('|---:|---|---|---|---|---|');
  const attestationByRow = new Map(report.attestations.map(a => [a.row, a]));
  for (const row of report.rows) {
    const a = attestationByRow.get(row.row);
    const interval = `[${row.from}, ${row.to})`;
    const provider = row.providerFrom === null || row.providerFrom === undefined ? '—' : `[${row.providerFrom}, ${row.providerTo})`;
    const kind = row.kind === 'fade'
      ? `fade ${row.leftSource}→${row.rightSource} @${row.seamAt} (${row.placement}, ${row.fade}f)`
      : 'pure';
    lines.push(`| ${row.row} | ${interval} | ${row.sourceLabel} | ${provider} | ${kind} | ${a?.signOff ?? ''} |`);
  }
  lines.push('');
  lines.push('## Listening and re-verifying');
  lines.push('');
  lines.push('Serve /workspace with `python3 -m http.server 21388 --bind 127.0.0.1` and open the');
  lines.push('SpliceMark bench. In the broadcast panel load the scenario, render, and click a ledger');
  lines.push('row to audition from that seam. Re-run `node tools/verify-delivery.mjs` to re-check the');
  lines.push('WAV on disk against the current sources and authorization policy.');
  lines.push('');
  return lines.join('\n');
}

// Full delivery run: render, write the WAV, then decode that exact file back
// from disk and frame-verify it against the plan and the current policy before
// writing the supporting package. Throws if either verification fails.
export function buildPackage(context) {
  const {scenario, loaded} = context;
  const render = renderScenario(context);
  assertVerified(render.report);

  mkdirSync(deliverDir, {recursive: true});
  const wavPath = resolve(deliverDir, ARTIFACTS.wav);
  writeFileSync(wavPath, Buffer.from(encodeWav(render.result)));

  // Re-open the finished artifact from disk — the required frame-by-frame
  // re-verification of the actual deliverable, not just the in-memory render.
  const fileCheck = verifyWavFile(wavPath, context.ensemble, render.plan);
  assertVerified(fileCheck.report);

  writeFileSync(resolve(deliverDir, ARTIFACTS.plan), JSON.stringify(planToJSON(context, render), null, 2) + '\n');
  writeFileSync(resolve(deliverDir, ARTIFACTS.ledger), ledgerCsvEnsemble(fileCheck.report));
  writeFileSync(resolve(deliverDir, ARTIFACTS.reportCsv), verificationCsv(fileCheck.report));
  writeFileSync(resolve(deliverDir, ARTIFACTS.readme), seamPlanMarkdown(context, render, fileCheck));

  const reportJson = {
    format: 'splicemark-verification/v1',
    scenarioId: scenario.id,
    revision: render.plan.revision,
    renderVerification: summarizeReport(render.report),
    deliveredFile: {
      file: ARTIFACTS.wav,
      sha256: fileCheck.sha256,
      bytes: fileCheck.bytes,
      ...summarizeReport(fileCheck.report),
    },
    passed: render.report.passed && fileCheck.report.passed,
  };
  writeFileSync(resolve(deliverDir, ARTIFACTS.reportJson), JSON.stringify(reportJson, null, 2) + '\n');

  const manifest = {
    format: 'splicemark-manifest/v1',
    scenarioId: scenario.id,
    sources: Object.fromEntries(Object.entries(loaded).map(([id, item]) => [id, {
      file: `data/${item.name}`, sha256: item.sha256, bytes: item.bytes.length,
    }])),
    artifacts: {},
  };
  for (const name of [ARTIFACTS.wav, ARTIFACTS.plan, ARTIFACTS.ledger, ARTIFACTS.reportJson, ARTIFACTS.reportCsv, ARTIFACTS.readme]) {
    const path = resolve(deliverDir, name);
    const bytes = readFileSync(path);
    manifest.artifacts[name] = {sha256: sha256Bytes(bytes), bytes: bytes.length};
  }
  writeFileSync(resolve(deliverDir, ARTIFACTS.manifest), JSON.stringify(manifest, null, 2) + '\n');

  return {render, fileCheck, wavPath, manifest};
}
