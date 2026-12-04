import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildTeachingVariants, variantWav} from './variants.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outDir = join(root, 'data', 'variants');
mkdirSync(outDir, {recursive: true});

const backupWav = readFileSync(join(root, 'data', 'teaching-backup.wav')).buffer.slice(0);
const variants = buildTeachingVariants(backupWav);
const files = {
  'backup-no-switch.wav': variants.noSwitch,
  'backup-swap-6240.wav': variants.swap6240,
  'backup-swap-4450.wav': variants.swap4450,
  'backup-polarity-6240.wav': variants.polarity6240,
  'backup-polarity-one-6240.wav': variants.polarityOne6240,
};
for (const [name, audio] of Object.entries(files)) {
  writeFileSync(join(outDir, name), Buffer.from(variantWav(audio)));
  console.log(`${name}: ${audio.frames} frames, ${audio.rate} Hz, stereo`);
}
console.log('Pair every variant with data/teaching-primary.wav. Switches are stated on the primary-frame clock (backup frame = primary frame + 128).');
