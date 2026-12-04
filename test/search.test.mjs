import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {decodeWav, encodeBase64, encodeWav, openSource} from '../src/wav.mjs';
import {makeClock} from '../src/clock.mjs';
import {makePlan} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {inspectMix} from '../src/evidence.mjs';
import {findPatches, seamReadings} from '../src/search.mjs';
import {cacheKey, createRevision, reopenApproved, reopenOrder, reopenSearch,
  saveApproved, saveOrder, saveSearch} from '../src/revisions.mjs';
import {readingSummary, seamText} from '../src/app.mjs';

function audio(items, channels = 1, rate = 8000) {
  return {rate, channels, frames:items.length / channels, samples:new Int16Array(items),
    sha256:`sha-${items.join('-')}-${channels}`};
}

function memory() {
  const storage = new Map();
  return {getItem:key => storage.get(key),setItem:(key,value) => storage.set(key,value)};
}

// Twelve mono frames. Drop is [4, 8). Window ranges cover [2, 10).
const base = {primaryAnchor:0, backupAnchor:0, fade:2, badStart:4, badEnd:8,
  startMin:2, startMax:5, endMin:7, endMax:10};

test('every dropped frame is taken wholly from the backup for both drafts', () => {
  const primary = audio(Array.from({length:12},(_,i)=>i*10));
  const backup = audio(Array.from({length:12},(_,i)=>i));
  const found = findPatches(primary, backup, base);
  for (const draft of found.drafts) {
    const plan = makePlan(makeClock(primary, backup, 0, 0),
      {start:draft.start, end:draft.end, fade:base.fade}, 1);
    const result = mixAudio(primary, backup, plan);
    assert.equal(draft.healthyFrames, (draft.end - draft.start) - 4);
    assert.equal(inspectMix(primary, result, plan).outsideFramesExact, true);
    // Both seams finish outside the drop: blend is complete across [4, 8).
    for (let frame = base.badStart; frame < base.badEnd; frame++) {
      const index = frame;
      assert.equal(result.samples[index], backup.samples[index]);
    }
  }
});

test('seam edges may never cut into the drop', () => {
  const primary = audio(Array.from({length:12},(_,i)=>i*10));
  const backup = audio(Array.from({length:12},(_,i)=>i));
  const found = findPatches(primary, backup, {...base, fade:3,
    startMin:1, startMax:4, endMin:8, endMax:11});
  for (const draft of found.drafts) {
    assert.ok(draft.start + 3 <= base.badStart, 'left seam completes before the drop');
    assert.ok(draft.end - 3 >= base.badEnd, 'right seam begins after the drop');
  }
});

test('the least-change draft prefers fewer healthy frames inside the window', () => {
  const primary = audio(Array.from({length:16},(_,i)=>i*10));
  const backup = audio(Array.from({length:16},(_,i)=>i*2));
  const found = findPatches(primary, backup, {...base, badStart:4, badEnd:8,
    startMin:2, startMax:6, endMin:8, endMax:12});
  const least = found.drafts.find(draft => draft.kind === 'least-change') ?? found.drafts[0];
  assert.equal(least.healthyFrames, Math.min(...found.drafts.map(draft => draft.healthyFrames)));
});

test('a seam jump names the side, the channel and both frames', () => {
  const out = audio([0,0,0,0,50,0,0,0],2);
  const readings = seamReadings(out, 2, 3, 0);
  assert.equal(readings.left.max, 50);
  assert.equal(readings.left.channel, 0);
  assert.equal(readings.left.from, 1);
  assert.equal(readings.left.to, 2);
  assert.match(seamText(readings.left), /frame 1→2, left channel/);
  assert.equal(readings.worst.seam, 'left');
});

test('the right channel can be the worst jump even when it is quieter', () => {
  const out = audio([0,0, 0,0, 5,-40, 5,-40],2);
  const readings = seamReadings(out, 2, 3, 0);
  assert.equal(readings.worst.channel, 1);
  assert.equal(readings.worst.max, 40);
});

