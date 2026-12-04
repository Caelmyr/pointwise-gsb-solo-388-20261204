import {encodeWav, openSource} from './wav.mjs';
import {makeClock} from './clock.mjs';
import {makePlan, makeRepairPlan} from './plan.mjs';
import {mixAudio} from './mix.mjs';
import {inspectMix, inspectRepair, ledgerCsv, repairLedgerCsv, syncReportCsv, frameMapCsv} from './evidence.mjs';
import {buildWarp, fitGlobal, validateAnchors, warpReport} from './warp.mjs';
import {createRevision, reopenOrder, saveOrder, reopenRepairOrder, saveRepairOrder} from './revisions.mjs';

const fields = ['primaryAnchor', 'backupAnchor', 'start', 'end', 'fade'];
const driftTemplate = {
  anchors:[
    {primary:768, backup:901},
    {primary:2400, backup:2528},
    {primary:6400, backup:6540},
    {primary:10400, backup:10572},
    {primary:14000, backup:14185},
  ],
  tolerance:2, start:4980, end:7680, fade:128, mode:'piecewise',
};
const teachingTemplate = {
  anchors:[{primary:2400, backup:2528}],
  tolerance:2, start:4980, end:7680, fade:128, mode:'single',
};

export function readFrameSettings(elements) {
  return Object.fromEntries(fields.map(name => [name, elements.namedItem(name)?.valueAsNumber ?? Number.NaN]));
}

export function readWindowSettings(elements) {
  return {
    tolerance: elements.namedItem('tolerance').valueAsNumber,
    start: elements.namedItem('start').valueAsNumber,
    end: elements.namedItem('end').valueAsNumber,
    fade: elements.namedItem('fade').valueAsNumber,
    mode: elements.namedItem('mode').value,
  };
}

export function readAnchorRows(tbody) {
  return [...tbody.querySelectorAll('tr')].map(row => ({
    primary: row.querySelector('input[data-field=primary]').valueAsNumber,
    backup: row.querySelector('input[data-field=backup]').valueAsNumber,
  }));
}

export function ledgerText(row) {
  const backupRange = row.backupFrom === null
    ? '—'
    : `[${formatCoordinate(row.backupFrom)}, ${formatCoordinate(row.backupTo)})`;
  return [row.source, `[${row.from}, ${row.to})`, backupRange,
    row.segment === null || row.segment === undefined ? '—' : String(row.segment)];
}

function formatCoordinate(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(4);
}

