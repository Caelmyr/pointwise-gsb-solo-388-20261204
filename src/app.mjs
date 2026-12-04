import {encodeWav, openSource} from './wav.mjs';
import {makeClock} from './clock.mjs';
import {makePlan} from './plan.mjs';
import {mixAudio} from './mix.mjs';
import {inspectMix, ledgerCsv} from './evidence.mjs';
import {createRevision, reopenOrder, saveOrder} from './revisions.mjs';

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
  clearOutput();
}

if (typeof document !== 'undefined') startPage();
