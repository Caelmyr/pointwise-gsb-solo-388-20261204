import {encodeWav, openSource} from './wav.mjs';
import {makeClock} from './clock.mjs';
import {makePlan} from './plan.mjs';
import {mixAudio} from './mix.mjs';
import {inspectMix, ledgerCsv} from './evidence.mjs';
import {createRevision, reopenOrder, saveOrder} from './revisions.mjs';
import {EDGE, TIGHT, buildReviewPackage, packageJson} from './package.mjs';
import {verifyReviewPackage} from './verify.mjs';
import {importReviewPackage} from './review-store.mjs';

const fields = ['primaryAnchor', 'backupAnchor', 'start', 'end', 'fade'];

export function readFrameSettings(elements) {
  return Object.fromEntries(fields.map(name => [name, elements.namedItem(name).valueAsNumber]));
}

export function ledgerText(row) {
  return [row.source, `[${row.from}, ${row.to})`, row.backupFrom === null ? '—' : `[${row.backupFrom}, ${row.backupTo})`];
}

function startPage() {
  const byId = id => document.getElementById(id);
  const form = byId('settings');
  const sources = {primary:null, backup:null};
  const epochs = {primary:0, backup:0};
  const revision = createRevision();
  const template = {primaryAnchor:2400, backupAnchor:2528, start:4980, end:7680, fade:128};
  let objectUrls = [];
  let pendingReview = {json: null, backup: null};

  function setStatus(message, error = false) {
    byId('status').textContent = message;
    byId('status').classList.toggle('error', error);
  }

  function dataFromForm() {
    return readFrameSettings(form.elements);
  }

  function fillForm(values) {
    for (const name of fields) form.elements.namedItem(name).value = values[name] ?? '';
  }

  function plot(id, audio, region, color) {
    const canvas = byId(id);
    const ctx = canvas.getContext('2d');
    const {width, height} = canvas;
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle = '#304640';
    ctx.fillRect(0,height / 2,width,1);
    if (!audio) return;
    if (region) {
      ctx.fillStyle = '#315346';
      ctx.fillRect(region[0] * width / audio.frames,0,(region[1] - region[0]) * width / audio.frames,height);
    }
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      const start = Math.floor(x * audio.frames / width);
      const end = Math.max(start + 1, Math.floor((x + 1) * audio.frames / width));
      let low = 0;
      let high = 0;
      for (let frame = start; frame < end; frame++) {
        for (let ch = 0; ch < audio.channels; ch++) {
          const value = audio.samples[frame * audio.channels + ch];
          low = Math.min(low,value);
          high = Math.max(high,value);
        }
      }
      ctx.moveTo(x,height * (0.5 - high / 68000));
      ctx.lineTo(x,height * (0.5 - low / 68000));
    }
    ctx.stroke();
  }

  function syncSources(plan = null) {
    const ranges = plan ? [[plan.start, plan.end], [plan.backupStart, plan.backupEnd]] : [null,null];
    for (const [i, key] of ['primary','backup'].entries()) {
      const value = sources[key];
      byId(`${key}-source`).textContent = value ? `${value.name} · SHA ${value.sha256.slice(0,12)}` : 'Choose a WAV file.';
      byId(`${key}-span`).textContent = value ? `${value.frames} frames · ${value.rate} Hz · ${value.channels} ch` : '';
      plot(`${key}-wave`,value,ranges[i],key === 'primary' ? '#a8d9bd' : '#efbd81');
    }
    byId('render').disabled = !sources.primary || !sources.backup;
    byId('reopen').disabled = byId('render').disabled;
  }

  function clearOutput() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
    for (const id of ['download','ledger-download','tight-download','edge-download']) {
      const el = byId(id);
      el.hidden = true;
      el.removeAttribute('href');
    }
    byId('package-summary').hidden = true;
    byId('package-summary').textContent = '';
    const audio = byId('listen');
    audio.pause();
    audio.hidden = true;
    audio.removeAttribute('src');
    audio.load();
    byId('ledger').hidden = true;
    byId('ledger').tBodies[0].replaceChildren();
    byId('save').disabled = true;
    byId('revision').textContent = '';
    byId('rendered-span').textContent = '';
    plot('rendered-wave',null,null,'#a8d9bd');
  }

  function showResult(output) {
    const {plan, result, evidence} = output;
    syncSources(plan);
    plot('rendered-wave',result,[plan.start,plan.end],'#a8d9bd');
    byId('rendered-span').textContent = `${result.frames} frames · ${result.rate} Hz · ${result.channels} ch`;
    byId('revision').textContent = `Revision ${plan.revision}`;
    setStatus(`${result.frames} frames at ${result.rate} Hz · ${result.channels} channels · ${evidence.outsideFramesExact ? 'Outside repair unchanged' : `Outside frame ${evidence.firstOutsideError} changed`}`);
    const wav = URL.createObjectURL(new Blob([encodeWav(result)],{type:'audio/wav'}));
    const csv = URL.createObjectURL(new Blob([ledgerCsv(evidence)],{type:'text/csv'}));
    objectUrls = [wav,csv];
    for (const [id, url] of [['download',wav],['ledger-download',csv],['listen',wav]]) {
      const el = byId(id);
      el[id === 'listen' ? 'src' : 'href'] = url;
      el.hidden = false;
    }
    const table = byId('ledger');
    for (const row of evidence.rows) {
      const tr = table.tBodies[0].insertRow();
      for (const text of ledgerText(row)) {
        tr.insertCell().textContent = text;
      }
    }
    table.hidden = false;
    byId('save').disabled = false;
    publishReviewPackages(output);
  }

  async function publishReviewPackages(output) {
    const {plan, result, settings} = output;
    const tiers = [[TIGHT,'tight-download'],[EDGE,'edge-download']];
    const summaries = [];
    for (const [tier, id] of tiers) {
      try {
        const review = await buildReviewPackage(
          {tier, primary:sources.primary, backup:sources.backup, plan, settings, result, revision:plan.revision});
        const url = URL.createObjectURL(new Blob([packageJson(review)],{type:'application/json'}));
        objectUrls.push(url);
        const link = byId(id);
        link.href = url;
        link.hidden = false;
        summaries.push(`${tier}: ${review.manifest.disclosure.disclosedBackupFrames} backup frame(s) ` +
          `(${review.manifest.disclosure.tightContributingFrames} contributing, ` +
          `${review.manifest.disclosure.edgeWitnessFrames} offset witness)`);
      } catch (error) {
        byId(id).hidden = true;
        summaries.push(`${tier}: unavailable (${error.message})`);
      }
    }
    const summary = byId('package-summary');
    summary.textContent = summaries.join(' · ');
    summary.hidden = false;
  }

  function invalidate(message) {
    const id = revision.begin();
    clearOutput();
    syncSources();
    if (message) setStatus(message);
    return id;
  }

  function render() {
    const id = invalidate();
    try {
      const settings = dataFromForm();
      const clock = makeClock(sources.primary,sources.backup,settings.primaryAnchor,settings.backupAnchor);
      const plan = makePlan(clock,settings,id);
      const result = mixAudio(sources.primary,sources.backup,plan);
      const evidence = inspectMix(sources.primary,result,plan);
      const output = {plan,result,evidence,revision:id,settings};
      if (revision.publish(id,output)) showResult(output);
    } catch (error) { setStatus(error.message,true); }
  }

  async function importFile(slot, file) {
    const epoch = ++epochs[slot];
    sources[slot] = null;
    invalidate('Reading source…');
    if (!file) { setStatus('Choose a WAV file.'); return; }
    try {
      const parsed = await openSource(await file.arrayBuffer(),file.name);
      if (epochs[slot] !== epoch) return;
      sources[slot] = parsed;
      invalidate('Source loaded. Set the frame range and render.');
    } catch (error) {
      if (epochs[slot] === epoch) setStatus(error.message,true);
    }
  }

  async function openTeaching() {
    const ticket = [++epochs.primary,++epochs.backup];
    sources.primary = sources.backup = null;
    byId('primary-file').value = byId('backup-file').value = '';
    invalidate('Reading teaching sources…');
    function current() {return epochs.primary === ticket[0] && epochs.backup === ticket[1];}
    try {
      const loaded = await Promise.all(['primary','backup'].map(async name => {
        const filename = `teaching-${name}.wav`;
        const response = await fetch(`data/${filename}`);
        if (!response.ok) throw new Error(`${filename} could not be loaded.`);
        return openSource(await response.arrayBuffer(),filename);
      }));
      if (!current()) return;
      [sources.primary,sources.backup] = loaded;
      fillForm(template);
      invalidate('Teaching pair loaded. Render the documented repair or adjust the frame settings.');
    } catch (error) {
      if (current()) setStatus(error.message,true);
    }
  }

  for (const name of ['primary','backup']) {
    byId(`${name}-file`).addEventListener('change',event => importFile(name,event.target.files[0]));
  }
  byId('demo').addEventListener('click',openTeaching);
  form.addEventListener('input',() => invalidate('Frame settings changed. Render a new revision.'));
  form.addEventListener('submit',event => { event.preventDefault(); render(); });
  byId('save').addEventListener('click',() => {
    try {
      const active = revision.output();
      saveOrder(localStorage,sources.primary,sources.backup,active?.settings,active?.result);
      setStatus(`Saved revision ${active.revision} with both source checksums.`);
    } catch (error) {setStatus(error.message,true);}
  });
  byId('reopen').addEventListener('click',() => {
    try {
      fillForm(reopenOrder(localStorage,sources.primary,sources.backup));
      render();
    } catch (error) {setStatus(error.message,true);}
  });

  byId('review-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    pendingReview = {json: null, backup: null};
    byId('review-run').disabled = true;
    if (!file) return;
    try {
      pendingReview.json = await file.text();
      byId('review-run').disabled = !sources.primary;
    } catch (error) { setStatus(error.message, true); }
  });
  byId('review-backup-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    pendingReview.backup = null;
    if (!file) return;
    try {
      pendingReview.backup = await openSource(await file.arrayBuffer(), file.name);
    } catch (error) { setStatus(error.message, true); }
  });
  byId('review-run').addEventListener('click', async () => {
    const report = byId('review-report');
    if (!pendingReview.json || !sources.primary) {
      setStatus('Load the original primary and choose a review package first.', true);
      return;
    }
    const digest = id => byId(id).value.trim() || undefined;
    try {
      const result = await verifyReviewPackage(pendingReview.json, {
        primary: sources.primary,
        originalBackup: pendingReview.backup,
        expectedDigests: {
          primarySha256: digest('held-primary'),
          backupSha256: digest('held-backup'),
          deliveredWavSha256: digest('held-wav'),
        },
      });
      // Only packages that pass verification enter the review-package store.
      if (result.accepted) importReviewPackage(localStorage, pendingReview.json);
      report.textContent = formatReviewReport(result);
      report.classList.toggle('ok', result.accepted);
      report.classList.toggle('bad', !result.accepted);
      report.hidden = false;
      setStatus(result.accepted
        ? `Review package accepted at tier ${result.tier}.`
        : `Review package refused: ${result.findings.length} finding(s). See the report.`, !result.accepted);
    } catch (error) {
      report.textContent = `Verification could not run: ${error.message}`;
      report.classList.remove('ok');
      report.classList.add('bad');
      report.hidden = false;
      setStatus(error.message, true);
    }
  });
  clearOutput();
}

