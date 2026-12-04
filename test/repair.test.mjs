import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeWav,encodeWav,openSource} from '../src/wav.mjs';
import {backupFrame,integerFrame,makeClock} from '../src/clock.mjs';
import {backupWeight,makePlan} from '../src/plan.mjs';
import {mixAudio} from '../src/mix.mjs';
import {inspectMix,ledgerCsv} from '../src/evidence.mjs';
import {cacheKey,createRevision,reopenOrder,saveOrder} from '../src/revisions.mjs';

function audio(items, channels = 1, rate = 8000) {
  return {rate, channels, frames:items.length / channels, samples:new Int16Array(items)};
}
const primary = {...audio([0,10,20,30,40,50,60,70]),sha256:'primary-sha'};
const backup = {...audio([0,100,200,300,400,500,600,700,800,900]),sha256:'backup-sha'};
const settings = {primaryAnchor:0,backupAnchor:1,start:2,end:6,fade:0};
const planOf = (patch = {}, revision = 1) => makePlan(makeClock(primary,backup,0,1),{...settings,...patch},revision);
const kept = new Int16Array([-300,17,2047]);

function memory() {
  const storage = new Map();
  return {getItem:key => storage.get(key),setItem:(key,value) => storage.set(key,value)};
}

function withJunk(buffer) {
  const out = new Uint8Array(buffer.byteLength + 10);
  const bytes = new Uint8Array(buffer);
  out.set(bytes.slice(0,12));
  out.set(new TextEncoder().encode('JUNK'),12);
  out.set([1,0,0,0,255,0],16);
  out.set(bytes.slice(12),22);
  new DataView(out.buffer).setUint32(4,out.byteLength-8,true);
  return out.buffer;
}

test('odd padded auxiliary RIFF chunk preserves signed samples', () => {
  const original = encodeWav(audio(kept));
  assert.deepEqual(decodeWav(withJunk(original)).samples,kept);
});

test('interleaved PCM can contain both signed end points', () => {
  const ref = audio([-32768,32767,-1,0],2,48000);
  assert.deepEqual(decodeWav(encodeWav(ref)),ref);
});

test('a mono file round trips a single frame', () => {
  assert.deepEqual(decodeWav(encodeWav(audio([-4]))),audio([-4]));
});

test('decoder rejects a truncated RIFF container', () => {
  assert.throws(() => decodeWav(encodeWav(audio([1,2])).slice(0,-1)),/container length/);
});

test('decoder rejects a false WAVE signature', () => {
  const buf = encodeWav(audio([1,2]));
  new DataView(buf).setUint8(8,0);
  assert.throws(() => decodeWav(buf),/signature/);
});

test('decoder rejects an unsupported floating point declaration', () => {
  const buf = encodeWav(audio([1,2]));
  new DataView(buf).setUint16(20,3,true);
  assert.throws(() => decodeWav(buf),/16-bit/);
});

test('decoder rejects a false block alignment', () => {
  const buf = encodeWav(audio([1,2]));
  new DataView(buf).setUint16(32,4,true);
  assert.throws(() => decodeWav(buf),/16-bit/);
});

test('encoder rejects sample length not matching the stated frame count', () => {
  assert.throws(() => encodeWav({...audio([3,4]),frames:1}),/layout/);
});

test('opening a source identifies raw bytes rather than the display name', async () => {
  const encoded = encodeWav(audio([1,-2]));
  const old = await openSource(encoded,'take1.wav');
  const renamed = await openSource(encoded,'take2.wav');
  assert.equal(renamed.sha256,old.sha256);
  assert.match(old.sha256,/^[a-f0-9]{64}$/);
  assert.notEqual(renamed.name,old.name);
});

test('negative synchronization offset opens the backup at the correct frame', () => {
  const clock = makeClock(primary,backup,3,1);
  assert.equal(backupFrame(clock,2),0);
  assert.throws(() => backupFrame(clock,1),/no matching/);
});

test('positive synchronization offset advances the backup cursor', () => {
  const clock = makeClock(primary,backup,0,2);
  assert.equal(backupFrame(clock,0),2);
  assert.equal(clock.end,primary.frames);
});

test('clock rejects different sample rates', () => {
  assert.throws(() => makeClock(primary,{...backup,rate:16000},0,0),/same sample rate/);
});

test('clock rejects different channel counts', () => {
  assert.throws(() => makeClock(primary,{...backup,channels:2},0,0),/channel layout/);
});

test('fractional sync positions are unrepresentable', () => {
  assert.throws(() => integerFrame(2.5,'Cue',8),/whole frame/);
});

test('a sync point exactly at the end is absent', () => {
  assert.throws(() => makeClock(primary,backup,primary.frames,0),/Primary sync/);
});

test('backup undercoverage by one frame rejects the repair', () => {
  const clock = makeClock(primary,{...backup,frames:6},0,1);
  assert.throws(() => makePlan(clock,{start:2,end:6,fade:0},1),/no matching/);
  assert.equal(makePlan(clock,{start:2,end:5,fade:0},1).backupEnd,6);
});

test('one-frame and overlapping fades are rejected before render', () => {
  assert.throws(() => planOf({fade:1}),/two frames/);
  assert.throws(() => planOf({fade:3}),/not overlap/);
  assert.equal(planOf({fade:0}).fade,0);
});

test('repair may end exactly one past the last primary frame', () => {
  assert.equal(planOf({start:0,end:8}).end,8);
});

