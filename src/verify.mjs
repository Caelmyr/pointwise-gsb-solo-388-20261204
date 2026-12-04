import {decodeWav} from './wav.mjs';
import {EDGE, SOURCE_PENDING, SOURCE_VERIFIED, TIGHT, sha256Hex} from './package.mjs';
import {backupWeight} from './plan.mjs';

const fromBase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

function pcmToInt16(bytes, channels) {
  if (bytes.byteLength % (2 * channels) !== 0) throw new Error('A disclosed PCM payload is not whole frames.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Int16Array(bytes.byteLength / 2);
  for (let index = 0; index < samples.length; index++) samples[index] = view.getInt16(index * 2, true);
  return samples;
}

function findFrame(runs, primaryFrame) {
  return runs.find(run => primaryFrame >= run.primaryFrom && primaryFrame < run.primaryTo) ?? null;
}

function readBackupSample(runs, primaryFrame, channel, offset, channels) {
  const run = findFrame(runs, primaryFrame);
  if (!run) return null;
  const local = primaryFrame - run.primaryFrom;
  if (run.backupFrom !== run.primaryFrom + offset) {
    return {error: `Run at primary frame ${primaryFrame} records the wrong backup mapping.`};
  }
  return run.samples[local * channels + channel];
}

const KIND = Object.freeze({
  OUTSIDE_WAV: 'delivered-wav/outside-window-integer',
  WINDOW_WAV: 'delivered-wav/window-sample',
  DISCLOSED_BACKUP: 'disclosed-backup-sample',
  EDGE_WITNESS: 'edge-evidence/offset-witness',
  MANIFEST: 'manifest/embedded-digest',
});

// Review-side verification. The reviewer supplies the original primary and the two source
// SHA-256 values obtained out of band. The whole backup take is never read.
export async function verifyReviewPackage(manifestJson, {primary, expectedDigests = {}, originalBackup = null} = {}) {
  const manifest = typeof manifestJson === 'string' ? JSON.parse(manifestJson) : manifestJson;
  const findings = [];
  const checks = [];
  const add = (kind, severity, message, detail) => findings.push({kind, severity, message, ...(detail ? {detail} : {})});

  if (manifest?.schema !== 'splice-mark/review-package/v1') {
    throw new Error('Unsupported or missing review package schema.');
  }
  if (![TIGHT, EDGE].includes(manifest.tier)) throw new Error('Unknown package tier.');
  const {clock, repair} = manifest;
  const offset = clock.offset;
  const channels = clock.channels;
  const start = repair.primaryFrom;
  const end = repair.primaryTo;
  const fade = repair.fade;

  // ---- 1. Decode payloads and verify the digests embedded in the manifest.
  const payloadByName = new Map();
  for (const payload of [...manifest.payloads.backup, manifest.payloads.wav]) {
    const bytes = fromBase64(payload.bytes);
    const actual = await sha256Hex(bytes);
    checks.push({name: `payload-digest:${payload.name}`, expected: payload.sha256, actual,
      pass: actual === payload.sha256});
    if (actual !== payload.sha256) {
      add(KIND.MANIFEST, 'error', `Embedded digest mismatch for ${payload.name}.`,
        {payload: payload.name, recorded: payload.sha256, actual});
    }
    payloadByName.set(payload.name, bytes);
  }
  const wavBytes = payloadByName.get(manifest.payloads.wav.name);
  let delivered;
  try {
    delivered = decodeWav(wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength));
  } catch (error) {
    add(KIND.WINDOW_WAV, 'error', `The delivered WAV cannot be decoded: ${error.message}`);
    return {accepted: false, tier: manifest.tier, revision: manifest.revision, checks, sourceChecks: [],
      digestVerdict: null, recompute: null, offsetAdjudication: {available: false, pass: null},
      originalBackupCheck: null, sourceStatus: null, openQuestions: manifest.openQuestions,
      disclosedFrames: null, findings};
  }

  // ---- 2. Layout must match the primary the reviewer already holds.
  if (delivered.channels !== primary.channels || delivered.rate !== primary.rate ||
      delivered.frames !== primary.frames || delivered.samples.length !== primary.samples.length) {
    add(KIND.WINDOW_WAV, 'error', 'The delivered WAV layout differs from the original primary.');
  }
  if (clock.rate !== primary.rate || clock.channels !== primary.channels ||
      clock.primaryFrames !== primary.frames) {
    add(KIND.MANIFEST, 'error', 'The manifest clock does not describe the supplied primary.');
  }

  // ---- 3. Source hashes: only the reviewer's out-of-band values carry authority.
  const sourceChecks = [];
  for (const [key, held] of [['primary', expectedDigests.primarySha256], ['backup', expectedDigests.backupSha256]]) {
    const recorded = manifest.sources[key].sha256;
    const check = {source: key, recorded, held: held ?? null};
    if (held) check.pass = held === recorded;
    else check.pass = null; // nothing out of band to compare against
    sourceChecks.push(check);
    if (held && held !== recorded) {
      add(KIND.MANIFEST, 'error', `Recorded ${key} SHA-256 does not match the held out-of-band digest.`,
        {recorded, held});
    }
  }

  // ---- 4. Load the disclosed backup PCM into runs.
  const runs = manifest.disclosure.backupRuns.map(run => {
    const payload = payloadByName.get(run.payload);
    if (!payload) {
      add(KIND.MANIFEST, 'error', `Run ${run.payload} has no matching payload.`);
      return {...run, samples: new Int16Array(0)};
    }
    return {...run, samples: pcmToInt16(payload, channels)};
  });
  for (const run of runs) {
    const expectFrames = run.backupTo - run.backupFrom;
    if (run.samples.length !== expectFrames * channels) {
      add(KIND.DISCLOSED_BACKUP, 'error',
        `Payload ${run.payload} holds ${run.samples.length / channels} frames but the manifest declares ${expectFrames}.`);
    }
  }

  // Disclosure discipline: tight carries only contributing runs; edge adds exactly two witnesses.
  const witnesses = runs.filter(run => run.role === 'offset-witness');
  const tightRuns = runs.filter(run => run.role === 'contributing-backup');
  if (manifest.tier === TIGHT && witnesses.length !== 0) {
    add(KIND.MANIFEST, 'error', 'A tight package must not contain offset-witness frames.');
  }
  if (manifest.tier === EDGE && witnesses.length !== 2) {
    add(KIND.EDGE_WITNESS, 'error', 'An edge-evidence package must contain exactly two witness frames.');
  }

  // ---- 5. Outside the repair: integer-exact against the original primary.
  let outsideErrors = 0;
  const safeStart = Math.max(0, Math.min(start, primary.frames));
  const safeEnd = Math.max(safeStart, Math.min(end, primary.frames));
  for (let frame = 0; frame < primary.frames; frame++) {
    if (frame >= safeStart && frame < safeEnd) continue;
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      if (delivered.samples[index] !== primary.samples[index]) {
        outsideErrors++;
        if (outsideErrors <= 10) {
          add(KIND.OUTSIDE_WAV, 'error',
            `Delivered frame ${frame} channel ${ch} changed outside the repair window.`,
            {frame, channel: ch, primary: primary.samples[index], delivered: delivered.samples[index]});
        }
      }
    }
  }

  // ---- 6. Inside the repair: rebuild every sample from primary + disclosed backup + parameters.
  const tightFrames = new Set(tightRuns.flatMap(run =>
    Array.from({length: run.primaryTo - run.primaryFrom}, (_, index) => run.primaryFrom + index)));
  let windowMismatches = 0;
  let backupSamplesUsed = 0;
  let primaryOnlyFrames = 0;
  for (let frame = safeStart; frame < safeEnd; frame++) {
    const weight = backupWeight({start, end, fade}, frame);
    for (let ch = 0; ch < channels; ch++) {
      const index = frame * channels + ch;
      let rebuilt;
      if (weight === 0 || !tightFrames.has(frame)) {
        // No disclosed backup sample may be needed: zero weight, or a recorded non-contributing frame.
        rebuilt = primary.samples[index];
        if (weight > 0) primaryOnlyFrames++;
      } else {
        const read = readBackupSample(runs, frame, ch, offset, channels);
        if (read === null || read?.error) {
          add(KIND.DISCLOSED_BACKUP, 'error',
            read?.error ?? `Contributing frame ${frame} has no disclosed backup sample.`);
          continue;
        }
        backupSamplesUsed++;
        const blended = (1 - weight) * primary.samples[index] + weight * read;
        rebuilt = Math.max(-32768, Math.min(32767, Math.round(blended)));
      }
      if (rebuilt !== delivered.samples[index]) {
        windowMismatches++;
        if (windowMismatches <= 10) {
          add(KIND.WINDOW_WAV, 'error',
            `Rebuilt frame ${frame} channel ${ch} does not match the delivered WAV.`,
            {frame, channel: ch, rebuilt, delivered: delivered.samples[index]});
        }
      }
    }
  }
  // Zero-contribution frames named by the package must really reproduce from the primary alone.
  for (const frame of repair.zeroContributionPrimaryFrames ?? []) {
    if (tightFrames.has(frame)) {
      add(KIND.DISCLOSED_BACKUP, 'error',
        `Frame ${frame} is labelled zero-contribution but its backup sample is disclosed.`);
    }
    if (backupWeight({start, end, fade}, frame) === 0) {
      add(KIND.MANIFEST, 'error', `Frame ${frame} cannot be a positive-weight zero-contribution frame.`);
    }
  }

  // ---- 7. If the whole original backup is supplied, every disclosed fragment is checked.
  let originalBackupCheck = null;
  if (originalBackup) {
    originalBackupCheck = {available: true, sha256: originalBackup.sha256,
      matchesRecorded: originalBackup.sha256 === manifest.sources.backup.sha256, framesChecked: 0, pass: true};
    if (!originalBackupCheck.matchesRecorded) {
      originalBackupCheck.pass = false;
      add(KIND.MANIFEST, 'error', 'The supplied original backup does not match the recorded backup SHA-256.');
    }
    for (const run of runs) {
      for (let frame = run.backupFrom; frame < run.backupTo; frame++) {
        for (let ch = 0; ch < channels; ch++) {
          const disclosed = readBackupSample(runs, frame - offset, ch, offset, channels);
          const originalIndex = frame * channels + ch;
          if (originalIndex >= originalBackup.samples.length) {
            originalBackupCheck.pass = false;
            add(KIND.MANIFEST, 'error', `Disclosed backup frame ${frame} is outside the supplied original backup.`);
            continue;
          }
          const actual = originalBackup.samples[originalIndex];
          originalBackupCheck.framesChecked++;
          if (disclosed !== actual) {
            originalBackupCheck.pass = false;
            add(run.role === 'offset-witness' ? KIND.EDGE_WITNESS : KIND.DISCLOSED_BACKUP, 'error',
              `Disclosed backup frame ${frame} channel ${ch} does not match the original backup.`,
              {frame, channel: ch, disclosed, original: actual});
          }
        }
      }
    }
  }

  // ---- 8. Edge witnesses adjudicate the offset against primary frames outside the repair.
  // The mapping is checkable from the package alone; witness sample values can only be
  // checked against the original backup take, which is deliberately never part of the package.
  let offsetAdjudication = {available: false, pass: null};
  if (manifest.tier === EDGE) {
    offsetAdjudication = {
      available: true,
      mappingPass: true,
      sampleValues: originalBackup ? 'checked-against-original-backup' : 'pending-original-backup',
      matches: [],
    };
    for (const witness of witnesses) {
      const frame = witness.primaryFrom;
      const mappedBackupFrame = frame + offset;
      if (witness.backupFrom !== mappedBackupFrame || witness.backupTo !== mappedBackupFrame + 1) {
        offsetAdjudication.mappingPass = false;
        add(KIND.EDGE_WITNESS, 'error',
          `Witness at primary frame ${frame} does not follow the recorded offset ${offset}.`);
      }
      if (frame >= start && frame < end) {
        offsetAdjudication.mappingPass = false;
        add(KIND.EDGE_WITNESS, 'error', 'An offset witness must sit outside the repair window.');
      }
      offsetAdjudication.matches.push({primaryFrame: frame, backupFrame: mappedBackupFrame});
    }
    offsetAdjudication.pass = offsetAdjudication.mappingPass &&
      (!originalBackupCheck || originalBackupCheck.pass);
  }

  // ---- 9. The delivered WAV digest against the held out-of-band expectation.
  const deliveredActual = (checks.find(check => check.name.endsWith(manifest.payloads.wav.name)) ?? {}).actual
    ?? await sha256Hex(wavBytes);
  const digestVerdict = {
    deliveredWav: {
      recorded: manifest.payloads.wav.sha256,
      actual: deliveredActual,
      embeddedRecordedMatchesActual: manifest.payloads.wav.sha256 === deliveredActual,
      held: expectedDigests.deliveredWavSha256 ?? null,
      heldMatchesActual: expectedDigests.deliveredWavSha256
        ? expectedDigests.deliveredWavSha256 === deliveredActual : null,
    },
  };
  if (expectedDigests.deliveredWavSha256 && !digestVerdict.deliveredWav.heldMatchesActual) {
    add(KIND.MANIFEST, 'error', 'The delivered WAV digest does not match the held out-of-band digest.');
  }

  const recomputePass = outsideErrors === 0 && windowMismatches === 0 &&
    !findings.some(finding => finding.kind === KIND.DISCLOSED_BACKUP) &&
    (manifest.tier !== EDGE || offsetAdjudication.pass === true);
  const digestPass = !sourceChecks.some(check => check.pass === false) &&
    digestVerdict.deliveredWav.heldMatchesActual !== false &&
    checks.every(check => check.pass);
  const accepted = recomputePass && digestPass &&
    (!originalBackupCheck || originalBackupCheck.pass) &&
    !findings.some(finding => finding.severity === 'error');

  function finalize() {
    return {
      accepted,
      tier: manifest.tier,
      revision: manifest.revision,
      checks,
      sourceChecks,
      digestVerdict,
      recompute: {
        outsideErrors,
        windowMismatches,
        backupSamplesUsed,
        positiveWeightPrimaryOnlyFrames: primaryOnlyFrames,
        pass: recomputePass,
      },
      offsetAdjudication,
      originalBackupCheck,
      sourceStatus: {
        primary: expectedDigests.primarySha256 ? SOURCE_VERIFIED : SOURCE_PENDING,
        backup: originalBackup ? (originalBackupCheck.pass ? SOURCE_VERIFIED : SOURCE_PENDING)
          : (expectedDigests.backupSha256 ? 'digest-held-provenance-pending' : SOURCE_PENDING),
      },
      openQuestions: manifest.openQuestions,
      disclosedFrames: {
        tightContributing: manifest.disclosure.tightContributingFrames,
        edgeWitnesses: manifest.disclosure.edgeWitnessFrames,
        totalBackupFrames: manifest.disclosure.disclosedBackupFrames,
      },
      findings,
    };
  }

  return finalize();
}
