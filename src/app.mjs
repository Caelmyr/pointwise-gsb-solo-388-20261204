import {encodeWav, openSource} from './wav.mjs';
import {makeClock} from './clock.mjs';
import {makePlan} from './plan.mjs';
import {mixAudio} from './mix.mjs';
import {inspectMix, ledgerCsv} from './evidence.mjs';
import {makeTempoPlan} from './tempoPlan.mjs';
import {renderTempoDrafts} from './tempoMix.mjs';
import {inspectTempo, tempoLedgerCsv} from './tempoEvidence.mjs';
import {createRevision, reopenOrder, saveOrder} from './revisions.mjs';

const legacyFields = ['primaryAnchor', 'backupAnchor', 'start', 'end', 'fade'];
const tempoFields = [
  'primaryStart', 'primaryEnd', 'backupStart', 'backupEnd',
  'blockFrom', 'blockTo', 'blockCenter', 'blockLanding', 'seam',
];

const legacyTemplate = {primaryAnchor:2400, backupAnchor:2528, start:4980, end:7680, fade:128};
const tempoTemplate = {
  primaryStart: 4000,
  primaryEnd: 12000,
  backupStart: 4000,
  backupEnd: 16000,
  blockFrom: 9976,
  blockTo: 10024,
  blockCenter: 10000,
  blockLanding: 7600,
  seam: 0,
};

export function readFrameSettings(elements) {
  return Object.fromEntries(legacyFields.map(name => [name, elements.namedItem(name).valueAsNumber]));
}

export function readTempoSettings(elements) {
  return Object.fromEntries(tempoFields.map(name => [name, elements.namedItem(name).valueAsNumber]));
}

export function ledgerText(row) {
  return [row.source, `[${row.from}, ${row.to})`, row.backupFrom === null ? '—' : `[${row.backupFrom}, ${row.backupTo})`];
}