test('an end equal to start has no sample range', () => {
  assert.throws(() => planOf({start:2,end:2}),/End must follow/);
});

test('raised cosine is symmetric and reaches each source at its boundary', () => {
  const p = planOf({start:1,end:7,fade:3});
  const observed = Array.from({length:8},(_,frame)=>backupWeight(p,frame));
  const exact = [0,0,0.5,1,1,0.5,0,0];
  assert.ok(observed.every((value,index)=>Math.abs(value-exact[index])<1e-8));
});

test('hard edit is zero outside and entirely backup inside', () => {
  const p = planOf();
  assert.deepEqual([1,2,5,6].map(frame=>backupWeight(p,frame)),[0,1,1,0]);
});

test('stereo blend preserves both real channels and outside integers', () => {
  const left = audio([1,-1,2,-2,3,-3,4,-4,5,-5,6,-6],2);
  const right = audio([101,-201,102,-202,103,-203,104,-204,105,-205,106,-206],2);
  const plan = makePlan(makeClock(left,right,0,0),{start:1,end:5,fade:2},3);
  const out = mixAudio(left,right,plan);
  assert.deepEqual([...out.samples],[1,-1,2,-2,103,-203,104,-204,5,-5,6,-6]);
  assert.equal(out.frames,6);
});

test('hard mix uses the configured backup offset', () => {
  assert.deepEqual([...mixAudio(primary,backup,planOf()).samples],[0,10,300,400,500,600,60,70]);
});

test('mix leaves both input buffers untouched', () => {
  const a = new Int16Array(primary.samples), b = new Int16Array(backup.samples);
  mixAudio(primary,backup,planOf());
  assert.deepEqual(primary.samples,a);
  assert.deepEqual(backup.samples,b);
});

test('mix cannot replay a plan after a source shape change', () => {
  assert.throws(() => mixAudio(primary,{...backup,frames:9},planOf()),/layout changed/);
});

test('mixed output carries the current plan revision', () => {
  assert.equal(mixAudio(primary,backup,planOf({},18)).revision,18);
});

test('evidence catches the earliest out-of-window changed frame', () => {
  const p = planOf(), result = mixAudio(primary,backup,p);
  result.samples[7] = 9;
  result.samples[1] = 8;
  const evidence = inspectMix(primary,result,p);
  assert.equal(evidence.outsideFramesExact,false);
  assert.equal(evidence.firstOutsideError,1);
});

test('evidence rejects an output from a prior revision', () => {
  const result = mixAudio(primary,backup,planOf({},3));
  assert.throws(() => inspectMix(primary,result,planOf({},4)),/revision/);
});

test('evidence splits exact exclusive ranges in both clocks', () => {
  const p = planOf({start:1,end:7,fade:2});
  const ledger = inspectMix(primary,mixAudio(primary,backup,p),p);
  assert.deepEqual(ledger.rows.map(row => [row.source,row.from,row.to,row.backupFrom,row.backupTo]),
    [['Primary',0,1,null,null],['Fade in',1,3,2,4],['Backup',3,5,4,6],['Fade out',5,7,6,8],['Primary',7,8,null,null]]);
  assert.match(ledgerCsv(ledger),/1,Backup,3,5,4,6\n/);
});

test('whole-track repair has no empty ledger entries', () => {
  const p = planOf({start:0,end:8});
  assert.deepEqual(inspectMix(primary,mixAudio(primary,backup,p),p).rows.map(row => row.source),['Backup']);
});

test('checksum change blocks reopening even with the same length', () => {
  const store = memory();
  saveOrder(store,primary,backup,settings,{revision:3});
  assert.throws(() => reopenOrder(store,primary,{...backup,sha256:'different'}),/source checksums/);
});

test('editing clears successful previous output and rejects a late publish', () => {
  const revisions = createRevision();
  const first = revisions.begin();
  assert.equal(revisions.publish(first,{revision:first}),true);
  const edited = revisions.begin();
  assert.equal(revisions.output(),null);
  assert.equal(revisions.publish(first,{revision:first}),false);
  assert.equal(revisions.publish(edited,{revision:first}),false);
  assert.equal(revisions.output(),null);
});

test('saved settings are copied into and back out of storage', () => {
  const store = memory();
  const altered = {...settings};
  saveOrder(store,primary,backup,altered,{revision:1});
  altered.end = 9;
  const reopened = reopenOrder(store,primary,backup);
  assert.equal(reopened.mode,'legacy');
  assert.deepEqual(reopened.settings,settings);
  reopened.settings.start = 1;
  assert.deepEqual(reopenOrder(store,primary,backup).settings,settings);
});

test('empty storage cannot invent a saved repair', () => {
  assert.throws(() => reopenOrder(memory(),primary,backup),/No saved order/);
});

test('unsupported storage schema cannot restore a prior result', () => {
  const store = memory();
  store.setItem(cacheKey,JSON.stringify({version:2,mode:'unknown',settings}));
  assert.throws(() => reopenOrder(store,primary,backup),/format is invalid/);
});

test('orders require rendered output before save', () => {
  assert.throws(() => saveOrder(memory(),primary,backup,settings,null),/valid repair/);
});

test('source evidence preserves magnitude of the most negative signed sample', () => {
  const a = audio([-32768,0,10,2]);
  const b = audio([0,1,5,3]);
  const p = makePlan(makeClock(a,b,0,0),{start:1,end:3,fade:0},1);
  assert.equal(inspectMix(a,mixAudio(a,b,p),p).peak,32768);
});