function formatReviewReport(report) {
  const lines = [
    `accepted: ${report.accepted}`,
    `tier: ${report.tier} · revision: ${report.revision}`,
  ];
  if (report.disclosedFrames) {
    lines.push(`disclosed backup frames: ${report.disclosedFrames.totalBackupFrames} ` +
      `(contributing ${report.disclosedFrames.tightContributing}, witnesses ${report.disclosedFrames.edgeWitnesses})`);
  }
  if (report.recompute) {
    lines.push(`outside-window integer errors: ${report.recompute.outsideErrors}`);
    lines.push(`window recompute mismatches: ${report.recompute.windowMismatches} ` +
      `(backup samples used: ${report.recompute.backupSamplesUsed}, ` +
      `positive-weight frames reproduced from primary alone: ${report.recompute.positiveWeightPrimaryOnlyFrames})`);
  }
  if (report.offsetAdjudication?.available) {
    lines.push(`offset adjudication: mapping ${report.offsetAdjudication.mappingPass ? 'pass' : 'fail'}, ` +
      `witness values ${report.offsetAdjudication.sampleValues}`);
  } else {
    lines.push('offset adjudication: unavailable at the tight tier');
  }
  if (report.sourceStatus) {
    lines.push(`source status: primary ${report.sourceStatus.primary} · backup ${report.sourceStatus.backup}`);
  }
  if (report.originalBackupCheck) {
    lines.push(`original backup check: ${report.originalBackupCheck.pass ? 'pass' : 'fail'} ` +
      `(${report.originalBackupCheck.framesChecked} sample values checked)`);
  }
  if (report.digestVerdict) {
    lines.push(`held WAV digest: ${report.digestVerdict.deliveredWav.heldMatchesActual === null
      ? 'not supplied' : report.digestVerdict.deliveredWav.heldMatchesActual ? 'match' : 'MISMATCH'}`);
  }
  for (const [key, text] of Object.entries(report.openQuestions ?? {})) lines.push(`open question · ${key}: ${text}`);
  if (report.findings.length) {
    lines.push('', 'findings:');
    for (const finding of report.findings) lines.push(`- [${finding.kind}] ${finding.message}`);
  }
  return lines.join('\n');
}

if (typeof document !== 'undefined') startPage();