function startPage() {
  const byId = id => document.getElementById(id);
  const form = byId('settings');
  const tempoForm = byId('tempo-settings');
  const sources = {primary:null, backup:null};
  const epochs = {primary:0, backup:0};
  const revision = createRevision();
  let mode = 'legacy';
  let objectUrls = [];

  function setStatus(message, error = false) {
    const el = byId(mode === 'tempo' ? 'tempo-status' : 'status');
    el.textContent = message;
    el.classList.toggle('error', error);
  }

  function fillForm(values) {
    for (const name of legacyFields) form.elements.namedItem(name).value = values[name] ?? '';
  }

  function fillTempoForm(values) {
    for (const name of tempoFields) tempoForm.elements.namedItem(name).value = values[name] ?? '';
  }

  function plot(id, audio, region, color, marker = null) {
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
    if (marker) {
      ctx.fillStyle = '#f1c283';
      const x = marker * width / audio.frames;
      ctx.fillRect(Math.max(0, x - 1), 0, 2, height);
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

  function syncLegacySources(plan = null) {
    const ranges = plan ? [[plan.start, plan.end], [plan.backupStart, plan.backupEnd]] : [null,null];
    for (const [i, key] of ['primary','backup'].entries()) {
      const value = sources[key];
      byId(`${key}-source`).textContent = value ? `${value.name} · SHA ${value.sha256.slice(0,12)}` : 'Choose a WAV file.';
      byId(`${key}-span`).textContent = value ? `${value.frames} frames · ${value.rate} Hz · ${value.channels} ch` : '';
      plot(`${key}-wave`,value,ranges[i],key === 'primary' ? '#a8d9bd' : '#efbd81');
    }
  }

  function syncTempoSources(plan = null) {
    for (const key of ['primary','backup']) {
      const value = sources[key];
      byId(`${key}-source`).textContent = value ? `${value.name} · SHA ${value.sha256.slice(0,12)}` : 'Choose a WAV file.';
      byId(`${key}-span`).textContent = value ? `${value.frames} frames · ${value.rate} Hz · ${value.channels} ch` : '';
    }
    if (plan) {
      plot('primary-wave', sources.primary, [plan.primaryStart, plan.primaryEnd], '#a8d9bd', plan.blockLanding);
      plot('backup-wave', sources.backup, [plan.backupStart, plan.backupEnd], '#efbd81', plan.blockCenter);
    } else {
      const settings = readTempoSettings(tempoForm.elements);
      plot('primary-wave', sources.primary, null, '#a8d9bd', Number.isSafeInteger(settings.blockLanding) ? settings.blockLanding : null);
      plot('backup-wave', sources.backup, null, '#efbd81', Number.isSafeInteger(settings.blockCenter) ? settings.blockCenter : null);
    }
  }

  function syncSources(plan = null) {
    const ready = Boolean(sources.primary && sources.backup);
    byId('render').disabled = !ready;
    byId('render-tempo').disabled = !ready;
    byId('reopen').disabled = !ready;
    if (mode === 'tempo') syncTempoSources(plan);
    else syncLegacySources(plan);
  }

  function revokeUrls() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
  }

  function hideLegacyOutput() {
    for (const id of ['download','ledger-download']) {
      const el = byId(id);
      el.hidden = true;
      el.removeAttribute('href');
    }
    const audio = byId('listen');
    audio.pause();
    audio.hidden = true;
    audio.removeAttribute('src');
    audio.load();
    byId('ledger').hidden = true;
    byId('ledger').tBodies[0].replaceChildren();
    byId('revision').textContent = '';
    byId('rendered-span').textContent = '';
    plot('rendered-wave',null,null,'#a8d9bd');
  }

  function hideTempoOutput() {
    for (const id of ['download-wsola','download-resample','tempo-ledger-download']) {
      const el = byId(id);
      el.hidden = true;
      el.removeAttribute('href');
    }
    for (const id of ['listen-wsola','listen-resample']) {
      const audio = byId(id);
      audio.pause();
      audio.hidden = true;
      audio.removeAttribute('src');
      audio.load();
    }
    byId('tempo-ledger').hidden = true;
    byId('tempo-ledger').tBodies[0].replaceChildren();
    byId('strike-map').hidden = true;
    byId('strike-map').textContent = '';
    byId('tempo-revision').textContent = '';
    byId('wsola-checks').textContent = '';
    byId('resample-checks').textContent = '';
  }

  function clearOutput() {
    revokeUrls();
    hideLegacyOutput();
    hideTempoOutput();
    byId('save').disabled = true;
  }

  function showLegacyResult(output) {
    const {plan, result, evidence} = output;
    syncLegacySources(plan);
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
      for (const text of ledgerText(row)) tr.insertCell().textContent = text;
    }
    table.hidden = false;
    byId('save').disabled = false;
  }

  function checkSummary(checks) {
    const outside = checks.outsideFramesExact ? 'outside unchanged' : `outside frame ${checks.firstOutsideError} changed`;
    const block = checks.blockExact ? 'strike block exact' : `block mismatch at ${checks.blockError.frame}`;
    const duplicate = checks.duplicatedStrike ? 'duplicated strike at edge' : 'no duplicated strike';
    return `${outside} · ${block} · ${duplicate} · peak ${checks.peak}`;
  }

  function showTempoResult(output) {
    const {plan, drafts, evidence} = output;
    syncTempoSources(plan);
    plot('rendered-wave', drafts.wsola, [plan.primaryStart, plan.primaryEnd], '#a8d9bd', plan.blockLanding);
    byId('rendered-span').textContent = `${drafts.wsola.frames} frames · ${drafts.wsola.rate} Hz · ${drafts.wsola.channels} ch`;
    byId('tempo-revision').textContent = `Revision ${plan.revision}`;
    const ok = evidence.drafts.wsola.outsideFramesExact && evidence.drafts.wsola.blockExact &&
      evidence.drafts.resample.outsideFramesExact && evidence.drafts.resample.blockExact &&
      !evidence.drafts.wsola.duplicatedStrike && !evidence.drafts.resample.duplicatedStrike;
    setStatus(ok
      ? 'Both drafts rendered: strike copied whole, outside frames unchanged.'
      : 'Rendered with evidence failures; inspect the draft checks below.', !ok);

    const table = byId('tempo-ledger');
    for (const row of evidence.rows) {
      const tr = table.tBodies[0].insertRow();
      tr.insertCell().textContent = row.label;
      tr.insertCell().textContent = `[${row.primaryFrom}, ${row.primaryTo})`;
      tr.insertCell().textContent = `[${row.backupFrom}, ${row.backupTo})`;
      tr.insertCell().textContent = row.ratio.toFixed(6);
    }
    for (const seam of evidence.seamRows) {
      const tr = table.tBodies[0].insertRow();
      tr.insertCell().textContent = seam.label;
      tr.insertCell().textContent = `[${seam.frame}, ${seam.frame + seam.length})`;
      tr.insertCell().textContent = '—';
      tr.insertCell().textContent = 'blend';
    }
    table.hidden = false;

    const strike = evidence.strike;
    byId('strike-map').textContent =
      `Strike: backup block [${strike.backupBlockFrom}, ${strike.backupBlockTo}) center ${strike.backupCenter} ` +
      `→ primary block [${strike.landingFrom}, ${strike.landingTo}) center ${strike.landingCenter}. ` +
      `Pre ratio ${plan.pre.ratio.toFixed(6)}, post ratio ${plan.post.ratio.toFixed(6)}.`;
    byId('strike-map').hidden = false;

    byId('wsola-checks').textContent = checkSummary(evidence.drafts.wsola);
    byId('resample-checks').textContent = checkSummary(evidence.drafts.resample);

    const wsolaUrl = URL.createObjectURL(new Blob([encodeWav(drafts.wsola)],{type:'audio/wav'}));
    const resampleUrl = URL.createObjectURL(new Blob([encodeWav(drafts.resample)],{type:'audio/wav'}));
    const csvUrl = URL.createObjectURL(new Blob([tempoLedgerCsv(evidence)],{type:'text/csv'}));
    objectUrls = [wsolaUrl, resampleUrl, csvUrl];
    for (const [id, url] of [
      ['download-wsola', wsolaUrl], ['listen-wsola', wsolaUrl],
      ['download-resample', resampleUrl], ['listen-resample', resampleUrl],
      ['tempo-ledger-download', csvUrl],
    ]) {
      const el = byId(id);
      el[id.startsWith('listen') ? 'src' : 'href'] = url;
      el.hidden = false;
    }
    byId('save').disabled = false;
  }

  function invalidate(message = null) {
    const id = revision.begin();
    clearOutput();
    syncSources();
    if (message) setStatus(message);
    return id;
  }

  function renderLegacy() {
    const id = invalidate();
    try {
      const settings = readFrameSettings(form.elements);
      const clock = makeClock(sources.primary,sources.backup,settings.primaryAnchor,settings.backupAnchor);
      const plan = makePlan(clock,settings,id);
      const result = mixAudio(sources.primary,sources.backup,plan);
      const evidence = inspectMix(sources.primary,result,plan);
      const output = {mode:'legacy', plan, result, evidence, revision:id, settings};
      if (revision.publish(id,output)) showLegacyResult(output);
      else throw new Error('The frame settings changed while rendering; render again.');
    } catch (error) { setStatus(error.message,true); }
  }

  function renderTempo() {
    const id = invalidate();
    try {
      const settings = readTempoSettings(tempoForm.elements);
      const plan = makeTempoPlan(sources.primary, sources.backup, settings, id);
      const drafts = renderTempoDrafts(sources.primary, sources.backup, plan);
      const evidence = inspectTempo(sources.primary, sources.backup, plan, drafts);
      const output = {mode:'tempo', plan, drafts, evidence, revision:id, settings};
      if (revision.publish(id,output)) showTempoResult(output);
      else throw new Error('The tempo markers changed while rendering; render again.');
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

  async function loadPair(prefix, fill) {
    const ticket = [++epochs.primary,++epochs.backup];
    sources.primary = sources.backup = null;
    byId('primary-file').value = byId('backup-file').value = '';
    invalidate('Reading teaching sources…');
    function current() {return epochs.primary === ticket[0] && epochs.backup === ticket[1];}
    try {
      const loaded = await Promise.all(['primary','backup'].map(async name => {
        const filename = `data/${prefix}-${name}.wav`;
        const response = await fetch(filename);
        if (!response.ok) throw new Error(`${filename} could not be loaded.`);
        return openSource(await response.arrayBuffer(),filename);
      }));
      if (!current()) return;
      [sources.primary,sources.backup] = loaded;
      fill();
      invalidate(prefix === 'tempo-teaching'
        ? 'Tempo teaching pair loaded. Render both drafts or adjust the markers.'
        : 'Teaching pair loaded. Render the documented repair or adjust the frame settings.');
    } catch (error) {
      if (current()) setStatus(error.message,true);
    }
  }

  function setMode(next) {
    if (next === mode) return;
    mode = next;
    byId('legacy-panel').hidden = mode !== 'legacy';
    byId('tempo-panel').hidden = mode !== 'tempo';
    byId('legacy-output').hidden = mode !== 'legacy';
    byId('tempo-output').hidden = mode !== 'tempo';
    invalidate(mode === 'tempo'
      ? 'Strike-anchored tempo repair. Mark both ranges and the strike block.'
      : 'Single offset patch. Mark the shared cue and repair range.');
  }

  for (const name of ['primary','backup']) {
    byId(`${name}-file`).addEventListener('change',event => importFile(name,event.target.files[0]));
  }
  byId('demo').addEventListener('click',() => { setMode('legacy'); loadPair('teaching', () => fillForm(legacyTemplate)); });
  byId('demo-tempo').addEventListener('click',() => { setMode('tempo'); loadPair('tempo-teaching', () => fillTempoForm(tempoTemplate)); });

  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.addEventListener('change', event => setMode(event.target.value));
  }

  form.addEventListener('input',() => invalidate('Frame settings changed. Render a new revision.'));
  tempoForm.addEventListener('input',() => invalidate('Tempo markers changed. Previous drafts are no longer valid.'));
  form.addEventListener('submit',event => { event.preventDefault(); renderLegacy(); });
  tempoForm.addEventListener('submit',event => { event.preventDefault(); renderTempo(); });

  byId('save').addEventListener('click',() => {
    try {
      const active = revision.output();
      if (!active) throw new Error('Render a valid repair before saving.');
      saveOrder(localStorage,sources.primary,sources.backup,active.settings,
        active.mode === 'tempo' ? active.drafts.wsola : active.result, active.mode);
      setStatus(`Saved revision ${active.revision} with both source checksums.`);
    } catch (error) {setStatus(error.message,true);}
  });
  byId('reopen').addEventListener('click',() => {
    try {
      const order = reopenOrder(localStorage,sources.primary,sources.backup);
      setMode(order.mode);
      if (order.mode === 'tempo') {
        fillTempoForm(order.settings);
        renderTempo();
      } else {
        fillForm(order.settings);
        renderLegacy();
      }
    } catch (error) {setStatus(error.message,true);}
  });
  clearOutput();
}

if (typeof document !== 'undefined') startPage();
