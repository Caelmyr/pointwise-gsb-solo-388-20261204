// Browser controller for the SpliceMark public-broadcast repair desk.
//
// It drives the framework-agnostic engine in src/policy.mjs,
// src/ensemble.mjs and src/router.mjs:
//   * four source slots (primary, Backup 1, Backup 2, unnamed room tone),
//   * each backup keeps its own sync anchor pair / clock,
//   * authorization bans are editable primary-frame intervals per source,
//   * "Route & render" builds the current compliant seam plan under the
//     current policy and clocks, mixes it and frame-verifies the result,
//   * the seam ledger doubles as an audition list (click a row to seek),
//   * every output ships with WAV + seam plan JSON + ledger CSV + report JSON.
//
// A small global API is exposed as window.SpliceMark for scripted review.

import {encodeWav, openSource} from './wav.mjs';
import {makeEnsemble, ledgerCsvEnsemble} from './ensemble.mjs';
import {renderRouted} from './router.mjs';
import {makePolicy, policyToJSON, SOURCE_LABELS, SOURCE_LABELS_ZH} from './policy.mjs';
import {BROADCAST_SCENARIO} from './scenario.mjs';
import {createRevision} from './revisions.mjs';

const BC_FIELDS = {
  b1Primary: 'bc-b1-panchor',
  b1Anchor: 'bc-b1-anchor',
  b2Primary: 'bc-b2-panchor',
  b2Anchor: 'bc-b2-anchor',
  roomOffset: 'bc-room-offset',
  start: 'bc-start',
  end: 'bc-end',
  fade: 'bc-fade',
  outFade: 'bc-outfade',
};

const SOURCE_SLOTS = [
  {id: 'primary', file: 'bc-primary-file', read: 'bc-primary-source', span: 'bc-primary-span', canvas: 'bc-wave-primary', zh: '主轨'},
  {id: 'backup1', file: 'bc-b1-file', read: 'bc-b1-source', span: 'bc-b1-span', canvas: 'bc-wave-b1', zh: '备机一'},
  {id: 'backup2', file: 'bc-b2-file', read: 'bc-b2-source', span: 'bc-b2-span', canvas: 'bc-wave-b2', zh: '备机二'},
  {id: 'room', file: 'bc-room-file', read: 'bc-room-source', span: 'bc-room-span', canvas: 'bc-wave-room', zh: '室内声'},
];

