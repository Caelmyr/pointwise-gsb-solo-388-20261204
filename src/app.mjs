import {encodeWav, openSource} from './wav.mjs';
import {makeClock} from './clock.mjs';
import {makePlan} from './plan.mjs';
import {mixAudio} from './mix.mjs';
import {inspectMix, ledgerCsv} from './evidence.mjs';
import {analyzeWindow, decideWiring} from './wiring.mjs';
import {createRevision, reopenOrder, saveOrder, verifySavedOrder} from './revisions.mjs';

const fields = ['primaryAnchor', 'backupAnchor', 'start', 'end', 'fade',
  'window1From', 'window1To', 'window2From', 'window2To', 'switchFrame'];
const template = {primaryAnchor: 2400, backupAnchor: 2528, start: 4980, end: 7680, fade: 128,
  window1From: 4200, window1To: 4700, window2From: 7900, window2To: 8400, switchFrame: NaN};

export function readFrameSettings(elements) {
  const settings = Object.fromEntries(fields.map(name => [name, elements.namedItem(name).valueAsNumber]));
  const checked = elements.namedItem('mode') ? [...elements.namedItem('mode')].find(radio => radio.checked) : null;
  settings.mode = checked ? checked.value : 'fixed';
  return settings;
}

export function ledgerText(row) {
  return [row.source, `[${row.from}, ${row.to})`, row.backupFrom === null ? '—' : `[${row.backupFrom}, ${row.backupTo})`, row.wiring];
}

export function windowsFromSettings(settings) {
  return [
    {from: settings.window1From, to: settings.window1To},
    {from: settings.window2From, to: settings.window2To},
  ];
}

export function runWiringCheck(primary, backup, clock, settings) {
  const windows = windowsFromSettings(settings);
  const reports = windows.map(window => analyzeWindow(primary, backup, clock, window.from, window.to));
  const decision = decideWiring(reports, settings.mode, settings.switchFrame,
    {start: settings.start, end: settings.end});
  return {reports, decision};
}

