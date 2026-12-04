const CHUNK_LIMIT = 64 * 1024 * 1024;
const labels = (view, start) => String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + start, 4));

export function decodeWav(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 44 || buffer.byteLength > CHUNK_LIMIT) {
    throw new Error('Choose a complete PCM WAV under 64 MiB.');
  }
  const view = new DataView(buffer);
  const end = view.getUint32(4, true) + 8;
  if (labels(view, 0) !== 'RIFF' || labels(view, 8) !== 'WAVE' || end !== view.byteLength) {
    throw new Error('The WAV container length or signature is invalid.');
  }
  let format;
  let data;
  for (let start = 12; start < end;) {
    if (start + 8 > end) throw new Error('Truncated WAV chunk header.');
    const name = labels(view, start);
    const size = view.getUint32(start + 4, true);
    const body = start + 8;
    const next = body + size + (size % 2);
    if (next > end) throw new Error('Truncated WAV chunk body.');
    if (name === 'fmt ') {
      if (format || size < 16) throw new Error('Invalid or duplicate WAV format.');
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const byteRate = view.getUint32(body + 8, true);
      const align = view.getUint16(body + 12, true);
      if (view.getUint16(body, true) !== 1 || view.getUint16(body + 14, true) !== 16 ||
          ![1, 2].includes(channels) || rate < 8000 || rate > 192000 ||
          align !== channels * 2 || byteRate !== rate * align) {
        throw new Error('Choose a mono or stereo 16-bit PCM WAV at 8–192 kHz.');
      }
      format = {channels, rate};
    }
    if (name === 'data') {
      if (data) throw new Error('Choose a WAV with one data chunk.');
      data = {body, size};
    }
    start = next;
  }
  if (!format || !data || data.size === 0 || data.size % (2 * format.channels)) {
    throw new Error('The WAV has no complete sample frames.');
  }
  const samples = new Int16Array(data.size / 2);
  for (let index = 0; index < samples.length; index++) {
    samples[index] = view.getInt16(data.body + 2 * index, true);
  }
  return {...format, frames: samples.length / format.channels, samples};
}

export function encodeWav({rate, channels, frames, samples}) {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000 || ![1, 2].includes(channels) ||
      !Number.isInteger(frames) || frames <= 0 || !(samples instanceof Int16Array) ||
      samples.length !== frames * channels || samples.byteLength + 44 > CHUNK_LIMIT) {
    throw new Error('Cannot encode this PCM layout.');
  }
  const view = new DataView(new ArrayBuffer(44 + samples.byteLength));
  for (const [index, tag] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    [...tag].forEach((char, offset) => view.setUint8(index + offset, char.charCodeAt(0)));
  }
  view.setUint32(4, view.byteLength - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, samples.byteLength, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true));
  return view.buffer;
}

export function encodeBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

export function decodeBase64(text) {
  if (typeof text !== 'string' || !text) throw new Error('The saved draft audio is missing.');
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return decodeWav(bytes.buffer);
}

export async function openSource(buffer, name) {
  const audio = decodeWav(buffer);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  const sha256 = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
  return Object.freeze({...audio, name, sha256});
}