function startBroadcastPage() {
  const byId = id => document.getElementById(id);
  const statusEl = byId('bc-status');
  const badgeEl = byId('bc-verify-badge');
  const reportEl = byId('bc-report');
  const tableBody = byId('bc-ledger-body');
  const audio = byId('bc-listen');
  const revision = createRevision();

  const sources = {primary: null, backup1: null, backup2: null, room: null};
  let objectUrls = [];
  let lastOutput = null;
  let lastEnsemble = null;
  let lastPolicy = null;
  let renderEpoch = 0;

  function setStatus(message, error = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', error);
  }

  function revokeOutputs() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
    for (const id of ['bc-wav', 'bc-plan', 'bc-csv', 'bc-verify']) {
      const el = byId(id);
      el.hidden = true;
      el.removeAttribute('href');
    }
    audio.pause();
    audio.hidden = true;
    audio.removeAttribute('src');
    audio.load();
    tableBody.replaceChildren();
    byId('bc-ledger').hidden = true;
    badgeEl.hidden = true;
    reportEl.textContent = '';
    lastOutput = null;
    lastEnsemble = null;
    lastPolicy = null;
  }

  function invalidate(message) {
    revision.begin();
    renderEpoch++;
    revokeOutputs();
    if (message) setStatus(message);
  }

  // ---------------------------------------------------------------- plots

  function plotWave(id, audioData, banRanges = [], repair = null) {
    const canvas = byId(id);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const {width, height} = canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#304640';
    ctx.fillRect(0, height / 2, width, 1);
    if (!audioData) return;
    const xOf = frame => frame * width / audioData.frames;
    if (repair) {
      ctx.fillStyle = 'rgba(49,83,70,0.55)';
      ctx.fillRect(xOf(repair.start), 0, xOf(repair.end) - xOf(repair.start), height);
    }
    for (const ban of banRanges) {
      ctx.fillStyle = 'rgba(214,120,92,0.30)';
      ctx.fillRect(xOf(ban.from), 0, xOf(ban.to) - xOf(ban.from), height);
      ctx.strokeStyle = 'rgba(241,194,131,0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xOf(ban.from), 0);
      ctx.lineTo(xOf(ban.from), height);
      ctx.stroke();
    }
    const color = id.includes('primary') ? '#a8d9bd' : id.includes('room') ? '#9fb6d8' : '#efbd81';
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      const start = Math.floor(x * audioData.frames / width);
      const end = Math.max(start + 1, Math.floor((x + 1) * audioData.frames / width));
      let low = 0;
      let high = 0;
      for (let frame = start; frame < end; frame++) {
        for (let ch = 0; ch < audioData.channels; ch++) {
          const value = audioData.samples[frame * audioData.channels + ch];
          low = Math.min(low, value);
          high = Math.max(high, value);
        }
      }
      ctx.moveTo(x, height * (0.5 - high / 68000));
      ctx.lineTo(x, height * (0.5 - low / 68000));
    }
    ctx.stroke();
  }

  function refreshPlots(policy = null, plan = null) {
    const bansFor = id => policy ? policy.bans.filter(b => b.source === id) : [];
    const repair = plan ? {start: plan.start, end: plan.end} : null;
    for (const slot of SOURCE_SLOTS) {
      plotWave(slot.canvas, sources[slot.id], bansFor(slot.id), slot.id === 'primary' ? repair : null);
    }
  }

  // ---------------------------------------------------------------- ban rows

  function banRowElement(ban = {source: 'backup1', from: 5120, to: 5600, reason: ''}) {
    const row = document.createElement('div');
    row.className = 'ban-row';
    row.dataset.banId = ban.id ?? '';
    const source = document.createElement('select');
    source.className = 'bc-ban-source';
    source.setAttribute('aria-label', 'Authorized source to ban');
    for (const id of ['backup1', 'backup2', 'room', 'primary']) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = `${SOURCE_LABELS[id]} · ${SOURCE_LABELS_ZH[id]}`;
      source.appendChild(option);
    }
    source.value = ban.source ?? 'backup1';
    const from = document.createElement('input');
    from.type = 'number';
    from.min = '0';
    from.step = '1';
    from.className = 'bc-ban-from';
    from.value = ban.from ?? 5120;
    from.setAttribute('aria-label', 'Ban start primary frame');
    const to = document.createElement('input');
    to.type = 'number';
    to.min = '1';
    to.step = '1';
    to.className = 'bc-ban-to';
    to.value = ban.to ?? 5600;
    to.setAttribute('aria-label', 'Ban end primary frame exclusive');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ban-remove';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove this ban range');
    row.append(source, from, to, remove);
    row.querySelectorAll('input,select').forEach(el => el.addEventListener('input', () => invalidate('Authorization range changed — render a new verified revision.')));
    remove.addEventListener('click', () => {
      row.remove();
      invalidate('Ban range removed — render a new verified revision.');
    });
    return row;
  }

  function addBan(ban) {
    byId('bc-ban-rows').appendChild(banRowElement(ban));
  }

  function readBans(primaryFrames) {
    const bans = [];
    for (const row of byId('bc-ban-rows').querySelectorAll('.ban-row')) {
      const source = row.querySelector('.bc-ban-source').value;
      const from = row.querySelector('.bc-ban-from').valueAsNumber;
      const to = row.querySelector('.bc-ban-to').valueAsNumber;
      bans.push({source, from, to});
    }
    return makePolicy(bans, primaryFrames ? {primaryFrames} : {});
  }

  // ---------------------------------------------------------------- sources

  function updateSourceRead(slot) {
    const value = sources[slot.id];
    byId(slot.read).textContent = value
      ? `${value.name} · SHA ${value.sha256.slice(0, 12)}`
      : 'Choose a WAV file.';
    byId(slot.span).textContent = value
      ? `${value.frames} frames · ${value.rate} Hz · ${value.channels} ch`
      : '';
    plotWave(slot.canvas, value);
  }

  async function importFile(slotId, file) {
    const slot = SOURCE_SLOTS.find(s => s.id === slotId);
    if (!file) return;
    invalidate(`Reading ${file.name}…`);
    try {
      const parsed = await openSource(await file.arrayBuffer(), file.name);
      sources[slotId] = parsed;
      updateSourceRead(slot);
      setStatus(`${SOURCE_LABELS[slotId]} loaded. Set the clock and render.`);
      refreshPlots();
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  async function loadScenario() {
    const button = byId('bc-load-scenario');
    button.disabled = true;
    invalidate('Loading the four built-in teaching assets…');
    try {
      const files = await Promise.all(Object.entries(BROADCAST_SCENARIO.files).map(async ([id, filename]) => {
        const response = await fetch(`data/${filename}`);
        if (!response.ok) throw new Error(`${filename} could not be loaded.`);
        const parsed = await openSource(await response.arrayBuffer(), filename);
        return [id, parsed];
      }));
      for (const [id, parsed] of files) sources[id] = parsed;
      for (const slot of SOURCE_SLOTS) updateSourceRead(slot);
      byId(BC_FIELDS.b1Primary).value = BROADCAST_SCENARIO.anchors.backup1.primaryAnchor;
      byId(BC_FIELDS.b1Anchor).value = BROADCAST_SCENARIO.anchors.backup1.sourceAnchor;
      byId(BC_FIELDS.b2Primary).value = BROADCAST_SCENARIO.anchors.backup2.primaryAnchor;
      byId(BC_FIELDS.b2Anchor).value = BROADCAST_SCENARIO.anchors.backup2.sourceAnchor;
      byId(BC_FIELDS.roomOffset).value = BROADCAST_SCENARIO.anchors.room.offset;
      byId(BC_FIELDS.start).value = BROADCAST_SCENARIO.routing.start;
      byId(BC_FIELDS.end).value = BROADCAST_SCENARIO.routing.end;
      byId(BC_FIELDS.fade).value = BROADCAST_SCENARIO.routing.fade;
      byId(BC_FIELDS.outFade).value = BROADCAST_SCENARIO.routing.outFade;
      byId('bc-pref-b1').checked = true;
      byId('bc-pref-b2').checked = true;
      byId('bc-pref-room').checked = true;
      byId('bc-ban-rows').replaceChildren();
      for (const ban of BROADCAST_SCENARIO.bans) addBan(ban);
      setStatus('Broadcast scenario loaded — routing the current authorized seam plan…');
      await render();
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  // ---------------------------------------------------------------- render

  function readClockEntries() {
    const entries = [];
    if (sources.backup1) {
      entries.push({
        id: 'backup1', audio: sources.backup1, label: SOURCE_LABELS.backup1,
        primaryAnchor: byId(BC_FIELDS.b1Primary).valueAsNumber,
        sourceAnchor: byId(BC_FIELDS.b1Anchor).valueAsNumber,
      });
    }
    if (sources.backup2) {
      entries.push({
        id: 'backup2', audio: sources.backup2, label: SOURCE_LABELS.backup2,
        primaryAnchor: byId(BC_FIELDS.b2Primary).valueAsNumber,
        sourceAnchor: byId(BC_FIELDS.b2Anchor).valueAsNumber,
      });
    }
    if (sources.room) {
      entries.push({
        id: 'room', audio: sources.room, label: SOURCE_LABELS.room, kind: 'room',
        offset: byId(BC_FIELDS.roomOffset).valueAsNumber,
      });
    }
    return entries;
  }

  async function render() {
    const id = revision.begin();
    const epoch = ++renderEpoch;
    revokeOutputs();
    try {
      if (!sources.primary) throw new Error('Load the primary master WAV first (or use “Load broadcast scenario”).');
      const entries = readClockEntries();
      if (entries.length === 0) throw new Error('Load at least one backup or the room-tone bed.');
      const ensemble = makeEnsemble(sources.primary, entries);
      const policy = readBans(ensemble.primaryFrames);
      const preferences = [];
      if (byId('bc-pref-b1').checked && ensemble.providers.backup1) preferences.push('backup1');
      if (byId('bc-pref-b2').checked && ensemble.providers.backup2) preferences.push('backup2');
      if (byId('bc-pref-room').checked && ensemble.providers.room) preferences.push('room');
      if (preferences.length === 0) throw new Error('Choose at least one repair source preference.');
      const options = {
        start: byId(BC_FIELDS.start).valueAsNumber,
        end: byId(BC_FIELDS.end).valueAsNumber,
        fade: byId(BC_FIELDS.fade).valueAsNumber,
        outFade: byId(BC_FIELDS.outFade).valueAsNumber,
        preferences,
        policy,
      };
      setStatus('Routing seams under the current authorization…');
      // Yield once so the status paints before the synchronous render.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (epoch !== renderEpoch) return;
      const output = renderRouted(ensemble, options, id);
      const published = {...output, revision: id};
      if (!revision.publish(id, published)) return;
      lastOutput = published;
      lastEnsemble = ensemble;
      lastPolicy = policy;
      showResult(lastOutput, ensemble, policy);
      setStatus(`Revision ${id} · ${output.result.frames} frames · verification ${output.report.passed ? 'PASS' : 'FAIL'} · ${output.plan.steps.length} steps / ${output.plan.seams.length} seams`);
    } catch (error) {
      if (epoch === renderEpoch) setStatus(error.message || 'Render failed.', true);
      badgeEl.hidden = true;
    }
  }

  function showResult(output, ensemble, policy) {
    const {plan, result, report} = output;
    const wavUrl = URL.createObjectURL(new Blob([encodeWav(result)], {type: 'audio/wav'}));
    const csvUrl = URL.createObjectURL(new Blob([ledgerCsvEnsemble(report)], {type: 'text/csv'}));
    const planUrl = URL.createObjectURL(new Blob([JSON.stringify({
      format: 'splicemark-seam-plan/v1', revision: plan.revision,
      sources: ensemble.ids.map(id => ({id, label: ensemble.providers[id].label, sha256: ensemble.providers[id].sha256, clock: ensemble.providers[id].clock})),
      authorization: policyToJSON(policy), routing: {start: plan.start, end: plan.end},
      steps: plan.steps, seams: plan.seams,
    }, null, 2)], {type: 'application/json'}));
    const reportUrl = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type: 'application/json'}));
    objectUrls = [wavUrl, csvUrl, planUrl, reportUrl];
    audio.src = wavUrl;
    audio.hidden = false;
    for (const [id, url, name] of [
      ['bc-wav', wavUrl, 'splicemark-broadcast-repair.wav'],
      ['bc-csv', csvUrl, 'splicemark-source-ledger.csv'],
      ['bc-plan', planUrl, 'splicemark-seam-plan.json'],
      ['bc-verify', reportUrl, 'splicemark-verification.json'],
    ]) {
      const el = byId(id);
      el.href = url;
      el.download = name;
      el.hidden = false;
    }
    renderLedger(report, ensemble);
    badgeEl.hidden = false;
    badgeEl.textContent = report.passed
      ? '✓ Frame-by-frame verification PASS — current authorized sources only'
      : '✗ Verification FAIL — do not hand off';
    badgeEl.className = `verify-badge ${report.passed ? 'pass' : 'fail'}`;
    reportEl.innerHTML = '';
    const summary = document.createElement('div');
    summary.className = 'report-grid';
    const items = [
      ['Frames checked', `${report.framesChecked} (${report.samplesChecked} samples)`],
      ['Replay mismatches', String(report.replayMismatches)],
      ['Outside repair', report.outsideFramesExact ? 'Primary unchanged' : `changed @ ${report.firstOutsideError}`],
      ['Auth violations', String(report.authorizationViolations.length)],
      ['Truthful sign-off', report.provenancePassed ? 'yes' : 'NO'],
      ['Peak sample', String(report.peak)],
    ];
    for (const [label, value] of items) {
      const cell = document.createElement('span');
      cell.innerHTML = `<em>${label}</em><strong>${value}</strong>`;
      summary.appendChild(cell);
    }
    reportEl.appendChild(summary);
    if (report.authorizationViolations.length) {
      const list = document.createElement('pre');
      list.className = 'violations';
      list.textContent = report.authorizationViolations.map(v => `frame ${v.frame}: ${v.source} weight ${v.weight}`).join('\n');
      reportEl.appendChild(list);
    }
    refreshPlots(policy, plan);
  }

  function renderLedger(report, ensemble) {
    tableBody.replaceChildren();
    byId('bc-ledger').hidden = false;
    const rate = ensemble.rate;
    const attestationByRow = new Map(report.attestations.map(a => [a.row, a]));
    for (const row of report.rows) {
      const a = attestationByRow.get(row.row);
      const tr = document.createElement('tr');
      tr.className = 'ledger-row';
      tr.tabIndex = 0;
      tr.setAttribute('role', 'button');
      tr.setAttribute('aria-label', `Audition seam row ${row.row} at primary frame ${row.from}`);
      tr.dataset.from = String(row.from);
      tr.dataset.rate = String(rate);
      const cells = [
        String(row.row),
        row.sourceLabel,
        `[${row.from}, ${row.to})`,
        row.providerFrom === null || row.providerFrom === undefined ? '—' : `[${row.providerFrom}, ${row.providerTo})`,
        row.kind === 'fade' ? `${row.leftSource}→${row.rightSource} @${row.seamAt} (${row.fade}f ${row.placement})` : 'pure',
        a?.signOff ?? '',
      ];
      for (const text of cells) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.appendChild(td);
      }
      const seek = () => {
        audio.currentTime = Number(tr.dataset.from) / Number(tr.dataset.rate);
        audio.play().catch(() => {});
      };
      tr.addEventListener('click', seek);
      tr.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); seek(); }
      });
      tableBody.appendChild(tr);
    }
  }

  // ---------------------------------------------------------------- wiring

  for (const slot of SOURCE_SLOTS) {
    byId(slot.file).addEventListener('change', event => importFile(slot.id, event.target.files[0]));
  }
  byId('bc-load-scenario').addEventListener('click', loadScenario);
  byId('bc-render').addEventListener('click', () => render().catch(error => setStatus(error.message, true)));
  byId('bc-add-ban').addEventListener('click', () => {
    addBan({source: 'backup1', from: 5120, to: 5600});
    invalidate('Ban row added — render a new verified revision.');
  });
  byId('bc-quick-ban').addEventListener('click', () => {
    addBan({...BROADCAST_SCENARIO.probeBan});
    invalidate('Backup-1-only probe ban near frame 5120 added — render a new verified revision.');
  });
  document.querySelectorAll('#bc-settings input').forEach(el =>
    el.addEventListener('input', () => invalidate('Clock or frame settings changed — render a new verified revision.')));
  byId('bc-ban-rows').addEventListener('input', () => {}); // rows bind themselves

  refreshPlots();

  // Programmatic surface for review scripts / automated acceptance.
  window.SpliceMark = Object.freeze({
    policy: {makePolicy, policyToJSON, SOURCE_LABELS, SOURCE_LABELS_ZH},
    ensemble: {makeEnsemble},
    router: {renderRouted},
    scenario: BROADCAST_SCENARIO,
    ledgerCsv: ledgerCsvEnsemble,
    get broadcast() { return window.SpliceMarkBroadcast; },
  });
  window.SpliceMarkBroadcast = Object.freeze({
    loadScenario,
    render,
    addBan: ban => { addBan(ban); },
    clearBans: () => { byId('bc-ban-rows').replaceChildren(); },
    setClock: (id, patch) => {
      if (id === 'b1') {
        if (patch.primaryAnchor !== undefined) byId(BC_FIELDS.b1Primary).value = patch.primaryAnchor;
        if (patch.sourceAnchor !== undefined) byId(BC_FIELDS.b1Anchor).value = patch.sourceAnchor;
      } else if (id === 'b2') {
        if (patch.primaryAnchor !== undefined) byId(BC_FIELDS.b2Primary).value = patch.primaryAnchor;
        if (patch.sourceAnchor !== undefined) byId(BC_FIELDS.b2Anchor).value = patch.sourceAnchor;
      } else if (id === 'room') {
        if (patch.offset !== undefined) byId(BC_FIELDS.roomOffset).value = patch.offset;
      }
      invalidate('Clock changed — render a new verified revision.');
    },
    setOrder: patch => {
      for (const [key, field] of Object.entries({start: BC_FIELDS.start, end: BC_FIELDS.end, fade: BC_FIELDS.fade, outFade: BC_FIELDS.outFade})) {
        if (patch[key] !== undefined) byId(field).value = patch[key];
      }
      invalidate('Order changed — render a new verified revision.');
    },
    getState: () => ({
      sources: Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, s ? {name: s.name, sha256: s.sha256, frames: s.frames} : null])),
      bans: readBans(sources.primary?.frames ?? null).bans.map(b => ({...b})),
      clockOffsets: lastEnsemble ? Object.fromEntries(lastEnsemble.ids.map(id => [id, lastEnsemble.providers[id].clock.offset])) : null,
      plan: lastOutput?.plan ? {start: lastOutput.plan.start, end: lastOutput.plan.end, steps: lastOutput.plan.steps.length, seams: lastOutput.plan.seams.length} : null,
      lastReport: lastOutput?.report ?? null,
      passed: lastOutput?.report.passed ?? false,
    }),
  });
}

if (typeof document !== 'undefined') startBroadcastPage();