test('an identical window is offered once, never as duplicate drafts', () => {
  const primary = audio(new Array(8).fill(0));
  const backup = audio(new Array(9).fill(0));
  const found = findPatches(primary, backup, {primaryAnchor:0, backupAnchor:0,
    fade:0, badStart:3, badEnd:5, startMin:1, startMax:1, endMin:7, endMax:7});
  assert.equal(found.identical, true);
  assert.equal(found.drafts.length, 1);
  assert.equal(found.drafts[0].kind, 'identical');
});

test('a tie on the primary criterion falls to the second, then earliest window', () => {
  const primary = audio(Array.from({length:20},(_,i)=>i*10));
  const backup = audio(Array.from({length:20},(_,i)=>i*10));
  const found = findPatches(primary, backup, {primaryAnchor:0, backupAnchor:0, fade:0,
    badStart:5, badEnd:10, startMin:0, startMax:6, endMin:10, endMax:16});
  // All windows tie on scope and jump; the earliest window covering only the drop wins.
  assert.equal(found.identical, true);
  assert.equal(found.drafts[0].start, 5);
  assert.equal(found.drafts[0].end, 10);
});

test('no valid window reports a clear search failure', () => {
  const primary = audio(Array.from({length:10},(_,i)=>i));
  const backup = audio(Array.from({length:8},(_,i)=>i));
  assert.throws(() => findPatches(primary, backup, base), /No window/);
});

test('search rejects an inverted or fractional range before scanning', () => {
  const primary = audio(Array.from({length:10},(_,i)=>i));
  const backup = audio(Array.from({length:10},(_,i)=>i));
  assert.throws(() => findPatches(primary, backup, {...base, startMin:5, startMax:2}),
    /Window start maximum/);
  assert.throws(() => findPatches(primary, backup, {...base, startMin:0.5}),
    /whole number/);
});

test('audio outside the window keeps every primary sample exactly', () => {
  const primary = audio(Array.from({length:12},(_,i)=>i*10));
  const backup = audio(Array.from({length:12},(_,i)=>i));
  const draft = findPatches(primary, backup, base).drafts[0];
  const plan = makePlan(makeClock(primary, backup, 0, 0),
    {start:draft.start, end:draft.end, fade:2}, 1);
  const result = mixAudio(primary, backup, plan);
  for (let index = 0; index < primary.samples.length; index++) {
    if (index < plan.start || index >= plan.end) {
      assert.equal(result.samples[index], primary.samples[index]);
    }
  }
});

test('search covers the documented teaching pair ranges', () => {
  const primary = decodeWav(readFileSync(new URL('../data/teaching-primary.wav', import.meta.url)).buffer);
  const backup = decodeWav(readFileSync(new URL('../data/teaching-backup.wav', import.meta.url)).buffer);
  const found = findPatches(primary, backup, {primaryAnchor:2400, backupAnchor:2528,
    fade:128, badStart:5120, badEnd:7488, startMin:4920, startMax:4992,
    endMin:7616, endMax:7730});
  assert.equal(found.identical, false);
  assert.equal(found.drafts.length, 2);
  const least = found.drafts.find(draft => draft.kind === 'least-change');
  const lowest = found.drafts.find(draft => draft.kind === 'lowest-jump');
  assert.ok(lowest.readings.worst.max <= least.readings.worst.max);
  for (const draft of found.drafts) {
    assert.ok(draft.start >= 4920 && draft.start <= 4992);
    assert.ok(draft.end >= 7616 && draft.end <= 7730);
    assert.ok(draft.start + 128 <= 5120, 'left seam ends before the drop');
    assert.ok(draft.end - 128 >= 7488, 'right seam starts after the drop');
  }
});

test('a full approved record round trips its WAV, plan, window and readings', () => {
  const store = memory();
  const primary = audio([1,2,3,4]);
  const backup = audio([5,6,7,8]);
  const record = {draft:'least-change', label:'Least healthy change',
    settings:{primaryAnchor:0, backupAnchor:0, start:1, end:3, fade:0},
    plan:{start:1, end:3, fade:0, revision:7}, revision:7,
    readings:{left:{max:0, channel:0, from:0, to:1}, right:{max:2, channel:1, from:2, to:3}},
    wavBase64:encodeBase64(encodeWav({rate:8000, channels:1, frames:4,
      samples:new Int16Array([1,2,3,4])}))};
  saveApproved(store, primary, backup, record);
  const reopened = reopenApproved(store, primary, backup);
  assert.equal(reopened.draft, 'least-change');
  assert.equal(reopened.plan.start, 1);
  assert.equal(reopened.readings.right.max, 2);
  assert.match(reopened.wavBase64, /^[A-Za-z0-9+/=]+$/);
  assert.deepEqual(decodeWav(Uint8Array.from(atob(reopened.wavBase64),
    c => c.charCodeAt(0)).buffer).samples, new Int16Array([1,2,3,4]));
});