function startPage() {
  const byId = id => document.getElementById(id);
  const form = byId('settings');
  const tbody = byId('anchor-table').querySelector('tbody');
  const sources = {primary:null, backup:null};
  const epochs = {primary:0, backup:0};
  const revision = createRevision();
  let objectUrls = [];

  function setStatus(message, error = false) {
    byId('status').textContent = message;
    byId('status').classList.toggle('error', error);
  }

  function addAnchorRow(anchor = {primary:'', backup:''}) {
    const tr = document.createElement('tr');
    const indexCell = document.createElement('th');
    indexCell.scope = 'row';
    indexCell.textContent = String(tbody.children.length + 1);
    tr.append(indexCell);
    for (const field of ['primary', 'backup']) {
      const td = document.createElement('td');
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '1';
      input.dataset.field = field;
      input.setAttribute('aria-label', field === 'primary' ? 'Primary frame' : 'Backup frame');
      if (Number.isSafeInteger(anchor[field])) input.value = String(anchor[field]);
      input.addEventListener('input', () => invalidate('Synchronization pairs changed. Re-audit the anchors and render again.'));
      td.append(input);
      tr.append(td);
    }
    const actionCell = document.createElement('td');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => {
      tr.remove();
      renumberRows();
      invalidate('Synchronization pairs changed. Re-audit the anchors and render again.');
    });
    actionCell.append(remove);
    tr.append(actionCell);
    tbody.append(tr);
  }

  function renumberRows() {
    [...tbody.children].forEach((row, index) => { row.querySelector('th').textContent = String(index + 1); });
  }

  function fillAnchors(anchors) {
    tbody.replaceChildren();
    for (const anchor of anchors) addAnchorRow(anchor);
  }

  function fillSettings(template) {
    fillAnchors(template.anchors);
    form.elements.namedItem('tolerance').value = template.tolerance;
    form.elements.namedItem('start').value = template.start;
    form.elements.namedItem('end').value = template.end;
    form.elements.namedItem('fade').value = template.fade;
    const radio = form.querySelector(`input[name=mode][value=${template.mode}]`);
    if (radio) radio.checked = true;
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
    const ranges = plan ? [
      [plan.start, plan.end],
      [plan.backupStart, Math.ceil(plan.backupEnd)],
    ] : [null,null];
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
    for (const id of ['download','ledger-download','sync-download','framemap-download']) {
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
    byId('save').disabled = true;
    byId('revision').textContent = '';
    byId('rendered-span').textContent = '';
    plot('rendered-wave',null,null,'#a8d9bd');
  }

  function showAnalysis(message, tone) {
    const el = byId('analysis');
    el.textContent = message;
    el.classList.toggle('error', tone === 'error');
    el.classList.toggle('ok', tone === 'ok');
  }

  // Pre-render analysis: whether the whole-take rate can hold, what the
  // per-segment locks look like, and which segment changes rate the most.
  function refreshAnalysis() {
    if (!sources.primary || !sources.backup) {
      showAnalysis('Load both sources to analyze the clock.', null);
      return;
    }
    const anchors = readAnchorRows(tbody);
    try {
      validateAnchors(anchors, sources.primary.frames, sources.backup.frames);
    } catch (error) {
      showAnalysis(error.message, 'error');
      return;
    }
    const windowSettings = readWindowSettings(form.elements);
    if (anchors.length === 1) {
      const drop = anchors[0].backup - anchors[0].primary;
      showAnalysis(`Single sync point: constant offset ${drop} frames. No rate can be fitted from one pair.`, 'ok');
      return;
    }
    const global = fitGlobal(anchors);
    const piecewise = warpReport(buildWarp(anchors, sources.primary.frames, sources.backup.frames, 'piecewise'));
    const tolerance = Number.isFinite(windowSettings.tolerance) ? windowSettings.tolerance : NaN;
    const globalOk = Number.isFinite(tolerance) && tolerance >= 0 && global.maxAbsResidual <= tolerance;
    const globalLine = `Whole-take rate ${(global.slope).toFixed(7)} (${((global.slope - 1) * 100).toFixed(4)}%): ` +
      `max residual ${global.maxAbsResidual.toFixed(4)} frames vs tolerance ${Number.isFinite(tolerance) ? tolerance : '—'} ` +
      `→ ${globalOk ? 'ACCEPTABLE' : 'REJECTED'}.`;
    const change = piecewise.largestRateChange;
    const pieceLine = change
      ? `Per-segment locks fit exactly. Largest rate change crosses primary frame ${change.atPrimary} (segment ${change.fromSegment + 1}→${change.toSegment + 1}, ${change.deltaPercent.toFixed(5)}%).`
      : 'Per-segment locks fit exactly.';
    showAnalysis(`${globalLine} ${pieceLine}`, globalOk ? 'ok' : 'error');
  }

  function showResult(output) {
    const {plan, result, evidence, multi} = output;
    syncSources(plan);
    plot('rendered-wave',result,[plan.start,plan.end],'#a8d9bd');
    byId('rendered-span').textContent = `${result.frames} frames · ${result.rate} Hz · ${result.channels} ch`;
    byId('revision').textContent = `Revision ${plan.revision}`;
    const audit = evidence.outsideFramesExact ? 'Outside repair unchanged, integer frame for frame'
      : `Outside frame ${evidence.firstOutsideError} changed`;
    setStatus(`${result.frames} frames at ${result.rate} Hz · ${result.channels} channels · ${audit}`);
    const wav = URL.createObjectURL(new Blob([encodeWav(result)],{type:'audio/wav'}));
    const ledgerBlob = multi ? repairLedgerCsv(evidence) : ledgerCsv(evidence);
    const csv = URL.createObjectURL(new Blob([ledgerBlob],{type:'text/csv'}));
    objectUrls = [wav,csv];
    const links = [['download',wav],['ledger-download',csv],['listen',wav]];
    if (multi) {
      const syncCsv = URL.createObjectURL(new Blob([syncReportCsv(evidence)],{type:'text/csv'}));
      const mapCsv = URL.createObjectURL(new Blob([frameMapCsv(evidence)],{type:'text/csv'}));
      objectUrls.push(syncCsv,mapCsv);
      links.push(['sync-download',syncCsv],['framemap-download',mapCsv]);
    }
    for (const [id, url] of links) {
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
  }

  function invalidate(message) {
    const id = revision.begin();
    clearOutput();
    syncSources();
    refreshAnalysis();
    if (message) setStatus(message);
    return id;
  }

  function render() {
    const id = invalidate();
    try {
      const anchors = readAnchorRows(tbody);
      const windowSettings = readWindowSettings(form.elements);
      let output;
      if (anchors.length === 1 || windowSettings.mode === 'single') {
        if (anchors.length !== 1) throw new Error('The single sync point method needs exactly one heard pair. Remove the extra rows or choose another method.');
        const clock = makeClock(sources.primary, sources.backup, anchors[0].primary, anchors[0].backup);
        const legacySettings = {start:windowSettings.start, end:windowSettings.end, fade:windowSettings.fade};
        const plan = makePlan(clock, legacySettings, id);
        const result = mixAudio(sources.primary, sources.backup, plan);
        const evidence = inspectMix(sources.primary, result, plan);
        output = {plan, result, evidence, multi:false, revision:id, settings:{...windowSettings, anchors}};
      } else {
        const warp = buildWarp(anchors, sources.primary.frames, sources.backup.frames,
          windowSettings.mode, windowSettings.tolerance);
        const plan = makeRepairPlan(warp, windowSettings, sources.primary, sources.backup, id);
        const result = mixAudio(sources.primary, sources.backup, plan);
        const evidence = inspectRepair(sources.primary, result, plan, warpReport(warp));
        output = {plan, result, evidence, multi:true, revision:id, settings:{...windowSettings, anchors}};
      }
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
      invalidate('Source loaded. Audit the synchronization pairs and render.');
    } catch (error) {
      if (epochs[slot] === epoch) setStatus(error.message,true);
    }
  }

  async function loadPair(kind, template, label) {
    const ticket = [++epochs.primary,++epochs.backup];
    sources.primary = sources.backup = null;
    byId('primary-file').value = byId('backup-file').value = '';
    invalidate('Reading teaching sources…');
    function current() {return epochs.primary === ticket[0] && epochs.backup === ticket[1];}
    try {
      const backupName = kind === 'drift' ? 'teaching-backup-drift.wav' : 'teaching-backup.wav';
      const loaded = await Promise.all([
        (async () => openSource(await (await fetch('data/teaching-primary.wav')).arrayBuffer(),'teaching-primary.wav'))(),
        (async () => openSource(await (await fetch(`data/${backupName}`)).arrayBuffer(),backupName))(),
      ]);
      if (!current()) return;
      [sources.primary,sources.backup] = loaded;
      fillSettings(template);
      invalidate(`${label} loaded. Check the clock analysis, confirm the method, then render.`);
    } catch (error) {
      if (current()) setStatus(error.message,true);
    }
  }

  byId('add-anchor').addEventListener('click',() => addAnchorRow());
  for (const name of ['primary','backup']) {
    byId(`${name}-file`).addEventListener('change',event => importFile(name,event.target.files[0]));
  }
  byId('demo').addEventListener('click',() => loadPair('legacy', teachingTemplate, 'Teaching pair'));
  byId('drift-demo').addEventListener('click',() => loadPair('drift', driftTemplate, 'Drifting-clock practice'));
  form.addEventListener('input',() => {
    invalidate('Settings changed. Re-audit the anchors and render again.');
  });
  form.addEventListener('change',() => {
    invalidate('Method or settings changed. Re-audit the anchors and render again.');
  });
  form.addEventListener('submit',event => { event.preventDefault(); render(); });
  byId('save').addEventListener('click',() => {
    try {
      const active = revision.output();
      if (!active) throw new Error('Render a valid repair before saving.');
      if (active.multi) {
        saveRepairOrder(localStorage, sources.primary, sources.backup, active.settings, active.result);
      } else {
        const legacy = {primaryAnchor:active.settings.anchors[0].primary,
          backupAnchor:active.settings.anchors[0].backup,
          start:active.settings.start, end:active.settings.end, fade:active.settings.fade};
        saveOrder(localStorage, sources.primary, sources.backup, legacy, active.result);
      }
      setStatus(`Saved revision ${active.revision} with both source checksums and the full anchor table.`);
    } catch (error) {setStatus(error.message,true);}
  });
  byId('reopen').addEventListener('click',() => {
    try {
      const reopened = reopenRepairOrder(localStorage, sources.primary, sources.backup);
      if (reopened.version === 1) {
        const settings = reopenOrder(localStorage, sources.primary, sources.backup);
        fillSettings({anchors:[{primary:settings.primaryAnchor, backup:settings.backupAnchor}],
          tolerance:2, start:settings.start, end:settings.end, fade:settings.fade, mode:'single'});
      } else {
        fillSettings(reopened.settings);
      }
      invalidate('Saved order reopened. Re-audit the anchors, then render to confirm.');
    } catch (error) {setStatus(error.message,true);}
  });
  fillAnchors(teachingTemplate.anchors);
  clearOutput();
  refreshAnalysis();
}

if (typeof document !== 'undefined') startPage();
