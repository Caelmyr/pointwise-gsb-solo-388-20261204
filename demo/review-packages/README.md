# Take-away review packages for the default teaching repair

These artifacts are generated from the ordinary teaching-pair repair:

- primary anchor 2400, backup anchor 2528 (backup offset **+128 frames**)
- repair window primary `[4980, 7680)`, fade 128 frames at each end
- 8 kHz, stereo, 16-bit PCM; 16,000 primary frames, 16,384 backup frames
- source SHA-256 values (the reviewer holds these out of band):
  - `teaching-primary.wav` → `aa183b75c0f3c49fb5a593667e6e34438c6b2fe824348eba35d12814dc550b11`
  - `teaching-backup.wav` → `08a5d77a8abb5b11c4f5cae595e62986e0ddf8903ffede8a6117f54e92bee50c`

## What each tier discloses

| Tier | File | Backup frames inside the package | Verification reachable without the whole backup take |
| --- | --- | --- | --- |
| Tight | `tight.review.json` | **2,685** contributing frames, primary `[4989, 7674)` / backup `[5117, 7802)` | Level 0 outside-window integer-exact; Level 1 full window recompute sample-by-sample |
| Edge evidence | `edge-evidence.review.json` | the same **2,685** plus **2** offset witnesses: primary 4979 ↔ backup 5107, and primary 7680 ↔ backup 7808 | Levels 0 and 1, plus Level 2 offset adjudication at both seams (mapping only; witness sample values await the original backup) |

The repair window has 2,700 frames. The two seam frames (4980 and 7679) have blend weight
zero, and another 13 positive-weight frames (4981–4988 and 7674–7678) round back to the
primary integer in every channel. Those 15 frames have **no non-zero contribution**, so the
tight package carries none of their backup samples; they are listed in the manifest under
`repair.zeroContributionPrimaryFrames` and reproduce from the primary alone.

Neither package contains the whole backup take. The recorded whole-take backup SHA is a
record only: the manifest marks provenance `pending-original-source` and every verification
report leaves an explicit `pending-original` open question for the original take or a
confirmation photograph. A package hash never upgrades that conclusion.

## Tampering exercise

Both tampered files are self-consistent: every digest embedded inside the package was
recomputed after the edit, so an "embedded digest OK" line proves nothing on its own.

- `tight.tampered-backup-sample.review.json` — backup frame 6000 left channel changed from
  290 to 1524 (a genuinely contributing frame; it rebuilds primary frame 5872). Rejected at
  Level 1: the rebuilt sample 1524 does not match the delivered WAV sample 290.
- `tight.tampered-outside-integer.review.json` — delivered WAV frame 3000 right channel
  changed from 2539 to 3316, outside the repair window. Rejected at Level 0 as an
  outside-window integer change; with the held WAV digest it also fails the digest check.

The `*.verification.txt` files are the reviewer reports. Re-verify in the workbench with the
original primary loaded, paste the held SHA-256 values, and open a package from this folder.
Supply the original backup WAV in the optional slot to additionally verify every disclosed
fragment and both witness sample values (`edge-evidence.with-original-backup.verification.txt`
shows that result).
