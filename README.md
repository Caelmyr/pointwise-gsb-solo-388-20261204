# SpliceMark

A local browser workbench for replacing a bad interval in a PCM WAV with samples from a synchronized backup take. It processes actual integer PCM samples and keeps the recording's original clock outside the repair.

Run `python3 -m http.server 21388 --bind 127.0.0.1` in this directory and open `http://127.0.0.1:21388/`. There are no runtime packages. Run `node --test` for the unit suite (63 tests).

Load the teaching pair, then render the prefilled repair. These two original teaching WAVs are synthetic recordings at 8 kHz, stereo. The primary has a missing signal at frames `[5120, 7488)`. The shared cue starts at primary frame 2400 and backup frame 2528. The default repair spans `[4980, 7680)`, with two 128-frame blends. The source ledger uses zero-based, half-open frame ranges. The same render supplies the audition, WAV and CSV.

To reopen an order, load the same two source files, then choose **Reopen saved order**. The browser stores the five frame settings and source checksums. The source files stay on your computer. A changed source or frame setting invalidates the previous output. Built-in samples share no external recording or asset.

## Public-broadcast repair edition (two backups + authorization)

The same engine now supports the hand-over repair order: one primary master, **two** backup machines each aligned by its own finalized cue decision, and an unnamed room-tone bed.

- `src/policy.mjs` — authorization policy. Ban intervals are zero-based, half-open ranges in **primary frame** coordinates and target one source id (`primary`, `backup1`, `backup2`, `room`). A source with positive blend weight at a banned frame is rejected before rendering; the verifier re-checks every positive weight against the policy currently loaded.
- `src/ensemble.mjs` — multi-source clocks (each backup keeps its own anchor pair → integer offset), an explicit **seam plan** (contiguous steps plus labelled crossfade seams with `left`/`right` window placement), the deterministic integer mixer, the truthful ledger, and `verifyEnsemble`, which replays every sample of every frame and attests each row's provenance.
- `src/router.mjs` — `routeRepair` walks the primary clock under the current policy and a live-source preference chain (`Backup 1 → Backup 2 → Room tone`), emits maximal steps and places seams so a source that becomes forbidden at an edge is fully out of the mix before the ban starts (or only enters after the ban ends). When every live source is banned it fills with room tone; if nothing is authorized it refuses.
- `src/roomtone.mjs` — deterministic synthetic unnamed room tone (no speech, no names).
- `src/scenario.mjs` — the shared teaching broadcast order: B1 clock `2400/2528` (offset **+128**, the documented pair), B2 clock `2400/2336` (offset **−64**, its own alignment), room offset 0; bans B1-only on `[5120, 6400)` (the acceptance probe near main frame 5120) plus the `[6900, 7248)` spot where both live backups cross the boundary.

### Browser desk

The **Broadcast repair · 公播修补版** panel (`src/broadcast-ui.mjs`, loaded by `index.html`) provides four file slots, per-backup cue fields, an editable ban-range table (with **Ban Backup 1 near 5120** quick probe), preference checkboxes, route-and-render, a pass/fail frame-verification badge and report, the audition player, downloadable WAV / seam-plan JSON / ledger CSV / verification JSON, and a clickable seam ledger that seeks the player to each real seam. It also exposes `window.SpliceMark` / `window.SpliceMarkBroadcast` for scripted review (`loadScenario()`, `addBan()`, `setClock()`, `render()`, `getState()`).

The classic panel above it is unchanged and still drives `src/app.mjs` with the original one-backup order.

### Command-line delivery package

```sh
node tools/generate-scenario.mjs   # (re)create data/teaching-backup-2.wav and data/teaching-room-tone.wav
node tools/build-delivery.mjs       # route + render + write deliver/ + re-verify the WAV from disk
node tools/verify-delivery.mjs      # frame-by-frame re-verification of deliver/splicemark-public-repair.wav
```

`deliver/` contains the hand-over package:

- `splicemark-public-repair.wav` — the public repair (16000 frames, 8 kHz stereo PCM);
- `seam-plan.json` — sources, SHA-256 checksums, clock offsets, current policy, routed steps and seams;
- `source-ledger.csv` / `verification-report.csv` — per-row intervals on both clocks and sign-off attestation;
- `verification-report.json` — exact sample replay, outside-primary exactness, authorization violations and provenance for both the in-memory render and the WAV decoded from disk;
- `manifest.json` — source and artifact checksums;
- `SEAM-PLAN.md` — staff-readable seam table and listening/re-verification notes.

For the shipped scenario the verification is `PASS`: outside `[4980, 7680)` the WAV is byte-identical to the primary; the B1-banned span `[5120, 6400)` is exactly Backup 2 at its own −64 clock; the dual-banned `[6900, 7248)` span is exactly the unnamed room tone; every Backup 2 / room row is attested `replacement:<source>` and no replacement is signed off as `primary-verbatim`.

### Acceptance mutation sequence

The unit suite (`test/broadcast.test.mjs`) and the Playwright check exercise the required loop: mark a Backup-1-only range near primary frame 5120 → render and assert zero B1 weight in the banned frames → widen/move the ban or change the Backup 1 anchor (clock) → re-route/re-render → the report verifies against the **current** policy and clocks; verifying an old render against a changed clock or widened policy fails until a new revision is rendered.

There are no runtime npm dependencies; the only tooling is Node's built-in test runner and the optional Python/Playwright browser stack used for local acceptance.
