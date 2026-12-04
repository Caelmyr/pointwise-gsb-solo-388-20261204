# SpliceMark

A local browser workbench for replacing a bad interval in a PCM WAV with samples from a synchronized backup take. It processes actual signed integer PCM samples, verifies which backup microphone feeds each primary channel (including polarity), and keeps the recording's original clock outside the repair.

Run `python3 -m http.server 21388 --bind 127.0.0.1` in this directory and open `http://127.0.0.1:21388/`. There are no runtime packages. Run `node --test` for the unit suite (70 tests).

## Teaching repair

Load the teaching pair, then render the prefilled repair. The two original teaching WAVs are synthetic recordings at 8 kHz, stereo. The primary has a missing signal at frames `[5120, 7488)`. The shared cue starts at primary frame 2400 and backup frame 2528. The default repair spans `[4980, 7680)`, with two 128-frame raised-cosine blends and the original sync markers. The source ledger uses zero-based, half-open frame ranges. The same render supplies the audition, WAV and CSV.

## Wiring verification

A backup recorder whose cable was re-plugged mid-take can swap the two microphones or invert a channel. Two **wiring windows** must be placed on healthy primary audio, inside the synchronized overlap. For every window SpliceMark computes a signed Pearson correlation between each real primary channel and each signed backup channel — channels are never averaged together, so a left/right assignment is never guessed from a mono mix.

For stereo there are exactly eight candidate wirings: each primary channel takes one backup channel (a bijective mapping), each with its own polarity. Each window reports all eight rows with the per-channel correlations, the mean score, the best wiring, the runner-up and the gap. A window is marked:

- **silent** — a channel is near silence (RMS below the signed threshold), so no ownership can be read;
- **indistinct** — the two channels are nearly identical on one source, so left/right ownership cannot be assigned;
- **ambiguous** — the best mean correlation or the best/runner-up gap does not clear the decision thresholds (including when a re-plug switch cuts through the window);
- **decisive** — one wiring is clearly supported.

Only two decisive windows can drive a render.

## Fixed and segmented orders

- **Fixed mode** renders only when both healthy windows support the same wiring.
- **Segmented mode** is used when the windows disagree. You enter the primary frame at which the cable was re-plugged; the new wiring starts at that frame. The order is accepted only when one window lies fully before the switch frame and the other fully after it — the cut point is never inferred from the splice time. The two wirings must differ.

Blends keep the original raised-cosine weights. Primary PCM outside the repair window is copied byte-for-byte; the evidence ledger verifies both that fact and that every rendered in-window sample matches the documented wiring and polarity. The ledger CSV names, per segment, which backup microphone feeds each primary channel, any inversion, and which side of the switch frame the segment is on.

## Backup variants for testing

`node tools/generate-variants.mjs` writes same-rate, same-length stereo variants of the original teaching backup into `data/variants/` (the primary stays the original `data/teaching-primary.wav`). Switches are stated on the primary-frame clock; the backup frame is primary frame + 128.

- `backup-no-switch.wav` — unchanged wiring; both windows agree, fixed mode renders.
- `backup-swap-6240.wav` — channels swapped from primary frame 6240; segmented mode with switch frame 6240 renders, fixed mode is refused.
- `backup-polarity-6240.wav` — both channels inverted from 6240.
- `backup-polarity-one-6240.wav` — only the left channel inverted from 6240.
- `backup-swap-4450.wav` — the switch at 4450 falls inside the first healthy window `[4200, 4700)`; that window becomes ambiguous and every render is blocked, in either mode.

## Saving and reopening

**Save order** stores, under a versioned key, both source checksums, every frame and window setting, the full per-window correlation evidence (all eight wirings) and the exact fixed or segmented wiring decision used by the render. Any change to a frame, window, mode, switch frame or source starts a new revision and invalidates the previous output; older version-one orders cannot be reopened.

To reopen, load the same two source files and choose **Reopen saved order**. SpliceMark recomputes both windows from the actual source tracks and compares the recomputed correlations, statuses, best wiring and final decision against the saved evidence before rendering, so the windows and the wiring actually used can be audited again from the same sources. The source files stay on your computer. Built-in samples share no external recording or asset.
