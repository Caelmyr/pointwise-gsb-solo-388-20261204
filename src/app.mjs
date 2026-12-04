import {decodeBase64, encodeBase64, encodeWav, openSource} from './wav.mjs';
import {makeClock} from './clock.mjs';
import {makePlan} from './plan.mjs';
import {mixAudio} from './mix.mjs';
import {inspectMix, ledgerCsv} from './evidence.mjs';
import {findPatches} from './search.mjs';
import {createRevision, reopenApproved, reopenOrder, saveApproved, saveOrder} from './revisions.mjs';

export const settingsFields = ['primaryAnchor', 'backupAnchor', 'start', 'end', 'fade'];
export const searchFields = ['badStart', 'badEnd', 'startMin', 'startMax', 'endMin', 'endMax'];

export function readFrameSettings(elements) {
  return Object.fromEntries(settingsFields.map(name => [name, elements.namedItem(name).valueAsNumber]));
}

export function readSearchSettings(elements) {
  return Object.fromEntries(searchFields.map(name => [name, elements.namedItem(name).valueAsNumber]));
}

export function ledgerText(row) {
  return [row.source, `[${row.from}, ${row.to})`, row.backupFrom === null ? '—' : `[${row.backupFrom}, ${row.backupTo})`];
}

export function seamText(reading) {
  if (!reading || reading.from === null) return 'no jump';
  return `Δ${reading.max} at frame ${reading.from}→${reading.to}, ${reading.channel === 0 ? 'left' : 'right'} channel`;
}

export function readingSummary(readings) {
  return {
    left:seamText(readings.left),
    right:seamText(readings.right),
    worst:`${readings.worst.seam} seam · ${seamText(readings.worst)}`,
  };
}