function startPage() {
  const byId = id => document.getElementById(id);
  const form = byId('settings');
  const sources = {primary: null, backup: null};
  const epochs = {primary: 0, backup: 0};
  const revision = createRevision();
  let objectUrls = [];

  function setStatus(message, error = false) {
    byId('status').textContent = message;
    byId('status').classList.toggle('error', error);
  }

  function dataFromForm() {
    return readFrameSettings(form.elements);
  }

  function fillForm(values) {
    for (const name of fields) form.elements.namedItem(name).value = Number.isNaN(values[name]) ? '' : values[name] ?? '';
    const mode = values.mode ?? 'fixed';
    const radios = [...form.elements.namedItem('mode')];
    for (const radio of radios) radio.checked = radio.value === mode;
    byId('switch-row').hidden = mode !== 'segmented';
  }

  function plot(id, audio, region, color) {
    const canvas = byId(id);
    const ctx = canvas.getContext('2d');
    const {width, height} = canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#304640';
    ctx.fillRect(0, height / 2, width, 1);
    if (!audio) return;
    if (region) {
      ctx.fillStyle = '#315346';
      ctx.fillRect(region[0] * width / audio.frames, 0, (region[1] - region[0]) * width / audio.frames, height);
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
          low = Math.min(low, value);
          high = Math.max(high, value);
        }
      }
      ctx.moveTo(x, height * (0.5 - high / 68000));
      ctx.lineTo(x, height * (0.5 - low / 68000));
    }
    ctx.stroke();
  }

  function syncSources(plan = null) {
    const ranges = plan ? [[plan.start, plan.end], [plan.backupStart, plan.backupEnd]] : [null, null];
    for (const [i, key] of ['primary', 'backup'].entries()) {
      const value = sources[key];
      byId(`${key}-source`).textContent = value ? `${value.name} · SHA ${value.sha256.slice(0, 12)}` : 'Choose a WAV file.';
      byId(`${key}-span`).textContent = value ? `${value.frames} frames · ${value.rate} Hz · ${value.channels} ch` : '';
      plot(`${key}-wave`, value, ranges[i], key === 'primary' ? '#a8d9bd' : '#efbd81');
    }
    byId('render').disabled = !sources.primary || !sources.backup;
    byId('reopen').disabled = byId('render').disabled;
  }

  function clearReport() {
    byId('wiring-report').hidden = true;
    byId('wiring-report').tBodies[0].replaceChildren();
    byId('wiring-summary').textContent = '';
  }

  function clearOutput() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
    for (const id of ['download', 'ledger-download']) {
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
    plot('rendered-wave', null, null, '#a8d9bd');
    clearReport();
  }

  function signed(value) {
    return value === null ? 'n/a' : (value >= 0 ? '+' : '') + value.toFixed(4);
  }

  function showWiring(reports, decision, savedOrder = null) {
    const table = byId('wiring-report');
    const body = table.tBodies[0];
    body.replaceChildren();
    for (const [index, report] of reports.entries()) {
      for (const [rank, row] of report.rows.entries()) {
        const tr = body.insertRow();
        if (rank === 0) {
          const cell = tr.insertCell();
          cell.textContent = `W${index + 1} [${report.from}, ${report.to}) · ${report.status}`;
          cell.rowSpan = report.rows.length;
        }
        tr.insertCell().textContent = rank === 0 ? 'best' : rank === 1 ? 'runner-up' : `#${rank + 1}`;
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = row.label;
        for (const value of row.correlations) tr.insertCell().textContent = signed(value);
        tr.insertCell().textContent = signed(row.score);
      }
    }
    table.hidden = false;
    const lines = [];
    for (const [index, report] of reports.entries()) {
      if (report.decisive) {
        lines.push(`W${index + 1} [${report.from}, ${report.to}) best ${report.best.id} ${report.best.label} (mean ${signed(report.best.score)}, runner-up ${report.second.id} gap ${signed(report.margin)})`);
      } else {
        lines.push(`W${index + 1} [${report.from}, ${report.to}) ${report.status}: ${report.reason}`);
      }
    }
    if (decision) {
      lines.push(decision.mode === 'fixed'
        ? `Fixed order rendered with ${decision.wiringId}.`
        : `Segmented order: ${decision.earlyWiringId} before primary frame ${decision.switchFrame}, ${decision.lateWiringId} from that frame onward.`);
    }
    if (savedOrder) lines.push(`Saved evidence re-verified against the same source checksums (revision ${savedOrder.savedRevision}).`);
    byId('wiring-summary').textContent = lines.join('  ·  ');
  }

  function showResult(output, savedOrder = null) {
    const {plan, result, evidence, reports, decision} = output;
    syncSources(plan);
    plot('rendered-wave', result, [plan.start, plan.end], '#a8d9bd');
    byId('rendered-span').textContent = `${result.frames} frames · ${result.rate} Hz · ${result.channels} ch`;
    byId('revision').textContent = `Revision ${plan.revision}`;
    const checks = [
      evidence.outsideFramesExact ? 'Outside repair unchanged' : `Outside frame ${evidence.firstOutsideError} changed`,
      evidence.wiringExact ? 'Every rendered frame matches the documented wiring' : `Wiring mismatch first seen at frame ${evidence.firstWiringError}`,
    ];
    setStatus(`${result.frames} frames at ${result.rate} Hz · ${result.channels} channels · ${checks.join(' · ')}`);
    showWiring(reports, decision, savedOrder);
    const wav = URL.createObjectURL(new Blob([encodeWav(result)], {type: 'audio/wav'}));
    const csv = URL.createObjectURL(new Blob([ledgerCsv(evidence)], {type: 'text/csv'}));
    objectUrls = [wav, csv];
    for (const [id, url] of [['download', wav], ['ledger-download', csv], ['listen', wav]]) {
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

  function invalidate(message) {
    const id = revision.begin();
    clearOutput();
    syncSources();
    if (message) setStatus(message);
    return id;
  }

  function renderWith(savedOrder = null) {
    const id = invalidate();
    try {
      const settings = dataFromForm();
      const clock = makeClock(sources.primary, sources.backup, settings.primaryAnchor, settings.backupAnchor);
      const {reports, decision} = runWiringCheck(sources.primary, sources.backup, clock, settings);
      if (savedOrder) verifySavedOrder(savedOrder, reports, decision);
      const plan = makePlan(clock, {...settings, windows: windowsFromSettings(settings), decision}, id);
      const result = mixAudio(sources.primary, sources.backup, plan);
      const evidence = inspectMix(sources.primary, sources.backup, result, plan);
      const output = {plan, result, evidence, reports, decision, revision: id, settings};
      if (revision.publish(id, output)) showResult(output, savedOrder);
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  function render() {
    renderWith(null);
  }

  async function importFile(slot, file) {
    const epoch = ++epochs[slot];
    sources[slot] = null;
    invalidate('Reading source…');
    if (!file) { setStatus('Choose a WAV file.'); return; }
    try {
      const parsed = await openSource(await file.arrayBuffer(), file.name);
      if (epochs[slot] !== epoch) return;
      sources[slot] = parsed;
      invalidate('Source loaded. Set the frame range and render.');
    } catch (error) {
      if (epochs[slot] === epoch) setStatus(error.message, true);
    }
  }

  async function openTeaching() {
    const ticket = [++epochs.primary, ++epochs.backup];
    sources.primary = sources.backup = null;
    byId('primary-file').value = byId('backup-file').value = '';
    invalidate('Reading teaching sources…');
    function current() { return epochs.primary === ticket[0] && epochs.backup === ticket[1]; }
    try {
      const loaded = await Promise.all(['primary', 'backup'].map(async name => {
        const filename = `teaching-${name}.wav`;
        const response = await fetch(`data/${filename}`);
        if (!response.ok) throw new Error(`${filename} could not be loaded.`);
        return openSource(await response.arrayBuffer(), filename);
      }));
      if (!current()) return;
      [sources.primary, sources.backup] = loaded;
      fillForm(template);
      invalidate('Teaching pair loaded. Render the documented repair or adjust the frame settings.');
    } catch (error) {
      if (current()) setStatus(error.message, true);
    }
  }

  for (const name of ['primary', 'backup']) {
    byId(`${name}-file`).addEventListener('change', event => importFile(name, event.target.files[0]));
  }
  byId('demo').addEventListener('click', openTeaching);
  form.addEventListener('input', () => invalidate('Frame settings changed. Render a new revision.'));
  for (const radio of form.elements.namedItem('mode')) {
    radio.addEventListener('change', event => {
      byId('switch-row').hidden = event.target.value !== 'segmented';
      invalidate('Wiring mode changed. Render a new revision.');
    });
  }
  form.addEventListener('submit', event => { event.preventDefault(); render(); });
  byId('save').addEventListener('click', () => {
    try {
      const active = revision.output();
      saveOrder(localStorage, sources.primary, sources.backup, active?.settings, active?.result,
        active?.reports, active?.decision);
      setStatus(`Saved revision ${active.revision} with both source checksums, both window reports and the applied wiring.`);
    } catch (error) { setStatus(error.message, true); }
  });
  byId('reopen').addEventListener('click', () => {
    try {
      const settings = reopenOrder(localStorage, sources.primary, sources.backup);
      const {savedOrder, ...formValues} = settings;
      fillForm(formValues);
      renderWith(savedOrder);
    } catch (error) { setStatus(error.message, true); }
  });
  clearOutput();
}

if (typeof document !== 'undefined') startPage();