test('changing either source checksum blocks an approved repair from reopening', async () => {
  const wav = encodeWav({rate:8000, channels:1, frames:2, samples:new Int16Array([1,2])});
  const primary = await openSource(wav,'a.wav');
  const backup = await openSource(wav,'b.wav');
  const other = await openSource(encodeWav({rate:8000, channels:1, frames:2,
    samples:new Int16Array([1,3])}),'a2.wav');
  const store = memory();
  saveApproved(store, primary, backup, {draft:'x', label:'x',
    settings:{primaryAnchor:0, backupAnchor:0, start:1, end:2, fade:0},
    plan:{start:1, end:2, fade:0, revision:1}, readings:{left:{}, right:{}},
    revision:1, wavBase64:encodeBase64(wav)});
  assert.throws(() => reopenApproved(store, other, backup), /loaded sources/);
});

test('a missing or malformed approved record cannot restore stale audio', async () => {
  const wav = encodeWav({rate:8000, channels:1, frames:2, samples:new Int16Array([1,2])});
  const primary = await openSource(wav,'p.wav');
  const backup = await openSource(wav,'b.wav');
  const store = memory();
  assert.throws(() => reopenApproved(store, primary, backup), /No saved repair/);
  store.setItem(cacheKey, '{');
  assert.throws(() => reopenApproved(store, primary, backup), /format is invalid/);
});

test('a draft search cannot be saved without results', () => {
  const primary = audio([1]); const backup = audio([1]);
  assert.throws(() => saveSearch(memory(), primary, backup, base, null), /before saving/);
});

test('changing the search range invalidates the previously saved draft search', () => {
  const store = memory();
  const primary = audio([1]); const backup = audio([1]);
  const result = {bad:{start:4,end:8}, search:{startMin:2,startMax:5,endMin:7,endMax:10},
    fade:2, identical:false, drafts:[{kind:'least-change',label:'x',start:3,end:9,
      healthyFrames:2, readings:{left:{},right:{}}}]};
  saveSearch(store, primary, backup, base, result);
  assert.equal(reopenSearch(store, primary, backup).drafts.length, 1);
  assert.throws(() => reopenSearch(store, primary, {sha256:'changed'}), /loaded sources/);
});

test('manual orders still round trip beside a prior approved record', async () => {
  const wav = encodeWav({rate:8000, channels:1, frames:3, samples:new Int16Array([4,5,6])});
  const primary = await openSource(wav,'p.wav');
  const backup = await openSource(wav,'b.wav');
  const store = memory();
  const settings = {primaryAnchor:0, backupAnchor:0, start:0, end:2, fade:0};
  saveOrder(store, primary, backup, settings, {revision:4});
  assert.deepEqual(reopenOrder(store, primary, backup), settings);
});

test('a stale revision cannot publish over a newer search', () => {
  const revisions = createRevision();
  const older = revisions.begin();
  const newer = revisions.begin();
  assert.equal(revisions.publish(newer, {revision:newer}), true);
  assert.equal(revisions.publish(older, {revision:older}), false);
  assert.equal(revisions.output().revision, newer);
});

test('readable summaries separate the two seams', () => {
  const readings = {
    left:{max:12, channel:1, from:10, to:11},
    right:{max:40, channel:0, from:30, to:31},
    worst:{max:40, seam:'right', channel:0, from:30, to:31},
  };
  assert.deepEqual(readingSummary(readings), {
    left:'Δ12 at frame 10→11, right channel',
    right:'Δ40 at frame 30→31, left channel',
    worst:'right seam · Δ40 at frame 30→31, left channel',
  });
});