function startPage() {
  const byId = id => document.getElementById(id);
  const form = byId('settings');
  const searchForm = byId('search-settings');
  const sources = {primary:null, backup:null};
  const epochs = {primary:0, backup:0};
  const revision = createRevision();
  const manualTemplate = {primaryAnchor:2400, backupAnchor:2528, start:4980, end:7680, fade:128};
  const searchTemplate = {badStart:5120, badEnd:7488, startMin:4920, startMax:4992,
    endMin:7616, endMax:7730};
  const state = {generation:0, drafts:[], selected:null, approved:null};
  const auditions = new Map();
  let objectUrls = [];

  function setStatus(message, error = false) {
    byId('status').textContent = message;
    byId('status').classList.toggle('error', error);
  }

  function fillForm(values) {
    for (const name of settingsFields) {
      const el = form.elements.namedItem(name);
      if (el && values[name] !== undefined) el.value = values[name];
    }
    for (const name of searchFields) {
      const el = searchForm.elements.namedItem(name);
      if (el && values[name] !== undefined) el.value = values[name];
    }
  }

  function searchQuery() {
    return {...readSearchSettings(searchForm.elements),
      primaryAnchor:form.elements.namedItem('primaryAnchor').valueAsNumber,
      backupAnchor:form.elements.namedItem('backupAnchor').valueAsNumber,
      fade:form.elements.namedItem('fade').valueAsNumber};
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

  function syncSources(regions = [null,null]) {
    for (const [i, key] of ['primary','backup'].entries()) {
      const value = sources[key];
      byId(`${key}-source`).textContent = value ? `${value.name} · SHA ${value.sha256.slice(0,12)}` : 'Choose a WAV file.';
      byId(`${key}-span`).textContent = value ? `${value.frames} frames · ${value.rate} Hz · ${value.channels} ch` : '';
      plot(`${key}-wave`,value,regions[i],key === 'primary' ? '#a8d9bd' : '#efbd81');
    }
    const missing = !sources.primary || !sources.backup;
    byId('render').disabled = missing;
    byId('search').disabled = missing;
    byId('reopen').disabled = missing;
    byId('reopen-approved').disabled = missing;
  }

  function releaseUrls() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
  }

  function clearAuditions() {
    for (const audio of auditions.values()) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    auditions.clear();
  }

  function resetOutput() {
    releaseUrls();
    clearAuditions();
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
    byId('approve').disabled = true;
    byId('revision').textContent = '';
    byId('rendered-span').textContent = '';
    byId('jump-summary').textContent = '';
    byId('drafts').replaceChildren();
    byId('drafts').hidden = true;
    byId('draft-note').textContent = '';
    plot('rendered-wave',null,null,'#a8d9bd');
    state.drafts = [];
    state.selected = null;
    state.approved = null;
  }

  function invalidate(message) {
    state.generation = revision.begin();
    resetOutput();
    syncSources();
    if (message) setStatus(message);
    return state.generation;
  }

  function prepareDraft(draft, clock, fade, generation) {
    const plan = makePlan(clock,{start:draft.start, end:draft.end, fade},generation);
    const result = mixAudio(sources.primary, sources.backup, plan);
    const evidence = inspectMix(sources.primary, result, plan);
    const wav = encodeWav(result);
    const url = URL.createObjectURL(new Blob([wav],{type:'audio/wav'}));
    objectUrls.push(url);
    return {kind:draft.kind, label:draft.label, start:draft.start, end:draft.end,
      healthyFrames:draft.healthyFrames, readings:draft.readings, plan, result, evidence,
      wav, wavBase64:encodeBase64(wav), url, summary:readingSummary(draft.readings)};
  }

  function renderDrafts(search, generation) {
    const cards = byId('drafts');
    cards.replaceChildren();
    cards.hidden = false;
    state.drafts = search.drafts.map(draft => prepareDraft(draft, search.clock, search.fade, generation));
    byId('draft-note').textContent = search.identical
      ? 'Both priorities choose the same window, so only one valid draft is shown.'
      : 'Both drafts share the seam shape. Audition or download either one, then select and approve it.';
    for (const draft of state.drafts) addDraftCard(draft);
  }

  function addDraftCard(draft) {
    const card = document.createElement('article');
    card.className = 'draft';
    card.dataset.kind = draft.kind;
    const head = document.createElement('div');
    head.className = 'headline';
    const title = document.createElement('h3');
    title.textContent = draft.label;
    head.append(title);
    const frames = document.createElement('p');
    frames.className = 'draft-frames';
    frames.textContent = `Window [${draft.start}, ${draft.end}) · ${draft.healthyFrames} frames outside the drop`;
    const readings = document.createElement('p');
    readings.className = 'read';
    readings.textContent = `Worst jump ${draft.summary.worst} · left ${draft.summary.left} · right ${draft.summary.right}`;
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.src = draft.url;
    audio.setAttribute('aria-label', `Audition ${draft.label}`);
    auditions.set(draft.kind, audio);
    const select = document.createElement('button');
    select.type = 'button';
    select.dataset.select = draft.kind;
    select.textContent = `Use ${draft.label}`;
    select.addEventListener('click', () => chooseDraft(draft.kind));
    const link = document.createElement('a');
    link.href = draft.url;
    link.download = `splice-${draft.kind}.wav`;
    link.textContent = 'Download WAV';
    const actions = document.createElement('div');
    actions.className = 'secondary';
    actions.append(audio, link, select);
    card.append(head, frames, readings, actions);
    byId('drafts').append(card);
  }

  function chooseDraft(kind) {
    const draft = state.drafts.find(item => item.kind === kind);
    if (!draft || state.generation !== revision.number()) {
      setStatus('That draft belongs to an older search. Search again before approving it.', true);
      return;
    }
    state.selected = kind;
    state.approved = null;
    for (const item of state.drafts) {
      const card = byId('drafts').querySelector(`[data-kind="${item.kind}"]`);
      card?.classList.toggle('selected', item.kind === kind);
      card?.classList.remove('approved');
      const button = card?.querySelector('[data-select]');
      if (button) button.textContent = item.kind === kind ? 'Selected' : `Use ${item.label}`;
    }
    for (const [other, audio] of auditions) if (other !== kind) audio.pause();
    showChosen(draft);
    setStatus(`${draft.label} selected · window [${draft.start}, ${draft.end}) · worst seam jump ${draft.readings.worst.max}`);
  }

  function showChosen(draft) {
    const {plan, result, evidence} = draft;
    byId('revision').textContent = `Revision ${plan.revision} · ${draft.label}`;
    byId('rendered-span').textContent = `${result.frames} frames · ${result.rate} Hz · ${result.channels} ch`;
    byId('jump-summary').textContent =
      `Window [${draft.start}, ${draft.end}) · ${draft.healthyFrames} outside frames · ` +
      `left seam ${draft.summary.left} · right seam ${draft.summary.right}`;
    plot('rendered-wave',result,[plan.start,plan.end],'#a8d9bd');
    const wav = URL.createObjectURL(new Blob([draft.wav],{type:'audio/wav'}));
    const csv = URL.createObjectURL(new Blob([ledgerCsv(evidence)],{type:'text/csv'}));
    objectUrls.push(wav,csv);
    for (const [id, url] of [['download',wav],['ledger-download',csv],['listen',wav]]) {
      const el = byId(id);
      el[id === 'listen' ? 'src' : 'href'] = url;
      el.hidden = false;
    }
    showLedger(evidence);
    byId('save').disabled = true;
    byId('approve').disabled = false;
  }

  function showLedger(evidence) {
    const table = byId('ledger');
    table.tBodies[0].replaceChildren();
    for (const row of evidence.rows) {
      const tr = table.tBodies[0].insertRow();
      for (const text of ledgerText(row)) tr.insertCell().textContent = text;
    }
    table.hidden = false;
  }

  function showManual(plan, result, evidence, generation) {
    if (!revision.publish(generation, {revision:generation})) return false;
    byId('revision').textContent = `Revision ${plan.revision}`;
    byId('rendered-span').textContent = `${result.frames} frames · ${result.rate} Hz · ${result.channels} ch`;
    setStatus(`${result.frames} frames at ${result.rate} Hz · ${result.channels} channels · ${evidence.outsideFramesExact ? 'Outside repair unchanged' : `Outside frame ${evidence.firstOutsideError} changed`}`);
    plot('rendered-wave',result,[plan.start,plan.end],'#a8d9bd');
    const wav = URL.createObjectURL(new Blob([encodeWav(result)],{type:'audio/wav'}));
    const csv = URL.createObjectURL(new Blob([ledgerCsv(evidence)],{type:'text/csv'}));
    objectUrls.push(wav,csv);
    for (const [id, url] of [['download',wav],['ledger-download',csv],['listen',wav]]) {
      const el = byId(id);
      el[id === 'listen' ? 'src' : 'href'] = url;
      el.hidden = false;
    }
    showLedger(evidence);
    byId('save').disabled = false;
    byId('approve').disabled = true;
    return true;
  }

  function searchDrafts() {
    const generation = invalidate();
    try {
      const search = findPatches(sources.primary, sources.backup, searchQuery());
      renderDrafts(search, generation);
      setStatus(`${search.candidateCount} windows keep every dropped frame wholly on the backup. ` +
        (search.identical ? 'One valid draft shown.' : 'Two drafts shown; select and approve one.'));
    } catch (error) { setStatus(error.message, true); }
  }

  function renderManual() {
    const generation = invalidate();
    try {
      const settings = readFrameSettings(form.elements);
      const clock = makeClock(sources.primary,sources.backup,settings.primaryAnchor,settings.backupAnchor);
      const plan = makePlan(clock,settings,generation);
      const result = mixAudio(sources.primary,sources.backup,plan);
      const evidence = inspectMix(sources.primary,result,plan);
      showManual(plan, result, evidence, generation);
    } catch (error) { setStatus(error.message,true); }
  }

  function approveSelected() {
    const draft = state.drafts.find(item => item.kind === state.selected);
    if (!draft || state.generation !== revision.number()) {
      setStatus('Select a current draft before approving it.', true);
      return;
    }
    try {
      const settings = readFrameSettings(form.elements);
      saveApproved(localStorage, sources.primary, sources.backup, {
        draft:draft.kind, label:draft.label, settings,
        plan:{...draft.plan}, readings:JSON.parse(JSON.stringify(draft.readings)),
        revision:draft.plan.revision, wavBase64:draft.wavBase64,
      });
      state.approved = draft.kind;
      for (const item of state.drafts) {
        const card = byId('drafts').querySelector(`[data-kind="${item.kind}"]`);
        card?.classList.toggle('approved', item.kind === draft.kind);
      }
      byId('save').disabled = true;
      setStatus(`Approved and saved ${draft.label} · window [${draft.start}, ${draft.end}) · worst seam jump ${draft.readings.worst.max}`);
    } catch (error) { setStatus(error.message,true); }
  }

  function reopenApprovedDraft() {
    const generation = invalidate();
    try {
      const approved = reopenApproved(localStorage, sources.primary, sources.backup);
      const audio = decodeBase64(approved.wavBase64);
      const plan = approved.plan;
      byId('revision').textContent = `Revision ${approved.revision} · approved ${approved.draft}`;
      byId('rendered-span').textContent = `${audio.frames} frames · ${audio.rate} Hz · ${audio.channels} ch`;
      const left = seamText(approved.readings.left);
      const right = seamText(approved.readings.right);
      byId('jump-summary').textContent =
        `Saved window [${plan.start}, ${plan.end}) · left seam ${left} · right seam ${right}`;
      plot('rendered-wave',audio,[plan.start,plan.end],'#a8d9bd');
      const url = URL.createObjectURL(new Blob([encodeWav(audio)],{type:'audio/wav'}));
      objectUrls.push(url);
      for (const [id, target] of [['download','href'],['listen','src']]) {
        const el = byId(id);
        el[target] = url;
        el.hidden = false;
      }
      byId('ledger-download').hidden = true;
      byId('ledger-download').removeAttribute('href');
      byId('ledger').hidden = true;
      byId('ledger').tBodies[0].replaceChildren();
      byId('save').disabled = true;
      byId('approve').disabled = true;
      fillForm({...approved.settings});
      setStatus(`Reopened approved ${approved.draft} with its saved WAV, frame window and both seam readings.`);
    } catch (error) { setStatus(error.message,true); }
    return generation;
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
      invalidate('Source loaded. Search the drop or render a manual repair.');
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
      fillForm({...manualTemplate, ...searchTemplate});
      invalidate('Teaching pair loaded. Search the drop or render the prefilled manual repair.');
    } catch (error) {
      if (current()) setStatus(error.message,true);
    }
  }

  for (const name of ['primary','backup']) {
    byId(`${name}-file`).addEventListener('change',event => importFile(name,event.target.files[0]));
  }
  byId('demo').addEventListener('click',openTeaching);
  form.addEventListener('input', () => invalidate('Frame settings changed. Render a new revision.'));
  searchForm.addEventListener('input', () => invalidate('Search range changed. Search again.'));
  form.addEventListener('submit',event => { event.preventDefault(); renderManual(); });
  searchForm.addEventListener('submit',event => { event.preventDefault(); searchDrafts(); });
  byId('approve').addEventListener('click',approveSelected);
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
      renderManual();
    } catch (error) {setStatus(error.message,true);}
  });
  byId('reopen-approved').addEventListener('click',reopenApprovedDraft);
  resetOutput();
  syncSources();
}

if (typeof document !== 'undefined') startPage();
