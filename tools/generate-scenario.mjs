#!/usr/bin/env node
// Deterministically generate the two additional synthetic teaching assets:
//   data/teaching-backup-2.wav  — a second synchronized backup take (stereo 8k 16-bit)
//   data/teaching-room-tone.wav  — unnamed indoor room tone (stereo 8k 16-bit)
//
// The original teaching-primary.wav / teaching-backup.wav are never touched.
// Run: node tools/generate-scenario.mjs

import {writeFileSync, mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodeWav} from '../src/wav.mjs';
import {synthesizeRoomTone} from '../src/roomtone.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = resolve(root, 'data');
mkdirSync(dataDir, {recursive: true});

const RATE = 8000;
const CHANNELS = 2;
const B2_FRAMES = 16000;
const B2_OFFSET = -64; // primary frame f <-> Backup 2 frame f - 64

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth deterministic "speech-like" envelope: a set of gated bursts with
// attack/release ramps, plus a slow bed level.
function makeEnvelope(seed) {
  const random = mulberry32(seed);
  const bursts = [];
  let t = 0;
  while (t < B2_FRAMES + 2000) {
    const start = t + Math.floor(random() * 240);
    const length = 240 + Math.floor(random() * 900);
    const amp = 0.35 + random() * 0.65;
    bursts.push({start, end: start + length, amp, attack: 24 + Math.floor(random() * 60), release: 40 + Math.floor(random() * 90)});
    t = start + length + 120 + Math.floor(random() * 520);
  }
  return frame => {
    let env = 0.16 + 0.05 * Math.sin(2 * Math.PI * frame / (RATE * 1.7));
    for (const b of bursts) {
      if (frame < b.start - b.attack || frame > b.end + b.release) continue;
      let gate;
      if (frame < b.start) gate = (frame - (b.start - b.attack)) / b.attack;
      else if (frame <= b.end) gate = 1;
      else gate = 1 - (frame - b.end) / b.release;
      env += b.amp * Math.max(0, Math.min(1, gate));
    }
    return Math.min(1.4, env);
  };
}

function synthesizeBackup2() {
  const random = mulberry32(0xb2c0ffee);
  const envelopes = [makeEnvelope(101), makeEnvelope(202)];
  const samples = new Int16Array(B2_FRAMES * CHANNELS);
  // Shared low tonal cluster in the same family as the original teaching bed.
  const tones = [
    {freq: 125.0, amp: 0.30},
    {freq: 156.25, amp: 0.42},
    {freq: 187.5, amp: 0.38},
    {freq: 312.5, amp: 0.16},
    {freq: 343.75, amp: 0.14},
  ];
  for (let k = 0; k < B2_FRAMES; k++) {
    // Backup 2 frame k corresponds to primary program time t = k - offset.
    const t = k - B2_OFFSET;
    for (let ch = 0; ch < CHANNELS; ch++) {
      const env = envelopes[ch](t);
      let value = 0;
      for (const tone of tones) {
        value += tone.amp * Math.sin(2 * Math.PI * tone.freq * t / RATE + ch * 0.7);
      }
      // Independent textured noise per channel, like a separate machine's mic.
      value += (random() * 2 - 1) * 0.22;
      // Shared cue motif at program time 2400 (Backup 2 frame 2336): a short
      // brighter blip marking the finalized sync point.
      const cueDist = Math.abs(t - 2400);
      if (cueDist < 96) {
        const cueEnv = 0.5 + 0.5 * Math.cos(Math.PI * cueDist / 96);
        value += cueEnv * 0.5 * Math.sin(2 * Math.PI * 600 * t / RATE);
      }
      // A couple of distinct "name" bursts are slightly stronger in this take,
      // marking the spots where Backup 2 carries the complete pronunciation.
      for (const spot of [5120 + 640, 7000 + 120]) {
        const d = Math.abs(t - spot);
        if (d < 220) value += 0.35 * (0.5 + 0.5 * Math.cos(Math.PI * d / 220)) * Math.sin(2 * Math.PI * 240 * t / RATE);
      }
      const scaled = value * env * 9000;
      samples[k * CHANNELS + ch] = Math.max(-32768, Math.min(32767, Math.round(scaled)));
    }
  }
  return {rate: RATE, channels: CHANNELS, frames: B2_FRAMES, samples};
}

const backup2 = synthesizeBackup2();
const room = synthesizeRoomTone({frames: 16000, channels: CHANNELS, rate: RATE, seed: 0x524f4f4d, level: 230});

writeFileSync(resolve(dataDir, 'teaching-backup-2.wav'), Buffer.from(encodeWav(backup2)));
writeFileSync(resolve(dataDir, 'teaching-room-tone.wav'), Buffer.from(encodeWav(room)));
console.log('wrote data/teaching-backup-2.wav', backup2.frames, 'frames');
console.log('wrote data/teaching-room-tone.wav', room.frames, 'frames');
